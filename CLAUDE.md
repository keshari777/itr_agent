# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

A web-based AI Chartered Accountant ("CA Verma") that prepares Indian Income Tax Returns (AY 2026-27 / FY 2025-26). The user chats, uploads Form 16 (PDF), and the agent asks follow-up questions, then computes tax under both old and new regimes via a deterministic calculator and recommends the better one. It does not e-file.

## Commands

```sh
npm install
copy .env.example .env    # fill in AWS_BEARER_TOKEN_BEDROCK (Bedrock API key)
npm run dev                # http://localhost:3000, auto-restarts on .js changes (Node --watch)
npm start                  # production: single run, no watch
npm run test:engine        # node lib/taxEngine.test.js — sanity-checks tax math, no API key needed
npm run test:pdf           # node lib/pdfText.test.js — sanity-checks PDF text-extraction ordering
npm test                   # both of the above
```

There is no build step, bundler, or lint config — plain Node.js (CommonJS) + static `public/` assets served directly by Express. `public/*.js|css|html` need no restart; edit and refresh the browser. `.env` changes require a manual restart.

`lib/taxEngine.test.js` and `lib/pdfText.test.js` are the test suites — each a flat list of `check(name, actual, expected)` assertions run top to bottom and printed PASS/FAIL, exiting non-zero on any failure. Add new regression cases in the matching file (see existing entries for the pattern) rather than introducing a test framework.

## Architecture

**Two-layer split: the LLM never does tax math.** `server.js` runs an agentic loop against Amazon Bedrock (DeepSeek V3.2 via the Converse API). The model's only job is to have the client-intake conversation, extract figures from documents, and call the `compute_tax` (or `recommend_itr_form` / `compute_advance_tax_interest`) tools (defined in `lib/agentConfig.js`) with structured input. `lib/taxEngine.js` is a pure, deterministic calculator — all slab math, deductions, rebates, surcharge/marginal relief, and cess happen there, in plain JS with no model involvement. When changing tax rules, edit the relevant `lib/tax/*.js` module (and update the matching tool description/system-prompt guidance in `agentConfig.js` if the field semantics change) — never let the model "compute" anything itself.

**Agentic loop** (`server.js`, `/api/chat`): each request pushes a user turn, then loops (max 10 iterations) calling Bedrock's `ConverseCommand`; while `stopReason === "tool_use"` it executes the requested tool and feeds the result back as a `toolResult` turn. Reasoning-content blocks are stripped from assistant messages before replay (Bedrock rejects them as input). On any error mid-loop, the turn is rolled back (`messages.length = historyLengthBefore`) so a transient failure never corrupts stored history.

**Document handling is decoupled from chat turns.** Uploaded PDFs are text-extracted (`lib/pdfText.js`, pdf.js — text-only, so scanned/photo PDFs aren't supported and password-protected PDFs trigger a password round-trip via `passwordRequired` in the response, before anything touches history). **pdf.js's `getTextContent()` returns fragments in PDF content-stream order, not visual reading order** — a real bug (Form 16's Section 10 exemption table returning LTA and leave-encashment amounts transposed) came from originally joining those fragments naively (`items.map(i=>i.str).join(" ")`), which can interleave "label label value value" for tables whose renderer draws columns out of row order. `pdfText.js`'s `itemsToText()` fixes this by grouping items into visual lines via Y position (±2px tolerance for font-metric jitter) and sorting left-to-right by X within each line, turning one unbroken page blob into one line per visual row — see `lib/pdfText.test.js` for the exact reproduction. If you touch this file, re-run `npm run test:pdf`; if a similar mis-extraction surfaces again for some other document layout, the fix belongs here (in `itemsToText`), not as a one-off prompt patch, though `SYSTEM_PROMPT`'s Section 10 guidance also has a defense-in-depth instruction to match exemption amounts by their printed section code rather than by proximity, as a second line of defense.

Extracted text is classified (`lib/documents.js`: `form16` / `ais` / `form26as` / `bank_statement` / `other`) and "pinned" — kept in a `session.documents` array that's prepended as a synthetic, never-trimmed leading turn on every model call (`buildRequestMessages`), separate from the trimmable `session.messages` conversation history. Bank statements are never sent in full: `lib/bankInterest.js` regex-scans for interest-adjacent text windows and only that condensed "interest scan" gets pinned, because a full statement could blow the context window. Per-kind and total pinned-text budgets are enforced in `documents.js` (`CAPS`, `PINNED_TOTAL_BUDGET`); a separate `HISTORY_CHAR_BUDGET` in `server.js` trims oldest conversation turns (never the pinned docs) if the running history grows too large — always dropping from a clean `user` turn since Bedrock rejects a leading `tool_result` or an orphaned `tool_use`.

**Session storage** (`lib/store.js` + `lib/db.js`): SQLite via Node's built-in `node:sqlite` (experimental — pin Node 24.x). One row per `(owner_id, id)`; the entire session object (`messages` for the model + `transcript` for the UI) is serialized and AES-256-GCM encrypted as a single blob (`lib/auth.js` `encryptJSON`/`decryptJSON`), keyed off `SESSION_SECRET`. Legacy JSON-file storage (`data/users.json`, `data/sessions/<userId>/*.json`) is migrated into SQLite automatically on first run and the originals renamed `*.migrated`. `server.js` also keeps an in-memory `Map` cache (`userId:sessionId` → session, capped at 300 entries) in front of the DB to avoid decrypting on every message.

**Auth**: email+password, bcrypt hashes, SQLite `users` table. Login state is a signed cookie (`userId.expiry.hmac`, not a session store) verified with `crypto.timingSafeEqual`. Password reset / email verification use one-time tokens in the `tokens` table (`lib/db.js` `createToken`/`consumeToken`), emailed via `lib/mailer.js` (SMTP if configured, otherwise the link is printed to the console — this is the normal dev-mode path, not a bug).

**DPDP compliance basics** are real product requirements, not incidental: consent-at-signup timestamp, `/api/export` (full data export), password-confirmed `/api/delete-account` that purges DB rows and the in-memory cache. Preserve these when touching auth/session code.

## The tax rules registry (`rules/AY<year>.json` + `lib/tax/rulesRegistry.js`)

Rates, slabs, caps, surcharge tiers and thresholds are **data, not code** — they live in a dated, source-cited JSON file per assessment year (`rules/AY2026-27.json`), each block carrying `sources.primary` citation URLs. `lib/tax/rulesRegistry.js` loads it (`getRules(assessmentYear)`, cached) and warns to the console if `verified_on` is more than 90 days old — a new Finance Act should mean adding/updating a JSON file, not editing `taxEngine.js`. `taxEngine.js` contains mechanics only; it must never hardcode a rate/slab/cap that belongs in the registry. `DEFAULT_ASSESSMENT_YEAR` (env `ASSESSMENT_YEAR`, default `"2026-27"`) picks which file loads when the caller doesn't specify one.

## The tax engine (`lib/taxEngine.js` + `lib/tax/*.js`)

`lib/taxEngine.js` is a thin entry point exporting three functions — `computeTax(input, assessmentYear?)`, `recommendItrForm(profile, assessmentYear?)`, `computeAdvanceTaxInterest(params, assessmentYear?)` — each a wrapper around `getRules()` plus a `lib/tax/*.js` module. Mechanics are modularized one file per income head/concern, orchestrated by `lib/tax/regimeEngine.js`'s `computeRegime(regime, input, rules)` (called once per regime by `computeTax`):

- `capitalGains.js` — s.111A/112A/112/VDA(115BBH) tax computation and the resident-only unused-basic-exemption adjustment. Operates on figures already net of loss set-off (see below) — ordering matters: set-off happens first, the basic-exemption adjustment applies to what's left, per the statute.
- `houseProperty.js` — multiple properties; self-occupied interest is old-regime-only and capped, let-out interest is uncapped and applies in **both** regimes; the s.71(3A) inter-head loss set-off cap (₹2L, old regime only) is a distinct provision from the s.24(b) self-occupied cap even though both happen to be ₹2L today.
- `businessIncome.js` — 44AD/44ADA presumptive schemes, regular-books net profit, s.44AB audit triggers. Speculative (intraday) income is tracked separately from non-speculative (F&O/regular) throughout — losses on one can never offset the other.
- `lossesSetoff.js` — statutory intra/inter-head set-off ordering (capital losses never leave the capital-gains head; business loss can't touch Salary; speculative loss only offsets speculative income) plus 8-year carry-forward vintage expiry and the on-time-filing gate (waived for house-property loss only).
- `foreignNRI.js` — residency status (resident/RNOR/non-resident) via the s.6 day-count tests plus s.6(1A) deemed residency, and Rule 128 foreign tax credit. Defaults to resident when `input.foreign` is omitted.
- `formSelector.js` / `interest234.js` — standalone, **not** wired into `computeTax`'s return value; call `recommendItrForm`/`computeAdvanceTaxInterest` separately, mirroring how the reference project this was benchmarked against keeps them as separate scripts rather than one giant function.
- `rulesRegistry.js` / `util.js` — the dated registry loader and shared low-level helpers (`n`, `slabTax`, `round288b`, `roundDown100`).

Points that matter when modifying any of this:

- `total_tax_liability` is the **final** figure and already includes surcharge, 4% cess, and any foreign tax credit netted off — **rounded to the nearest ₹10 per s.288B** (`round288b`) — a remainder of 5+ rounds up, not banker's rounding. It is a leaf value, not something to sum with `surcharge`/`health_education_cess_4pct` again. This is asserted repeatedly in both the tool description and system prompt in `agentConfig.js`; keep the field semantics and prompt wording in sync if you change this.
- Surcharge is computed with **marginal relief** at each threshold (₹50L/1cr/2cr/5cr, read from `rules.surcharge.tiers`), and separately caps the effective rate at `rules.surcharge.cg_and_dividend_cap` (15%) on the STCG-111A/LTCG-112A-and-112/dividend portion — VDA tax is deliberately **excluded** from that cap (registry: `cg_and_dividend_cap_applies_to` doesn't list VDA) and gets the full slab-rate surcharge.
- Sec 87A rebate is registry-driven per regime via `rebate_87a.eligible_tax_components` (old regime: normal + s.111A STCG combined; new regime: normal only, with marginal relief) and is a **resident-only** concession (RNOR qualifies, non-resident does not) — gated by `foreignNRI.js`'s residency result, independent of the eligible-components list.
- s.112 (non-equity LTCG) and s.112A (equity LTCG) share an identical rate and surcharge-cap treatment in the current registry, so they're combined into one `ltcg_combined` figure for loss-set-off and basic-exemption-adjustment purposes — no computational accuracy is lost, only some schedule-level reporting granularity (flagged for the eventual per-schedule data pack).
- Amounts are coerced non-negative via the `n()` helper (`lib/tax/util.js`) — **losses are never passed as negative income fields**; they go through the dedicated `losses` input object (`stcg_loss`, `ltcg_loss`, `business_loss_non_speculative`, `speculative_loss`, `brought_forward` vintages) so `lossesSetoff.js` can apply real statutory set-off instead of the caller silently zeroing them out.
- Known simplifications still tracked as gaps, not silent bugs (see each module's top comment and `rules/AY2026-27.json`'s `80d_combined_simplified`/`house_property` notes): one combined 80D field instead of separate self/parents buckets, no vacant-property rent-floor modeling, no DTAA treaty-specific relief beyond the standard FTC formula, no multi-year persistence of carry-forward vintages (the caller supplies `brought_forward` fresh each call — nothing is stored across tax years by the engine itself).

## Prompt/schema coupling

`lib/agentConfig.js` holds `SYSTEM_PROMPT` (persona, intake order, document-reading rules, presentation rules) and `TOOLS` — now three tool definitions: `compute_tax`, `recommend_itr_form`, `compute_advance_tax_interest` (all dispatched in `server.js`'s tool-use loop). These are tightly coupled to the `lib/tax/*.js` field semantics — e.g. the prompt's instructions on classifying dividend vs buyback vs other_income, VDA vs other capital gains, or losses-go-in-`losses`-not-negative-`income`, exist specifically because the engine applies different treatment per field. When adding/renaming an engine input field, update the schema `description`, the relevant `SYSTEM_PROMPT` section, and any test cases together — they will silently drift apart otherwise since nothing type-checks the model's tool calls against the engine.

## Environment variables

See `.env.example` for the full list. Required to run chat: `AWS_BEARER_TOKEN_BEDROCK` (or standard AWS credentials), `AWS_REGION` (must have DeepSeek V3.2 model access enabled). Required for hosting: `SESSION_SECRET` (stable — rotating it makes stored sessions undecryptable), `NODE_ENV=production`, `APP_URL`, `SMTP_*`. `data/` is gitignored and holds `itr.db` (+ `-wal`/`-shm`) and the dev-mode `.secret` file.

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
```

There is no build step, bundler, or lint config — plain Node.js (CommonJS) + static `public/` assets served directly by Express. `public/*.js|css|html` need no restart; edit and refresh the browser. `.env` changes require a manual restart.

`lib/taxEngine.test.js` is the only test suite — a flat list of `check(name, actual, expected)` assertions run top to bottom and printed PASS/FAIL, exiting non-zero on any failure. Add new regression cases here (see existing entries for the pattern) rather than introducing a test framework.

## Architecture

**Two-layer split: the LLM never does tax math.** `server.js` runs an agentic loop against Amazon Bedrock (DeepSeek V3.2 via the Converse API). The model's only job is to have the client-intake conversation, extract figures from documents, and call the `compute_tax` tool (defined in `lib/agentConfig.js`) with structured input. `lib/taxEngine.js` is a pure, deterministic calculator — all slab math, deductions, rebates, surcharge/marginal relief, and cess happen there, in plain JS with no model involvement. When changing tax rules, edit `taxEngine.js` (and update the matching tool description/system-prompt guidance in `agentConfig.js` if the field semantics change) — never let the model "compute" anything itself.

**Agentic loop** (`server.js`, `/api/chat`): each request pushes a user turn, then loops (max 10 iterations) calling Bedrock's `ConverseCommand`; while `stopReason === "tool_use"` it executes `compute_tax` and feeds the result back as a `toolResult` turn. Reasoning-content blocks are stripped from assistant messages before replay (Bedrock rejects them as input). On any error mid-loop, the turn is rolled back (`messages.length = historyLengthBefore`) so a transient failure never corrupts stored history.

**Document handling is decoupled from chat turns.** Uploaded PDFs are text-extracted (`lib/pdfText.js`, pdf.js — text-only, so scanned/photo PDFs aren't supported and password-protected PDFs trigger a password round-trip via `passwordRequired` in the response, before anything touches history). Extracted text is classified (`lib/documents.js`: `form16` / `ais` / `form26as` / `bank_statement` / `other`) and "pinned" — kept in a `session.documents` array that's prepended as a synthetic, never-trimmed leading turn on every model call (`buildRequestMessages`), separate from the trimmable `session.messages` conversation history. Bank statements are never sent in full: `lib/bankInterest.js` regex-scans for interest-adjacent text windows and only that condensed "interest scan" gets pinned, because a full statement could blow the context window. Per-kind and total pinned-text budgets are enforced in `documents.js` (`CAPS`, `PINNED_TOTAL_BUDGET`); a separate `HISTORY_CHAR_BUDGET` in `server.js` trims oldest conversation turns (never the pinned docs) if the running history grows too large — always dropping from a clean `user` turn since Bedrock rejects a leading `tool_result` or an orphaned `tool_use`.

**Session storage** (`lib/store.js` + `lib/db.js`): SQLite via Node's built-in `node:sqlite` (experimental — pin Node 24.x). One row per `(owner_id, id)`; the entire session object (`messages` for the model + `transcript` for the UI) is serialized and AES-256-GCM encrypted as a single blob (`lib/auth.js` `encryptJSON`/`decryptJSON`), keyed off `SESSION_SECRET`. Legacy JSON-file storage (`data/users.json`, `data/sessions/<userId>/*.json`) is migrated into SQLite automatically on first run and the originals renamed `*.migrated`. `server.js` also keeps an in-memory `Map` cache (`userId:sessionId` → session, capped at 300 entries) in front of the DB to avoid decrypting on every message.

**Auth**: email+password, bcrypt hashes, SQLite `users` table. Login state is a signed cookie (`userId.expiry.hmac`, not a session store) verified with `crypto.timingSafeEqual`. Password reset / email verification use one-time tokens in the `tokens` table (`lib/db.js` `createToken`/`consumeToken`), emailed via `lib/mailer.js` (SMTP if configured, otherwise the link is printed to the console — this is the normal dev-mode path, not a bug).

**DPDP compliance basics** are real product requirements, not incidental: consent-at-signup timestamp, `/api/export` (full data export), password-confirmed `/api/delete-account` that purges DB rows and the in-memory cache. Preserve these when touching auth/session code.

## The tax rules registry (`rules/AY<year>.json` + `lib/tax/rulesRegistry.js`)

Rates, slabs, caps, surcharge tiers and thresholds are **data, not code** — they live in a dated, source-cited JSON file per assessment year (`rules/AY2026-27.json`), each block carrying `sources.primary` citation URLs. `lib/tax/rulesRegistry.js` loads it (`getRules(assessmentYear)`, cached) and warns to the console if `verified_on` is more than 90 days old — a new Finance Act should mean adding/updating a JSON file, not editing `taxEngine.js`. `taxEngine.js` contains mechanics only; it must never hardcode a rate/slab/cap that belongs in the registry. `DEFAULT_ASSESSMENT_YEAR` (env `ASSESSMENT_YEAR`, default `"2026-27"`) picks which file loads when the caller doesn't specify one.

## The tax engine's contract (`lib/taxEngine.js`)

`computeTax(input, assessmentYear?)` returns `{ old_regime, new_regime, recommendation, notes }`; `computeRegime(regime, input, rules)` builds each side. Points that matter when modifying it:

- `total_tax_liability` is the **final** figure and already includes surcharge + 4% cess, **rounded to the nearest ₹10 per s.288B** (`round288b`, exported for testing) — a remainder of 5+ rounds up, not banker's rounding. It is a leaf value, not something to sum with `surcharge`/`health_education_cess_4pct` again (those display fields are separately rounded to the nearest rupee, so small gaps between the two are expected, not a bug). This is asserted repeatedly in both the tool description and system prompt in `agentConfig.js` because it's a common double-counting mistake for the model to make in its prose; keep the field name/semantics and the prompt wording in sync if you change this.
- Surcharge is computed with **marginal relief** at each threshold (₹50L/1cr/2cr/5cr, read from `rules.surcharge.tiers`) via `computeSurcharge`, and separately caps the effective surcharge rate at `rules.surcharge.cg_and_dividend_cap` (15%) on the STCG-111A/LTCG-112A/dividend portion of tax even when the slab-income surcharge rate is higher — this cap logic (`cappedSurchargeBase`) is the least obvious part of the file.
- Sec 87A rebate is registry-driven per regime via `rebate_87a.eligible_tax_components`: the **new regime** rebate applies to normal-rate tax only, with marginal relief at the ₹12L boundary; the **old regime** rebate applies to normal-rate tax **and** s.111A STCG tax combined (never 112A LTCG) — the rebate is applied against `normalTax` first and only spills into `stcgTax` if it exceeds that, tracked via `rebateAgainstNormal`/`rebateAgainstStcg`. Don't conflate the two regimes' eligibility rules, and don't collapse the split-application logic back into a single `Math.min(normalTax, cap)` — that was a real bug (old regime rebate silently couldn't reach STCG tax) fixed via source comparison against a reference project.
- `oldRegimeSlabs(ageCategory, rules)` and the two-kind Section 10 exemption split (`exempt_allowances` = old-regime-only like HRA/LTA vs `exempt_allowances_both_regimes` = both regimes like leave encashment/gratuity) reflect real rule asymmetries the caller must classify correctly — see the matching field descriptions in `agentConfig.js`'s `TOOLS` schema and the intake checklist in `SYSTEM_PROMPT`.
- Amounts are always coerced non-negative integers via the `n()` helper; negative capital gains must be passed as 0 by the caller (losses aren't set off here — carry-forward is a filing-time user action, not something this engine models).
- Known simplifications still tracked as gaps, not silent bugs (see the file's top comment and `rules/AY2026-27.json`'s `80d_combined_simplified` note): single house-property field, one combined 80D field instead of separate self/parents buckets, no business/foreign/VDA/s.112 income, no 234A/B/C/F interest computation.

## Prompt/schema coupling

`lib/agentConfig.js` holds `SYSTEM_PROMPT` (persona, intake order, document-reading rules, presentation rules) and `TOOLS` (the `compute_tax` JSON schema Bedrock calls into). These two are tightly coupled to `taxEngine.js`'s actual field semantics — e.g. the prompt's instructions on classifying dividend vs buyback vs other_income, or savings vs FD vs sweep-in interest, exist specifically because the engine applies different treatment (80TTA/80TTB, 15%-capped surcharge) per field. When adding/renaming an engine input field, update the schema `description`, the relevant `SYSTEM_PROMPT` section, and any test cases together — they will silently drift apart otherwise since nothing type-checks the model's tool calls against the engine.

## Environment variables

See `.env.example` for the full list. Required to run chat: `AWS_BEARER_TOKEN_BEDROCK` (or standard AWS credentials), `AWS_REGION` (must have DeepSeek V3.2 model access enabled). Required for hosting: `SESSION_SECRET` (stable — rotating it makes stored sessions undecryptable), `NODE_ENV=production`, `APP_URL`, `SMTP_*`. `data/` is gitignored and holds `itr.db` (+ `-wal`/`-shm`) and the dev-mode `.secret` file.

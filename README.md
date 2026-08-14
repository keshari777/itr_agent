# ITR AI Agent — prototype

A web-based AI Chartered Accountant that prepares Indian Income Tax Returns (AY 2026-27 / FY 2025-26) across **ITR-1 through ITR-4**. Chat with "CA Verma", upload your Form 16 and other documents (PDF), answer its questions about income, deductions, business/capital-gains activity and foreign income, and it computes your tax under **both old and new regimes**, recommends the better one, suggests the correct ITR form, and (if relevant) quantifies advance-tax interest.

## How it works

- **`server.js`** — Express server. Runs an agentic loop against **Amazon Bedrock** (DeepSeek V3.2 via the Converse API): the model asks questions, reads text extracted from uploaded PDFs, and calls one of three tools — `compute_tax`, `recommend_itr_form`, `compute_advance_tax_interest` — when it has enough data. The model never does tax math itself.
- **`lib/taxEngine.js`** + **`lib/tax/*.js`** — the deterministic calculator, split one module per income head: salary/deductions and regime orchestration (`regimeEngine.js`), house property (multiple properties, self-occupied/let-out), capital gains (STCG 111A, LTCG 112A/112, VDA/crypto 115BBH), business/presumptive income (44AD/44ADA, `businessIncome.js`), statutory loss set-off and carry-forward (`lossesSetoff.js`), residency and foreign tax credit (`foreignNRI.js`), 234A/B/C/F interest (`interest234.js`), and ITR-form eligibility (`formSelector.js`).
- **`rules/AY<year>.json`** — every rate, slab, cap, surcharge tier and due date lives here as dated, source-cited data (see `lib/tax/rulesRegistry.js`), not hardcoded in the engine. A new Finance Act means updating this file.
- **`lib/pdfText.js`** — PDF text extraction via `pdfjs-dist` (pdf.js), reconstructing visual row order from each text fragment's position on the page (PDF content-stream order doesn't match reading order for tables like Form 16's Section 10 exemption table — see `lib/pdfText.test.js`). Text-only: scanned/photo PDFs aren't supported, and password-protected PDFs trigger a password prompt in the UI.
- **`lib/agentConfig.js`** — the CA persona/system prompt and the three tool schemas.
- **`public/`** — chat UI with file attachments and markdown/table rendering.

## Setup

```sh
npm install
copy .env.example .env    # then paste your Bedrock API key into .env (AWS_BEARER_TOKEN_BEDROCK)
npm run dev               # http://localhost:3000 — auto-restarts on code changes (development)
# npm start               # production: runs once, no auto-restart
```

**Development vs production run:**
- `npm run dev` uses Node's built-in `--watch` — the server **restarts automatically** whenever you save a `.js` file (`server.js`, `lib/*.js`). Use this while developing.
- `npm start` runs the server once (no watching) — use this in production.
- Changes to files in `public/` (HTML/CSS/JS) need **no restart at all** — they're served fresh; just refresh the browser (Ctrl+Shift+R).
- Changes to `.env` are the exception — restart manually to pick those up.

Generate a Bedrock API key in the AWS console (Bedrock → API keys). Long-term keys are recommended; short-term keys expire after up to 12 hours. Set `AWS_REGION` to a region where DeepSeek V3.2 is available (e.g. `us-east-1` or `ap-south-1` Mumbai) and make sure model access for **DeepSeek V3.2** is enabled in that region.

Sanity-check the tax math and PDF text-extraction ordering without an API key:

```sh
npm test               # both of the below
npm run test:engine    # tax engine math
npm run test:pdf       # PDF row-ordering (see lib/pdfText.js's header comment for why this matters)
```

## Hosting

The app is hosting-ready in prototype form:

- **Accounts** — email + password (bcrypt-hashed), signed HTTP-only cookies (30-day expiry). Each user sees only their own returns. Includes email verification and password reset (via SMTP; links print to the console when SMTP isn't configured).
- **Storage** — SQLite (`data/itr.db`, Node's built-in `node:sqlite` — no native deps). Session payloads are AES-256-GCM encrypted with a key derived from `SESSION_SECRET`. Legacy JSON-file data is migrated automatically on first start.
- **DPDP compliance basics** — consent checkbox at signup (timestamp recorded), privacy policy page (`/privacy.html`), one-click data export (`/api/export`), and password-confirmed account deletion that erases all stored data.
- **Hardening** — `helmet` security headers, rate limits on auth and chat, PDF-only upload filter, 15 MB file cap.

Deployment checklist:

1. Set env vars on the host: `AWS_BEARER_TOKEN_BEDROCK` (**long-term** key), `AWS_REGION`, `SESSION_SECRET` (long random string — keep it stable or stored data becomes unreadable), `NODE_ENV=production`, `APP_URL` (public URL, used in email links), and the `SMTP_*` vars for real reset/verification emails.
2. Run behind HTTPS (reverse proxy such as nginx/Caddy, or a PaaS like Render/Railway). `trust proxy` is already enabled; cookies are `Secure` in production.
3. Persist the `data/` directory (volume/disk) — it holds the SQLite database. Back up `data/itr.db` (plus `-wal`/`-shm` files) regularly.
4. Pin the Node version (24.x) — `node:sqlite` is marked experimental, so test before Node major upgrades.
5. Consider `ap-south-1` (Mumbai) as `AWS_REGION` to keep inference in India.
6. If `rules/AY<year>.json`'s `verified_on` date is more than 90 days old, re-verify every rate against official sources before relying on computations — the engine logs a warning when this happens.

## Limitations (prototype)

- Does **not** e-file — it produces a final summary/ITR-form recommendation you can carry to incometax.gov.in. (True e-filing needs an ERI-registered integration with the Income Tax Department.)
- 80D is one combined field (not separate self/family vs. parents buckets), house property has no vacant-property rent-floor modeling, DTAA relief is limited to the standard foreign-tax-credit formula (no treaty-specific positions), and loss carry-forward vintages aren't persisted across tax years (the caller supplies them fresh each call) — see `CLAUDE.md`'s "known simplifications" note for the full list.
- No document ingestion yet for broker P&L / Excel statements — only PDF.
- Always verify against Form 26AS / AIS; consult a practising CA for complex cases (audits, deceased/HUF/representative filings, disputed notices).

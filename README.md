# ITR AI Agent — prototype

A web-based AI Chartered Accountant that prepares your Indian Income Tax Return (AY 2026-27 / FY 2025-26). Chat with "CA Verma", upload your Form 16 (PDF or photo), answer its questions about other income and deductions, and it computes your tax under **both old and new regimes** and recommends the better one.

## How it works

- **`server.js`** — Express server. Keeps per-session conversation history in memory and runs an agentic loop against **Amazon Bedrock** (DeepSeek V3.2 via the Converse API): the model asks questions, reads text extracted from uploaded Form 16 PDFs (`pdf-parse` — the model is text-only, so scanned/photo PDFs are not supported), and calls the `compute_tax` tool when it has enough data.
- **`lib/taxEngine.js`** — deterministic tax calculator (slabs, standard deduction, Chapter VI-A caps, 80TTA/80TTB, STCG 111A / LTCG 112A, 87A rebate with marginal relief, surcharge, cess). The model never does tax math itself.
- **`lib/agentConfig.js`** — the CA persona/system prompt and the tool schema.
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

Sanity-check the tax math without an API key:

```sh
npm run test:engine
```

## Hosting

The app is hosting-ready in prototype form:

- **Accounts** — email + password (bcrypt-hashed), signed HTTP-only cookies (30-day expiry). Each user sees only their own returns. Includes email verification and password reset (via SMTP; links print to the console when SMTP isn't configured).
- **Storage** — SQLite (`data/itr.db`, Node's built-in `node:sqlite` — no native deps). Session payloads are AES-256-GCM encrypted with a key derived from `SESSION_SECRET`. Legacy JSON-file data is migrated automatically on first start.
- **DPDP compliance basics** — consent checkbox at signup (timestamp recorded), privacy policy page (`/privacy.html`), one-click data export (`/api/export`), and password-confirmed account deletion that erases all stored data.
- **Hardening** — `helmet` security headers, rate limits on auth (20/15min) and chat (60/15min), PDF-only upload filter, 15 MB file cap.

Deployment checklist:

1. Set env vars on the host: `AWS_BEARER_TOKEN_BEDROCK` (**long-term** key), `AWS_REGION`, `SESSION_SECRET` (long random string — keep it stable or stored data becomes unreadable), `NODE_ENV=production`, `APP_URL` (public URL, used in email links), and the `SMTP_*` vars for real reset/verification emails.
2. Run behind HTTPS (reverse proxy such as nginx/Caddy, or a PaaS like Render/Railway). `trust proxy` is already enabled; cookies are `Secure` in production.
3. Persist the `data/` directory (volume/disk) — it holds the SQLite database. Back up `data/itr.db` (plus `-wal`/`-shm` files) regularly.
4. Pin the Node version (24.x) — `node:sqlite` is marked experimental, so test before Node major upgrades.
5. Consider `ap-south-1` (Mumbai) as `AWS_REGION` to keep inference in India.

## Limitations (prototype)

- Does **not** e-file — it produces a final summary you can carry to incometax.gov.in. (True e-filing needs an ERI-registered integration with the Income Tax Department.)
- Conversation history is in server memory only (lost on restart).
- Surcharge marginal relief not computed; house property and capital gains handled in simplified form.
- Always verify against Form 26AS / AIS; consult a practising CA for complex cases.

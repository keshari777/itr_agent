require("dotenv").config();
const express = require("express");
const multer = require("multer");
const path = require("path");
const helmet = require("helmet");
const cookieParser = require("cookie-parser");
const rateLimit = require("express-rate-limit");
const { BedrockRuntimeClient, ConverseCommand } = require("@aws-sdk/client-bedrock-runtime");
const { extractPdfText } = require("./lib/pdfText");
const { classifyDocument, upsertDocument, pinnedDocsText } = require("./lib/documents");
const { computeTax, recommendItrForm, computeAdvanceTaxInterest } = require("./lib/taxEngine");
const { SYSTEM_PROMPT, TOOLS } = require("./lib/agentConfig");
const store = require("./lib/store");
const auth = require("./lib/auth");
const { createToken, consumeToken, deleteTokensFor } = require("./lib/db");
const mailer = require("./lib/mailer");

const PORT = process.env.PORT || 3000;
const MODEL_ID = process.env.BEDROCK_MODEL_ID || "deepseek.v3.2";
const REGION = process.env.AWS_REGION || "us-east-1";
const IS_PROD = process.env.NODE_ENV === "production";

// A document up to this many characters is sent to the model in full (Form 16,
// short statements). Anything larger is condensed to its interest scan instead
// of being dumped in full — a long bank statement must never enter the
// conversation verbatim or it blows the context window. Digit-heavy statement
// text costs ~2 chars/token, so keep this modest.
const FULL_TEXT_LIMIT = Number(process.env.FULL_TEXT_LIMIT) || 40000;

// Safety net for long conversations: if the running message history (which the
// stateless API resends every turn) exceeds this many characters, trim the
// oldest turns before calling the model. DeepSeek V3.2 caps at 163,840 tokens;
// at ~2 chars/token for our content this budget leaves ample room for the
// system prompt, tools, and the reply.
const HISTORY_CHAR_BUDGET = Number(process.env.HISTORY_CHAR_BUDGET) || 240000;

// Auth: the AWS SDK picks up AWS_BEARER_TOKEN_BEDROCK (Bedrock API key) from the
// environment automatically; falls back to standard AWS credentials if present.
const bedrock = new BedrockRuntimeClient({ region: REGION });

// Convert our tool definitions to Bedrock Converse toolConfig format
const toolConfig = {
  tools: TOOLS.map((t) => ({
    toolSpec: { name: t.name, description: t.description, inputSchema: { json: t.input_schema } },
  })),
};

const app = express();
app.set("trust proxy", 1); // behind a reverse proxy / load balancer in production
app.use(helmet());
app.use(cookieParser());
app.use(express.json({ limit: "1mb" }));
app.use(express.static(path.join(__dirname, "public")));

// Request log for API calls (path only — never query strings, bodies, or passwords)
app.use("/api", (req, res, next) => {
  res.on("finish", () => console.log(`${req.method} ${req.path} -> ${res.statusCode}`));
  next();
});

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024, files: 5 },
  fileFilter: (req, file, cb) => cb(null, file.mimetype === "application/pdf"),
});

// Rate limits: keep auth brute-force and LLM cost abuse in check.
// JSON error bodies so the frontend can show a real message.
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  skipSuccessfulRequests: true, // only failed attempts count against the limit
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many attempts. Please wait a few minutes and try again." },
});
const chatLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "You're sending messages too quickly. Please wait a few minutes and try again." },
});

// ---------- auth ----------
const AUTH_COOKIE = "itr_auth";

function setAuthCookie(res, userId) {
  res.cookie(AUTH_COOKIE, auth.signToken(userId), {
    httpOnly: true,
    sameSite: "lax",
    secure: IS_PROD,
    maxAge: 30 * 24 * 3600 * 1000,
  });
}

function requireAuth(req, res, next) {
  const userId = auth.verifyToken(req.cookies[AUTH_COOKIE]);
  if (!userId) return res.status(401).json({ error: "Please sign in." });
  req.userId = userId;
  next();
}

app.post("/api/register", authLimiter, async (req, res) => {
  try {
    const { email, password, consent } = req.body || {};
    const user = auth.registerUser(email, password, consent);
    setAuthCookie(res, user.id);
    const token = createToken(user.id, "verify", 24 * 3600 * 1000);
    mailer.sendVerification(user.email, token).catch((e) => console.error("verify mail failed:", e.message));
    res.json({ email: user.email, emailVerified: false });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post("/api/login", authLimiter, (req, res) => {
  const email = ((req.body || {}).email || "").trim().toLowerCase();
  const user = auth.verifyUser(email, (req.body || {}).password);
  if (!user) {
    // Operator-side visibility only — never logged to the client, never logs passwords
    const exists = !!auth.getUserByEmail(email);
    console.warn(`Login failed for "${email}" (${exists ? "wrong password" : "no account with this email"})`);
    return res.status(401).json({ error: "Incorrect email or password." });
  }
  setAuthCookie(res, user.id);
  res.json({ email: user.email, emailVerified: !!user.email_verified });
});

app.post("/api/logout", (req, res) => {
  res.clearCookie(AUTH_COOKIE);
  res.json({ ok: true });
});

app.get("/api/me", requireAuth, (req, res) => {
  const user = auth.getUserById(req.userId);
  if (!user) return res.status(401).json({ error: "Please sign in." });
  res.json({ email: user.email, emailVerified: !!user.email_verified });
});

// ---------- password reset & email verification ----------
app.post("/api/forgot-password", authLimiter, async (req, res) => {
  const user = auth.getUserByEmail((req.body || {}).email);
  if (user) {
    deleteTokensFor(user.id, "reset");
    const token = createToken(user.id, "reset", 3600 * 1000);
    mailer.sendPasswordReset(user.email, token).catch((e) => console.error("reset mail failed:", e.message));
  }
  // Same response whether or not the account exists (no account enumeration)
  res.json({ ok: true, message: "If an account exists for that email, a reset link has been sent." });
});

app.post("/api/reset-password", authLimiter, (req, res) => {
  const { token, password } = req.body || {};
  // Validate BEFORE consuming the one-time token, so a too-short password doesn't burn the link
  if (!password || String(password).length < 8) {
    return res.status(400).json({ error: "Password must be at least 8 characters." });
  }
  const userId = consumeToken(token, "reset");
  if (!userId) return res.status(400).json({ error: "This reset link is invalid or has expired. Request a new one." });
  try {
    auth.setPassword(userId, password);
    deleteTokensFor(userId, "reset");
    const user = auth.getUserById(userId);
    res.json({
      ok: true,
      email: user ? user.email : undefined,
      message: `Password updated${user ? ` for ${user.email}` : ""}. You can sign in now.`,
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get("/api/verify-email", (req, res) => {
  const userId = consumeToken(req.query.token, "verify");
  if (!userId) return res.status(400).json({ error: "This verification link is invalid or has expired." });
  auth.markEmailVerified(userId);
  res.json({ ok: true, message: "Email verified — thank you!" });
});

app.post("/api/resend-verification", authLimiter, requireAuth, async (req, res) => {
  const user = auth.getUserById(req.userId);
  if (!user) return res.status(401).json({ error: "Please sign in." });
  if (user.email_verified) return res.json({ ok: true, message: "Your email is already verified." });
  deleteTokensFor(user.id, "verify");
  const token = createToken(user.id, "verify", 24 * 3600 * 1000);
  mailer.sendVerification(user.email, token).catch((e) => console.error("verify mail failed:", e.message));
  res.json({ ok: true, message: "Verification email sent." });
});

// ---------- data rights (DPDP): export & account deletion ----------
app.get("/api/export", requireAuth, (req, res) => {
  const user = auth.getUserById(req.userId);
  if (!user) return res.status(401).json({ error: "Please sign in." });
  const sessions = store.allSessions(req.userId).map((s) => ({
    id: s.id,
    title: s.title,
    createdAt: s.createdAt,
    updatedAt: s.updatedAt,
    transcript: s.transcript,
  }));
  res.setHeader("Content-Disposition", 'attachment; filename="itr-agent-export.json"');
  res.json({
    exportedAt: new Date().toISOString(),
    account: { email: user.email, createdAt: user.created_at, consentAt: user.consent_at },
    sessions,
  });
});

app.post("/api/delete-account", authLimiter, requireAuth, (req, res) => {
  const user = auth.getUserById(req.userId);
  if (!user) return res.status(401).json({ error: "Please sign in." });
  if (!auth.verifyUser(user.email, (req.body || {}).password)) {
    return res.status(400).json({ error: "Incorrect password." });
  }
  for (const key of [...cache.keys()]) if (key.startsWith(`${req.userId}:`)) cache.delete(key);
  auth.deleteUser(req.userId);
  res.clearCookie(AUTH_COOKIE);
  res.json({ ok: true, message: "Your account and all stored data have been permanently deleted." });
});

// ---------- session cache (per user+session, backed by encrypted files) ----------
const cache = new Map();

function getSession(userId, sessionId) {
  const key = `${userId}:${sessionId}`;
  if (cache.has(key)) return cache.get(key);
  const session =
    store.loadSession(userId, sessionId) || {
      id: store.safeId(sessionId),
      ownerId: store.safeId(userId),
      title: "",
      createdAt: Date.now(),
      updatedAt: Date.now(),
      documents: [], // pinned uploaded documents (Form 16 / AIS / 26AS / statement scans)
      messages: [], // Converse-format conversation history for the model
      transcript: [], // display-friendly log for the UI
    };
  if (cache.size > 300) cache.delete(cache.keys().next().value); // basic eviction
  cache.set(key, session);
  return session;
}

// Approx size of a Converse message's content (JSON is close enough for budgeting).
function messageChars(m) {
  try {
    return JSON.stringify(m.content).length;
  } catch {
    return 0;
  }
}

// Build the messages actually sent to the model: the pinned documents as a
// leading, never-trimmed user turn, followed by the (trimmable) conversation.
function buildRequestMessages(session) {
  const docs = session.documents || [];
  if (docs.length === 0) return session.messages;
  return [
    { role: "user", content: [{ text: pinnedDocsText(docs) }] },
    { role: "assistant", content: [{ text: "Understood — I have those documents on hand and will use them throughout our conversation." }] },
    ...session.messages,
  ];
}

// Safety net: if the running history exceeds the budget, drop the oldest turns.
// Keeps the array starting at a clean `user` message that is NOT a tool_result
// (Bedrock rejects a leading tool_result or a tool_use with no matching result).
function trimHistory(messages, maxChars) {
  const total = () => messages.reduce((n, m) => n + messageChars(m), 0);
  const isToolResultTurn = (m) =>
    Array.isArray(m.content) && m.content.some((b) => b && b.toolResult);
  while (messages.length > 2 && total() > maxChars) {
    messages.shift();
    while (messages.length && (messages[0].role !== "user" || isToolResultTurn(messages[0]))) {
      messages.shift();
    }
  }
}

// ---------- chat ----------
app.post("/api/chat", chatLimiter, requireAuth, upload.array("files", 5), async (req, res) => {
  const { sessionId, message } = req.body;
  if (!store.safeId(sessionId)) return res.status(400).json({ error: "invalid sessionId" });
  if (!process.env.AWS_BEARER_TOKEN_BEDROCK && !process.env.AWS_ACCESS_KEY_ID && !process.env.AWS_PROFILE) {
    return res.status(500).json({
      error: "No Bedrock credentials found. Put your Bedrock API key in .env as AWS_BEARER_TOKEN_BEDROCK and restart the server.",
    });
  }

  const session = getSession(req.userId, sessionId);
  const messages = session.messages;
  const historyLengthBefore = messages.length;

  try {
    // Build the user turn. DeepSeek is text-only, so PDFs are converted to text here.
    // Password-protected PDFs (typical for TRACES Form 16) are handled by asking the
    // browser for the password BEFORE anything is added to the conversation history.
    const pdfPassword = (req.body.pdfPassword || "").trim();
    if (!Array.isArray(session.documents)) session.documents = []; // old sessions
    const uploadNotes = []; // short per-file notes for the user turn
    for (const f of req.files || []) {
      if (f.mimetype !== "application/pdf") {
        uploadNotes.push(`[Ignored "${f.originalname}" — only PDF files are supported.]`);
        continue;
      }
      let extracted = "";
      try {
        extracted = await extractPdfText(f.buffer, pdfPassword);
      } catch (err) {
        if (err.reason === "password_required" || err.reason === "password_incorrect") {
          // History untouched — the frontend will prompt for the password and resend.
          return res.json({
            passwordRequired: true,
            incorrect: err.reason === "password_incorrect",
            file: f.originalname,
          });
        }
        /* unreadable — handled below */
      }
      if (extracted) {
        const kind = classifyDocument(extracted);
        // Pin the document (Form 16 / AIS / 26AS keep their figures; statements
        // condense to interest lines). Pinned docs persist for the whole session.
        session.documents = upsertDocument(session.documents, { name: f.originalname, kind, extracted });
        const label = kind === "bank_statement" ? "bank statement" : kind === "form16" ? "Form 16" : kind === "ais" ? "AIS" : kind === "form26as" ? "Form 26AS" : "document";
        uploadNotes.push(`[Uploaded "${f.originalname}" (${label}) — added to PROVIDED DOCUMENTS.]`);
      } else {
        uploadNotes.push(
          `[The PDF "${f.originalname}" appears to be scanned/image-based — no text could be extracted. Ask the user to type the key figures.]`
        );
      }
    }

    // The user's turn carries only their typed text + short upload notes.
    // The document contents live in the pinned set, not here.
    const text = (message || "").trim();
    const userText = [text || (uploadNotes.length ? "(document uploaded — please review)" : ""), ...uploadNotes]
      .filter(Boolean)
      .join("\n");
    messages.push({ role: "user", content: [{ text: userText || "(no message)" }] });

    // Safety net against context-window overflow in long conversations.
    trimHistory(messages, HISTORY_CHAR_BUDGET);

    // Agentic loop: keep going until the model stops calling tools
    let assistantMsg;
    for (let iteration = 0; iteration < 10; iteration++) {
      const resp = await bedrock.send(
        new ConverseCommand({
          modelId: MODEL_ID,
          system: [{ text: SYSTEM_PROMPT }],
          messages: buildRequestMessages(session),
          toolConfig,
          inferenceConfig: { maxTokens: 8000 },
        })
      );

      assistantMsg = resp.output.message;
      // Strip reasoning blocks — Bedrock rejects them when replayed as input
      assistantMsg.content = (assistantMsg.content || []).filter((b) => !b.reasoningContent);
      messages.push(assistantMsg);

      if (resp.stopReason === "tool_use") {
        const toolResults = [];
        for (const block of assistantMsg.content) {
          if (!block.toolUse) continue;
          const { toolUseId, name, input } = block.toolUse;
          try {
            let result;
            if (name === "compute_tax") result = computeTax(input);
            else if (name === "recommend_itr_form") result = recommendItrForm(input);
            else if (name === "compute_advance_tax_interest") result = computeAdvanceTaxInterest(input);
            else throw new Error(`Unknown tool: ${name}`);
            toolResults.push({
              toolResult: { toolUseId, content: [{ json: result }], status: "success" },
            });
          } catch (err) {
            toolResults.push({
              toolResult: { toolUseId, content: [{ text: `Error: ${err.message}` }], status: "error" },
            });
          }
        }
        messages.push({ role: "user", content: toolResults });
        continue;
      }
      break;
    }

    const reply = (assistantMsg.content || [])
      .filter((b) => b.text)
      .map((b) => b.text)
      .join("\n\n");

    // Persist the turn: display transcript + model history
    const attachmentNames = (req.files || []).map((f) => f.originalname);
    session.transcript.push({ role: "user", text, attachments: attachmentNames });
    session.transcript.push({ role: "assistant", text: reply || "(empty response)" });
    if (!session.title) {
      session.title = (text || attachmentNames[0] || "New return").slice(0, 60);
    }
    session.updatedAt = Date.now();
    store.saveSession(req.userId, session);

    res.json({ reply: reply || "(empty response)" });
  } catch (err) {
    // Roll back this turn so a transient failure doesn't corrupt the history
    messages.length = historyLengthBefore;
    console.error("Chat error:", err.name || "", err.message || err);
    const name = err.name || "";
    const msg = (err.message || "").toLowerCase();
    const isContextOverflow =
      name === "ValidationException" && (msg.includes("context length") || msg.includes("input_tokens"));
    const friendly = isContextOverflow
      ? "This conversation has grown too large for the model's memory (usually from several big documents). Please click \"New return\" to start fresh — your earlier returns stay saved in History. Upload documents one at a time; each statement is condensed to just its interest lines, so this shouldn't recur."
      : name === "ExpiredTokenException" || name === "UnrecognizedClientException" || name === "InvalidSignatureException"
        ? "The Bedrock API key is invalid or has expired. The site operator needs to update AWS_BEARER_TOKEN_BEDROCK."
        : name === "AccessDeniedException"
          ? "Access denied by Bedrock. Model access for DeepSeek V3.2 may not be enabled in this region."
          : name === "ThrottlingException"
            ? "Rate limited by Bedrock. Please wait a moment and try again."
            : "Something went wrong while talking to the model. Please try again.";
    res.status(500).json({ error: friendly });
  }
});

// ---------- session management ----------
app.get("/api/sessions", requireAuth, (req, res) => {
  res.json({ sessions: store.listSessions(req.userId) });
});

app.get("/api/session/:id", requireAuth, (req, res) => {
  const key = `${req.userId}:${req.params.id}`;
  const session = cache.get(key) || store.loadSession(req.userId, req.params.id);
  if (!session || !session.transcript || session.transcript.length === 0) {
    // Not an error — a brand-new chat simply has no saved history yet.
    return res.json({ found: false, transcript: [] });
  }
  res.json({ found: true, id: session.id, title: session.title, transcript: session.transcript });
});

app.delete("/api/session/:id", requireAuth, (req, res) => {
  cache.delete(`${req.userId}:${req.params.id}`);
  store.deleteSession(req.userId, req.params.id);
  res.json({ ok: true });
});

app.post("/api/reset", requireAuth, (req, res) => {
  // "New return" — drop from cache only; the saved file stays in history
  cache.delete(`${req.userId}:${(req.body || {}).sessionId}`);
  res.json({ ok: true });
});

app.listen(PORT, () => {
  console.log(`ITR AI Agent running at http://localhost:${PORT}`);
  console.log(`Provider: Amazon Bedrock (${REGION}) | Model: ${MODEL_ID} | env: ${IS_PROD ? "production" : "development"}`);
  if (!process.env.AWS_BEARER_TOKEN_BEDROCK && !process.env.AWS_ACCESS_KEY_ID && !process.env.AWS_PROFILE) {
    console.warn("WARNING: no Bedrock credentials — set AWS_BEARER_TOKEN_BEDROCK in .env");
  }
  if (IS_PROD && !process.env.SESSION_SECRET) {
    console.warn("WARNING: SESSION_SECRET is not set — set a long random value in the environment for production.");
  }
});

/**
 * Authentication + encryption-at-rest helpers (SQLite-backed).
 *
 * - Users in SQLite with bcrypt password hashes.
 * - Login state carried by a signed, HTTP-only cookie token (HMAC-SHA256, 30-day expiry).
 * - Session payloads encrypted with AES-256-GCM; key derived from SESSION_SECRET.
 *
 * SESSION_SECRET must be set in the environment for production. For local dev,
 * a secret is generated once and persisted to data/.secret so restarts keep
 * cookies and encrypted data valid.
 */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const { db, migrateLegacyJson } = require("./db");

const DATA_DIR = path.join(__dirname, "..", "data");
const SECRET_FILE = path.join(DATA_DIR, ".secret");

function getSecret() {
  if (process.env.SESSION_SECRET) return process.env.SESSION_SECRET;
  try {
    return fs.readFileSync(SECRET_FILE, "utf8").trim();
  } catch {
    /* not created yet */
  }
  const s = crypto.randomBytes(32).toString("hex");
  fs.writeFileSync(SECRET_FILE, s);
  console.warn(
    "Generated a local secret in data/.secret — set SESSION_SECRET in the environment when hosting (and keep it stable, or encrypted data becomes unreadable)."
  );
  return s;
}
const SECRET = getSecret();
const ENC_KEY = crypto.scryptSync(SECRET, "itr-agent-data-v1", 32);

// ---------- encryption at rest (AES-256-GCM) ----------
function encryptJSON(obj) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", ENC_KEY, iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(obj), "utf8"), cipher.final()]);
  return JSON.stringify({
    v: 1,
    iv: iv.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
    data: data.toString("base64"),
  });
}

function decryptJSON(raw) {
  const wrapper = JSON.parse(raw);
  if (!wrapper || wrapper.v !== 1) return wrapper; // legacy plaintext
  const decipher = crypto.createDecipheriv("aes-256-gcm", ENC_KEY, Buffer.from(wrapper.iv, "base64"));
  decipher.setAuthTag(Buffer.from(wrapper.tag, "base64"));
  const out = Buffer.concat([decipher.update(Buffer.from(wrapper.data, "base64")), decipher.final()]);
  return JSON.parse(out.toString("utf8"));
}

// One-time import of the old JSON file store into SQLite
migrateLegacyJson(encryptJSON, decryptJSON);

// ---------- users ----------
function registerUser(email, password, consent) {
  email = String(email || "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error("Please enter a valid email address.");
  if (!password || String(password).length < 8) throw new Error("Password must be at least 8 characters.");
  if (!consent) throw new Error("Please accept the privacy policy to create an account.");
  if (db.prepare("SELECT id FROM users WHERE email = ?").get(email)) {
    throw new Error("An account with this email already exists. Try signing in.");
  }
  const id = crypto.randomUUID();
  db.prepare(
    "INSERT INTO users (id, email, hash, created_at, email_verified, consent_at) VALUES (?, ?, ?, ?, 0, ?)"
  ).run(id, email, bcrypt.hashSync(String(password), 10), Date.now(), Date.now());
  return getUserById(id);
}

function verifyUser(email, password) {
  email = String(email || "").trim().toLowerCase();
  const user = db.prepare("SELECT * FROM users WHERE email = ?").get(email);
  if (!user) {
    bcrypt.compareSync("timing-equalizer", "$2b$10$C6UzMDM.H6dfI/f/IKcEeO7ZK1Cx0mL5oT3q1WZ4bK1a2c3d4e5f6");
    return null;
  }
  return bcrypt.compareSync(String(password || ""), user.hash) ? user : null;
}

function getUserById(id) {
  return db.prepare("SELECT * FROM users WHERE id = ?").get(String(id || "")) || null;
}

function getUserByEmail(email) {
  return db.prepare("SELECT * FROM users WHERE email = ?").get(String(email || "").trim().toLowerCase()) || null;
}

function setPassword(userId, password) {
  if (!password || String(password).length < 8) throw new Error("Password must be at least 8 characters.");
  db.prepare("UPDATE users SET hash = ? WHERE id = ?").run(bcrypt.hashSync(String(password), 10), userId);
}

function markEmailVerified(userId) {
  db.prepare("UPDATE users SET email_verified = 1 WHERE id = ?").run(userId);
}

function deleteUser(userId) {
  db.prepare("DELETE FROM sessions WHERE owner_id = ?").run(userId);
  db.prepare("DELETE FROM tokens WHERE user_id = ?").run(userId);
  db.prepare("DELETE FROM users WHERE id = ?").run(userId);
}

// ---------- signed auth tokens (cookie value) ----------
const TOKEN_TTL_MS = 30 * 24 * 3600 * 1000;

function signToken(userId) {
  const exp = Date.now() + TOKEN_TTL_MS;
  const payload = `${userId}.${exp}`;
  const sig = crypto.createHmac("sha256", SECRET).update(payload).digest("hex");
  return `${payload}.${sig}`;
}

function verifyToken(token) {
  const parts = String(token || "").split(".");
  if (parts.length !== 3) return null;
  const [userId, expStr, sig] = parts;
  const expected = crypto.createHmac("sha256", SECRET).update(`${userId}.${expStr}`).digest("hex");
  try {
    if (!crypto.timingSafeEqual(Buffer.from(sig, "hex"), Buffer.from(expected, "hex"))) return null;
  } catch {
    return null;
  }
  if (!Number(expStr) || Number(expStr) < Date.now()) return null;
  return userId;
}

module.exports = {
  registerUser,
  verifyUser,
  getUserById,
  getUserByEmail,
  setPassword,
  markEmailVerified,
  deleteUser,
  signToken,
  verifyToken,
  encryptJSON,
  decryptJSON,
};

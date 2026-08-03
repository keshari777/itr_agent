/**
 * SQLite database (Node built-in node:sqlite) — users, sessions, one-time tokens.
 * Session payloads remain AES-256-GCM encrypted (see lib/auth.js); the DB stores
 * the encrypted blob plus timestamps only.
 *
 * On first run, migrates any legacy JSON-file data (data/users.json,
 * data/sessions/<userId>/*.json) into the DB, then renames the originals.
 */
const fs = require("fs");
const path = require("path");
const { DatabaseSync } = require("node:sqlite");

const DATA_DIR = path.join(__dirname, "..", "data");
fs.mkdirSync(DATA_DIR, { recursive: true });

const db = new DatabaseSync(path.join(DATA_DIR, "itr.db"));
db.exec("PRAGMA journal_mode = WAL");
db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    email TEXT UNIQUE NOT NULL,
    hash TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    email_verified INTEGER NOT NULL DEFAULT 0,
    consent_at INTEGER
  );
  CREATE TABLE IF NOT EXISTS sessions (
    id TEXT NOT NULL,
    owner_id TEXT NOT NULL,
    created_at INTEGER,
    updated_at INTEGER,
    payload TEXT NOT NULL,
    PRIMARY KEY (owner_id, id)
  );
  CREATE INDEX IF NOT EXISTS idx_sessions_owner ON sessions (owner_id, updated_at DESC);
  CREATE TABLE IF NOT EXISTS tokens (
    token TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    purpose TEXT NOT NULL,
    expires_at INTEGER NOT NULL
  );
`);

// ---------- one-time migration from the JSON file store ----------
function migrateLegacyJson(encryptJSON, decryptJSON) {
  const usersFile = path.join(DATA_DIR, "users.json");
  if (fs.existsSync(usersFile)) {
    try {
      const users = JSON.parse(fs.readFileSync(usersFile, "utf8"));
      const ins = db.prepare(
        "INSERT OR IGNORE INTO users (id, email, hash, created_at) VALUES (?, ?, ?, ?)"
      );
      for (const u of Object.values(users)) ins.run(u.id, u.email, u.hash, u.createdAt || Date.now());
      fs.renameSync(usersFile, usersFile + ".migrated");
      console.log("Migrated users.json into SQLite.");
    } catch (err) {
      console.error("users.json migration failed:", err.message);
    }
  }

  const sessionsDir = path.join(DATA_DIR, "sessions");
  if (fs.existsSync(sessionsDir)) {
    try {
      const ins = db.prepare(
        "INSERT OR IGNORE INTO sessions (id, owner_id, created_at, updated_at, payload) VALUES (?, ?, ?, ?, ?)"
      );
      let count = 0;
      for (const userDir of fs.readdirSync(sessionsDir, { withFileTypes: true })) {
        if (!userDir.isDirectory()) continue;
        const dirPath = path.join(sessionsDir, userDir.name);
        for (const f of fs.readdirSync(dirPath)) {
          if (!f.endsWith(".json")) continue;
          try {
            const raw = fs.readFileSync(path.join(dirPath, f), "utf8");
            const session = decryptJSON(raw); // handles both encrypted and legacy plaintext
            ins.run(session.id, userDir.name, session.createdAt || 0, session.updatedAt || 0, encryptJSON(session));
            count++;
          } catch {
            /* skip unreadable file */
          }
        }
      }
      fs.renameSync(sessionsDir, sessionsDir + ".migrated");
      if (count) console.log(`Migrated ${count} session file(s) into SQLite.`);
    } catch (err) {
      console.error("session migration failed:", err.message);
    }
  }
}

// ---------- token helpers (password reset / email verification) ----------
function createToken(userId, purpose, ttlMs) {
  const token = require("crypto").randomBytes(32).toString("hex");
  db.prepare("INSERT INTO tokens (token, user_id, purpose, expires_at) VALUES (?, ?, ?, ?)").run(
    token, userId, purpose, Date.now() + ttlMs
  );
  return token;
}

function consumeToken(token, purpose) {
  const row = db.prepare("SELECT * FROM tokens WHERE token = ? AND purpose = ?").get(String(token || ""), purpose);
  if (!row) return null;
  db.prepare("DELETE FROM tokens WHERE token = ?").run(row.token);
  if (row.expires_at < Date.now()) return null;
  return row.user_id;
}

function deleteTokensFor(userId, purpose) {
  if (purpose) db.prepare("DELETE FROM tokens WHERE user_id = ? AND purpose = ?").run(userId, purpose);
  else db.prepare("DELETE FROM tokens WHERE user_id = ?").run(userId);
}

module.exports = { db, migrateLegacyJson, createToken, consumeToken, deleteTokensFor };

/**
 * SQLite-backed session store, scoped per user and encrypted at rest.
 * Each session: { id, ownerId, title, createdAt, updatedAt, messages (Converse
 * history for the model), transcript (display-friendly chat log for the UI) }.
 * The whole session object is stored as one AES-256-GCM blob per row.
 */
const { db } = require("./db");
const { encryptJSON, decryptJSON } = require("./auth");

function safeId(id) {
  const cleaned = String(id || "").replace(/[^a-zA-Z0-9_-]/g, "");
  if (!cleaned || cleaned.length > 64) return null;
  return cleaned;
}

function loadSession(userId, sessionId) {
  const uid = safeId(userId);
  const sid = safeId(sessionId);
  if (!uid || !sid) return null;
  const row = db.prepare("SELECT payload FROM sessions WHERE owner_id = ? AND id = ?").get(uid, sid);
  if (!row) return null;
  try {
    const session = decryptJSON(row.payload);
    return session && session.ownerId === uid ? session : null;
  } catch {
    return null;
  }
}

function saveSession(userId, session) {
  const uid = safeId(userId);
  const sid = safeId(session.id);
  if (!uid || !sid) return;
  session.ownerId = uid;
  db.prepare(
    `INSERT INTO sessions (id, owner_id, created_at, updated_at, payload) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (owner_id, id) DO UPDATE SET updated_at = excluded.updated_at, payload = excluded.payload`
  ).run(sid, uid, session.createdAt || Date.now(), session.updatedAt || Date.now(), encryptJSON(session));
}

function deleteSession(userId, sessionId) {
  const uid = safeId(userId);
  const sid = safeId(sessionId);
  if (!uid || !sid) return false;
  db.prepare("DELETE FROM sessions WHERE owner_id = ? AND id = ?").run(uid, sid);
  return true;
}

function listSessions(userId) {
  const uid = safeId(userId);
  if (!uid) return [];
  const rows = db.prepare("SELECT payload FROM sessions WHERE owner_id = ? ORDER BY updated_at DESC").all(uid);
  const out = [];
  for (const row of rows) {
    try {
      const s = decryptJSON(row.payload);
      out.push({
        id: s.id,
        title: s.title || "Untitled return",
        createdAt: s.createdAt,
        updatedAt: s.updatedAt,
        turns: (s.transcript || []).length,
      });
    } catch {
      /* skip unreadable row */
    }
  }
  return out;
}

function allSessions(userId) {
  const uid = safeId(userId);
  if (!uid) return [];
  const rows = db.prepare("SELECT payload FROM sessions WHERE owner_id = ?").all(uid);
  const out = [];
  for (const row of rows) {
    try {
      out.push(decryptJSON(row.payload));
    } catch {
      /* skip */
    }
  }
  return out;
}

module.exports = { loadSession, saveSession, deleteSession, listSessions, allSessions, safeId };

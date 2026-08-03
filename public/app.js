const chatEl = document.getElementById("chat");
const composer = document.getElementById("composer");
const messageInput = document.getElementById("messageInput");
const fileInput = document.getElementById("fileInput");
const fileChips = document.getElementById("fileChips");
const sendBtn = document.getElementById("sendBtn");
const resetBtn = document.getElementById("resetBtn");

const historyBtn = document.getElementById("historyBtn");
const historyPanel = document.getElementById("historyPanel");
const historyList = document.getElementById("historyList");
const historyClose = document.getElementById("historyClose");
const authView = document.getElementById("authView");
const authForm = document.getElementById("authForm");
const authEmail = document.getElementById("authEmail");
const authPassword = document.getElementById("authPassword");
const authError = document.getElementById("authError");
const authTitle = document.getElementById("authTitle");
const authSubmit = document.getElementById("authSubmit");
const authToggle = document.getElementById("authToggle");
const logoutBtn = document.getElementById("logoutBtn");

const consentRow = document.getElementById("consentRow");
const consentBox = document.getElementById("consentBox");
const authInfo = document.getElementById("authInfo");
const forgotLink = document.getElementById("forgotLink");
const verifyBanner = document.getElementById("verifyBanner");
const resendVerify = document.getElementById("resendVerify");
const deleteAccountLink = document.getElementById("deleteAccountLink");

let sessionId = localStorage.getItem("itr_session_id") || crypto.randomUUID();
localStorage.setItem("itr_session_id", sessionId);
let pendingFiles = [];
let busy = false;
let authMode = "login"; // login | register | forgot | reset
let resetToken = null;

const WELCOME = `Namaste! 🙏 I'm **CA Verma**, your AI Chartered Accountant. I'll help you prepare your Income Tax Return for **AY 2026-27** (income earned Apr 2025 – Mar 2026).

The easiest way to start: **attach your Form 16** (PDF) using the 📎 button and hit send. I'll extract your salary and TDS details from it. Password-protected PDFs are fine — I'll ask you for the password. (Scanned photos won't work — type the figures instead.)

No Form 16 handy? Just tell me your approximate annual salary and we'll go from there.

Along the way I'll also ask about:
- Other income — bank interest, rent, capital gains from shares/mutual funds
- Deductions — 80C investments, health insurance (80D), NPS, etc.
- Taxes already paid (TDS, advance tax)

Then I'll compute your tax under **both old and new regimes** and tell you which one saves you money. Shall we begin?`;

// ---------- Minimal markdown renderer (headings, bold, italics, code, lists, tables, hr) ----------
function esc(s) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
function inline(s) {
  return s
    .replace(/`([^`]+)`/g, (_, c) => `<code>${c}</code>`)
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>");
}
function renderMarkdown(md) {
  const lines = esc(md).split(/\r?\n/);
  let html = "";
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];

    // Table: header row + separator row
    if (/^\s*\|.*\|\s*$/.test(line) && i + 1 < lines.length && /^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1])) {
      const cells = (row) => row.trim().replace(/^\||\|$/g, "").split("|").map((c) => inline(c.trim()));
      html += "<table><thead><tr>" + cells(line).map((c) => `<th>${c}</th>`).join("") + "</tr></thead><tbody>";
      i += 2;
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) {
        html += "<tr>" + cells(lines[i]).map((c) => `<td>${c}</td>`).join("") + "</tr>";
        i++;
      }
      html += "</tbody></table>";
      continue;
    }
    // Headings
    const h = line.match(/^(#{1,4})\s+(.*)/);
    if (h) { html += `<h${h[1].length + 1}>${inline(h[2])}</h${h[1].length + 1}>`; i++; continue; }
    // Horizontal rule
    if (/^\s*(-{3,}|\*{3,})\s*$/.test(line)) { html += "<hr/>"; i++; continue; }
    // Lists
    if (/^\s*[-*]\s+/.test(line) || /^\s*\d+\.\s+/.test(line)) {
      const ordered = /^\s*\d+\.\s+/.test(line);
      const tag = ordered ? "ol" : "ul";
      html += `<${tag}>`;
      while (i < lines.length && (ordered ? /^\s*\d+\.\s+/.test(lines[i]) : /^\s*[-*]\s+/.test(lines[i]))) {
        html += `<li>${inline(lines[i].replace(/^\s*([-*]|\d+\.)\s+/, ""))}</li>`;
        i++;
      }
      html += `</${tag}>`;
      continue;
    }
    // Blank line
    if (!line.trim()) { i++; continue; }
    // Paragraph (merge consecutive non-empty, non-special lines)
    let para = line;
    i++;
    while (i < lines.length && lines[i].trim() && !/^(\s*\||#{1,4}\s|\s*[-*]\s|\s*\d+\.\s)/.test(lines[i])) {
      para += "<br/>" + lines[i];
      i++;
    }
    html += `<p>${inline(para)}</p>`;
  }
  return html;
}

// ---------- UI helpers ----------
function addMessage(role, text, attachments = []) {
  const div = document.createElement("div");
  div.className = `msg ${role}`;
  if (role === "assistant") {
    div.innerHTML = renderMarkdown(text);
  } else {
    div.textContent = text;
    if (attachments.length) {
      const note = document.createElement("div");
      note.className = "attachment-note";
      note.textContent = "📎 " + attachments.join(", ");
      div.appendChild(note);
    }
  }
  chatEl.appendChild(div);
  chatEl.scrollTop = chatEl.scrollHeight;
  return div;
}

function addTyping() {
  const div = document.createElement("div");
  div.className = "typing";
  div.innerHTML = "<span></span><span></span><span></span>";
  chatEl.appendChild(div);
  chatEl.scrollTop = chatEl.scrollHeight;
  return div;
}

function renderChips() {
  fileChips.innerHTML = "";
  pendingFiles.forEach((f, idx) => {
    const chip = document.createElement("span");
    chip.className = "chip";
    chip.textContent = f.name + " ";
    const x = document.createElement("button");
    x.textContent = "✕";
    x.onclick = () => { pendingFiles.splice(idx, 1); renderChips(); };
    chip.appendChild(x);
    fileChips.appendChild(chip);
  });
}

// ---------- Events ----------
fileInput.addEventListener("change", () => {
  pendingFiles.push(...fileInput.files);
  fileInput.value = "";
  renderChips();
});

messageInput.addEventListener("input", () => {
  messageInput.style.height = "auto";
  messageInput.style.height = Math.min(messageInput.scrollHeight, 140) + "px";
});

messageInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    composer.requestSubmit();
  }
});

async function sendChat(text, files, pdfPassword) {
  busy = true;
  sendBtn.disabled = true;
  const typing = addTyping();
  try {
    const form = new FormData();
    form.append("sessionId", sessionId);
    form.append("message", text);
    if (pdfPassword) form.append("pdfPassword", pdfPassword);
    for (const f of files) form.append("files", f);

    const resp = await fetch("/api/chat", { method: "POST", body: form });
    const data = await resp.json().catch(() => ({}));
    typing.remove();
    if (resp.status === 401) {
      showAuth("Your session expired — please sign in again.");
    } else if (!resp.ok) {
      addMessage("error", data.error || "Something went wrong. Please try again.");
    } else if (data.passwordRequired) {
      showPasswordPrompt(text, files, data);
    } else {
      addMessage("assistant", data.reply || "(empty response)");
    }
  } catch (err) {
    typing.remove();
    addMessage("error", "Could not reach the server: " + err.message);
  } finally {
    busy = false;
    sendBtn.disabled = false;
    messageInput.focus();
  }
}

function showPasswordPrompt(text, files, info) {
  const div = document.createElement("div");
  div.className = "msg assistant";
  div.innerHTML =
    `<p>🔒 <strong>${info.file}</strong> is password-protected` +
    (info.incorrect ? " and that password didn't work — please try again." : ".") +
    `</p><p>Enter the PDF password and I'll unlock and read it. For a TRACES Form 16 this is usually your <strong>PAN in CAPITALS + date of birth as DDMMYYYY</strong> (e.g. <code>ABCDE1234F01011990</code>).</p>` +
    `<form class="pwd-form"><input type="password" placeholder="PDF password" autocomplete="off" /><button type="submit">Unlock</button></form>` +
    `<p class="pwd-note">The password is used once to read the file and is not stored.</p>`;
  chatEl.appendChild(div);
  chatEl.scrollTop = chatEl.scrollHeight;

  const form = div.querySelector("form");
  const input = div.querySelector("input");
  input.focus();
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const pwd = input.value.trim();
    if (!pwd || busy) return;
    form.querySelector("button").disabled = true;
    input.disabled = true;
    sendChat(text, files, pwd);
  });
}

composer.addEventListener("submit", (e) => {
  e.preventDefault();
  const text = messageInput.value.trim();
  if (busy || (!text && pendingFiles.length === 0)) return;

  const files = pendingFiles;
  pendingFiles = [];
  renderChips();
  addMessage("user", text || "(document attached)", files.map((f) => f.name));
  messageInput.value = "";
  messageInput.style.height = "auto";
  sendChat(text, files);
});

resetBtn.addEventListener("click", async () => {
  await fetch("/api/reset", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sessionId }),
  }).catch(() => {});
  sessionId = crypto.randomUUID();
  localStorage.setItem("itr_session_id", sessionId);
  pendingFiles = [];
  renderChips();
  chatEl.innerHTML = "";
  addMessage("assistant", WELCOME);
});

// ---------- Session restore & history ----------
function renderTranscript(transcript) {
  chatEl.innerHTML = "";
  for (const m of transcript) {
    if (m.role === "user") addMessage("user", m.text || "(document attached)", m.attachments || []);
    else addMessage("assistant", m.text);
  }
}

async function loadSession(id) {
  try {
    const resp = await fetch(`/api/session/${encodeURIComponent(id)}`);
    if (!resp.ok) return false;
    const data = await resp.json();
    if (data.found === false || !data.transcript || data.transcript.length === 0) return false;
    sessionId = id;
    localStorage.setItem("itr_session_id", id);
    renderTranscript(data.transcript);
    addMessage("assistant", "*(Welcome back! You can continue where we left off.)*");
    return true;
  } catch {
    return false;
  }
}

async function openHistory() {
  historyList.innerHTML = "<p class='history-empty'>Loading…</p>";
  historyPanel.hidden = false;
  try {
    const resp = await fetch("/api/sessions");
    const data = await resp.json();
    const items = data.sessions || [];
    if (items.length === 0) {
      historyList.innerHTML = "<p class='history-empty'>No saved returns yet.</p>";
      return;
    }
    historyList.innerHTML = "";
    for (const s of items) {
      const row = document.createElement("div");
      row.className = "history-item" + (s.id === sessionId ? " current" : "");
      const when = new Date(s.updatedAt).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" });
      row.innerHTML = `<div class="hi-main"><div class="hi-title"></div><div class="hi-meta">${when} · ${s.turns} messages</div></div><button class="hi-del" title="Delete">🗑</button>`;
      row.querySelector(".hi-title").textContent = s.title;
      row.querySelector(".hi-main").addEventListener("click", async () => {
        historyPanel.hidden = true;
        await loadSession(s.id);
      });
      row.querySelector(".hi-del").addEventListener("click", async (e) => {
        e.stopPropagation();
        if (!confirm(`Delete "${s.title}"? This cannot be undone.`)) return;
        await fetch(`/api/session/${encodeURIComponent(s.id)}`, { method: "DELETE" });
        row.remove();
        if (s.id === sessionId) resetBtn.click();
      });
      historyList.appendChild(row);
    }
  } catch {
    historyList.innerHTML = "<p class='history-empty'>Could not load history.</p>";
  }
}

historyBtn.addEventListener("click", () => {
  if (historyPanel.hidden) openHistory();
  else historyPanel.hidden = true;
});
historyClose.addEventListener("click", () => (historyPanel.hidden = true));

// ---------- Auth ----------
function showAuth(message) {
  authView.hidden = false;
  logoutBtn.hidden = true;
  authError.hidden = !message;
  authError.textContent = message || "";
  authEmail.focus();
}

function setAuthMode(mode) {
  authMode = mode;
  const cfg = {
    login: { title: "Sign in", submit: "Sign in", email: true, password: true, consent: false },
    register: { title: "Create your account", submit: "Create account", email: true, password: true, consent: true },
    forgot: { title: "Reset your password", submit: "Send reset link", email: true, password: false, consent: false },
    reset: { title: "Set a new password", submit: "Set new password", email: false, password: true, consent: false },
  }[mode];
  authTitle.textContent = cfg.title;
  authSubmit.textContent = cfg.submit;
  authEmail.hidden = !cfg.email;
  authEmail.required = cfg.email;
  authPassword.hidden = !cfg.password;
  authPassword.required = cfg.password;
  authPassword.placeholder = mode === "reset" ? "New password (min 8 characters)" : "Password (min 8 characters)";
  authPassword.autocomplete = mode === "login" ? "current-password" : "new-password";
  consentRow.hidden = !cfg.consent;
  consentBox.required = cfg.consent;
  const registering = mode === "register";
  authToggle.textContent = registering ? "Sign in instead" : "Create an account";
  authToggle.previousSibling.textContent = registering ? "Already have an account? " : "New here? ";
  authError.hidden = true;
  authInfo.hidden = true;
}

function showAuthInfo(message) {
  authInfo.textContent = message;
  authInfo.hidden = false;
  authError.hidden = true;
}

authToggle.addEventListener("click", (e) => {
  e.preventDefault();
  setAuthMode(authMode === "register" ? "login" : "register");
});

forgotLink.addEventListener("click", (e) => {
  e.preventDefault();
  setAuthMode("forgot");
});

authForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  authSubmit.disabled = true;
  authError.hidden = true;
  try {
    let url, body;
    if (authMode === "forgot") {
      url = "/api/forgot-password";
      body = { email: authEmail.value };
    } else if (authMode === "reset") {
      url = "/api/reset-password";
      body = { token: resetToken, password: authPassword.value };
    } else {
      url = authMode === "register" ? "/api/register" : "/api/login";
      body = { email: authEmail.value, password: authPassword.value, consent: consentBox.checked };
    }
    const resp = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      authError.textContent =
        data.error ||
        (resp.status === 429
          ? "Too many attempts. Please wait a few minutes and try again."
          : `Something went wrong (HTTP ${resp.status}). Please try again.`);
      authError.hidden = false;
      return;
    }
    if (authMode === "forgot") {
      showAuthInfo(data.message);
      return;
    }
    if (authMode === "reset") {
      resetToken = null;
      history.replaceState(null, "", "/");
      setAuthMode("login");
      if (data.email) authEmail.value = data.email; // pre-fill the exact account email
      showAuthInfo(data.message);
      return;
    }
    authPassword.value = "";
    authView.hidden = true;
    logoutBtn.hidden = false;
    verifyBanner.hidden = data.emailVerified !== false ? true : false;
    await startChat();
  } catch {
    authError.textContent = "Could not reach the server.";
    authError.hidden = false;
  } finally {
    authSubmit.disabled = false;
  }
});

resendVerify.addEventListener("click", async (e) => {
  e.preventDefault();
  const resp = await fetch("/api/resend-verification", { method: "POST" }).catch(() => null);
  if (resp && resp.ok) resendVerify.textContent = "Sent!";
});

deleteAccountLink.addEventListener("click", async (e) => {
  e.preventDefault();
  if (!confirm("Permanently delete your account and ALL saved returns? This cannot be undone.")) return;
  const password = prompt("Enter your password to confirm deletion:");
  if (!password) return;
  const resp = await fetch("/api/delete-account", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password }),
  });
  const data = await resp.json();
  if (!resp.ok) {
    alert(data.error || "Could not delete the account.");
    return;
  }
  chatEl.innerHTML = "";
  sessionId = crypto.randomUUID();
  localStorage.setItem("itr_session_id", sessionId);
  verifyBanner.hidden = true;
  setAuthMode("login");
  showAuth();
  showAuthInfo(data.message);
});

logoutBtn.addEventListener("click", async () => {
  await fetch("/api/logout", { method: "POST" }).catch(() => {});
  chatEl.innerHTML = "";
  sessionId = crypto.randomUUID();
  localStorage.setItem("itr_session_id", sessionId);
  verifyBanner.hidden = true;
  setAuthMode("login");
  showAuth();
});

// ---------- Init: check auth, then restore previous session or show welcome ----------
async function startChat() {
  const restored = await loadSession(sessionId);
  if (!restored) {
    chatEl.innerHTML = "";
    addMessage("assistant", WELCOME);
  }
  messageInput.focus();
}

(async () => {
  // Handle email-verification and password-reset links (?verify= / ?reset=)
  const params = new URLSearchParams(location.search);
  let verifyMessage = null;
  if (params.get("verify")) {
    try {
      const r = await fetch(`/api/verify-email?token=${encodeURIComponent(params.get("verify"))}`);
      const d = await r.json();
      verifyMessage = d.message || d.error;
    } catch {
      /* ignore */
    }
    history.replaceState(null, "", "/");
  }
  if (params.get("reset")) {
    resetToken = params.get("reset");
    setAuthMode("reset");
    showAuth();
    return;
  }

  try {
    const resp = await fetch("/api/me");
    if (resp.ok) {
      const me = await resp.json();
      logoutBtn.hidden = false;
      verifyBanner.hidden = !!me.emailVerified;
      await startChat();
      if (verifyMessage) addMessage("assistant", `*(${verifyMessage})*`);
    } else {
      showAuth();
      if (verifyMessage) showAuthInfo(verifyMessage);
    }
  } catch {
    showAuth();
  }
})();

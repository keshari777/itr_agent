/**
 * Document classification + pinning.
 *
 * Uploaded tax documents fall into a few kinds that need different handling:
 *  - Form 16 / AIS / Form 26AS: the anchor documents. Their key figures (salary,
 *    TDS, deductions, capital gains, interest) must stay available for the whole
 *    conversation, so we pin their text (truncated only if very large).
 *  - Bank statement: we only need savings interest, so we condense to the
 *    interest scan (a handful of lines) regardless of statement size.
 *
 * Pinned documents are re-sent on every model turn and are never trimmed, so the
 * Form 16 can no longer be pushed out of memory by later uploads.
 */
const { scanBankStatement } = require("./bankInterest");

// Per-document character caps for pinned text (bank statements use the scan instead).
const CAPS = { form16: 30000, ais: 70000, form26as: 70000, other: 40000 };

// Total characters of pinned documents kept in memory at once. Pinned text is
// re-sent every turn, so this must leave room for the system prompt, the running
// conversation, and the reply within DeepSeek V3.2's 163,840-token window.
const PINNED_TOTAL_BUDGET = Number(process.env.PINNED_TOTAL_BUDGET) || 150000;

function classifyDocument(text) {
  const t = (text || "").toLowerCase();
  if (/annual information statement|taxpayer information summary|\bais\b/.test(t)) return "ais";
  if (/form\s*26as|annual tax statement/.test(t)) return "form26as";
  if (
    (/form\s*no\.?\s*16|certificate under section 203|chapter\s*vi-?a|17\s*\(1\)/.test(t)) &&
    /salary|tds|deduct/.test(t)
  ) {
    return "form16";
  }
  // Otherwise, if it reads like a bank statement (interest lines present), treat it as one.
  if (scanBankStatement(text).snippets.length) return "bank_statement";
  return "other";
}

const KIND_LABEL = {
  form16: "FORM 16",
  ais: "AIS (Annual Information Statement)",
  form26as: "FORM 26AS",
  bank_statement: "BANK STATEMENT (interest lines only)",
  other: "DOCUMENT",
};

// Produce the compact text to pin for a document of a given kind.
function summarizeForPinning(text, kind) {
  if (kind === "bank_statement") {
    const scan = scanBankStatement(text);
    const body = scan.snippets.length
      ? `Statement header: ${scan.header}\n\nInterest lines detected:\n${scan.snippets.join("\n")}` +
        (scan.capped ? "\n[Some interest lines omitted due to volume.]" : "")
      : `[No interest lines auto-detected in this statement (${text.length.toLocaleString()} characters). Ask the user for the savings interest for FY 2025-26 or a bank interest certificate.]`;
    return { content: body, truncated: false, originalLength: text.length };
  }
  const cap = CAPS[kind] || CAPS.other;
  const content = text.slice(0, cap);
  return { content, truncated: content.length < text.length, originalLength: text.length };
}

// Add/replace a document in the pinned set (keyed by filename), enforcing the
// total budget by truncating the newcomer if space is tight.
function upsertDocument(documents, { name, kind, extracted }) {
  const summary = summarizeForPinning(extracted, kind);
  const others = documents.filter((d) => d.name !== name);
  const usedByOthers = others.reduce((n, d) => n + d.content.length, 0);
  let content = summary.content;
  let truncated = summary.truncated;
  const remaining = Math.max(0, PINNED_TOTAL_BUDGET - usedByOthers);
  if (content.length > remaining) {
    content = content.slice(0, remaining);
    truncated = true;
  }
  const entry = {
    name,
    kind,
    content,
    truncated,
    originalLength: summary.originalLength,
    addedAt: Date.now(),
  };
  return [...others, entry];
}

// Render the pinned documents as one text block for the model.
function pinnedDocsText(documents) {
  if (!documents || documents.length === 0) return "";
  const parts = documents.map((d) => {
    const note = d.truncated
      ? `\n[NOTE: "${d.name}" was long; only the first ${d.content.length.toLocaleString()} of ${d.originalLength.toLocaleString()} characters are shown. If a needed figure is not here, ask the user for it.]`
      : "";
    return `### ${KIND_LABEL[d.kind] || "DOCUMENT"} — ${d.name}\n${d.content}${note}`;
  });
  return (
    "PROVIDED DOCUMENTS (uploaded by the user; available for the entire conversation — always use these and never ask the user to re-share what is already here):\n\n" +
    parts.join("\n\n---\n\n")
  );
}

module.exports = { classifyDocument, summarizeForPinning, upsertDocument, pinnedDocsText };

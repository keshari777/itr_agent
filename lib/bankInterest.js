/**
 * Format-agnostic bank-statement interest scanner.
 *
 * Bank statements vary wildly across Indian banks and can be hundreds of pages.
 * Rather than send the whole statement to the model, we shrink it to just the
 * text around every mention of "interest" (savings interest is only a handful
 * of quarterly credit lines), and let the model do the judgment: credit vs
 * debit, savings vs FD, inside the financial year vs outside.
 *
 * This does NOT try to parse amounts or classify — it only surfaces candidate
 * snippets. All interpretation happens in the model with the user confirming.
 */

// Broad, case-insensitive net for interest narrations across banks.
// "interest" covers "Interest Paid", "Credit Interest", "Savings Interest", etc.
// The abbreviations cover terse formats like "INT.PD", "CR INT", "SB INT".
const PATTERNS = [
  /interest/gi,
  /\bint\.?\s?(?:pd|paid|cr|coll|earned|cap|credit|recd|received)\b/gi,
  /\bcr\.?\s?int\b/gi,
  /\bsb\s?int\b/gi,
];

const WINDOW = 90; // chars captured on each side of a match (date + amount usually sit adjacent)
const MAX_SNIPPET_CHARS = 12000; // hard cap on total scanned text handed to the model

function scanBankStatement(text) {
  if (!text) return { snippets: [], capped: false, header: "" };

  const intervals = [];
  for (const re of PATTERNS) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text)) !== null) {
      const start = Math.max(0, m.index - WINDOW);
      const end = Math.min(text.length, m.index + m[0].length + WINDOW);
      intervals.push([start, end]);
      if (re.lastIndex === m.index) re.lastIndex++; // guard against zero-width loops
    }
  }

  // Merge overlapping / adjacent windows so we don't repeat text
  intervals.sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const iv of intervals) {
    const last = merged[merged.length - 1];
    if (last && iv[0] <= last[1] + 10) last[1] = Math.max(last[1], iv[1]);
    else merged.push([iv[0], iv[1]]);
  }

  const snippets = [];
  let used = 0;
  let capped = false;
  for (const [s, e] of merged) {
    const snippet = text.slice(s, e).replace(/\s+/g, " ").trim();
    if (!snippet) continue;
    if (used + snippet.length > MAX_SNIPPET_CHARS) {
      capped = true;
      break;
    }
    snippets.push(snippet);
    used += snippet.length;
  }

  const header = text.slice(0, 700).replace(/\s+/g, " ").trim();
  return { snippets, capped, header };
}

module.exports = { scanBankStatement };

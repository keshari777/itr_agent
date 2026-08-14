/**
 * PDF text extraction with password support, via pdf.js (pdfjs-dist legacy build).
 *
 * extractPdfText(buffer, password?) resolves to the extracted text string.
 * On failure it throws an Error with err.reason set to:
 *   "password_required"  — the PDF is encrypted and no password was given
 *   "password_incorrect" — the given password did not unlock the PDF
 *   "unreadable"         — any other parsing failure
 */

// pdf.js's getTextContent() returns text fragments in PDF content-stream order,
// which is NOT guaranteed to match visual reading order — many PDF generators
// draw tables column-by-column or cell-by-cell rather than row-by-row. Naively
// joining items in stream order (as this file used to) can silently transpose
// adjacent table rows: e.g. Form 16's Section 10 exemption table emitting both
// row LABELS before both row VALUES, so a flattened "label label value value"
// blob pairs each label with the wrong value. This reconstructs visual rows by
// grouping items with similar Y position (PDF space, origin bottom-left) into
// lines, then sorting left-to-right within each line by X — turning one
// unbroken page blob into one line per visual row, which is both more accurate
// and gives the model a much clearer table structure to read.
function itemsToText(items) {
  const LINE_TOLERANCE = 2; // px; items within this Y range are treated as the same visual line
  const lines = [];
  for (const it of items) {
    if (!it.str) continue;
    const x = it.transform ? it.transform[4] : 0;
    const y = it.transform ? it.transform[5] : 0;
    let line = lines.find((l) => Math.abs(l.y - y) <= LINE_TOLERANCE);
    if (!line) {
      line = { y, items: [] };
      lines.push(line);
    }
    line.items.push({ x, str: it.str });
  }
  lines.sort((a, b) => b.y - a.y); // higher PDF y = higher up the page = read first
  return lines
    .map((l) =>
      l.items
        .sort((a, b) => a.x - b.x)
        .map((i) => i.str)
        .join(" ")
        .replace(/\s+/g, " ")
        .trim()
    )
    .filter(Boolean)
    .join("\n");
}

let pdfjsPromise = null;
function loadPdfjs() {
  if (!pdfjsPromise) {
    // pdfjs-dist v4 is ESM-only; dynamic import from CommonJS
    pdfjsPromise = import("pdfjs-dist/legacy/build/pdf.mjs");
  }
  return pdfjsPromise;
}

async function extractPdfText(buffer, password) {
  const pdfjs = await loadPdfjs();
  let doc;
  try {
    doc = await pdfjs.getDocument({
      data: new Uint8Array(buffer),
      password: password || undefined,
      isEvalSupported: false,
      useSystemFonts: true,
    }).promise;
  } catch (err) {
    const e = new Error(err && err.message ? err.message : "Could not read PDF");
    if (err && err.name === "PasswordException") {
      // pdf.js codes: 1 = NEED_PASSWORD, 2 = INCORRECT_PASSWORD
      e.reason = err.code === 2 ? "password_incorrect" : "password_required";
    } else {
      e.reason = "unreadable";
    }
    throw e;
  }

  try {
    let text = "";
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const tc = await page.getTextContent();
      text += itemsToText(tc.items) + "\n";
    }
    return text.trim();
  } finally {
    await doc.destroy().catch(() => {});
  }
}

module.exports = { extractPdfText, itemsToText };

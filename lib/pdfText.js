/**
 * PDF text extraction with password support, via pdf.js (pdfjs-dist legacy build).
 *
 * extractPdfText(buffer, password?) resolves to the extracted text string.
 * On failure it throws an Error with err.reason set to:
 *   "password_required"  — the PDF is encrypted and no password was given
 *   "password_incorrect" — the given password did not unlock the PDF
 *   "unreadable"         — any other parsing failure
 */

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
      text += tc.items.map((it) => it.str).join(" ") + "\n";
    }
    return text.trim();
  } finally {
    await doc.destroy().catch(() => {});
  }
}

module.exports = { extractPdfText };

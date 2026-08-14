// Regression test for the Form 16 exemption-table row-scrambling bug:
// node lib/pdfText.test.js
//
// pdf.js hands back text fragments in PDF content-stream order, which can
// differ from visual reading order (e.g. a table renderer emitting both row
// labels before either row's value). itemsToText() must reconstruct visual
// rows from each item's X/Y position regardless of the order items arrive in.
const { itemsToText } = require("./pdfText");

let failures = 0;
function check(name, actual, expected) {
  const ok = actual === expected;
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}: got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);
}

// Mimics pdf.js TextItem shape: { str, transform: [a,b,c,d, x, y] }.
function item(str, x, y) {
  return { str, transform: [1, 0, 0, 1, x, y] };
}

// A two-row exemption table, exactly like Form 16 Part B's Section 10 table:
//   Row 1 (y=700): "...section 10(5)"    label at x=50, value "0.00"      at x=450
//   Row 2 (y=680): "...section 10(10AA)" label at x=50, value "100650.00" at x=450
// Fed in an ADVERSARIAL content-stream order — both labels, then both values,
// with the values in the OPPOSITE order from their labels — reproducing the
// exact bug report: a naive join scrambles which value sits next to which
// label. itemsToText must still recover the correct row-by-row pairing.
const label1 = item("1. Travel concession or assistance under section 10(5)", 50, 700);
const label2 = item("2. Cash equivalent of leave salary encashment under section 10(10AA)", 50, 680);
const value2 = item("100650.00", 450, 680);
const value1 = item("0.00", 450, 700);

const scrambled = [label1, label2, value2, value1];

check(
  "naive join(' ') would misorder the values relative to their labels (demonstrates the bug existed)",
  scrambled.map((it) => it.str).join(" "),
  "1. Travel concession or assistance under section 10(5) 2. Cash equivalent of leave salary encashment under section 10(10AA) 100650.00 0.00"
);

const fixed = itemsToText(scrambled);
check(
  "itemsToText reconstructs each row with its OWN value adjacent, regardless of input order",
  fixed,
  "1. Travel concession or assistance under section 10(5) 0.00\n" +
    "2. Cash equivalent of leave salary encashment under section 10(10AA) 100650.00"
);

// Order-independence: shuffling the same items must not change the result.
const reordered = [value1, value2, label2, label1];
check("itemsToText is independent of input item order", itemsToText(reordered), fixed);

// Items on (nearly) the same line — small Y jitter from font metrics/kerning —
// must still be grouped into one line, sorted left-to-right.
const jittered = [item("Gross", 50, 500.4), item("salary", 90, 500), item("17(1)", 130, 499.7), item("1200000.00", 400, 500.1)];
check("small Y jitter within LINE_TOLERANCE still merges into one line", itemsToText(jittered), "Gross salary 17(1) 1200000.00");

console.log(failures === 0 ? "\nAll checks passed." : `\n${failures} check(s) FAILED.`);
process.exit(failures === 0 ? 0 : 1);

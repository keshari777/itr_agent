/** Shared low-level helpers used across the lib/tax/* modules. */

const n = (v) => Math.max(0, Math.round(Number(v) || 0));
const fmt = (v) => v.toLocaleString("en-IN");

function slabTax(income, slabs) {
  let tax = 0;
  let lower = 0;
  const steps = [];
  for (const { upTo, rate } of slabs) {
    if (income <= lower) break;
    const band = Math.min(income, upTo) - lower;
    if (band > 0 && rate > 0) {
      tax += band * rate;
      steps.push({ band: `${fmt(lower)}–${upTo === Infinity ? "above" : fmt(upTo)}`, rate: rate * 100 + "%", tax: Math.round(band * rate) });
    }
    lower = upTo;
  }
  return { tax, steps };
}

// s.288B: the FINAL tax/refund figure rounds to the nearest ₹10; a remainder of
// 5 or more rounds up (not banker's rounding).
function round288b(amount) {
  const whole = Math.floor(amount);
  return Math.floor((whole + 5) / 10) * 10;
}

// Rule 119A: interest bases round DOWN to the nearest ₹100; used by interest234.js.
function roundDown100(amount) {
  return Math.floor(amount / 100) * 100;
}

module.exports = { n, fmt, slabTax, round288b, roundDown100 };

// Quick sanity checks for the tax engine: node lib/taxEngine.test.js
const { computeTax, round288b } = require("./taxEngine");

let failures = 0;
function check(name, actual, expected) {
  const ok = actual === expected;
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}: got ${actual}, expected ${expected}`);
}

// 1) Salary 12.75L, new regime: 75k std ded -> 12L taxable -> full 87A rebate -> zero tax
let r = computeTax({ age_category: "below_60", income: { gross_salary: 1275000 } });
check("12.75L salary new-regime tax is 0", r.new_regime.total_tax_liability, 0);

// 2) Salary 20L, new regime: 19.25L taxable
// slabs: 4-8L@5%=20k, 8-12L@10%=40k, 12-16L@15%=60k, 16-19.25L@20%=65k => 185k + 4% cess = 192,400
r = computeTax({ age_category: "below_60", income: { gross_salary: 2000000 } });
check("20L salary new-regime tax", r.new_regime.total_tax_liability, 192400);

// 3) Old regime: salary 10L, 80C 1.5L -> taxable 10L-50k-1.5L = 8L
// tax: 2.5-5L@5%=12.5k, 5-8L@20%=60k => 72.5k + 4% = 75,400
r = computeTax({
  age_category: "below_60",
  income: { gross_salary: 1000000 },
  deductions: { c80c: 150000 },
});
check("10L salary + 80C old-regime tax", r.old_regime.total_tax_liability, 75400);

// 4) 87A marginal relief (new regime): taxable 12.1L -> tax capped at excess over 12L = 10k (+cess)
r = computeTax({ age_category: "below_60", income: { gross_salary: 1285000 } });
check("12.85L salary marginal relief", r.new_regime.total_tax_liability, 10400);

// 5) LTCG 112A: 2L gain -> 75k taxable @12.5% = 9,375 (+4% cess = 9,750) with no other income...
// but slab income is 0, so only LTCG tax applies
r = computeTax({ age_category: "below_60", income: { ltcg_112a: 200000 } });
check("2L LTCG-only new-regime tax", r.new_regime.total_tax_liability, 9750);

// 6) Refund computation: 12.75L salary, TDS 30k paid -> new regime refund 30k
r = computeTax({
  age_category: "below_60",
  income: { gross_salary: 1275000 },
  taxes_paid: { tds: 30000 },
});
check("refund type", r.new_regime.balance.type, "refund_due");
check("refund amount", r.new_regime.balance.amount, 30000);

// 7) Cess is counted exactly once: total_tax_liability must equal
//    tax_before_surcharge_and_cess + surcharge + cess (no double-counting).
//    Reproduces the ~39L salary case where the agent had double-added cess.
r = computeTax({
  age_category: "below_60",
  income: {
    gross_salary: 3849542,
    interest_savings: 22050,
    interest_fd: 154910,
    other_income: 23044,
    stcg_111a: 514,
  },
  taxes_paid: { tds: 388105 },
});
function checkClose(name, actual, expected, tol = 1) {
  const ok = Math.abs(actual - expected) <= tol;
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}: got ${actual}, expected ~${expected} (±${tol})`);
}
for (const reg of ["old_regime", "new_regime"]) {
  const R = r[reg];
  // cess counted ONCE: total ≈ subtotal + surcharge + cess. Tolerance widened to 9:
  // total_tax_liability now rounds to the nearest ₹10 (s.288B) while the three
  // build-up fields each round to the nearest ₹1 for display, so the two sums
  // can legitimately differ by a few rupees without any double-counting.
  checkClose(`${reg}: total = subtotal+surcharge+cess (cess counted once)`,
    R.total_tax_liability,
    R.tax_before_surcharge_and_cess + R.surcharge + R.health_education_cess_4pct,
    9);
  check(`${reg}: balance = total - TDS`,
    R.balance.amount,
    Math.abs(R.total_tax_liability - R.taxes_already_paid));
  // Guard against the double-cess bug: total must NOT equal (subtotal + 2×cess)
  check(`${reg}: NOT double-counting cess`,
    R.total_tax_liability === R.tax_before_surcharge_and_cess + R.surcharge + 2 * R.health_education_cess_4pct,
    false);
}
// New regime final tax ~8.034L (NOT the double-counted 8.34L). 803370, not 803365:
// the raw pre-rounding total is 803365.xx and s.288B rounds a remainder of 5+ UP
// to the nearest ₹10, same rule TestRounding288B in the reference project checks.
checkClose("new-regime total tax (cess once)", r.new_regime.total_tax_liability, 803370);
checkClose("new-regime balance payable", r.new_regime.balance.amount, 415265);

// 8) Surcharge marginal relief — new regime, taxable income just above ₹50L.
//    gross 50,85,000 − 75,000 std = 50,10,000 taxable (₹10,000 over the threshold).
//    Marginal relief must cap (tax + surcharge) at tax-on-50L + ₹10,000 = ₹10,90,000.
r = computeTax({ age_category: "below_60", income: { gross_salary: 5085000 } });
let NR = r.new_regime;
checkClose("50L+: base tax before surcharge", NR.tax_before_surcharge_and_cess, 1083000);
check("50L+: marginal relief applied", NR.surcharge_marginal_relief > 0, true);
checkClose("50L+: surcharge after relief", NR.surcharge, 7000);
checkClose("50L+: tax+surcharge capped at taxOn50L + 10k", NR.tax_before_surcharge_and_cess + NR.surcharge, 1090000);

// 9) No marginal relief once income is comfortably past the threshold (₹60L taxable).
r = computeTax({ age_category: "below_60", income: { gross_salary: 6075000 } });
NR = r.new_regime;
check("60L: no marginal relief", NR.surcharge_marginal_relief, 0);
checkClose("60L: full 10% surcharge", NR.surcharge, 138000);

// 10) Below ₹50L — no surcharge at all.
r = computeTax({ age_category: "below_60", income: { gross_salary: 4000000 } });
check("40L: no surcharge", r.new_regime.surcharge, 0);
check("40L: no marginal relief", r.new_regime.surcharge_marginal_relief, 0);

// 11) 15% surcharge cap on LTCG. Income > ₹2cr (25% band) with ₹50L LTCG:
//     surcharge on the LTCG tax must be 15%, not 25% — saving = ltcgTax × (25%−15%).
r = computeTax({ age_category: "below_60", income: { gross_salary: 25000000, ltcg_112a: 5000000 } });
NR = r.new_regime;
check("2cr+ LTCG: no marginal relief here", NR.surcharge_marginal_relief, 0);
const uncapped = Math.round(NR.tax_before_surcharge_and_cess * 0.25);
check("2cr+ LTCG: surcharge is below the full 25% (cap applied)", NR.surcharge < uncapped, true);
checkClose("2cr+ LTCG: cap saving = ltcgTax × 10%",
  uncapped - NR.surcharge, Math.round(NR.tax_on_ltcg_112a_at_12_5pct * 0.10), 3);

// 12) 15% surcharge cap on dividend. Income > ₹2cr with ₹20L dividend (slab-taxed
//     at 30% → dividend tax ~₹6L): surcharge on that dividend tax is 15%, not 25%.
r = computeTax({ age_category: "below_60", income: { gross_salary: 25000000, dividend: 2000000 } });
NR = r.new_regime;
const dividendTax = 2000000 * 0.30;                 // top-slab marginal tax on the dividend
const uncapped2 = Math.round(NR.tax_before_surcharge_and_cess * 0.25);
checkClose("2cr+ dividend: cap saving = dividendTax × 10%",
  uncapped2 - NR.surcharge, Math.round(dividendTax * 0.10), 50);

// 13) s.288B rounding helper — nearest ₹10, remainder of 5+ rounds UP (not
//     banker's rounding, which is what a naive round-half-to-even would give).
check("288B: 1005 rounds up to 1010", round288b(1005), 1010);
check("288B: 1004 rounds down to 1000", round288b(1004), 1000);
check("288B: 994.99 rounds down to 990 (paise ignored first)", round288b(994.99), 990);
check("288B: 995 rounds up to 1000", round288b(995), 1000);

// 14) BUG FIX — old-regime 87A rebate must reach into s.111A STCG tax, not just
//     normal-rate tax. 3L slab income + 1.5L STCG = 4.5L total, under the 5L bar.
//     Slab tax 2,500 + 111A tax 30,000 are BOTH 87A-eligible: rebate maxes at
//     12,500 (capped by max_rebate, not by normalTax alone).
//     (2,500 + 30,000 − 12,500) × 1.04 = 20,800 — matches the india-itr-copilot
//     reference project's own worked example for this exact scenario.
r = computeTax({ age_category: "below_60", income: { other_income: 300000, stcg_111a: 150000 } });
check("old-regime 87A rebate reaches 111A STCG tax", r.old_regime.rebate_87a, 12500);
check("old-regime tax after combined-eligible rebate", r.old_regime.total_tax_liability, 20800);

console.log(failures === 0 ? "\nAll checks passed." : `\n${failures} check(s) FAILED.`);
process.exit(failures === 0 ? 0 : 1);

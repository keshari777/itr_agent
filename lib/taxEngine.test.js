// Quick sanity checks for the tax engine: node lib/taxEngine.test.js
const { computeTax } = require("./taxEngine");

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

console.log(failures === 0 ? "\nAll checks passed." : `\n${failures} check(s) FAILED.`);
process.exit(failures === 0 ? 0 : 1);

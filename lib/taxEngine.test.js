// Quick sanity checks for the tax engine: node lib/taxEngine.test.js
const { computeTax, round288b, recommendItrForm, computeAdvanceTaxInterest } = require("./taxEngine");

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

// 5) LTCG 112A: 2L gain -> 75k taxable after the 1.25L exemption. UPDATED for
// Phase 1's basic-exemption adjustment (provisos to ss.111A/112/112A): this
// resident has ZERO other income, so the entire 4L (new regime) / 2.5L (old
// regime) unused zero-rate band absorbs the 75k taxable LTCG -> tax is 0, not
// the 9,750 Phase-0 produced when that adjustment was a documented, not-yet-
// applied simplification.
r = computeTax({ age_category: "below_60", income: { ltcg_112a: 200000 } });
check("2L LTCG-only, no other income -> fully absorbed by unused basic exemption", r.new_regime.total_tax_liability, 0);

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
  uncapped - NR.surcharge, Math.round(NR.tax_on_ltcg_at_12_5pct * 0.10), 3);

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

// ============ Phase 1: new income heads ============

// 15) VDA/crypto s.115BBH: flat 30%, never basic-exemption-adjusted, never
//     87A-eligible. 1L VDA gain, no other income: 1,00,000 × 30% = 30,000
//     (+4% cess = 31,200). Same figure in both regimes (VDA isn't regime-specific).
r = computeTax({ age_category: "below_60", income: { vda: 100000 } });
check("VDA-only new-regime tax (flat 30%, no adjustment)", r.new_regime.total_tax_liability, 31200);
check("VDA-only old-regime tax (flat 30%, no adjustment)", r.old_regime.total_tax_liability, 31200);

// 16) 44ADA presumptive professional income: 30L receipts × 50% = 15L presumptive
//     income. New regime: slab tax on 15L = 20k(4-8L@5%) + 40k(8-12L@10%) +
//     45k(12-15L@15%) = 1,05,000. Income is past the 12L rebate boundary and the
//     rebate's marginal-relief ceiling (excess over 12L = 3L) exceeds the eligible
//     tax, so NO rebate applies. +4% cess = 1,09,200.
r = computeTax({ age_category: "below_60", income: {}, business: { presumptive_scheme: "44ADA", professional_receipts: 3000000 } });
check("44ADA presumptive income = 50% of receipts", r.new_regime.business_income.presumptive_income, 1500000);
check("44ADA: no audit (within limit)", r.new_regime.business_income.audit_required, false);
check("44ADA presumptive new-regime tax", r.new_regime.total_tax_liability, 109200);

// 17) Multiple house properties: one self-occupied (interest capped old-regime-
//     only), one let-out (30% std deduction + FULL interest in BOTH regimes).
//     Old regime: self-occupied -2,00,000 (capped) + let-out 1,46,000 = -54,000
//     (a loss, but within the 2L inter-head cap so fully usable this year).
//     New regime: self-occupied interest is disallowed entirely (0) + let-out
//     1,46,000 = 1,46,000 (positive — new regime doesn't touch let-out interest).
r = computeTax({
  age_category: "below_60",
  house_properties: [
    { type: "self_occupied", interest_paid: 250000 },
    { type: "let_out", rent_received: 300000, municipal_taxes_paid: 20000, interest_paid: 50000 },
  ],
});
check("old regime: self-occupied capped + let-out net", r.old_regime.house_property.total_income, -54000);
check("old regime: full loss usable (within 2L cap)", r.old_regime.house_property.income_for_other_heads, -54000);
check("new regime: self-occupied interest disallowed, let-out unaffected", r.new_regime.house_property.total_income, 146000);

// 18) Capital-loss set-off: 2L STCG gain with a 50k STCG loss (this year) nets
//     to 1.5L taxable STCG. Other income (5L) keeps normal income above the
//     old-regime zero-rate band so the basic-exemption adjustment doesn't also
//     kick in, isolating the loss-set-off effect. Old regime: slab tax on 5L =
//     12,500; STCG tax = 1,50,000 × 20% = 30,000; total taxable income 6.5L is
//     over the 5L 87A threshold so NO rebate; (12,500+30,000) × 1.04 = 44,200.
r = computeTax({
  age_category: "below_60",
  income: { other_income: 500000, stcg_111a: 200000 },
  losses: { stcg_loss: 50000 },
});
check("STCG loss nets against STCG gain", r.old_regime.special_rate_income.stcg_111a_taxable, 150000);
check("fully absorbed — nothing carried forward", r.old_regime.losses.carried_forward.length, 0);
check("old-regime tax after capital-loss set-off", r.old_regime.total_tax_liability, 44200);

// 19) ITR form selector.
check("ITR-3 for any F&O/intraday business income",
  recommendItrForm({ has_business_income: true, has_speculative_or_fo: true }).form, "ITR-3");
check("ITR-1 for a plain salaried resident with no disqualifiers",
  recommendItrForm({}).form, "ITR-1");
check("ITR-2 when a single VDA rupee is present (beyond the ITR-1/4 sliver)",
  recommendItrForm({ vda_income: 1 }).form, "ITR-2");

// 20) 234B/234C: s.207(2) — resident senior citizen with no business income owes
//     NO advance-tax interest even with a large shortfall; only the shortfall
//     itself (tax − TDS) is payable.
const interest = computeAdvanceTaxInterest({
  tax: 200000, tds: 50000, fy: "2025-26", pay_date: "2026-07-20", age: 65, resident: true,
});
check("senior citizen: 234B nil", interest.interest_234b, 0);
check("senior citizen: 234C nil", interest.interest_234c, 0);
check("senior citizen: only the shortfall is payable", interest.total_payable, 150000);

console.log(failures === 0 ? "\nAll checks passed." : `\n${failures} check(s) FAILED.`);
process.exit(failures === 0 ? 0 : 1);

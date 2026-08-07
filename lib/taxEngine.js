/**
 * Deterministic Indian income-tax computation engine.
 * Rates, slabs, caps and thresholds are NOT hardcoded here — they are read from
 * the dated, source-cited registry at rules/AY<year>.json via lib/tax/rulesRegistry.js.
 * This file contains MECHANICS only. A new Finance Act means updating the JSON,
 * not this file (see CLAUDE.md).
 *
 * Simplifications still present (tracked for later phases, not silent gaps):
 *  - House property: single field, flat 30% standard deduction, no multi-property
 *    or unrealized-rent handling yet.
 *  - 80D is one combined field with two flat caps (see rules registry's
 *    `deduction_caps_old_regime.80d_combined_simplified`), not the statute's
 *    separate self-family/parents buckets.
 *  - No business/professional income, no s.112 non-equity LTCG, no VDA/crypto,
 *    no foreign income, no 234A/B/C/F interest — these are out of scope for this
 *    file and land in lib/tax/*.js modules in a later phase.
 *  - Unused basic-exemption adjustment against special-rate gains (residents
 *    only) is not yet applied.
 */

const { getRules, toSlabs } = require("./tax/rulesRegistry");

function oldRegimeSlabs(ageCategory, rules) {
  const key =
    ageCategory === "above_80" ? "slabs_above_80" :
    ageCategory === "60_to_80" ? "slabs_60_to_80" : "slabs_below_60";
  return toSlabs(rules.old_regime[key]);
}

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

// Surcharge bands, derived from the registry's ascending [ceiling, rate] tier list
// into descending {threshold, rate, prevRate} bands (threshold = income must EXCEED
// this to fall in the band; prevRate = the rate applicable just below the threshold,
// used for marginal relief). The new regime caps the top rate at `new_regime_cap`.
function surchargeBands(rules, regime) {
  const tiers = rules.surcharge.tiers;
  const cap = regime === "new" ? rules.surcharge.new_regime_cap : null;
  const bands = [];
  for (let i = tiers.length - 1; i >= 1; i--) {
    const threshold = tiers[i - 1][0];
    let rate = tiers[i][1];
    if (cap != null) rate = Math.min(rate, cap);
    bands.push({ threshold, rate, prevRate: tiers[i - 1][1] });
  }
  return bands;
}

// Surcharge WITH marginal relief and the CG/dividend rate cap (rules.surcharge.cg_and_dividend_cap).
// `baseTax` is total tax before surcharge & cess (normal slab tax − rebate +
// special-rate taxes). `cappedBase` is the portion of that tax attributable to
// STCG 111A, LTCG 112A and dividend income — its surcharge is capped even when
// the slab-income surcharge rate is higher. `slabs` is the regime's slab table,
// used to compute the reference tax at the threshold for marginal relief.
//
// Marginal relief ensures that crossing a surcharge threshold never makes
// (tax + surcharge) rise by more than the income earned above the threshold.
function computeSurcharge(baseTax, cappedBase, totalIncome, regime, slabs, rules) {
  const bands = surchargeBands(rules, regime);
  const band = bands.find((b) => totalIncome > b.threshold);
  if (!band) return { surcharge: 0, marginalRelief: 0, rate: 0 };

  // Full rate on ordinary income; capped on the CG/dividend portion.
  const cappedTaxBase = Math.min(Math.max(0, cappedBase), baseTax);
  const ordinaryTaxBase = baseTax - cappedTaxBase;
  const cgCap = rules.surcharge.cg_and_dividend_cap;
  const cappedRate = Math.min(band.rate, cgCap);
  const surchargeRaw = ordinaryTaxBase * band.rate + cappedTaxBase * cappedRate;

  // Reference tax at the threshold (base tax on exactly the threshold income),
  // grossed up by the surcharge rate that applies at/just below the threshold.
  const taxAtThreshold = slabTax(band.threshold, slabs).tax;
  const ceiling = taxAtThreshold * (1 + band.prevRate) + (totalIncome - band.threshold);
  const actual = baseTax + surchargeRaw;
  const marginalRelief = Math.max(0, actual - ceiling);
  const surcharge = Math.max(0, surchargeRaw - marginalRelief);
  return { surcharge, marginalRelief, rate: band.rate };
}

const n = (v) => Math.max(0, Math.round(Number(v) || 0));
const fmt = (v) => v.toLocaleString("en-IN");

// s.288B: the FINAL tax/refund figure rounds to the nearest ₹10; a remainder of
// 5 or more rounds up (not banker's rounding). Applied only to total_tax_liability —
// the build-up display fields stay rounded to the nearest rupee for readability.
function round288b(amount) {
  const whole = Math.floor(amount);
  return Math.floor((whole + 5) / 10) * 10;
}

function computeRegime(regime, input, rules) {
  const inc = input.income || {};
  const ded = input.deductions || {};
  const age = input.age_category || "below_60";
  const r = regime === "new" ? rules.new_regime : rules.old_regime;

  const grossSalary = n(inc.gross_salary);
  // Exemptions available in BOTH regimes: leave encashment 10(10AA), gratuity 10(10), etc.
  const exemptBoth = n(inc.exempt_allowances_both_regimes);
  // Exemptions available in the OLD regime only: HRA 10(13A), LTA 10(5).
  const exemptOldOnly = regime === "old" ? n(inc.exempt_allowances) : 0;
  // Professional tax u/s 16(iii) — old regime only, capped per the registry.
  const profTax = regime === "old" ? Math.min(n(inc.professional_tax), rules.old_regime.professional_tax_max_deduction) : 0;
  const stdDeduction = grossSalary > 0 ? r.standard_deduction_salary : 0;
  const salaryIncome = Math.max(0, grossSalary - exemptBoth - exemptOldOnly - stdDeduction - profTax);

  const rentReceived = n(inc.rental_income);
  const houseProperty = Math.round(rentReceived * (1 - rules.house_property.standard_deduction_pct)); // s.24(a)
  const homeLoanInterest = regime === "old" ? Math.min(n(inc.home_loan_interest_self_occupied), rules.deduction_caps_old_regime["24b_self_occupied"]) : 0;
  const housePropertyIncome = houseProperty - homeLoanInterest; // can be negative (set-off, capped below — simplified)
  const housePropertyIncomeCapped = Math.max(housePropertyIncome, -rules.deduction_caps_old_regime["24b_self_occupied"]);

  const interestSavings = n(inc.interest_savings);
  const interestFD = n(inc.interest_fd);
  const dividend = n(inc.dividend);
  const otherIncome = n(inc.other_income);
  const otherSources = interestSavings + interestFD + dividend + otherIncome;

  const cg = rules.capital_gains;
  const stcg111a = n(inc.stcg_111a);
  const ltcg112a = n(inc.ltcg_112a);
  const taxableLTCG = Math.max(0, ltcg112a - cg.equity_ltcg_112a.exempt_first);

  const grossTotalIncome = salaryIncome + housePropertyIncomeCapped + otherSources + stcg111a + ltcg112a;

  // Chapter VI-A deductions
  let deductions = 0;
  const dedBreakdown = {};
  const caps = rules.deduction_caps_old_regime;
  if (regime === "old") {
    const c80c = Math.min(n(ded.c80c), caps["80c"]);
    const c80ccd1b = Math.min(n(ded.c80ccd1b), caps["80ccd1b_nps"]);
    const isSenior = age !== "below_60";
    const c80d = Math.min(n(ded.c80d), isSenior ? caps["80d_combined_simplified"].senior : caps["80d_combined_simplified"].below_60);
    const c80e = n(ded.c80e);
    const c80g = n(ded.c80g);
    const c80tta = isSenior
      ? Math.min(interestSavings + interestFD, caps["80ttb_seniors"])   // 80TTB for seniors
      : Math.min(interestSavings, caps["80tta_savings_interest"]);      // 80TTA
    const c80ccd2 = n(ded.c80ccd2_employer_nps);
    const other = n(ded.other);
    Object.assign(dedBreakdown, { "80C": c80c, "80CCD(1B)": c80ccd1b, "80CCD(2)": c80ccd2, "80D": c80d, "80E": c80e, "80G": c80g, [isSenior ? "80TTB" : "80TTA"]: c80tta, other });
    deductions = c80c + c80ccd1b + c80ccd2 + c80d + c80e + c80g + c80tta + other;
  } else {
    const c80ccd2 = n(ded.c80ccd2_employer_nps); // employer NPS allowed in new regime
    Object.assign(dedBreakdown, { "80CCD(2)": c80ccd2 });
    deductions = c80ccd2;
  }
  // Deductions cannot be claimed against special-rate capital gains
  const normalIncomeBeforeDed = Math.max(0, grossTotalIncome - stcg111a - ltcg112a);
  deductions = Math.min(deductions, normalIncomeBeforeDed);

  const normalTaxableIncome = Math.max(0, normalIncomeBeforeDed - deductions);
  const totalTaxableIncome = normalTaxableIncome + stcg111a + taxableLTCG;

  // Tax on normal income at slab rates
  const slabs = regime === "new" ? toSlabs(rules.new_regime.slabs) : oldRegimeSlabs(age, rules);
  const { tax: normalTax, steps } = slabTax(normalTaxableIncome, slabs);

  // Special-rate taxes (post-23-Jul-2024 rates)
  const stcgTax = stcg111a * cg.equity_stcg_111a;
  const ltcgTax = taxableLTCG * cg.equity_ltcg_112a.rate;

  // Sec 87A rebate — eligible tax components are registry-driven per regime.
  // Old regime: normal-rate tax AND s.111A STCG tax are BOTH rebate-eligible
  // (never 112A LTCG). New regime: normal-rate tax only, with marginal relief.
  const rebateCfg = r.rebate_87a;
  const componentTax = { normal: normalTax, stcg_111a: stcgTax };
  const eligibleTax = rebateCfg.eligible_tax_components.reduce((sum, c) => sum + (componentTax[c] || 0), 0);
  let rebate = 0;
  if (regime === "new") {
    if (normalTaxableIncome <= rebateCfg.income_threshold) {
      rebate = Math.min(eligibleTax, rebateCfg.max_rebate);
    } else if (rebateCfg.marginal_relief) {
      // marginal relief: tax payable limited to income exceeding the threshold
      const excess = normalTaxableIncome - rebateCfg.income_threshold;
      if (eligibleTax > excess) rebate = eligibleTax - excess;
    }
  } else if (totalTaxableIncome <= rebateCfg.income_threshold) {
    rebate = Math.min(eligibleTax, rebateCfg.max_rebate);
  }

  // Apply the rebate against normal-rate tax first, spilling into STCG-111A tax
  // only if the rebate exceeds it (old regime only — new regime's rebate is
  // always ≤ normalTax since only "normal" is ever an eligible component).
  const rebateAgainstNormal = Math.min(rebate, normalTax);
  const rebateAgainstStcg = rebate - rebateAgainstNormal;
  const normalTaxAfterRebate = Math.max(0, normalTax - rebateAgainstNormal);
  const stcgTaxAfterRebate = Math.max(0, stcgTax - rebateAgainstStcg);
  const taxAfterRebate = normalTaxAfterRebate + stcgTaxAfterRebate + ltcgTax;

  // Portion of tax whose surcharge is capped: STCG 111A + LTCG 112A + dividend.
  // Dividend is taxed at slab rates inside normal income; its marginal tax =
  // tax on normal income minus tax on the same income excluding the dividend.
  const dividendInNormal = Math.min(dividend, normalTaxableIncome);
  const taxOnDividend = Math.max(
    0,
    normalTaxAfterRebate - slabTax(Math.max(0, normalTaxableIncome - dividendInNormal), slabs).tax
  );
  const cappedSurchargeBase = taxOnDividend + stcgTaxAfterRebate + ltcgTax;

  const { surcharge, marginalRelief } = computeSurcharge(taxAfterRebate, cappedSurchargeBase, totalTaxableIncome, regime, slabs, rules);
  const cess = (taxAfterRebate + surcharge) * rules.cess;
  const totalTax = round288b(taxAfterRebate + surcharge + cess);

  const paid = input.taxes_paid || {};
  const totalPaid = n(paid.tds) + n(paid.advance_tax) + n(paid.self_assessment);
  const balance = totalTax - totalPaid;

  return {
    regime,
    gross_total_income: Math.round(grossTotalIncome),
    salary_income_after_std_deduction: Math.round(salaryIncome),
    standard_deduction: stdDeduction,
    house_property_income: Math.round(housePropertyIncomeCapped),
    income_from_other_sources: otherSources,
    special_rate_income: { stcg_111a: stcg111a, ltcg_112a_taxable_after_1_25L_exemption: taxableLTCG },
    chapter_via_deductions: dedBreakdown,
    total_deductions: Math.round(deductions),
    total_taxable_income: Math.round(totalTaxableIncome),
    slab_wise_tax: steps,
    // ---- Tax build-up, in order. Each line is a COMPONENT; do not re-add them. ----
    income_tax_at_slab_rates: Math.round(normalTax),
    rebate_87a: Math.round(rebate),
    tax_on_stcg_111a_at_20pct: Math.round(stcgTax),
    tax_on_ltcg_112a_at_12_5pct: Math.round(ltcgTax),
    tax_before_surcharge_and_cess: Math.round(taxAfterRebate),
    surcharge: Math.round(surcharge),
    surcharge_marginal_relief: Math.round(marginalRelief),
    health_education_cess_4pct: Math.round(cess),
    // FINAL tax — ALREADY INCLUDES surcharge and 4% cess, rounded per s.288B to
    // the nearest ₹10. Do NOT add cess or surcharge to this again; present it as-is.
    total_tax_liability: totalTax,
    total_tax_liability_note: "Final tax, already includes surcharge and 4% cess, rounded to the nearest ₹10 (s.288B). Do not add cess/surcharge again.",
    taxes_already_paid: totalPaid,
    balance: balance >= 0
      ? { type: "tax_payable", amount: balance }
      : { type: "refund_due", amount: -balance },
  };
}

function computeTax(input, assessmentYear) {
  const rules = getRules(assessmentYear);
  const oldR = computeRegime("old", input, rules);
  const newR = computeRegime("new", input, rules);
  const diff = oldR.total_tax_liability - newR.total_tax_liability;
  return {
    assessment_year: rules.assessment_year,
    financial_year: rules.financial_year,
    old_regime: oldR,
    new_regime: newR,
    recommendation: {
      better_regime: diff > 0 ? "new" : diff < 0 ? "old" : "either (equal tax)",
      savings_with_better_regime: Math.abs(diff),
    },
    notes: [
      "Surcharge and its marginal relief are computed at each threshold (50L/1cr/2cr/5cr).",
      "87A marginal relief applied for new regime near the 12L boundary; old-regime 87A also covers s.111A STCG tax.",
      "Verify all figures against Form 26AS / AIS before filing.",
    ],
  };
}

module.exports = { computeTax, round288b };

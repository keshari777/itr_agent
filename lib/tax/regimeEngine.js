/**
 * Per-regime orchestration: wires salary, house property, other sources,
 * business income, capital gains (with loss set-off and the basic-exemption
 * adjustment), Chapter VI-A deductions, 87A rebate, surcharge, cess and
 * foreign tax credit into one regime's full computation. See CLAUDE.md for
 * the overall contract and known simplifications.
 *
 * New, backward-compatible input sections (all optional — absent means the
 * old single-field behavior, unchanged):
 *   house_properties: [{ label, type: "self_occupied"|"let_out"|"deemed_let_out",
 *                          rent_received, municipal_taxes_paid, interest_paid }]
 *     (falls back to the legacy income.rental_income / home_loan_interest_self_occupied
 *      single-property fields when house_properties is absent)
 *   business: { presumptive_scheme, turnover_digital, turnover_cash, net_profit_declared,
 *               professional_receipts, regular_books_net_profit, gross_receipts_total,
 *               is_professional, digital_receipts_pct, digital_payments_pct, fo_profit,
 *               speculative_profit }
 *   losses: { stcg_loss, ltcg_loss, business_loss_non_speculative, speculative_loss,
 *             brought_forward: [{ head, ay, amount, filed_on_time }] }
 *   foreign: { residency: {..., see foreignNRI.js}, foreign_income, foreign_tax_paid }
 *   income.ltcg_112, income.vda — additional capital-gains sub-heads
 */
const { n, slabTax, round288b } = require("./util");
const { toSlabs } = require("./rulesRegistry");
const { computeHouseProperty } = require("./houseProperty");
const { computeBusinessIncome } = require("./businessIncome");
const { computeLossSetoff } = require("./lossesSetoff");
const { computeCapitalGains } = require("./capitalGains");
const { computeResidencyStatus, computeForeignTaxCredit } = require("./foreignNRI");

function oldRegimeSlabs(ageCategory, rules) {
  const key =
    ageCategory === "above_80" ? "slabs_above_80" :
    ageCategory === "60_to_80" ? "slabs_60_to_80" : "slabs_below_60";
  return toSlabs(rules.old_regime[key]);
}

// Surcharge bands, derived from the registry's ascending [ceiling, rate] tier list
// into descending {threshold, rate, prevRate} bands.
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

function computeSurcharge(baseTax, cappedBase, totalIncome, regime, slabs, rules) {
  const bands = surchargeBands(rules, regime);
  const band = bands.find((b) => totalIncome > b.threshold);
  if (!band) return { surcharge: 0, marginalRelief: 0, rate: 0 };

  const cappedTaxBase = Math.min(Math.max(0, cappedBase), baseTax);
  const ordinaryTaxBase = baseTax - cappedTaxBase;
  const cgCap = rules.surcharge.cg_and_dividend_cap;
  const cappedRate = Math.min(band.rate, cgCap);
  const surchargeRaw = ordinaryTaxBase * band.rate + cappedTaxBase * cappedRate;

  const taxAtThreshold = slabTax(band.threshold, slabs).tax;
  const ceiling = taxAtThreshold * (1 + band.prevRate) + (totalIncome - band.threshold);
  const actual = baseTax + surchargeRaw;
  const marginalRelief = Math.max(0, actual - ceiling);
  const surcharge = Math.max(0, surchargeRaw - marginalRelief);
  return { surcharge, marginalRelief, rate: band.rate };
}

function computeRegime(regime, input, rules) {
  const inc = input.income || {};
  const ded = input.deductions || {};
  const age = input.age_category || "below_60";
  const r = regime === "new" ? rules.new_regime : rules.old_regime;
  const slabs = regime === "new" ? toSlabs(rules.new_regime.slabs) : oldRegimeSlabs(age, rules);

  // ---- Salary ----
  const grossSalary = n(inc.gross_salary);
  const exemptBoth = n(inc.exempt_allowances_both_regimes);
  const exemptOldOnly = regime === "old" ? n(inc.exempt_allowances) : 0;
  const profTax = regime === "old" ? Math.min(n(inc.professional_tax), rules.old_regime.professional_tax_max_deduction) : 0;
  const stdDeduction = grossSalary > 0 ? r.standard_deduction_salary : 0;
  const salaryIncome = Math.max(0, grossSalary - exemptBoth - exemptOldOnly - stdDeduction - profTax);

  // ---- House property (new multi-property schema, legacy single-field fallback) ----
  const houseProperties =
    Array.isArray(input.house_properties) && input.house_properties.length
      ? input.house_properties
      : n(inc.rental_income) > 0 || n(inc.home_loan_interest_self_occupied) > 0
        ? [{ type: "let_out", rent_received: inc.rental_income, municipal_taxes_paid: 0, interest_paid: inc.home_loan_interest_self_occupied }]
        : [];
  const hp = computeHouseProperty(houseProperties, regime, rules);

  // ---- Other sources ----
  const interestSavings = n(inc.interest_savings);
  const interestFD = n(inc.interest_fd);
  const dividend = n(inc.dividend);
  const otherIncome = n(inc.other_income);
  const otherSources = interestSavings + interestFD + dividend + otherIncome;

  // ---- Business income ----
  const business = computeBusinessIncome(input.business, rules);

  // ---- Residency (defaults to resident when not supplied) ----
  const residency = computeResidencyStatus(input.foreign && input.foreign.residency, rules);
  const isResidentForCapitalGains = residency.status !== "non_resident";

  // ---- Capital gains: assemble gross figures, then loss set-off, then the
  //      basic-exemption adjustment (see capitalGains.js for the ordering) ----
  const cg = rules.capital_gains;
  const stcg111aGross = n(inc.stcg_111a);
  const ltcg112aGrossRaw = n(inc.ltcg_112a);
  const ltcg112aAfterExemption = Math.max(0, ltcg112aGrossRaw - cg.equity_ltcg_112a.exempt_first);
  const ltcg112Gross = n(inc.ltcg_112);
  const ltcgCombinedGross = ltcg112aAfterExemption + ltcg112Gross;
  const vdaGross = n(inc.vda);

  const losses = input.losses || {};
  const nonSalaryPool = Math.max(0, hp.income_for_other_heads) + otherSources + business.total_income;
  const lossResult = computeLossSetoff({
    thisYear: {
      stcg_gain: stcg111aGross,
      ltcg_gain: ltcgCombinedGross,
      stcg_loss: n(losses.stcg_loss),
      ltcg_loss: n(losses.ltcg_loss),
      business_loss_non_speculative: n(losses.business_loss_non_speculative),
      speculative_income: business.speculative_income,
      speculative_loss: n(losses.speculative_loss),
    },
    broughtForward: losses.brought_forward,
    currentAY: rules.assessment_year,
    otherHeadsIncome: nonSalaryPool,
  });

  // ---- Normal (slab-rate) income before Chapter VI-A deductions ----
  const normalIncomeBeforeDed = Math.max(
    0,
    salaryIncome + hp.income_for_other_heads + otherSources + business.total_income - lossResult.other_heads_deduction + lossResult.speculative_income_after_setoff
  );

  // Chapter VI-A deductions (unchanged from Phase 0, simplified 80D — see rules registry)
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
      ? Math.min(interestSavings + interestFD, caps["80ttb_seniors"])
      : Math.min(interestSavings, caps["80tta_savings_interest"]);
    const c80ccd2 = n(ded.c80ccd2_employer_nps);
    const other = n(ded.other);
    Object.assign(dedBreakdown, { "80C": c80c, "80CCD(1B)": c80ccd1b, "80CCD(2)": c80ccd2, "80D": c80d, "80E": c80e, "80G": c80g, [isSenior ? "80TTB" : "80TTA"]: c80tta, other });
    deductions = c80c + c80ccd1b + c80ccd2 + c80d + c80e + c80g + c80tta + other;
  } else {
    const c80ccd2 = n(ded.c80ccd2_employer_nps);
    Object.assign(dedBreakdown, { "80CCD(2)": c80ccd2 });
    deductions = c80ccd2;
  }
  deductions = Math.min(deductions, normalIncomeBeforeDed);
  const normalTaxableIncome = Math.max(0, normalIncomeBeforeDed - deductions);

  const cgResult = computeCapitalGains(
    { stcg_111a: lossResult.stcg_gain_after_setoff, ltcg_combined: lossResult.ltcg_gain_after_setoff, vda: vdaGross },
    { rules, resident: isResidentForCapitalGains, normalIncomeBeforeSpecialAdjustment: normalTaxableIncome, slabs }
  );

  const totalTaxableIncome = normalTaxableIncome + cgResult.stcg111aTaxable + cgResult.ltcgTaxable + cgResult.vdaTaxable;

  const { tax: normalTax, steps } = slabTax(normalTaxableIncome, slabs);
  const stcgTax = cgResult.stcgTax;
  const ltcgTax = cgResult.ltcgTax;
  const vdaTax = cgResult.vdaTax;

  // ---- Sec 87A rebate (registry-driven eligible components; VDA & LTCG never eligible) ----
  const rebateCfg = r.rebate_87a;
  const componentTax = { normal: normalTax, stcg_111a: stcgTax };
  const eligibleTax = rebateCfg.eligible_tax_components.reduce((sum, c) => sum + (componentTax[c] || 0), 0);
  // s.87A is a "resident individual" concession — RNOR qualifies (RNOR is still
  // resident under s.6), a non-resident does not, regardless of regime.
  let rebate = 0;
  if (isResidentForCapitalGains) {
    if (regime === "new") {
      if (normalTaxableIncome <= rebateCfg.income_threshold) {
        rebate = Math.min(eligibleTax, rebateCfg.max_rebate);
      } else if (rebateCfg.marginal_relief) {
        const excess = normalTaxableIncome - rebateCfg.income_threshold;
        if (eligibleTax > excess) rebate = eligibleTax - excess;
      }
    } else if (totalTaxableIncome <= rebateCfg.income_threshold) {
      rebate = Math.min(eligibleTax, rebateCfg.max_rebate);
    }
  }

  const rebateAgainstNormal = Math.min(rebate, normalTax);
  const rebateAgainstStcg = rebate - rebateAgainstNormal;
  const normalTaxAfterRebate = Math.max(0, normalTax - rebateAgainstNormal);
  const stcgTaxAfterRebate = Math.max(0, stcgTax - rebateAgainstStcg);
  const taxAfterRebate = normalTaxAfterRebate + stcgTaxAfterRebate + ltcgTax + vdaTax;

  // Dividend's marginal tax share (for the surcharge CG/dividend cap) — VDA is
  // deliberately excluded from the capped base (registry: cap doesn't apply to VDA).
  const dividendInNormal = Math.min(dividend, normalTaxableIncome);
  const taxOnDividend = Math.max(0, normalTaxAfterRebate - slabTax(Math.max(0, normalTaxableIncome - dividendInNormal), slabs).tax);
  const cappedSurchargeBase = taxOnDividend + stcgTaxAfterRebate + ltcgTax;

  const { surcharge, marginalRelief } = computeSurcharge(taxAfterRebate, cappedSurchargeBase, totalTaxableIncome, regime, slabs, rules);
  const cess = (taxAfterRebate + surcharge) * rules.cess;
  const preFtcTotal = taxAfterRebate + surcharge + cess;

  // ---- Foreign tax credit (Rule 128), applied against the final figure ----
  const ftc = computeForeignTaxCredit(input.foreign, preFtcTotal, totalTaxableIncome);
  const totalTax = round288b(Math.max(0, preFtcTotal - ftc.credit));

  const paid = input.taxes_paid || {};
  const totalPaid = n(paid.tds) + n(paid.advance_tax) + n(paid.self_assessment);
  const balance = totalTax - totalPaid;

  return {
    regime,
    residency_status: residency.status,
    gross_total_income: Math.round(
      salaryIncome + hp.total_income + otherSources + business.total_income + business.speculative_income +
        stcg111aGross + ltcg112aGrossRaw + ltcg112Gross + vdaGross
    ),
    salary_income_after_std_deduction: Math.round(salaryIncome),
    standard_deduction: stdDeduction,
    house_property: hp,
    business_income: business,
    income_from_other_sources: otherSources,
    special_rate_income: {
      stcg_111a_taxable: Math.round(cgResult.stcg111aTaxable),
      ltcg_taxable_112_and_112a_combined: Math.round(cgResult.ltcgTaxable),
      vda_taxable: Math.round(cgResult.vdaTaxable),
      basic_exemption_adjustment_applied: Math.round(cgResult.basicExemptionConsumed),
    },
    losses: { ...lossResult, other_heads_deduction: Math.round(lossResult.other_heads_deduction) },
    chapter_via_deductions: dedBreakdown,
    total_deductions: Math.round(deductions),
    total_taxable_income: Math.round(totalTaxableIncome),
    slab_wise_tax: steps,
    income_tax_at_slab_rates: Math.round(normalTax),
    rebate_87a: Math.round(rebate),
    tax_on_stcg_111a_at_20pct: Math.round(stcgTax),
    tax_on_ltcg_at_12_5pct: Math.round(ltcgTax),
    tax_on_vda_at_30pct: Math.round(vdaTax),
    tax_before_surcharge_and_cess: Math.round(taxAfterRebate),
    surcharge: Math.round(surcharge),
    surcharge_marginal_relief: Math.round(marginalRelief),
    health_education_cess_4pct: Math.round(cess),
    foreign_tax_credit: ftc,
    total_tax_liability: totalTax,
    total_tax_liability_note: "Final tax, already includes surcharge, 4% cess and any foreign tax credit, rounded to the nearest ₹10 (s.288B). Do not add cess/surcharge again.",
    taxes_already_paid: totalPaid,
    balance: balance >= 0 ? { type: "tax_payable", amount: balance } : { type: "refund_due", amount: -balance },
  };
}

module.exports = { computeRegime };

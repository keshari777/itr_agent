/**
 * Deterministic Indian income-tax computation engine.
 * FY 2025-26 (AY 2026-27) rules. All amounts in INR.
 *
 * Simplifications (documented to the model in the tool description):
 *  - Surcharge marginal relief is not computed (surcharge itself is).
 *  - Sec 87A marginal relief IS computed for the new regime (12L boundary).
 *  - House property: 30% standard deduction applied on rental income received.
 *  - Home-loan interest on self-occupied property allowed up to 2,00,000 (old regime only).
 */

const NEW_REGIME_SLABS = [
  { upTo: 400000, rate: 0 },
  { upTo: 800000, rate: 0.05 },
  { upTo: 1200000, rate: 0.10 },
  { upTo: 1600000, rate: 0.15 },
  { upTo: 2000000, rate: 0.20 },
  { upTo: 2400000, rate: 0.25 },
  { upTo: Infinity, rate: 0.30 },
];

function oldRegimeSlabs(ageCategory) {
  const exempt =
    ageCategory === "above_80" ? 500000 :
    ageCategory === "60_to_80" ? 300000 : 250000;
  return [
    { upTo: exempt, rate: 0 },
    { upTo: 500000, rate: 0.05 },
    { upTo: 1000000, rate: 0.20 },
    { upTo: Infinity, rate: 0.30 },
  ];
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

function surchargeRate(totalIncome, regime) {
  if (totalIncome > 50000000) return regime === "new" ? 0.25 : 0.37;
  if (totalIncome > 20000000) return 0.25;
  if (totalIncome > 10000000) return 0.15;
  if (totalIncome > 5000000) return 0.10;
  return 0;
}

const n = (v) => Math.max(0, Math.round(Number(v) || 0));
const fmt = (v) => v.toLocaleString("en-IN");

function computeRegime(regime, input) {
  const inc = input.income || {};
  const ded = input.deductions || {};
  const age = input.age_category || "below_60";

  const grossSalary = n(inc.gross_salary);
  const exemptAllowances = regime === "old" ? n(inc.exempt_allowances) : 0;
  const stdDeduction = grossSalary > 0 ? (regime === "new" ? 75000 : 50000) : 0;
  const salaryIncome = Math.max(0, grossSalary - exemptAllowances - stdDeduction);

  const rentReceived = n(inc.rental_income);
  const houseProperty = Math.round(rentReceived * 0.7); // 30% std deduction u/s 24(a)
  const homeLoanInterest = regime === "old" ? Math.min(n(inc.home_loan_interest_self_occupied), 200000) : 0;
  const housePropertyIncome = houseProperty - homeLoanInterest; // can be negative (set-off, capped at -2L overall — simplified)
  const housePropertyIncomeCapped = Math.max(housePropertyIncome, -200000);

  const interestSavings = n(inc.interest_savings);
  const interestFD = n(inc.interest_fd);
  const otherIncome = n(inc.other_income);
  const otherSources = interestSavings + interestFD + otherIncome;

  const stcg111a = n(inc.stcg_111a);
  const ltcg112a = n(inc.ltcg_112a);
  const taxableLTCG = Math.max(0, ltcg112a - 125000); // 1.25L exemption u/s 112A

  const grossTotalIncome = salaryIncome + housePropertyIncomeCapped + otherSources + stcg111a + ltcg112a;

  // Chapter VI-A deductions
  let deductions = 0;
  const dedBreakdown = {};
  if (regime === "old") {
    const c80c = Math.min(n(ded.c80c), 150000);
    const c80ccd1b = Math.min(n(ded.c80ccd1b), 50000);
    const c80d = Math.min(n(ded.c80d), age === "below_60" ? 75000 : 100000);
    const c80e = n(ded.c80e);
    const c80g = n(ded.c80g);
    const isSenior = age !== "below_60";
    const c80tta = isSenior
      ? Math.min(interestSavings + interestFD, 50000)      // 80TTB for seniors
      : Math.min(interestSavings, 10000);                  // 80TTA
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
  const slabs = regime === "new" ? NEW_REGIME_SLABS : oldRegimeSlabs(age);
  const { tax: normalTax, steps } = slabTax(normalTaxableIncome, slabs);

  // Special-rate taxes (post-23-Jul-2024 rates)
  const stcgTax = stcg111a * 0.20;
  const ltcgTax = taxableLTCG * 0.125;

  // Sec 87A rebate (against slab-rate tax only)
  let rebate = 0;
  if (regime === "new") {
    if (normalTaxableIncome <= 1200000) {
      rebate = Math.min(normalTax, 60000);
    } else {
      // marginal relief: tax payable limited to income exceeding 12L
      const excess = normalTaxableIncome - 1200000;
      if (normalTax > excess) rebate = normalTax - excess;
    }
  } else {
    if (totalTaxableIncome <= 500000) rebate = Math.min(normalTax, 12500);
  }

  const taxAfterRebate = Math.max(0, normalTax - rebate) + stcgTax + ltcgTax;
  const sRate = surchargeRate(totalTaxableIncome, regime);
  const surcharge = taxAfterRebate * sRate;
  const cess = (taxAfterRebate + surcharge) * 0.04;
  const totalTax = Math.round(taxAfterRebate + surcharge + cess);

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
    tax_on_normal_income: Math.round(normalTax),
    tax_on_stcg_111a_at_20pct: Math.round(stcgTax),
    tax_on_ltcg_112a_at_12_5pct: Math.round(ltcgTax),
    rebate_87a: Math.round(rebate),
    surcharge: Math.round(surcharge),
    health_education_cess_4pct: Math.round(cess),
    total_tax_liability: totalTax,
    taxes_already_paid: totalPaid,
    balance: balance >= 0
      ? { type: "tax_payable", amount: balance }
      : { type: "refund_due", amount: -balance },
  };
}

function computeTax(input) {
  const oldR = computeRegime("old", input);
  const newR = computeRegime("new", input);
  const diff = oldR.total_tax_liability - newR.total_tax_liability;
  return {
    assessment_year: "2026-27",
    financial_year: "2025-26",
    old_regime: oldR,
    new_regime: newR,
    recommendation: {
      better_regime: diff > 0 ? "new" : diff < 0 ? "old" : "either (equal tax)",
      savings_with_better_regime: Math.abs(diff),
    },
    notes: [
      "Surcharge marginal relief not computed (only relevant above 50L total income).",
      "87A marginal relief applied for new regime near the 12L boundary.",
      "Verify all figures against Form 26AS / AIS before filing.",
    ],
  };
}

module.exports = { computeTax };

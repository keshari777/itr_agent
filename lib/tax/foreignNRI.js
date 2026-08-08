/**
 * Residency status (s.6) and foreign tax credit (Rule 128 / Form 67).
 * Not modeled: DTAA treaty-specific relief beyond the standard FTC formula,
 * Schedule FA asset-by-asset reporting — both flagged for CA escalation.
 */
const { n } = require("./util");

function computeResidencyStatus(p, rules) {
  if (!p) return { status: "resident", basis: "not provided — assumed resident (default)" };
  const res = rules.residency;
  const daysThisFY = n(p.days_in_india_this_fy);
  const totalIncomeExclForeign = n(p.total_income_excl_foreign);
  const isHighIncome = totalIncomeExclForeign > res.resident_test_alt_days_in_fy_high_income_threshold;
  const altDaysThreshold =
    p.is_citizen_or_pio && isHighIncome
      ? res.resident_test_alt_days_in_fy_high_income_citizen_pio
      : res.resident_test_alt_days_in_fy;

  const basicResident =
    daysThisFY >= res.resident_test_days_in_fy ||
    (daysThisFY >= altDaysThreshold && n(p.days_in_india_preceding_4_years) >= res.resident_test_days_in_preceding_4_years);

  const deemedResident =
    !basicResident &&
    !!p.is_citizen_or_pio &&
    totalIncomeExclForeign > res.deemed_resident_income_threshold &&
    !!p.not_liable_to_tax_elsewhere;

  if (!basicResident && !deemedResident) {
    return { status: "non_resident", basis: "Present in India fewer days than either s.6(1) residency test requires, and s.6(1A) deemed-residency does not apply." };
  }

  const rnor =
    n(p.resident_years_out_of_preceding_10) <= res.rnor_test_resident_years_out_of_10 ||
    n(p.days_in_india_preceding_7_years) <= res.rnor_test_days_out_of_7_years;

  return {
    status: rnor ? "rnor" : "resident",
    basis: basicResident ? "s.6(1) day-count test" : "s.6(1A) deemed residency (citizen, income > threshold, not taxed elsewhere)",
  };
}

/** Rule 128: lower of foreign tax paid, or the average Indian tax rate applied to the foreign-source income. */
function computeForeignTaxCredit(foreign, indianTaxOnTotalIncome, totalIncome) {
  if (!foreign || !n(foreign.foreign_income)) return { credit: 0, form_67_required: false };
  const foreignIncome = n(foreign.foreign_income);
  const foreignTaxPaid = n(foreign.foreign_tax_paid);
  const avgRateCredit = totalIncome > 0 ? indianTaxOnTotalIncome * (foreignIncome / totalIncome) : 0;
  const credit = Math.round(Math.min(foreignTaxPaid, avgRateCredit));
  return {
    credit,
    foreign_income: foreignIncome,
    foreign_tax_paid: foreignTaxPaid,
    form_67_required: credit > 0,
    note: "File Form 67 on or before the end of the assessment year to claim this credit — verify the current year's CBDT circular on late-filing relief before relying on a later date.",
  };
}

module.exports = { computeResidencyStatus, computeForeignTaxCredit };

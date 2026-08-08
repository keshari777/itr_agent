/**
 * ITR-1/2/3/4 eligibility, first-match-wins per the registry's
 * `itr_form_eligibility` block:
 *  1. Any business/professional income -> ITR-3 (or ITR-4 if presumptive-only
 *     44AD/44ADA and every other figure is within the ITR-4 limits).
 *  2. Capital gains beyond the ITR-1/4 sliver, too many house properties,
 *     foreign assets, director, unlisted shares, non-resident/RNOR, or a
 *     brought-forward/carried-forward loss -> ITR-2.
 *  3. Otherwise -> ITR-1.
 */
const { n } = require("./util");

function selectItrForm(profile, rules) {
  const elig = rules.itr_form_eligibility;
  const p = profile || {};
  const reasons = [];

  const hasAnyBusiness = !!p.has_business_income;
  const isPresumptiveOnly = hasAnyBusiness && !!p.is_presumptive_business && !p.has_speculative_or_fo && !p.has_regular_books;
  const hpCountOk = n(p.num_house_properties) <= elig.itr1_max_house_properties;
  const capitalGainsBeyondSliver =
    n(p.stcg_111a) > 0 || n(p.ltcg_112) > 0 || n(p.vda_income) > 0 || n(p.ltcg_112a) > elig.itr1_itr4_ltcg_112a_max;
  const otherDisqualifiers =
    !!p.is_director ||
    !!p.holds_unlisted_shares ||
    !!p.has_foreign_assets_or_income ||
    p.residential_status === "non_resident" ||
    p.residential_status === "rnor" ||
    !!p.has_brought_forward_or_carried_forward_loss ||
    !!p.has_194n_tds ||
    !!p.has_deferred_esop_tax ||
    n(p.agri_income) > rules.reporting_thresholds.agri_income_bars_itr1_itr4;
  const overIncomeCeiling = n(p.total_income) > elig.itr1_itr4_income_ceiling;

  if (hasAnyBusiness) {
    if (isPresumptiveOnly && hpCountOk && !capitalGainsBeyondSliver && !otherDisqualifiers && !overIncomeCeiling) {
      reasons.push("Presumptive business/professional income only (44AD/44ADA); house properties, capital gains and other figures are within ITR-4 limits.");
      return { form: "ITR-4", reasons };
    }
    reasons.push(
      p.has_speculative_or_fo
        ? "Speculative (intraday) or F&O income is business income — ITR-3 applies even for a single trade."
        : "Business/professional income beyond presumptive-only scope, or another ITR-4 limit is exceeded."
    );
    return { form: "ITR-3", reasons };
  }

  if (!hpCountOk) reasons.push(`More than ${elig.itr1_max_house_properties} house properties.`);
  if (capitalGainsBeyondSliver) reasons.push("Capital gains beyond the ITR-1/4 sliver (any s.111A/112/VDA income, or s.112A LTCG above the cap).");
  if (otherDisqualifiers) reasons.push("Director / unlisted shares / foreign assets / non-resident or RNOR / brought-forward loss / s.194N TDS / deferred ESOP tax / agricultural income above the threshold.");
  if (overIncomeCeiling) reasons.push(`Total income above ₹${elig.itr1_itr4_income_ceiling.toLocaleString("en-IN")}.`);

  if (!hpCountOk || capitalGainsBeyondSliver || otherDisqualifiers || overIncomeCeiling) {
    return { form: "ITR-2", reasons };
  }

  reasons.push("Resident, salary/pension + house properties + permitted other sources within ITR-1 limits.");
  return { form: "ITR-1", reasons };
}

module.exports = { selectItrForm };

/**
 * Public entry point for tax computation. Mechanics live in lib/tax/*.js,
 * modularized one-file-per-income-head; rates/slabs/caps live in
 * rules/AY<year>.json (see lib/tax/rulesRegistry.js). This file wires them
 * together and is intentionally thin — see CLAUDE.md for the full contract
 * and lib/tax/regimeEngine.js for the per-regime orchestration.
 */
const { getRules } = require("./tax/rulesRegistry");
const { computeRegime } = require("./tax/regimeEngine");
const { selectItrForm } = require("./tax/formSelector");
const { computeInterest234 } = require("./tax/interest234");
const { round288b } = require("./tax/util");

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

/** ITR-1/2/3/4 recommendation — see lib/tax/formSelector.js for the eligibility rules. */
function recommendItrForm(profile, assessmentYear) {
  return selectItrForm(profile, getRules(assessmentYear));
}

/** 234A/B/C/F interest & late-filing fee — see lib/tax/interest234.js. */
function computeAdvanceTaxInterest(params, assessmentYear) {
  return computeInterest234(params, getRules(assessmentYear));
}

module.exports = { computeTax, recommendItrForm, computeAdvanceTaxInterest, round288b };

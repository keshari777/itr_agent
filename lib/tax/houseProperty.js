/**
 * Income from house property, supporting multiple properties. Self-occupied and
 * let-out (deemed-let-out treated as let-out — no vacant-property rent-floor
 * modeling yet) are computed differently, and the regimes diverge on interest:
 *  - Self-occupied home-loan interest (s.24(b)) is old-regime only, capped.
 *  - Let-out interest is a component of the head's own income computation, not
 *    a Chapter VI-A deduction restricted by s.115BAC — it applies in BOTH
 *    regimes, uncapped.
 *  - Aggregate loss set off against OTHER heads is capped at Rs 2L and old-
 *    regime only (s.71(3A)); new regime disallows inter-head set-off of house-
 *    property loss entirely (s.115BAC(2)(ii)) — intra-head/carry-forward only.
 */
const { n } = require("./util");

function computeHouseProperty(properties, regime, rules) {
  const hp = rules.house_property;
  const selfOccupiedCap = rules.deduction_caps_old_regime["24b_self_occupied"];

  const perProperty = (properties || []).map((p) => {
    const interestPaid = n(p.interest_paid);
    if (p.type === "self_occupied") {
      const interest = regime === "old" ? Math.min(interestPaid, selfOccupiedCap) : 0;
      return { label: p.label, type: "self_occupied", income: -interest };
    }
    const rent = n(p.rent_received);
    const municipalTaxes = Math.min(n(p.municipal_taxes_paid), rent);
    const netAnnualValue = Math.max(0, rent - municipalTaxes);
    const stdDeduction = Math.round(netAnnualValue * hp.standard_deduction_pct);
    const income = Math.round(netAnnualValue - stdDeduction - interestPaid);
    return { label: p.label, type: p.type === "deemed_let_out" ? "deemed_let_out" : "let_out", income };
  });

  const totalIncome = perProperty.reduce((sum, p) => sum + p.income, 0);

  let incomeForOtherHeads = totalIncome;
  let carriedForwardLoss = 0;
  if (totalIncome < 0) {
    if (regime === "old") {
      incomeForOtherHeads = Math.max(totalIncome, -hp.hp_loss_setoff_cap_other_heads);
      carriedForwardLoss = incomeForOtherHeads - totalIncome;
    } else {
      incomeForOtherHeads = 0;
      carriedForwardLoss = -totalIncome;
    }
  }

  return {
    per_property: perProperty,
    total_income: totalIncome,
    income_for_other_heads: incomeForOtherHeads,
    carried_forward_loss: carriedForwardLoss,
    note:
      regime === "new" && totalIncome < 0
        ? "New regime: house-property loss cannot be set off against other heads this year (s.115BAC(2)(ii)) — carried forward for set-off against future house-property income only."
        : undefined,
  };
}

module.exports = { computeHouseProperty };

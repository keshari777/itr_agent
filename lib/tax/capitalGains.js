/**
 * Final leg of the capital-gains pipeline. By the time figures reach this
 * module they are already NET of the s.112A 1.25L exemption and any loss
 * set-off (lib/tax/lossesSetoff.js) — that ordering matters: intra/inter-head
 * loss set-off happens first (ss.70/71/74), and only THEN does the unused-
 * basic-exemption adjustment (provisos to ss.111A/112/112A) apply to what's
 * left. This module applies that adjustment (residents only — never for VDA)
 * and computes the special-rate tax.
 *
 * s.112 (non-equity LTCG) and s.112A (equity LTCG) currently share the exact
 * same rate and the same surcharge cap (see rules.capital_gains), so they are
 * combined into one `ltcg_combined` figure upstream for set-off/adjustment
 * purposes — no computational accuracy is lost, only some schedule-level
 * reporting granularity (flagged in the caller for the eventual data pack).
 */
const { n } = require("./util");

function basicExemptionLimit(slabs) {
  const first = slabs[0];
  return first && first.rate === 0 ? first.upTo : 0;
}

function computeCapitalGains({ stcg_111a, ltcg_combined, vda }, { rules, resident, normalIncomeBeforeSpecialAdjustment, slabs }) {
  const cg = rules.capital_gains;
  let stcg111a = Math.max(0, n(stcg_111a));
  let ltcgCombined = Math.max(0, n(ltcg_combined));
  const vdaTaxable = Math.max(0, n(vda)); // never adjusted, never loss-set-off eligible

  let basicExemptionConsumed = 0;
  if (resident) {
    let unused = Math.max(0, basicExemptionLimit(slabs) - normalIncomeBeforeSpecialAdjustment);
    const takeStcg = Math.min(unused, stcg111a);
    stcg111a -= takeStcg;
    unused -= takeStcg;
    const takeLtcg = Math.min(unused, ltcgCombined);
    ltcgCombined -= takeLtcg;
    unused -= takeLtcg;
    basicExemptionConsumed = takeStcg + takeLtcg;
  }

  const stcgTax = stcg111a * cg.equity_stcg_111a;
  const ltcgTax = ltcgCombined * cg.equity_ltcg_112a.rate;
  const vdaTax = vdaTaxable * cg.vda_115bbh.rate;

  return {
    stcg111aTaxable: stcg111a,
    ltcgTaxable: ltcgCombined,
    vdaTaxable,
    stcgTax,
    ltcgTax,
    vdaTax,
    basicExemptionConsumed,
    totalSpecialIncome: stcg111a + ltcgCombined + vdaTaxable,
    totalSpecialTax: stcgTax + ltcgTax + vdaTax,
  };
}

module.exports = { computeCapitalGains, basicExemptionLimit };

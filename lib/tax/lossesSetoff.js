/**
 * Loss set-off ordering (ss.70/71/72/73/74) and 8-year carry-forward vintages.
 * Intra-head netting (e.g. one stock's loss against another's gain within the
 * same FY) is assumed already done by the caller — this module handles:
 *  - Capital losses: STCG loss -> STCG gain, then LTCG gain; LTCG loss -> LTCG
 *    gain only. Never against any other head, current year or carried forward.
 *  - Business loss (non-speculative): intra-head first (already netted), then
 *    any other head EXCEPT Salary (s.71(2A)).
 *  - Speculative business loss (intraday, s.73): ONLY against speculative
 *    business income — no other head, ever.
 *  - Brought-forward losses require the originating return to have been filed
 *    on time (s.80) EXCEPT house-property loss, which is exempt from that
 *    condition — and lapse after 8 assessment years.
 * House-property loss's own current-year cap/inter-head rule is computed
 * upstream in houseProperty.js; this module only carries its output through
 * the brought-forward vintage list.
 */
const { n } = require("./util");

const EXPIRY_AYS = 8;

function ayYear(ay) {
  return parseInt(String(ay).slice(0, 4), 10);
}

function computeLossSetoff({ thisYear, broughtForward, currentAY, otherHeadsIncome }) {
  const notes = [];
  const bf = (broughtForward || [])
    .filter((v) => {
      const age = ayYear(currentAY) - ayYear(v.ay);
      if (age > EXPIRY_AYS) {
        notes.push(`Brought-forward ${v.head} loss of ₹${n(v.amount).toLocaleString("en-IN")} from AY ${v.ay} has LAPSED (older than 8 assessment years) — excluded.`);
        return false;
      }
      if (v.head !== "house_property" && v.filed_on_time === false) {
        notes.push(`Brought-forward ${v.head} loss of ₹${n(v.amount).toLocaleString("en-IN")} from AY ${v.ay} came from a return not filed on time (s.80) — carry-forward disallowed, excluded.`);
        return false;
      }
      return true;
    })
    .sort((a, b) => ayYear(a.ay) - ayYear(b.ay)); // oldest first

  const ty = thisYear || {};
  let stcgAvailable = Math.max(0, n(ty.stcg_gain));
  let ltcgAvailable = Math.max(0, n(ty.ltcg_gain));
  let stcgLoss = Math.max(0, n(ty.stcg_loss));
  let ltcgLoss = Math.max(0, n(ty.ltcg_loss));

  const stcgVsStcg = Math.min(stcgLoss, stcgAvailable);
  stcgAvailable -= stcgVsStcg; stcgLoss -= stcgVsStcg;
  const stcgVsLtcg = Math.min(stcgLoss, ltcgAvailable);
  ltcgAvailable -= stcgVsLtcg; stcgLoss -= stcgVsLtcg;
  const ltcgVsLtcg = Math.min(ltcgLoss, ltcgAvailable);
  ltcgAvailable -= ltcgVsLtcg; ltcgLoss -= ltcgVsLtcg;
  const freshStcgCarry = stcgLoss;
  const freshLtcgCarry = ltcgLoss;

  let businessLossNonSpec = Math.max(0, n(ty.business_loss_non_speculative));
  const bizVsStcg = Math.min(businessLossNonSpec, stcgAvailable);
  stcgAvailable -= bizVsStcg; businessLossNonSpec -= bizVsStcg;
  const bizVsLtcg = Math.min(businessLossNonSpec, ltcgAvailable);
  ltcgAvailable -= bizVsLtcg; businessLossNonSpec -= bizVsLtcg;
  const nonSalaryCeiling = Math.max(0, n(otherHeadsIncome));
  const bizVsOtherHeads = Math.min(businessLossNonSpec, nonSalaryCeiling);
  businessLossNonSpec -= bizVsOtherHeads;
  const freshBusinessCarry = businessLossNonSpec;

  const speculativeIncome = Math.max(0, n(ty.speculative_income));
  let speculativeLoss = Math.max(0, n(ty.speculative_loss));
  const specVsSpec = Math.min(speculativeLoss, speculativeIncome);
  speculativeLoss -= specVsSpec;
  const freshSpeculativeCarry = speculativeLoss;

  let remainingStcgGain = stcgAvailable;
  let remainingLtcgGain = ltcgAvailable;
  let remainingOtherHeads = nonSalaryCeiling - bizVsOtherHeads;
  let remainingSpeculativeIncome = speculativeIncome - specVsSpec;

  const carriedForwardOut = [];
  for (const v of bf) {
    let amount = Math.max(0, n(v.amount));
    if (amount === 0) continue;
    if (v.head === "capital_stcg") {
      const vs1 = Math.min(amount, remainingStcgGain); remainingStcgGain -= vs1; amount -= vs1;
      const vs2 = Math.min(amount, remainingLtcgGain); remainingLtcgGain -= vs2; amount -= vs2;
    } else if (v.head === "capital_ltcg") {
      const vs = Math.min(amount, remainingLtcgGain); remainingLtcgGain -= vs; amount -= vs;
    } else if (v.head === "business_non_speculative") {
      const vs1 = Math.min(amount, remainingStcgGain); remainingStcgGain -= vs1; amount -= vs1;
      const vs2 = Math.min(amount, remainingLtcgGain); remainingLtcgGain -= vs2; amount -= vs2;
      const vs3 = Math.min(amount, remainingOtherHeads); remainingOtherHeads -= vs3; amount -= vs3;
    } else if (v.head === "business_speculative") {
      const vs = Math.min(amount, remainingSpeculativeIncome); remainingSpeculativeIncome -= vs; amount -= vs;
    } else if (v.head === "house_property") {
      const vs = Math.min(amount, remainingOtherHeads); remainingOtherHeads -= vs; amount -= vs;
    }
    if (amount > 0) carriedForwardOut.push({ head: v.head, ay: v.ay, amount });
  }

  if (freshStcgCarry > 0) carriedForwardOut.push({ head: "capital_stcg", ay: currentAY, amount: freshStcgCarry });
  if (freshLtcgCarry > 0) carriedForwardOut.push({ head: "capital_ltcg", ay: currentAY, amount: freshLtcgCarry });
  if (freshBusinessCarry > 0) carriedForwardOut.push({ head: "business_non_speculative", ay: currentAY, amount: freshBusinessCarry });
  if (freshSpeculativeCarry > 0) carriedForwardOut.push({ head: "business_speculative", ay: currentAY, amount: freshSpeculativeCarry });

  return {
    stcg_gain_after_setoff: remainingStcgGain,
    ltcg_gain_after_setoff: remainingLtcgGain,
    other_heads_deduction: nonSalaryCeiling - remainingOtherHeads,
    speculative_income_after_setoff: remainingSpeculativeIncome,
    carried_forward: carriedForwardOut,
    notes,
  };
}

module.exports = { computeLossSetoff };

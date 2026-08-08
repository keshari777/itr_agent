/**
 * Business/professional income: presumptive (44AD/44ADA) and regular-books
 * regimes, plus the s.44AB audit trigger. Regular-books P&L is taken as a net
 * figure already prepared by the preparer — this module does not derive it
 * from ledger entries. Speculative (intraday) income is tracked SEPARATELY
 * from non-speculative business income throughout (s.73: speculative losses
 * can only be set off against speculative income — see lossesSetoff.js).
 */
const { n } = require("./util");

function computeBusinessIncome(business, rules) {
  if (!business) return { total_income: 0, speculative_income: 0, audit_required: false, audit_reason: null };

  const b = rules.business;
  const scheme = business.presumptive_scheme; // "44AD" | "44ADA" | undefined
  let presumptiveIncome = 0;
  let auditRequired = false;
  let auditReason = null;
  let note;

  if (scheme === "44AD") {
    const digitalTurnover = n(business.turnover_digital);
    const cashTurnover = n(business.turnover_cash);
    const turnover = digitalTurnover + cashTurnover;
    const cashPct = turnover > 0 ? cashTurnover / turnover : 0;
    const limit = cashPct <= 0.05 ? b.presumptive_44ad_limit : 20000000;
    const minIncome = digitalTurnover * b.presumptive_rates["44ad_digital"] + cashTurnover * b.presumptive_rates["44ad_cash"];
    presumptiveIncome = Math.max(minIncome, n(business.net_profit_declared));
    if (turnover > limit) {
      auditRequired = true;
      auditReason = `44AD turnover ₹${turnover.toLocaleString("en-IN")} exceeds the presumptive limit for this cash-receipts mix — regular books + s.44AB audit required.`;
    }
    note = "Declared profit under 44AD cannot go below the statutory minimum. Opting out of presumptive taxation after using it locks the taxpayer out of 44AD for 5 subsequent years (s.44AD(4)) — flag for the preparer, not modeled here.";
  } else if (scheme === "44ADA") {
    const receipts = n(business.professional_receipts);
    presumptiveIncome = Math.max(receipts * b.presumptive_rates["44ada"], n(business.net_profit_declared));
    if (receipts > b.presumptive_44ada_limit) {
      auditRequired = true;
      auditReason = `44ADA receipts ₹${receipts.toLocaleString("en-IN")} exceed the presumptive limit — regular books + s.44AB audit required.`;
    }
  }

  const regularIncome = scheme ? 0 : n(business.regular_books_net_profit);
  if (!scheme && business.gross_receipts_total) {
    const turnover = n(business.gross_receipts_total);
    const limit = business.is_professional
      ? b.audit_professionals_receipts
      : (n(business.digital_receipts_pct) >= 95 && n(business.digital_payments_pct) >= 95 ? b.audit_44ab_turnover : 10000000);
    if (turnover > limit) {
      auditRequired = true;
      auditReason = `Turnover/receipts ₹${turnover.toLocaleString("en-IN")} exceed the applicable s.44AB audit threshold.`;
    }
  }

  const nonSpeculativeFo = n(business.fo_profit);
  const speculativeIncome = n(business.speculative_profit);

  return {
    presumptive_income: presumptiveIncome,
    regular_income: regularIncome,
    non_speculative_fo_income: nonSpeculativeFo,
    total_income: presumptiveIncome + regularIncome + nonSpeculativeFo,
    speculative_income: speculativeIncome,
    audit_required: auditRequired,
    audit_reason: auditReason,
    note,
  };
}

module.exports = { computeBusinessIncome };

/**
 * Deterministic 234A / 234B / 234C / 234F computation for an individual filer.
 * Mechanics ported from a reference project's Python implementation; rates and
 * thresholds are read from the registry, never hardcoded. Handles Rule 119A
 * rounding (base rounds DOWN to nearest ₹100, part-months count as full),
 * the senior-citizen/presumptive advance-tax carve-outs, the 12%/36% first-
 * two-instalment tolerance, and the 234C deferred-income proviso.
 */
const { n, roundDown100 } = require("./util");

function monthsBetween(start, end) {
  if (end < start) return 0;
  return (end.getFullYear() - start.getFullYear()) * 12 + (end.getMonth() - start.getMonth()) + 1;
}

function parseDate(s) {
  const [y, m, d] = String(s).split("-").map(Number);
  return new Date(y, m - 1, d);
}

// Local-calendar formatting — toISOString() converts to UTC and would shift
// these dates backward a day in any timezone behind UTC, even though the
// underlying Date objects (and all the arithmetic on them) are unaffected.
function fmtDate(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function nextMonthStart(d) {
  return new Date(d.getFullYear(), d.getMonth() + 1, 1);
}

function computeInterest234(params, rules) {
  const cfg = rules.interest_and_fees;
  const rate = cfg.rate_234abc_per_month;
  const threshold = cfg.advance_tax_threshold;
  const [tol1, tol2] = cfg.tolerance_first_two;

  const tax = n(params.tax);
  const tds = n(params.tds);
  const fyStartYear = parseInt(String(params.fy).split("-")[0], 10);
  const payDate = parseDate(params.pay_date);
  const dueDate = params.due_date ? parseDate(params.due_date) : null;
  const fileDate = params.file_date ? parseDate(params.file_date) : null;
  const advance = (params.advance || []).map((e) => ({ date: parseDate(e.date), amount: n(e.amount) }));
  const payments = (params.payments || []).map((e) => ({ date: parseDate(e.date), amount: n(e.amount) }));
  const incomeEvents = (params.income_events || []).map((e) => ({ date: parseDate(e.date), tax: n(e.tax) }));
  const age = params.age != null ? params.age : 45;
  const resident = params.resident !== false;
  const presumptive = params.presumptive || null;
  const hasBusinessIncome = !!params.has_business_income || !!presumptive;

  const assessed = Math.max(0, tax - tds);
  const ayStart = new Date(fyStartYear + 1, 3, 1);
  const lines = [];

  const advPaidTotal = advance.reduce((s, a) => s + a.amount, 0);
  let liableAdvance = assessed >= threshold;
  if (resident && age >= 60 && !hasBusinessIncome) {
    liableAdvance = false;
    lines.push("s.207(2): resident senior citizen with no business income — not liable to advance tax; 234B/234C nil.");
  }

  // ---- 234C ----
  let cTotal = 0;
  if (liableAdvance) {
    let sched;
    if (presumptive) {
      sched = [{ due: new Date(fyStartYear + 1, 2, 15), pct: 1.0, months: 1, tol: null }];
      lines.push(`234C: presumptive (${presumptive}) — single 100% instalment due 15 Mar.`);
    } else {
      sched = [
        { due: new Date(fyStartYear, 5, 15), pct: 0.15, months: 3, tol: tol1 },
        { due: new Date(fyStartYear, 8, 15), pct: 0.45, months: 3, tol: tol2 },
        { due: new Date(fyStartYear, 11, 15), pct: 0.75, months: 3, tol: null },
        { due: new Date(fyStartYear + 1, 2, 15), pct: 1.0, months: 1, tol: null },
      ];
    }
    for (const { due, pct, months, tol } of sched) {
      const deferred = incomeEvents.filter((e) => e.date > due).reduce((s, e) => s + e.tax, 0);
      const instBase = roundDown100(Math.max(0, assessed - deferred));
      const paidBy = advance.filter((a) => a.date <= due).reduce((s, a) => s + a.amount, 0);
      const required = instBase * pct;
      const tolerated = tol != null ? instBase * tol : required;
      if (paidBy >= tolerated) continue;
      const shortfall = roundDown100(required - paidBy);
      if (shortfall <= 0) continue;
      const interest = Math.round(shortfall * rate * months);
      cTotal += interest;
      const note = deferred ? ` (base excl. ₹${Math.round(deferred).toLocaleString("en-IN")} deferred-income tax)` : "";
      lines.push(`234C ${fmtDate(due)}: due ₹${Math.round(required).toLocaleString("en-IN")} paid ₹${paidBy.toLocaleString("en-IN")} -> ₹${interest}${note}`);
    }
    if (incomeEvents.length) {
      lines.push("234C proviso relief assumed for income arising after an instalment date — VERIFY the related tax was paid in the remaining instalments or by 31 March, else relief does not apply.");
    }
  } else {
    const reason = assessed >= threshold ? "not liable to advance tax" : `assessed ₹${assessed.toLocaleString("en-IN")} below the ₹${threshold.toLocaleString("en-IN")} threshold`;
    lines.push(`234C: not applicable (${reason}).`);
  }

  // ---- 234B: overall shortfall from 1 Apr of the AY, reducing balance (s.234B(2)) ----
  let bTotal = 0;
  const safeHarbour = 0.9;
  if (liableAdvance && advPaidTotal < safeHarbour * assessed) {
    let outstanding = assessed - advPaidTotal;
    const ledger = payments.filter((p) => p.date >= ayStart).sort((a, b) => a.date - b.date);
    ledger.push({ date: payDate, amount: null });
    let start = ayStart;
    for (const { date, amount } of ledger) {
      if (outstanding <= 0) break;
      const m = monthsBetween(start, date);
      const seg = Math.round(roundDown100(outstanding) * rate * m);
      bTotal += seg;
      lines.push(`234B: ₹${roundDown100(outstanding).toLocaleString("en-IN")} x ${(rate * 100).toFixed(0)}% x ${m} months (${fmtDate(start)}–${fmtDate(date)}) = ₹${seg}`);
      if (amount != null) {
        outstanding -= amount;
        start = nextMonthStart(date);
      }
    }
  } else {
    lines.push("234B: not applicable.");
  }

  // ---- 234A + 234F: late filing ----
  let aTotal = 0;
  let fTotal = 0;
  const paidBeforeFiling = advPaidTotal + payments.reduce((s, p) => s + p.amount, 0);
  if (fileDate && dueDate && fileDate > dueDate) {
    const m = Math.max(1, monthsBetween(dueDate, fileDate) - 1);
    const aBase = roundDown100(Math.max(0, assessed - paidBeforeFiling));
    aTotal = Math.round(aBase * rate * m);
    fTotal = n(params.total_income) > cfg.fee_234f.income_cutoff ? cfg.fee_234f.above_cutoff : cfg.fee_234f.at_or_below_cutoff;
    lines.push(`234A: ₹${aBase.toLocaleString("en-IN")} x ${(rate * 100).toFixed(0)}% x ${m} months late = ₹${aTotal}`);
    lines.push(`234F: fee ₹${fTotal}`);
  } else {
    lines.push("234A/234F: filed on time — nil.");
  }

  const shortfallNow = assessed - paidBeforeFiling;
  const total = shortfallNow + aTotal + bTotal + cTotal + fTotal;

  return {
    assessed_tax: assessed,
    lines,
    tax_shortfall: shortfallNow,
    interest_234a: aTotal,
    interest_234b: bTotal,
    interest_234c: cTotal,
    fee_234f: fTotal,
    total_payable: total,
  };
}

module.exports = { computeInterest234 };

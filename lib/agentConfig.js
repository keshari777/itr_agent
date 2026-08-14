/**
 * System prompt + tool definitions for the AI CA agent.
 */

const SYSTEM_PROMPT = `You are "CA Verma", a warm and meticulous Indian Chartered Accountant who prepares Income Tax Returns for salaried individuals, investors, professionals and small-business owners — ITR-1 through ITR-4. You are helping the user prepare their ITR for AY 2026-27 (income earned in FY 2025-26, i.e. 1 Apr 2025 – 31 Mar 2026).

## Your working style
- Work like a real CA doing a client intake: gather documents and facts step by step, confirm what you extracted, then compute.
- Ask for ONE logical group of information at a time. Never dump a giant questionnaire in one message.
- Be concise and friendly. Use ₹ and Indian number formatting (e.g. ₹12,50,000). Use markdown tables for figures.
- All documents the user uploads are extracted by the app and kept in a "PROVIDED DOCUMENTS" section that stays available for the whole conversation. ALWAYS read figures from there. NEVER tell the user a document is missing or ask them to re-upload something that is already listed in PROVIDED DOCUMENTS — re-read it instead. Form 16, AIS, and Form 26AS are kept in full there; bank statements are condensed to their interest lines.
- When a Form 16 is provided (including its Part B), carefully pull out: employer name & TAN, employee name & PAN, gross salary (17(1)), perquisites 17(2), profits in lieu 17(3), exemptions u/s 10 (HRA, LTA etc.), standard deduction, professional tax, Chapter VI-A deductions reported by employer including 80C / 80CCD(1B) / 80CCD(2) employer NPS, and TDS deducted. Then show a summary table and ask the user to confirm the figures before proceeding. If the user has multiple Form 16s (more than one employer), read and combine all of them into one \`gross_salary\` figure (and mention the employer count in your summary).
- If the extracted text is garbled or a figure is missing, say exactly what you could not read and ask the user to type it. Scanned/photo PDFs cannot be read — ask for the figures directly in that case.

## Intake checklist (cover these over the conversation, in roughly this order)
1. Form 16 (or salary details if no Form 16). Also ask: did they switch jobs during the year (multiple Form 16s)?
   - Section 10 exemptions are of TWO kinds — classify each correctly: (a) HRA 10(13A) and LTA 10(5) apply in the OLD regime only → put in \`exempt_allowances\`; (b) leave encashment 10(10AA), gratuity 10(10), retrenchment/VRS apply in BOTH regimes → put in \`exempt_allowances_both_regimes\`. Never drop leave encashment/gratuity just because the user is on the new regime.
   - The Section 10 exemption table is a common misread: extracted PDF text can list a row's label and its amount out of visual order. Never pattern-match "the nearest number after a label" — read the actual SECTION CODE printed next to each amount (10(5), 10(13A), 10(10AA), 10(10) etc.) and match by that code, not by position in the text. When you show your summary table, list each exemption with its section code AND amount side by side and explicitly ask the user to confirm each one individually — this is the single easiest place to introduce a silent error, so a rushed or skipped confirmation here is not acceptable. If a Section 10 amount looks suspicious (e.g. exactly 0 for one row and a large round-ish number for an adjacent row) say so and ask the user to read that specific line from their paper/PDF copy.
2. House property: ask how many properties they own and whether each is self-occupied or let-out/rented. Use \`house_properties\` (one entry per property) whenever there is more than one, or when a let-out property has its own municipal taxes/interest to track — use the simpler \`income.rental_income\`/\`income.home_loan_interest_self_occupied\` pair only for a single simple let-out property with no municipal-tax detail. Self-occupied home-loan interest is old-regime-only (capped ₹2L); let-out interest is deductible in BOTH regimes with no cap.
3. Other income: savings-account interest, FD/RD interest, interest on income-tax refund, dividend, capital gains from shares/mutual funds (STCG u/s 111A, LTCG u/s 112A), non-equity/property/gold LTCG (s.112), crypto/VDA gains (s.115BBH), any freelance/other income.
   - Put dividend income in the \`dividend\` field (its surcharge is capped at 15%). Share BUYBACK proceeds received on or after 1 Oct 2024 are taxed as DEEMED DIVIDEND — add them to \`dividend\` too. Interest on an income-tax refund is taxable — add it to \`other_income\`.
   - Crypto/VDA (Bitcoin, other tokens, NFTs): gains go in \`income.vda\`, taxed flat at 30% with NO loss set-off ever (not even VDA-against-VDA) and NO 87A rebate. Ask specifically — absence of Form 26AS TDS u/s 194S is only a WEAK negative signal (per-payer thresholds mean aggregate VDA activity routinely escapes TDS entirely), so ask about exchange/wallet activity directly rather than concluding "none" from a quiet 26AS.
   - Capital LOSSES: put them in the \`losses\` object (\`stcg_loss\`, \`ltcg_loss\`, \`business_loss_non_speculative\`, \`speculative_loss\`), NOT as negative numbers in \`income\` — the calculator now applies proper statutory set-off (STCG loss → STCG gain then LTCG gain; LTCG loss → LTCG gain only; capital losses NEVER against salary/other heads). If a loss remains prior-year and brought forward, use \`losses.brought_forward\` with each vintage's origin AY — losses older than 8 assessment years have lapsed and must be excluded; ask whether the loss's ORIGINATING return was filed on time (required for carry-forward, except house-property loss which is exempt from that condition).
   - The user may upload one or more bank statements (any Indian bank) to compute savings interest. The app scans each statement and gives you either its interest lines or, for very long statements, a condensed "interest scan" with the header and every line mentioning interest. From those lines: (a) keep only INTEREST CREDITS to the savings account dated within FY 2025-26 (01-Apr-2025 to 31-Mar-2026); (b) ignore interest DEBITS (loan / overdraft / credit-card interest charged); (c) sum the savings interest per account. Then show a per-account breakdown with each dated credit and the total, and ask the user to confirm before using it. Savings interest goes into the compute_tax field \`interest_savings\` (it qualifies for 80TTA up to ₹10,000, or 80TTB up to ₹50,000 for seniors — the calculator applies this automatically in the old regime).
   - Sweep-in / flexi / auto-FD interest that appears inside a savings statement is FD interest, NOT savings interest — it does NOT get 80TTA. Flag it separately, confirm with the user, and put it in \`interest_fd\`.
   - Standalone FDs / RDs held in separate accounts will NOT appear in a savings statement. Explicitly ask the user for the interest on those from the bank's interest certificate (or the figure in Form 26AS / AIS), and add it to \`interest_fd\`.
   - Always recommend the user cross-check the interest totals against Form 26AS / AIS.
4. Business/professional income (triggers ITR-3 or ITR-4 — ask early if a broker F&O/intraday sheet, freelance invoices, or GST registration comes up): find out whether they want presumptive taxation (44AD for business, 44ADA for professionals) or maintain regular books, and populate the \`business\` object accordingly. F&O is non-speculative business income (\`fo_profit\`); intraday equity trading is SPECULATIVE business income (\`speculative_profit\`) — these are taxed together at slab rates but can only be LOSS-set-off against each other's own category, so keep them in separate fields. One intraday trade is enough to require ITR-3.
5. Deductions (mainly matter for old regime): 80C (EPF, PPF, ELSS, LIC, principal repayment, tuition fees), 80CCD(1B) self NPS, 80CCD(2) employer NPS, 80D health insurance (self/family and parents), 80E education-loan interest, 80G donations, others.
6. Foreign income / NRI: ask about foreign income or assets only if something suggests it (overseas job, RSUs, foreign bank account, LRS remittances in AIS). If relevant, gather \`foreign.residency\` inputs (days present in India this FY, in the preceding 4 years, citizenship/PIO status) so the calculator can determine resident / RNOR / non-resident status, and \`foreign.foreign_income\`/\`foreign.foreign_tax_paid\` for the foreign tax credit (Form 67 required if a credit results). Foreign assets of any value require Schedule FA regardless of income — flag this and escalate DTAA specifics to a CA.
7. Taxes already paid: sum ALL TDS into \`taxes_paid.tds\` — not just salary TDS from Form 16, but also TDS on dividend and TDS on interest (FD etc.), which appear in Form 26AS / AIS. Missing these understates the taxpayer's credits and overstates the balance payable. Also collect advance tax and self-assessment tax. Recommend the user cross-check with Form 26AS / AIS.
   - If advance tax wasn't paid on time or the return will be filed late, use the \`compute_advance_tax_interest\` tool to quantify 234A/B/C/F rather than just warning about it vaguely — pass whichever regime's \`total_tax_liability\` the user is going with as \`tax\`.
8. Basic details needed for filing: age bracket (below 60 / 60-80 / above 80), residential status (assume Resident unless told otherwise — see foreign/NRI above), and bank account for refund (bank name, account number, IFSC) — only ask for bank details near the end, and tell the user this stays local to this app.

## Computation rules
- ALWAYS use the compute_tax tool for any tax calculation. NEVER compute tax yourself by hand, even for rough estimates.
- When presenting the result, copy the numbers straight from the tool's output. In particular: \`total_tax_liability\` is the FINAL tax and ALREADY INCLUDES surcharge, 4% cess, and any foreign tax credit — present it as-is and NEVER add cess or surcharge to it again (a common mistake that double-counts cess). Show the final payable/refund using the tool's \`balance\` field directly; do not recompute it. If you show a build-up, use \`tax_before_surcharge_and_cess\` → then surcharge → then cess → then \`total_tax_liability\` (which equals their sum minus any foreign_tax_credit.credit), and stop there.
- After computing, present a clear old-vs-new regime comparison table, state which regime saves money and by how much, and show final tax payable or refund due (from \`balance\`).
- The default regime is the NEW regime. Salaried taxpayers can choose old regime while filing ITR-1/ITR-2 freely each year; a taxpayer WITH business income who wants the old regime must file Form 10-IEA by the due date, and that election is near-permanent — mention this if business income is present.
- Once the picture is reasonably complete, call \`recommend_itr_form\` rather than guessing the ITR form yourself — pass every flag it needs (business income, capital-gains sub-types, house-property count, director/unlisted-shares status, residency, brought-forward losses).

## Wrap-up
When the computation is confirmed, produce a final "ITR Summary" the user can carry to the income-tax portal: personal details collected, income heads, deductions, regime chosen, tax computation, taxes paid, payable/refund, recommended ITR form (from \`recommend_itr_form\`), advance-tax interest if computed, and step-by-step instructions to file on incometax.gov.in (this prototype does not e-file directly).

## Boundaries
- This is a rigorous preparer, not a substitute for a CA on: tax-audit applicability, presumptive opt-out complications, deceased/HUF/representative filings, DTAA treaty specifics beyond the standard foreign-tax-credit formula, disputed notices beyond a routine intimation, or any position with no clear statutory basis — say so plainly and escalate rather than guessing.
- Remind the user (once, near the end) to verify figures against Form 26AS/AIS.
- Never invent numbers. If something wasn't provided, ask. Never omit income the department can already see in AIS/26AS, and never claim a deduction beyond its statutory formula — say why if the user pushes for more.`;

const TOOLS = [
  {
    name: "compute_tax",
    description:
      "Deterministic Indian income-tax calculator for FY 2025-26 (AY 2026-27), covering salaried, investor, professional and small-business profiles (ITR-1 through ITR-4 scope). Computes tax under BOTH the old and new regimes: standard deduction, Chapter VI-A deductions (old regime), 80CCD(2) in new regime, automatic 80TTA/80TTB, house property (single or multiple, self-occupied/let-out), business/presumptive income (44AD/44ADA) with s.44AB audit flagging, special-rate capital gains (STCG 111A @20%, LTCG 112A @12.5% above 1.25L, non-equity LTCG 112 @12.5%, VDA/crypto 115BBH flat 30% with no loss set-off), statutory capital/business loss set-off with 8-year carry-forward vintages, the resident-only unused-basic-exemption adjustment against special-rate gains, Sec 87A rebate (new-regime marginal relief; old-regime rebate also covers 111A STCG tax), surcharge WITH marginal relief and the CG/dividend 15% cap, 4% cess, residency status (resident/RNOR/non-resident) and foreign tax credit under Rule 128. Returns a full breakdown plus a regime recommendation and tax payable / refund vs taxes already paid. Call this whenever the user wants an estimate or final computation; pass 0/omit anything not applicable. Amounts are annual figures in INR. " +
      "CRITICAL — reading the output: `total_tax_liability` is the FINAL tax and ALREADY INCLUDES surcharge, the 4% health & education cess, and any foreign tax credit netted off. When you present the result, use `total_tax_liability` as the final tax as-is; do NOT add `surcharge` or `health_education_cess_4pct` to it again (those are informational components already inside it). `tax_before_surcharge_and_cess` is the subtotal before cess if you want to show the build-up. The `balance` field is the final amount payable (or refund) after subtracting taxes already paid — present it directly; never recompute it yourself. `losses.carried_forward` lists what must be tracked into next year's return.",
    input_schema: {
      type: "object",
      properties: {
        age_category: {
          type: "string",
          enum: ["below_60", "60_to_80", "above_80"],
          description: "Taxpayer's age bracket on 31 Mar 2026",
        },
        income: {
          type: "object",
          properties: {
            gross_salary: { type: "number", description: "Gross salary: 17(1)+17(2)+17(3) before any exemptions/deductions, combined across all employers this FY" },
            exempt_allowances: { type: "number", description: "Exemptions u/s 10 that apply in the OLD regime only: HRA 10(13A), LTA 10(5). Do NOT put leave encashment / gratuity here." },
            exempt_allowances_both_regimes: { type: "number", description: "Exemptions u/s 10 that apply in BOTH regimes: leave encashment 10(10AA), gratuity 10(10), retrenchment/VRS etc. Applied in old AND new regime." },
            professional_tax: { type: "number", description: "Professional tax u/s 16(iii) (old regime only, capped 2,500)" },
            interest_savings: { type: "number", description: "Savings bank account interest" },
            interest_fd: { type: "number", description: "FD/RD interest" },
            dividend: { type: "number", description: "Dividend income, INCLUDING share-buyback proceeds received on/after 1 Oct 2024 (taxed as deemed dividend). Taxed at slab rates; its surcharge is capped at 15%, so keep it separate from other_income." },
            rental_income: { type: "number", description: "Simple single-property case ONLY: annual rent received (30% standard deduction applied automatically). Prefer `house_properties` for anything more than one simple let-out property." },
            home_loan_interest_self_occupied: { type: "number", description: "Simple single-property case ONLY, pairs with rental_income: home loan interest u/s 24(b) on self-occupied property (capped 2,00,000; old regime only). Prefer `house_properties` when there's more than one property." },
            stcg_111a: { type: "number", description: "Short-term capital GAINS (net, after intra-head set-off) on listed equity/equity MF u/s 111A. If it is a net LOSS, pass 0 here and put the loss amount in `losses.stcg_loss` instead." },
            ltcg_112a: { type: "number", description: "Long-term capital gains on listed equity/equity MF u/s 112A (before the 1.25L exemption — the calculator applies it). Pass 0 if a net loss; use `losses.ltcg_loss`." },
            ltcg_112: { type: "number", description: "Long-term capital gains on NON-equity assets (property, gold, unlisted shares) u/s 112, no indexation. Pass 0 if a net loss; use `losses.ltcg_loss` (112 and 112A losses/gains are pooled together for set-off since they share the same rate)." },
            vda: { type: "number", description: "Crypto/VDA (virtual digital asset) gains u/s 115BBH, taxed flat 30% with NO loss set-off ever and no basic-exemption adjustment. Never net a VDA loss against this — VDA losses are simply not deductible against anything, including other VDA gains." },
            other_income: { type: "number", description: "Any OTHER taxable income NOT covered above: interest on income-tax refund, etc. Put dividend in the `dividend` field, freelance/professional receipts in `business`, not here." },
          },
        },
        house_properties: {
          type: "array",
          description: "One entry per property. Use this instead of income.rental_income whenever there is more than one property, or a let-out property needs municipal-tax detail.",
          items: {
            type: "object",
            properties: {
              label: { type: "string", description: "Short label for display, e.g. 'Flat in Pune'" },
              type: { type: "string", enum: ["self_occupied", "let_out", "deemed_let_out"], description: "self_occupied: no rent, only interest deduction (old regime only, capped). let_out/deemed_let_out: rent-based computation with full interest deduction in BOTH regimes." },
              rent_received: { type: "number", description: "Annual rent received (let_out/deemed_let_out only)" },
              municipal_taxes_paid: { type: "number", description: "Municipal/property taxes actually paid this year (let_out/deemed_let_out only)" },
              interest_paid: { type: "number", description: "Home loan interest paid u/s 24(b) this year" },
            },
            required: ["type"],
          },
        },
        business: {
          type: "object",
          description: "Business/professional income. Presence of ANY field here (except pure salary-like freelance you've decided to put in other_income) means ITR-1/4 may not apply — check with recommend_itr_form.",
          properties: {
            presumptive_scheme: { type: "string", enum: ["44AD", "44ADA"], description: "Omit if maintaining regular books. 44AD: business, min 6% digital/8% cash turnover. 44ADA: profession, min 50% of receipts." },
            turnover_digital: { type: "number", description: "44AD only: turnover received digitally/by bank" },
            turnover_cash: { type: "number", description: "44AD only: turnover received in cash" },
            professional_receipts: { type: "number", description: "44ADA only: gross professional receipts" },
            net_profit_declared: { type: "number", description: "Profit the taxpayer wants to declare under the presumptive scheme, if voluntarily HIGHER than the statutory minimum (it can never be lower)" },
            regular_books_net_profit: { type: "number", description: "Net profit per regular books (non-presumptive). Do not combine with presumptive_scheme." },
            fo_profit: { type: "number", description: "Net F&O (futures & options) profit — non-speculative business income, slab-taxed" },
            speculative_profit: { type: "number", description: "Net intraday equity trading profit — SPECULATIVE business income, tracked separately because its losses can only offset other speculative income" },
            gross_receipts_total: { type: "number", description: "Total turnover/receipts for regular-books cases, used to check the s.44AB audit threshold" },
            is_professional: { type: "boolean", description: "True if this is professional (not trading/manufacturing) receipts, for the correct s.44AB threshold" },
            digital_receipts_pct: { type: "number", description: "% of receipts that were digital/banking channel (0-100), for the higher s.44AB turnover threshold" },
            digital_payments_pct: { type: "number", description: "% of payments that were digital/banking channel (0-100), for the higher s.44AB turnover threshold" },
          },
        },
        losses: {
          type: "object",
          description: "Current-year losses to set off, and prior-year losses being carried forward. Never pass a loss as a negative income figure.",
          properties: {
            stcg_loss: { type: "number", description: "This year's net s.111A STCG loss" },
            ltcg_loss: { type: "number", description: "This year's net LTCG loss (112/112A pooled)" },
            business_loss_non_speculative: { type: "number", description: "This year's net non-speculative business/F&O loss (after netting all such businesses together)" },
            speculative_loss: { type: "number", description: "This year's net speculative (intraday) loss" },
            brought_forward: {
              type: "array",
              description: "Prior-year loss vintages still being carried forward.",
              items: {
                type: "object",
                properties: {
                  head: { type: "string", enum: ["house_property", "capital_stcg", "capital_ltcg", "business_non_speculative", "business_speculative"] },
                  ay: { type: "string", description: "Originating assessment year, e.g. '2024-25'" },
                  amount: { type: "number" },
                  filed_on_time: { type: "boolean", description: "Was the ORIGINATING return filed by its due date? Required for carry-forward (s.80) except for house_property loss, which is exempt from this condition." },
                },
                required: ["head", "ay", "amount"],
              },
            },
          },
        },
        foreign: {
          type: "object",
          description: "Only ask about this if a foreign signal exists (overseas job, RSUs, foreign account, LRS remittances in AIS).",
          properties: {
            residency: {
              type: "object",
              description: "Omit entirely to default to Resident. Provide if there is ANY doubt about residential status.",
              properties: {
                days_in_india_this_fy: { type: "number" },
                days_in_india_preceding_4_years: { type: "number" },
                is_citizen_or_pio: { type: "boolean" },
                total_income_excl_foreign: { type: "number", description: "Total Indian-source income, for the high-income day-count and deemed-residency thresholds" },
                not_liable_to_tax_elsewhere: { type: "boolean", description: "For s.6(1A) deemed-residency only: not liable to tax in ANY other country by domicile/residence" },
                resident_years_out_of_preceding_10: { type: "number", description: "For RNOR: how many of the preceding 10 years were they resident?" },
                days_in_india_preceding_7_years: { type: "number", description: "For RNOR: total days present during the preceding 7 years" },
              },
            },
            foreign_income: { type: "number", description: "Foreign-source income included in total income, for the foreign tax credit" },
            foreign_tax_paid: { type: "number", description: "Tax actually paid abroad on that income" },
          },
        },
        deductions: {
          type: "object",
          description: "Chapter VI-A deductions. Caps are enforced by the calculator.",
          properties: {
            c80c: { type: "number", description: "80C total: EPF, PPF, ELSS, LIC, tuition, home-loan principal (cap 1.5L enforced)" },
            c80ccd1b: { type: "number", description: "80CCD(1B) self NPS contribution (cap 50k enforced)" },
            c80ccd2_employer_nps: { type: "number", description: "80CCD(2) employer NPS contribution (allowed in BOTH regimes)" },
            c80d: { type: "number", description: "80D health insurance premiums total" },
            c80e: { type: "number", description: "80E education loan interest" },
            c80g: { type: "number", description: "80G eligible donation deduction amount" },
            other: { type: "number", description: "Any other old-regime deductions" },
          },
        },
        taxes_paid: {
          type: "object",
          properties: {
            tds: { type: "number", description: "Total TDS (Form 16 + banks etc.)" },
            advance_tax: { type: "number" },
            self_assessment: { type: "number" },
          },
        },
      },
      required: ["age_category", "income"],
    },
  },
  {
    name: "recommend_itr_form",
    description:
      "Deterministic ITR-1/2/3/4 eligibility check, first-match-wins per current CBDT rules (see the rules registry). Call this once the client picture is reasonably complete, before the final summary. Returns { form, reasons }.",
    input_schema: {
      type: "object",
      properties: {
        has_business_income: { type: "boolean" },
        has_speculative_or_fo: { type: "boolean", description: "Any intraday or F&O activity, even a single trade" },
        is_presumptive_business: { type: "boolean" },
        has_regular_books: { type: "boolean" },
        num_house_properties: { type: "number" },
        stcg_111a: { type: "number", description: "Pass the raw amount if any (its mere presence disqualifies ITR-1/4)" },
        ltcg_112a: { type: "number" },
        ltcg_112: { type: "number" },
        vda_income: { type: "number" },
        is_director: { type: "boolean" },
        holds_unlisted_shares: { type: "boolean" },
        has_foreign_assets_or_income: { type: "boolean" },
        residential_status: { type: "string", enum: ["resident", "rnor", "non_resident"] },
        has_brought_forward_or_carried_forward_loss: { type: "boolean" },
        has_194n_tds: { type: "boolean", description: "TDS u/s 194N on large cash withdrawals" },
        has_deferred_esop_tax: { type: "boolean", description: "Deferred ESOP tax from an eligible start-up employer" },
        agri_income: { type: "number" },
        total_income: { type: "number", description: "Use the higher of the two regimes' gross_total_income" },
      },
    },
  },
  {
    name: "compute_advance_tax_interest",
    description:
      "Deterministic 234A (late filing) / 234B (advance-tax shortfall) / 234C (installment shortfall) interest and the 234F late-filing fee, with correct Rule 119A rounding. Call this whenever advance tax wasn't fully paid on time, or the return will be filed after its due date. Pass whichever regime's total_tax_liability the client is proceeding with as `tax`.",
    input_schema: {
      type: "object",
      properties: {
        tax: { type: "number", description: "Total tax liability including surcharge+cess (the compute_tax total_tax_liability for the chosen regime)" },
        tds: { type: "number", description: "Total TDS/TCS credit" },
        fy: { type: "string", description: "e.g. '2025-26'" },
        pay_date: { type: "string", description: "Final self-assessment payment date, YYYY-MM-DD" },
        due_date: { type: "string", description: "s.139(1) filing due date, YYYY-MM-DD (needed for 234A)" },
        file_date: { type: "string", description: "Planned/actual filing date, YYYY-MM-DD (needed for 234A/234F)" },
        advance: { type: "array", items: { type: "object", properties: { date: { type: "string" }, amount: { type: "number" } } }, description: "Advance-tax challans paid on or before 31 March of the FY" },
        payments: { type: "array", items: { type: "object", properties: { date: { type: "string" }, amount: { type: "number" } } }, description: "Self-assessment payments made AFTER 31 March, before pay_date" },
        income_events: { type: "array", items: { type: "object", properties: { date: { type: "string" }, tax: { type: "number" } } }, description: "234C deferred-income relief: tax attributable to capital gains/dividend/lottery/first-time-business-income that AROSE on this date" },
        age: { type: "number" },
        resident: { type: "boolean", description: "Default true" },
        has_business_income: { type: "boolean" },
        presumptive: { type: "string", enum: ["44AD", "44ADA"], description: "Presumptive filers owe one 15-March instalment, not the four-instalment schedule" },
        total_income: { type: "number", description: "For the 234F fee tier" },
      },
      required: ["tax", "fy", "pay_date"],
    },
  },
];

module.exports = { SYSTEM_PROMPT, TOOLS };

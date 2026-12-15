# AGENTS.md

Facts about this repository that tools and contributors can rely on.

## Every invoice is created as a Workday draft

This agent never submits an invoice for approval or payment. `buildSubmitInvoiceData` in `src/lib/workday.ts` always sends `Submit: false`, and it is the only place the `Submit` flag is set. `Submit_Supplier_Invoice` and `Submit_Supplier_Invoice_Adjustment` are the only Workday writes, and the first attempt and every repair retry of both build their payload through `buildSubmitInvoiceData` (the adjustment payload is that same data, renamed field by field in `toSupplierInvoiceAdjustmentData`, so it carries the same `Submit: false`). Each invoice and each credit adjustment lands in Workday as a draft.

A change that sets `Submit: true` or adds another submit path changes this and should be called out in its PR.

### AP reviews every draft, and what the draft guarantee does not cover

- AP reviews every invoice before submitting it. That is a standing team process and applies to every invoice this agent creates. The code does not enforce it: AP can submit a draft without reading it.
- A supplier resend can overwrite AP's edits. The resend path calls `submitSupplierInvoiceUpdate` on a Draft, unpaid, uncancelled invoice and replaces its lines, so a fix AP made by hand can be lost and AP may have to correct the same defect again. `agent-invoice-scoring` describes this ("A resend update still overwrites AP edits on a Draft invoice") and `invoice-attachment-clustering` covers the resend flow.

AP's review is a backstop, not a substitute for checks in the code. Do not rely on it to catch defects the code can check: invoice notes and checks should stand on their own, and a draft alone does not guarantee that a correction AP makes survives a resend. Notes on the invoice must describe what was actually submitted, because AP relies on them. Fallback labels come from the payload Workday accepted. Review notes are built before submit, so keep their claims true even if a repair retry changes the line.

### Reimbursement packets and the default supplier

A reimbursement packet is invoiced to the payee the form names (a credential after the name, a missing middle name or initial, and name order are ignored when matching a supplier, but first and last name must agree and a second matching supplier stops the packet), for the form's Amount to Pay, and never to the supplier on a folio or receipt. When the payee or the approved amount cannot be picked confidently, no invoice is created and the run posts a manual-entry message to Slack. `submitNewSupplierInvoice` takes `keepSupplier` for these invoices, which disables the repair retry on the default supplier (`WORKDAY_DEFAULT_SUPPLIER_WID`) so a payment to a person is never moved to a generic supplier. Details are in `integrations-and-external-contracts` ("Expense reimbursement packets").

### Credit memos are booked as Supplier Invoice Adjustments

A credit memo is never booked as a regular supplier invoice with a negative total (AP direction: "Credits should be an adjustment against the original. If it is not listed, it should still be a credit adjustment."). `detectCreditMemo` in `src/lib/credit_memo.ts` recognizes one from its title, or from a negative amount due whose lines agree; an ordinary invoice with a stray minus or a discount line stays an invoice. A credit memo goes to `Submit_Supplier_Invoice_Adjustment` with `Increase_Liability: false`, positive amounts, and the reason in `WORKDAY_CREDIT_ADJUSTMENT_REASON_ID`; with no reason configured nothing is written and the run posts a manual-entry message to Slack. The original invoice is linked only when the credit memo or the Intercom notes name it and exactly one live invoice of the same supplier matches; otherwise the adjustment is created unlinked and the Workday note and the Slack line say so. Details are in `integrations-and-external-contracts` ("Credit memos").

## Where the rules live

Detailed behavior (amount alignment, PO line matching, repair retries, Workday contracts) is documented in the skills under `.agents/skills/`. Read the relevant skill before changing that area, and update it in the same PR:

- `integrations-and-external-contracts`: HTTP APIs, Workday invoice lines, amounts, memos, fallbacks and repair retries
- `data-and-state-changes`: Postgres schema, documents table, cached Workday reference IDs
- `invoice-attachment-clustering`: attachment classification and resend dedupe
- `infra-and-runtime`: `template.yml`, Lambda retries and timeouts
- `agent-invoice-scoring`: scoring finance-agent invoices against what AP saved

## Checks

- `npx tsc --noEmit`
- `npx jest --ci`

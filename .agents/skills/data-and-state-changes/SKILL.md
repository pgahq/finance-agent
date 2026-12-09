---
name: data-and-state-changes
description: >-
  Cold-start Postgres schema init, documents RAG table migrations, and cached
  Workday reference IDs for finance-agent. Use when changing DocumentType,
  documents CHECK constraints, getDatabaseConnection schema setup, pgvector
  indexes, debugging documents_type_check / schema init Lambda failures, cache
  prune in syncDataSource, companyReferenceId / exact reference ID lookup,
  cache_companies SOAP Get_Workday_Companies, financeAgentAliases,
  findCompanies billed-name search, company address tags, email short codes
  such as 912, or cache_suppliers Workday Supplier IDs (S-XXXXXX,
  metadata.supplierId) and the supplier re-sync backfill.
---

# Data and state changes

## Cold-start schema init

`getDatabaseConnection` in `src/lib/database.ts`:

1. Enable `vector`
2. `CREATE TABLE IF NOT EXISTS documents`
3. Create indexes
4. Recreate `documents_type_check` via `migrateDocumentsTypeCheck`

`CREATE TABLE IF NOT EXISTS` does not alter existing tables. Type allowlist
changes must go through the migration helper.

`conversation_supplier_invoices` (conversation resend registry: conversation
plus normalized supplier invoice number → Workday invoice WID/number,
real resolved supplier WID (null when only the default supplier resolved),
`last_processed_received_at` watermark — newest document or conversation
message time already considered for that invoice, whether it was applied or
judged not new; it only moves forward) is created the same way in `getDatabaseConnection`.
Its `UNIQUE (conversation_id, supplier_invoice_number)` constraint is the
lookup index; do not add a second index on those columns. `document_kind` (`invoice` default, or `credit_adjustment`) says whether `workday_invoice_wid` is a Supplier Invoice or a credit memo booked as a Supplier Invoice Adjustment; it is added to existing tables with `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` after the `CREATE TABLE`, and it decides which Workday status read the resend check uses. `booked_supplier_wid` (nullable, added the same way) is the supplier Workday booked the document on, which a matched PO can set to a different one than `supplier_wid` (the supplier matched from the document); the empty string means the default supplier (also when a retry moved the write there, on create and on resend update) and NULL an older row. For an older regular-invoice row a credit reads the supplier from the Workday invoice (`getSupplierInvoiceSupplierWid`); one that cannot be read counts as a different supplier, so AP is asked to look and not to cancel anything. A credit compares its booked supplier with it, so another supplier's document under the same number is never treated as the credit's duplicate, replacement, or something for AP to cancel. Reads/writes go through
`src/lib/conversation_invoices.ts`, keyed by `normalizeClusterInvoiceNumber` of the invoice number printed on the document (never a generated submit value).
Concurrent runs are serialized by `conversation_invoice_claims` (primary key
conversation plus number, `claim_token`, `claimed_at`; a claim older than 15
minutes can be taken over), claimed before the registry read and released by
token afterwards.

`conversation_generated_invoice_numbers` (primary key conversation, supplier
WID, `assigned_number`; `UNIQUE (conversation_id, supplier_wid, document_hash)`;
`base_number` the first candidate (the invoice-date number), `document_hash`
SHA-256 of the document, `amount_due` normalized printed amount used to flag a
suffixed resend, `contested` set on the row of a number a sibling tried to take,
`workday_invoice_wid`, `event_last_day` the ISO last day of the event a reimbursement claims, added by `ADD COLUMN IF NOT EXISTS` and used to find the same claim in other conversations; `statement_date` the ISO date of the statement a statement-series number was reserved for, also added by `ADD COLUMN IF NOT EXISTS`, so a later copy of that statement is told apart from another statement of the same account and month) reserves agent-generated supplier invoice numbers. The cross-conversation lookup (`findGeneratedNumberHoldersAcrossConversations`) is served by indexes on `(supplier_wid, base_number)`, `(supplier_wid, event_last_day)` and `(supplier_wid, document_hash)`, built at cold start by `ensureConcurrentIndex` with `CREATE INDEX CONCURRENTLY IF NOT EXISTS`, so invoice writes are not blocked. A build that fails leaves an invalid index; the next start drops it and rebuilds it, and a failed build never stops startup. The validity check, the drop and the build for one index run on a single connection under a session advisory lock (`pg_try_advisory_lock`), and a start that finds the lock taken skips that index, so two cold starts never drop an index the other just rebuilt. If the unlock fails or cannot be confirmed, the connection is discarded (`release(true)`) instead of returned to the pool, so a pooled session never keeps the lock.
`reserveGeneratedInvoiceNumber` takes ordered candidates (invoice-date number,
then service-date number) and inserts the first free one, then `-2`, `-3` on
the last candidate on conflict, so parallel sibling clusters never pick the same
number; a clash from a document that has a later candidate of its own marks the
holder's row `contested` (a clash that goes straight to a suffix does not, so the
holder never moves off a number whose `-2` sibling stays). A document hash
already reserved returns its earlier number whatever candidates this run
generated, with the clashed number named only while another row of the
conversation and supplier still holds it.
`settleGeneratedInvoiceNumber` renames a contested row (no Workday invoice yet)
to the holder's service-date number when that number is free.
`recordGeneratedInvoiceNumberInvoice` stores the Workday WID after create.
`findGeneratedInvoicesForDocument` finds the same document under another
supplier. It is created at cold start after the claims table, and the
`contested` column is added with `ADD COLUMN IF NOT EXISTS`.
`settleGeneratedInvoiceNumber` refuses to move a holder while a `-2`, `-3` suffix of its number exists, so a suffix keeps its base; a suffix inserted between that check and the update can still be stranded (best effort, no row lock). It also reports whether another row that started from the same default number has the same amount due, so the holder's note can say so. The row is reserved early in the run, before the model calls, so a run that throws or hits the Lambda timeout leaves a row with no `workday_invoice_wid`. It is not released: the error path cannot tell a run that never created an invoice from one that created it and failed to record it, and a retry of the same file reuses the row. A sibling that clashes with such an orphan takes its service-date number, and its note asks AP to rule out a resend of an invoice that may not exist. Conversations processed before this table existed have no rows.

`invoice_cluster_plans` (primary key `plan_id` plus `cluster_index`;
`conversation_id`, `file_names` JSONB, `status` pending/processing/done/failed,
`workday_invoice_wid`, `claimed_at`) records each grouped create-invoice
request's clusters before dispatch; each cluster run claims its row before any
work. Both tables are created at cold start next to the registry; rows are not
pruned yet.

Agent invoice scoring adds `agent_invoice_snapshots`, `agent_invoice_scores`,
and `cancel_labels` (DDL and indexes in `src/lib/database.ts`), created after
the cluster plans table, and the `agent_invoice_touches` view plus
`agent_invoice_touch_daily` table (`src/lib/touch_reporting.ts`), created by
`ensureTouchReporting` after the documents migration on the same client; a
failure there is logged and does not fail cold start. `agent_invoice_coverage_daily`
(one row per Central invoice creation day, rewritten by `ScoreDigest` from a
Workday query; `ensureCoverageReporting` in the same file) is created the same
way, and the same call adds its additive `automated` column to an older table (see
`agent-invoice-scoring`). `agent_invoice_status_checks`
(`src/lib/invoice_scores.ts`) and `agent_invoice_audit_posts`
(`src/score_digest.ts`) are created by the scoring jobs themselves, not at cold
start.
Write only through `src/lib/invoice_snapshots.ts` and
`src/lib/invoice_scores.ts`; the `agent-invoice-scoring` skill covers behavior.
None of them is pruned yet.

`agent_invoice_scores.jev_shadow` (JSONB, nullable) holds Jev's verdicts for the
audit (see `agent-invoice-scoring`). It is in `CREATE_AGENT_INVOICE_SCORES_TABLE`
for new databases and added to existing ones by
`ADD_AGENT_INVOICE_SCORES_JEV_SHADOW`, which runs right after the table create.
That block checks `information_schema` first so a warm cold start takes no lock,
and skips on `duplicate_column` if two cold starts race. The column is additive
and nullable, so rolling the code back leaves it unused. `upsertInvoiceScore`
writes it as the last parameter.

## Shared pool lifetime

The Postgres `Pool` is process-global. Do not close it after individual RAG
queries; concurrent tools share it. Use `closeDatabasePool` only in tests or
intentional shutdown paths.

## Document types

`DOCUMENT_TYPES` in `src/lib/database.ts` is the source of truth. The migration
includes existing unknown values in the CHECK constraint so orphan rows do not
block Lambda startup. Schema-init failures clear the pool so a later invocation
(next schedule, concurrent cold start, or the next processor Event invoke)
reruns the migration. Lambda async retries are disabled
(`MaximumRetryAttempts: 0` in `template.yml`). A
transaction-scoped advisory lock serializes the constraint DDL across concurrent
Lambda cold starts.

Do not delete production orphan rows from app code without an explicit ops decision.

`employee` documents cache rows from the **Worker Assignment For AP Agent** custom report. Metadata: `email` (exact assignee lookup on create-invoice), `active` (boolean from Workday `Active_Status` / terminated flag; missing treated as active for legacy rows), optional `name` (Full Legal Name), `preferredName`, and `employeeId`. Slack and Workday assignee notes use `preferredName`, then `name`. Inactive workers remain in the cache with `active: false`; assignee lookup ignores them. Populated by `cache_employees`, not WQL. Until the next cache run, existing rows have no `preferredName` and display legal name.

## Cache prune

`syncDataSource` does not delete by default. `pruneAbsent: true` deletes existing
rows of that type whose `workday_id` is missing from the incoming snapshot, and
only when `sourceTotal` equals `sourceFetchedCount` (Workday `total` matches the
raw fetched array, not Map size after duplicate IDs). Empty snapshots, missing
totals, and incomplete pulls skip prune and report `pruneSkipped` in Slack. Set
`pruneDryRun: true` (cost centers: `COST_CENTER_PRUNE_DRY_RUN=true`) to log
`absent` / `absentIds` without deleting. Cost-center cache passes
`requireCompleteTotal: true` into `executeWorkdayQuery`; other WQL callers do
not. Do not enable prune for windowed sources such as events.

## Exact reference ID lookup

`findDocumentsByReferenceId` exact-matches `metadata.code`, `metadata.referenceId`, and `metadata.companyReferenceId` across selected types. Company cache stores `companyReferenceId` from SOAP `Company_Reference_ID` (e.g. `912`). Do not use `companyID` or `company.id` — those are the 32-character Workday WID and match each other. Skip WID-shaped values and the company name. Embed the code in RAG content as `Company Reference ID`. Existing company rows need a recache before `912` lookup works.

Supplier cache (`cache_suppliers.ts`, WQL `suppliers1`) stores the Workday Supplier ID (`supplierID`, e.g. `S-001234`) as `metadata.supplierId` and embeds it in RAG content as `Supplier ID`. Read it with `textFromWqlValue` and skip WID-shaped values. When the incoming value is empty or WID-shaped, keep the stored `metadata.supplierId` (same idea as company addresses) so a sync never wipes it. `isUpdated` re-syncs a row when `lastUpdatedDateTime` or `supplierId` differs, so the first sync after this field shipped re-embeds every active supplier. That run can exceed the 900s `CacheSuppliersProcessor` timeout (it is not paged); batches of 50 commit as they go and later daily runs finish the backfill, or run `RefreshSuppliers` (paged at 500) once after deploy. Supplier ID hints from Intercom notes resolve only against `metadata.supplierId` by exact match, so an ID cannot resolve until its row has been backfilled. `findDocumentsByReferenceId` does not cover suppliers.

Supplier accepted currencies are not cached. `cache_suppliers` / `refresh_suppliers` select no currency field from `suppliers1`, and nothing here confirms that data source exposes one. The invoice currency check reads `Accepted_Currencies_Reference` live with Resource_Management `Get_Suppliers` by WID at submit time, only for a detected non-USD invoice (see `integrations-and-external-contracts`, "Invoice currency"), so a supplier updated mid-day is read as it is then and no sync or `isUpdated` change is needed. Do not add a currency field to the WQL query without checking the data source first; a wrong field name fails the whole supplier cache run.

Supplier documents also store `metadata.alternateNames`, `addresses`, `phones`, and `emails` as exact lists (the content lines are comma-joined, and names and addresses contain commas, so they cannot be split back reliably). `isUpdated` rewrites a row once when those lists are absent or changed; the content is unchanged, so that backfill re-embeds nothing. `findSuppliers` returns each hit's full `supplier` record instead of `content` and `metadata`, so the lists are sent once (`supplierRecordFromDocument` in `src/lib/supplier_match.ts`, which falls back to the content lines for rows not yet backfilled).

Supplier name evidence (`resolveSupplierByNameEvidence` in `invoice_enrichment.ts`, `findUniqueSupplierByNameEvidence` in `supplier_match.ts`) turns a model `not_found` into `found` (confidence 0.85, `update_invoice`) when no supplier is assigned and exactly one cached supplier's name or alternate name equals the remit-to company (the name that leads `printedSupplier.remitToAddress`, before any street or PO Box) or the printed supplier name with store numbers and "City ST" labels removed (the printed name splits on ` - ` or `|` only when a part was a location label, so "Pinehurst Resort - Pro Shop" stays whole). Equality uses `supplierNamesMatch` (same set of at least two distinctive words), so a branch's own address and phone need not be on the record. Never-guess rules: an address or phone match alone never counts (lockbox streets are shared); a remit-to-only match (the payee may be a factoring company or bank) also needs a distinctive word shared with the printed supplier name; a full 200-row candidate page counts as ambiguous; two suppliers matching any name, or remit-to and printed name pointing at different suppliers, stay `not_found`; the default supplier is excluded; a lookup failure keeps `not_found`. The result's note lists the evidence so AP can confirm.

Distinctive-word fallback (`findSupplierByDistinctiveWord` in `supplier_match.ts`, `findSuppliersByNameWord` in `database.ts`): when the exact-name check finds nothing, a printed-name word that identifies the business can still pick a supplier even though the rest of the printed name, the address, and the phone differ (SUPIN-470327: "MASEK ROCKY MOUNTAIN GOLF CARS" vs a Masek record with another name and address). `distinctiveNameWords` keeps words of at least 4 letters that are not legal suffixes, digits, or in the `GENERIC_NAME_WORDS` backstop (golf, club, course, cars, rocky, mountain, state and region names, and similar); with a branch label only the company part counts, never the city. The cache then counts each word as a whole word in primary and alternate supplier names only (never addresses or emails). A word on 25 or more suppliers is common and ignored. Only the first 4 distinctive words are searched (each is a full scan of the supplier cache). A supplier is picked (`found`, confidence 0.8, `update_invoice`, evidence names the word and the signal) only when exactly one supplier has a word that is on no other supplier, no other supplier matches as many printed words, and a second signal agrees: that word leads the printed company name and also leads the supplier's primary or an alternate name, or the printed phone (last 10 digits) is on the record. This stops a new supplier from being applied to a cached one that shares only a city, surname, or trade word. Two suppliers on one word, different suppliers on different words, a tie, or a missing second signal never pick; a shared or unconfirmed word on 5 or fewer suppliers lists them instead. The note text differs by path: exact-name matches say the branch address and phone need not match, word matches say the rest of the printed name, address, and phone need not match.

When no supplier is picked, `resolveSupplierByNameEvidence` also runs a name-only vector search (`queryDocuments`, printed company name alone, similarity at least 0.6, top 5; it never picks) and appends the combined word and name-search candidates, at most 5, to the supplier note as "Possible Workday suppliers the agent did not apply ... confirm before using one". Status stays `not_found` and the default supplier is still applied, so the note stays true to what was submitted. A failed name-only search or word lookup never blocks the invoice. The model prompt asks for a name-only `findSuppliers` query first. `findSuppliersTool` logs every result (`Find Suppliers Tool results:`), and the lookups log their candidates (`Supplier distinctive word lookup`, `Supplier name-only search`).

When a code has no exact metadata hit (or the token is not guaranteed exact), `searchDocumentsByTypes` ranks company, cost center, fund, LOB, and spend category by confidence. `pickTopReferenceMatch` treats the highest-confidence document as the object type for `resolveReferenceCode` and the email directory. Do not assign a type when two different types are nearly tied. Create/enrich company SOAP override uses exact metadata matches only (`confidence === 1`); do not submit an inexact similar neighbor as `Company_Reference_ID`. An LLM-supplied company WID is applied only when it matches an exact company from codes in the email body, or when the email has no codes (findCompanies-only). When the body is present, do not add `emailWorktags.company.extracted` or the model's `referenceId` to the lookup set unless that code appears in the body. Use extracted text only when there is no email body. Skip 4-digit calendar years (`19xx` / `20xx`), currency digit groups (`$1,912.00`), zip+4 fragments, and phone-number fragments so invoice amounts and contact data do not trigger lookups. Cap inexact embedding searches at `MAX_INEXACT_REFERENCE_LOOKUPS` per email. `resolveReferenceCode` / `findCachedReferenceMatches` rethrow similarity outages (do not treat an outage as "no match"). The email directory (`resolveReferenceCodesFromText`) keeps exact metadata rows when an inexact embedding fails; that failed code is listed as no cached match. Include empty-match rows in the prompt so the model sees codes the extractor found but the cache missed.

Do not dump all cached IDs into prompts. Extract candidate codes from the email, look up only those codes, and inject matches. A numeric code such as `912` may be a company, not a cost center — resolve across types before assigning. Use the highest-confidence match to decide the object type in the directory and `resolveReferenceCode`. Auto-select the invoice company only from a unique exact company hit.

`findCompanies` embeds billed company name or Company_Reference_ID only. Street, city, state, and ZIP are stripped from the query (`parseCompanySearchQuery` / `companyNameSearchQuery`) before embedding so a bill-to line such as `PGA JR. LEAGUE 100 Avenue of the Stars Palm Beach Gardens FL 33418` does not rank a similarly named affiliate. Peel city tokens only while at least two name tokens remain (unless the remainder is a house number or empty, which skips search). That keeps `PGA TOUR` instead of leftover `PGA`. Keep a one-word city peel when three or more name tokens remain (`PGA JR. LEAGUE Miami FL 33418` → `PGA JR. LEAGUE`); still restore that peel for shorter names so `PGA of America NY 10001` stays intact. Trailing state tokens must be USPS abbreviations; title-case `Co` is a company suffix, not Colorado. If peeling would drop the whole line and it did not start with a house number, keep the tokens before the state. Skip embedding when the remainder is a street address, a leftover house number, or a single org-stop token such as `PGA`, including after a street or PO Box strip (`PGA 100 Avenue of the Stars`). Pass bill-to in the separate `address` argument (or recover it as the stripped remainder). Company name search uses embedding similarity, plus a 1.0 only for exact `metadata.companyName`, `metadata.companyReferenceId`, or any `metadata.financeAgentAliases` value — not substring `LIKE` on content. Substring 1.0 would score every section whose legal name contains `PGA of America` above The Professional Golfers Association of America (`310`), whose legal name does not contain that phrase. Finance Agent aliases are External IDs on the company keyed to Integration System `FinanceAgent` (`WORKDAY_FINANCE_AGENT_SYSTEM_ID` overrides the System ID). Do not add aliases to `findDocumentsByReferenceId` (that path is short codes such as `912`, not nicknames). When address is present, `findCompanies` loads every cached company and tags house number plus distinctive street tokens, or PO Box, against `metadata.addressPrimary` and `metadata.publicAddresses` without reordering name results. Cache companies on that street that name search missed are appended so both signals are visible. ZIP / city / state alone never count as a street match. A single shared token such as `pga` is not enough (`100 PGA Tour Blvd` does not match `100 PGA Drive`). Two or more cache hits on the same street set `shared`; do not use ZIP/city to pick among them. Create-invoice submit does not auto-pick unique street over the LLM recommendation. Cache formatted addresses from SOAP `@Formatted_Address` (primary vs public usage flags). Store those address fields and `financeAgentAliases` on metadata and recache when name, reference ID, addresses, or aliases change. An empty alias list on a successful Get clears a removed nickname. Do not put the bill-to address in the embedding string. `findSuppliers` may still search by address.

Company cache is SOAP-only: `CacheCompanies` Event-invokes `CacheCompaniesProcessor`, which calls Financial Management `Get_Workday_Companies` (unfiltered, `Response_Filter.Count` 999, page only when `Total_Pages` is greater than 1; later pages reuse page 1 `As_Of_Entry_DateTime`). That Get returns catalog fields plus `Integration_ID_Data` `@System_ID=FinanceAgent`. Skip `Organization_Active` false. Empty `financeAgentAliases` on a successful Get clears nicknames; missing SOAP formatted addresses keep previously cached `addressPrimary` / `publicAddresses` instead of wiping streets. There is no companies WQL recache. If `Get_Workday_Companies` fails, skip the whole company sync and Slack — do not half-write aliases onto stale rows. A successful Get that reports companies (`Total_Results` or Company nodes) but parses none is the same fail-closed path, so a wrapper mismatch cannot look like an empty catalog. Quiet skip remains only when Workday itself returns none, or every returned node is inactive. Prune stays off: inactive orgs omitted from the snapshot keep their existing rows and aliases until a later prune or recache. The finance-agent ISU needs Get on `Get_Workday_Companies` (a separate Workday task from `Get_Payment_Terms` / `Get_Related_Worktags_for_Worktags` / `Submit_Supplier_Invoice`). That grant is unproven; without it production cache cannot refresh.

## When adding a new document type

1. Add it to `DOCUMENT_TYPES`
2. Wire the cache/RAG path that writes that type
3. Ensure the value fits `documents.type VARCHAR(20)`

## Cost center related LOB metadata

`cache_cost_centers` stores Workday related Line of Business worktags on existing `cost_center` documents (`metadata.relatedLob`). It does not add a document type. Lookup is by `metadata.code` / `workday_id` via `getCostCenterRelatedLobsByCodes`, not RAG. Cost center codes match with spaces or underscores (`CC-Building Services-PBG` and `CC-Building_Services-PBG`). RAG content is name + code only; a relatedLob-only rewrite updates metadata and keeps the existing embedding so an OpenAI 500 cannot block the cache.

Hybrid `findCostCenters` reranks via `rankCostCenterSearchResults`; inexact `resolveReferenceCode` cost-center hits use `adjustCostCenterSimilarity` plus the same non-DNU tie-break when adjusted confidence ties (`cost_center_match.ts`). Name or code starting with `zDNU` or `DNU` get a lower effective score unless the query is that explicit code or starts with `zDNU`/`DNU`. `searchDocuments` and `searchDocumentsByTypes` order by `similarity DESC, workday_id ASC`, so equal scores (the substring `LIKE` match scores exactly 1.0, and near-duplicate short documents such as payment terms round to the same value) come back in a fixed order. Hybrid `findPaymentTerms` reranks through `rankPaymentTermsSearchResults` the same way (see `integrations-and-external-contracts`, "Payment terms rule").

`documents` has no `UNIQUE` constraint on `(type, workday_id)`; `syncDataSource` (`src/lib/sync.ts`) keeps it that way in the normal path by inserting a new row only for an id absent from the existing cache, but does not prevent a duplicate row from an abnormal condition such as overlapping sync runs. `cachedPaymentTermsName` in `invoice_enrichment.ts` does not pick an arbitrary row when `getDocumentsByWorkdayIds` returns more than one for the same id: rows that normalize to the same `paymentTermsKey` (e.g. "Net 30" vs "NET 30") are treated as the same term, but any other disagreement — including one row parsing to an empty/invalid name — is treated as unavailable (see the payment terms fail-closed rule above).

`relatedLob` shape:

```ts
{
  requiredOnTransaction: boolean;
  defaultReferenceId: string | null;
  allowedReferenceIds: string[];
  defaultIds: { type: string; value: string }[];
  allowedIds: { type: string; value: string }[];
}
```

`defaultIds` / `allowedIds` keep SOAP `WID`, `Organization_Reference_ID`, and `Custom_Organization_Reference_ID`. Submit prefers `Organization_Reference_ID` (example `LOB-Building_Services`), then custom org id, then WID.

Source is Financial Management `Get_Related_Worktags_for_Worktags`. PGA Line of Business is a custom organization, so SOAP `Worktag_Type_ID` is typically `CUSTOM_ORGANIZATION_01` (or a WID plus Descriptor `Line of Business`), not `LINE_OF_BUSINESS`. Do not treat `CUSTOM_ORGANIZATION_02`–`10` as LOB. Allowed ids are `Organization_Reference_ID` / `Custom_Organization_Reference_ID` and often have no `LOB-` prefix (example: `Building Services` on `CC-Building Services-PBG`). Parse those as related LOB. `Related_Worktags_Data` is unbounded in the WSDL, so strong-soap returns an array; flatten `Related_Worktags_by_Type_Data` from each item. Lookup matches `metadata.code` / `workday_id` and treats space vs underscore in the cost center code as the same key.

Invoice line build fills a missing `lineOfBusinessId` from the related default, or from an allowed LOB only when exactly one non-fallback allowed value exists. Do not pick the first of several allowed LOBs at extract/submit time. `Default_Line_Of_Business` is used when related worktags do not yield a unique real LOB. When email coding includes both a cost center and a Line of Business, do not match that LOB against the full LOB catalog (`findLobs`). Keep the email LOB if it is in that cost center's related allowed/default set (including when ids differ only by an optional `LOB-` prefix). Otherwise use the related default, or the unique allowed value when there is no default. If several allowed values exist and there is no default, keep the email LOB until a validation retry. A validation retry that is already replacing the fallback LOB may use any allowed value. When Workday rejects a submitted Line of Business (`does not allow worktag values: Line of Business`), the first retry looks up related worktags for that cost center and swaps to the related default, or the first allowed LOB when there is no default — including when the rejected value is a real LOB, not only `Default_Line_Of_Business`. Keep a line whose current id already matches that related default. Do not omit Line of Business on that first retry. SOAP submit treats an existing related org/custom-org/WID worktag as Line of Business even without a `LOB-` prefix, and does not append the global fallback beside it. Event `Organization_Reference_ID` values are not Line of Business.

If `Get_Related_Worktags_for_Worktags` fails (including unauthorized), keep previously cached `relatedLob` metadata instead of writing `EMPTY_RELATED_LOB` over it. If the follow-up `getCostCenterRelatedLobsByCodes` read also fails, existing rows still keep their stored `relatedLob` (including when name/code changes); only new cost center inserts get `EMPTY_RELATED_LOB`. Do not Slack on every unauthorized cache run; log at debug. Required-LOB faults that also mention an unavailable cost center stay on the LOB retry path; they are not classified as a cost-center value error.

When Workday returns a related-worktag fault that requires Line of Business (`must also have a value: Line of Business`), retry as `worktag:lob` — even if another `Validation_Error` says the Cost Center is not available for the company. Do not send that combination to the validation-field classifier; it will pick `worktag:costCenter` and swap to the fallback cost center. If related fill and fallback LOB are already applied, do not omit Line of Business; surface the original required-LOB fault.

Empty cached `relatedLob` is not a hit. Retry loads related worktags live by cost center code and Workday id (`getCostCenterWorkdayIdsByCodes`, then `Get_Related_Worktags_for_Worktags`) and applies an allowed LOB to every line missing one. If that live call is not authorized, submit keeps the original validation error and does not replace it with the processing fault. If Workday rejects a Line of Business (`does not allow worktag values: Line of Business`), the same related-LOB lookup runs and the first retry replaces the rejected value with the related default, or the first allowed LOB when there is no default. Keep a line already on that related default. Do not omit Line of Business on that first retry.

Related-LOB cache and live submit lookup require the finance-agent ISU to have Get (Integration Permissions) on domain **Manage: Related Worktags** for Financial Management `Get_Related_Worktags_for_Worktags`. `Submit_Supplier_Invoice` is not enough. Without that grant, cache and live lookup soft-fail and only `FALLBACK_LOB_ID` / the original validation error remain.

docs\PHASE_5A_ARCHITECTURE.md

# Stage 5A — Customer Payments and Dues Architecture

**Document:** `docs/PHASE_5A_ARCHITECTURE.md`  
**Project:** Hisab — Miragpur Indane Gas Agency  
**Status:** Design locked from owner decisions (2026-11-30). **Implementation not started.**  
**Authority:** `docs/PHASE_5_MASTER_ARCHITECTURE.md` remains the Phase 5 specification. This document applies that specification to Stage 5A using the locked decisions in `docs/PHASE_5A_IMPLEMENTATION_READINESS.md` §10.  
**Timezone:** `Asia/Kolkata`  
**Money:** integer paise  
**Functions region:** `asia-south1`

Do not implement until this document is explicitly approved. Do not implement Phase 5B or later stages.

---

## 0. Locked decisions

| ID | Locked value |
|----|----------------|
| D1 | Admin-created customer payments post immediately. |
| D2 | Staff with `payments.create` may apply customer credit. That application stays `pending_approval` until an Admin approves it. No financial effects before approval. |
| D3 | Payment posting and customer-credit refunds are rejected when the destination `needsReconciliation === true`. |
| D4 | Receipts are an in-app printable page. Browser print / save as PDF only. No share URL and no WhatsApp. |
| D5 | No `payments` collection. A payment is `transactions/{id}` with `type: customer_payment`. |
| D6 | One running `customer_credit` obligation per registered customer. The originating payment records credit created. `creditApplications` are immutable. |
| D7 | Staff need `payments.create` and global `customers.view` for registered-customer dues and payments. The flag covers every registered customer. There is no per-customer assignment. Admin is unchanged. |
| D8 | Approvals handles `customer_payment` and `customer_credit_application` only. Extensible by `type`. Do not retrofit fund transfers or other existing types. |
| D9 | Business date uses `validateHisabBusinessDate`: opening date through today in Asia/Kolkata. No future dates. No ordinary pre-opening posting. |
| D10 | Published opening money receivables are valid allocation targets. |

### Preserved behavior

- Phase 5.0 opening and Phase 5F transfers, including fund-transfer reversal, stay as shipped.
- Godown sales and empty-cylinder returns still post immediately and do not enter this Approvals queue.
- Empty-cylinder obligations are never money obligations and are never allocation targets.
- Customer payments and credit applications are not revenue and not operating expenses.
- Cloud Functions are the only writers of ledger, balances, obligations, allocations, credit applications, approval requests, and audit logs.
- Integer paise, idempotency, atomic Firestore transactions, and audit records are mandatory.

---

## 1. Scope

### In scope

- Receive customer payment (registered and walk-in/custom).
- Multiple allocations to eligible money obligations.
- Registered overpayment → running customer credit.
- Walk-in overpayment rejected.
- Staff payment and staff credit application → pending, then Admin approve or reject.
- Admin payment, Admin credit application, and Admin refund post immediately.
- Customer dues, payment history, credit balance, in-app receipt.
- Rules and indexes required for these reads and for Function queries.
- Tests T37–T47 plus the edge cases in §12.

### Out of scope

- Expenses, accessories, New Connection, salary, Phase 5G reports.
- Historical Correction.
- Retrofit of fund-transfer, owner, portal, or godown approval.
- A separate `payments` collection.
- External receipt links or messaging integrations.
- Changing empty-cylinder obligation documents.

---

## 2. Collections and document shapes

### 2.1 `transactions/{transactionId}`

Client-generated UUID. Three new types.

Common fields:

```text
type: customer_payment | customer_credit_application | customer_credit_refund
status: posted | pending_approval | rejected
approval: not_required | pending | approved | rejected
businessDate: YYYY-MM-DD
timezone: Asia/Kolkata
customerId: string | null          // server: registered doc id, or null for custom
customerKind: registered | custom   // server: from the validated request kind
customerSnapshot: {                 // server-derived; never taken from the client snapshot
  displayName
  consumerNumber | null
}
idempotencyKey: string
createdBy: string
createdAt / updatedAt: server timestamps
decidedBy: string | null
decidedAt: timestamp | null
decisionReason: string | null
recordScope: operational
```

`approval: not_required` is used only when an Admin posts immediately (`status: posted`). Staff creates use `approval: pending` and `status: pending_approval`.

#### Customer payment request (client)

The client sends only:

```text
idempotencyKey
transactionId
customerKind: registered | custom
customerId                  // registered only; forbidden for custom
customCustomerName          // custom only; forbidden as identity for registered
amountPaise                 // total received
paymentMethodId
destinationAccountId
businessDate
note | null
reference | null
proposedAllocations: [{ obligationId, amountPaise }]
```

The client does not send `creditCreatedPaise`, customer display name, consumer number, payment-method name, or destination name. Those fields are ignored if present.

#### Customer payment stored `financePayload` (server)

```text
amountPaise                         // the submitted total, after integer validation
paymentMethodId
paymentMethodName                   // from settings, not the client
destinationAccountId
destinationName                     // from settings, not the client
note: string | null
reference: string | null
proposedAllocations: [{ obligationId, amountPaise }]
creditCreatedPaise                  // server-calculated; see below
ledgerEntryId: string | null        // set only when posted
```

`amountsPaise.amountPaise` equals `amountPaise`.

Server calculation, on submit and again on Admin post or approval:

```text
validatedSum = sum of proposed allocation amounts that each pass §2.4
creditCreatedPaise = amountPaise - validatedSum
```

Rules:

- `amountPaise > 0`
- Each proposed allocation `amountPaise > 0`
- Each proposed amount must be `<=` that obligation’s current outstanding. Do not shrink a line to fit. If it does not fit, the operation fails and credit is not calculated as a fallback.
- `creditCreatedPaise` is never read from the client.
- Registered customer and `creditCreatedPaise > 0`: that remainder becomes customer credit.
- Registered customer and `creditCreatedPaise == 0`: no credit change.
- `creditCreatedPaise < 0` cannot occur when every allocation is `<=` outstanding and the sum is compared to `amountPaise`. If the sum of proposed allocations exceeds `amountPaise`, reject.
- Custom/walk-in and `creditCreatedPaise > 0`: reject. Do not create credit.
- Custom/walk-in and `creditCreatedPaise == 0`: post or accept the pending payment with stored `creditCreatedPaise: 0`.

Before any sum or per-line outstanding check, reject the request when `proposedAllocations` contains the same `obligationId` more than once (`duplicate_allocation_target`). Do not create a posted or pending transaction. Duplicate lines must not be added together to slip past one obligation’s outstanding, and they must not collide on allocation id `{paymentTransactionId}_{obligationId}`.

Approval recalculates from the **stored** `amountPaise` and **stored** `proposedAllocations`, using outstandings at approval time. It does not read a client credit field.

#### Credit application `financePayload`

```text
customerId
proposedApplications: [{ obligationId, amountPaise }]
totalPaise                 // server sum after duplicate rejection
```

No destination. No ledger entry id. `customerKind` is always `registered`.

Before any sum or per-line outstanding check, reject when `proposedApplications` contains the same `obligationId` more than once (`duplicate_allocation_target`). Do not create a posted or pending credit application. Duplicate lines must not be added together against one obligation or against the credit balance, and they must not collide on `creditApplications` id `{applicationTransactionId}_{targetObligationId}`.

#### Credit refund `financePayload`

```text
customerId
creditObligationId
destinationAccountId
destinationName
amountPaise
reason
ledgerEntryId
```

Admin-only. Always created as `status: posted`, `approval: not_required`.

Pending documents store proposals only. They do not create `paymentAllocations` or `creditApplications` rows.

### 2.2 `paymentAllocations/{allocationId}`

Written only inside the posting transaction. Immutable.

```text
id: {paymentTransactionId}_{obligationId}
paymentTransactionId
obligationId
customerId: string | null
amountPaise
businessDate
recordScope: operational
openingSessionId: null
openingGenerationId: null
createdBy
createdAt
```

One allocation per obligation per payment. The id `{paymentTransactionId}_{obligationId}` assumes that uniqueness. The server rejects a duplicate `obligationId` in `proposedAllocations` before this document is written. Allocation targets `kind: money` only. Never `empty_cylinder`, `customer_credit`, `purchase_payable`, or `salary_payable`.

### 2.3 `creditApplications/{applicationId}`

Written only when a credit application posts. Immutable.

```text
id: {applicationTransactionId}_{targetObligationId}
applicationTransactionId
customerId
creditObligationId
targetObligationId
amountPaise
businessDate
recordScope: operational
createdBy
createdAt
```

Existing godown reversal already queries `creditApplications` where `targetObligationId` equals the money obligation. Keep that field name. `targetObligationId` must be a money obligation, never the customer-credit document. The id `{applicationTransactionId}_{targetObligationId}` assumes one application line per target. The server rejects a duplicate target id before this document is written.

### 2.4 `obligations/{obligationId}` — money (existing)

Do not change the create shape used by opening and godown finance.

Eligible allocation target:

- `kind == money`
- `status` is `open` or `partial`
- `outstandingAmountPaise > 0`
- `outstandingAmountPaise == originalAmountPaise - settledAmountPaise`
- Same customer as the payment or credit application (see §3.2)
- `recordScope == operational`, or `recordScope == opening` with `openingSessionId` / `openingGenerationId` equal to the current published pointer (D10)
- Not reversed
- Not `kind: customer_credit` and not `kind: empty_cylinder`

Settlement update (money only):

```text
settledAmountPaise += allocated
outstandingAmountPaise -= allocated
status = outstanding == 0 ? settled : partial
```

A settled money obligation cannot be settled again and cannot return to `open`.

### 2.5 `obligations/{obligationId}` — customer credit (new)

Deterministic id: `credit_{customerId}` for an active registered customer. At most one such document.

```text
kind: customer_credit
customerId
customerKind: registered
customerName
status: open | settled
source: customer_overpayment
businessDate          // business date of first credit creation; not rewritten later
originalAmountPaise   // cumulative credit created
settledAmountPaise    // cumulative credit applied + refunded
outstandingAmountPaise
recordScope: operational
openingSessionId: null
openingGenerationId: null
createdBy / updatedBy
createdAt / updatedAt
```

Do not use `moneyObligationOriginClaims` or `money_*` sale ids for this document.

`kind: customer_credit` is not an allocation target for payments or credit applications. Paying or applying credit never reduces this document except through §4.2 and §4.3.

Running-balance updates, same transaction as the originating event:

| Event | original | settled | outstanding |
|-------|----------|---------|-------------|
| Overpayment posts | + creditCreatedPaise | unchanged | + creditCreatedPaise |
| Credit application posts | unchanged | + applied | − applied |
| Refund posts | unchanged | + refunded | − refunded |

If outstanding returns to 0, `status` becomes `settled`. A later overpayment may set `status` back to `open`. That reopen is allowed **only** for `kind: customer_credit`. It is not a reversal and does not rewrite prior payment or application documents.

Individual credit creation is preserved on the posted payment (`creditCreatedPaise`, transaction id, business date). Individual consumption is preserved on immutable `creditApplications` or on the refund transaction. The obligation is the balance, not the history.

### 2.6 `financialLedger` and `financialBalances`

Reuse `prepareLedgerLinesInTx` / `commitLedgerLinesInTx` and balance deltas.

| Event | Direction | Entry class | Amount | Account |
|-------|-----------|-------------|--------|---------|
| Posted customer payment | credit | `customer_payment` | full `amountPaise` | receiving destination |
| Posted credit application | none | none | none | none |
| Posted credit refund | debit | `customer_credit_refund` | refund amount | selected destination |

Ledger id:

- Payment: `{transactionId}_customer_payment`
- Refund: `{transactionId}_customer_credit_refund`

`recordScope: operational`. `customerId` and, for a payment that settles exactly one obligation, `obligationId` may be set. Multi-allocation payments set ledger `obligationId` to null; allocation rows hold the obligation links.

Balance delta uses the current publication pointer. No revenue line. No expense line. No second destination line.

### 2.7 `approvalRequests/{transactionId}`

One document per pending 5A transaction. Id equals the transaction id.

```text
transactionId
type: customer_payment | customer_credit_application
status: pending | approved | rejected
submittedBy
submittedAt
businessDate
customerId: string | null
customerName
amountPaise
summary
decision: approved | rejected | null
decidedBy: string | null
decidedAt: timestamp | null
reason: string | null
lastAttempt: null | {                 // not a financial status
  at
  by
  code
  message
}
```

`lastAttempt` records the latest failed approval so the Approvals screen can show the reason after refresh. It does not change `status`. A successful approve or a reject clears it. Writing `lastAttempt` is not a ledger, balance, allocation, or obligation write.

`type` is the extension point for later stages. Stage 5A list/approve/reject accepts only these two types. Other types are ignored, not migrated.

### 2.8 Idempotency and audit

Reuse the existing idempotency record pattern (actor uid + key + request hash + transaction id).

Audit actions (minimum):

- `finance.customer_payment_submitted`
- `finance.customer_payment_posted`
- `finance.customer_credit_application_submitted`
- `finance.customer_credit_application_posted`
- `finance.customer_credit_refund_posted`
- `finance.financial_transaction_approved`
- `finance.financial_transaction_rejected`

### 2.9 Not created

- `payments/{paymentId}`
- Per-event credit obligation documents
- Client-written ledger, balance, obligation, allocation, or approval documents

---

## 3. Payment and allocation lifecycle

### 3.1 Who posts

| Actor | Result |
|-------|--------|
| Admin | One transaction posts immediately (D1). `status: posted`, `approval: not_required`. |
| Staff with `payments.create` | `status: pending_approval`, `approval: pending`. Zero financial effect. Registered customers also require global `customers.view` (§7). |
| Staff without `payments.create` | `permission-denied` before any replay. |

Opening gate must already be `published`.

### 3.2 Customer and allocation matching

**Registered:** the server loads `customers/{customerId}`. The document must exist and `status == active`. Display name and consumer number are copied from that document (§3.8). The client snapshot is ignored. Every target obligation has the same `customerId` and `kind == money`. Staff must pass `customers.view` as well as `payments.create` (§7). A known id does not skip that check.

**Walk-in / custom:** follow godown custom-sale rules in `shared/schemas/godown.ts` and `resolveCustomerSnapshot` in `functions/src/godown/post-godown.ts`. `customerKind` is `custom`, `customerId` must be null, and the only accepted client text is `customCustomerName` after `normalizeWhitespace`. Consumer number, address, and city on the snapshot are null or empty. Do not attach a registered customer id. Do not copy a client-supplied consumer number. Every target obligation has `customerKind == custom`, `customerId == null`, and the same stored customer name as this snapshot. A positive server-calculated remainder is rejected (master §42).

Inactive registered customers cannot receive new payments. A custom payment cannot settle a registered customer’s money obligation.

### 3.3 Eligible dues (D10)

Server loads each obligation by id inside the transaction. Eligible when §2.4 holds, including published opening receivables whose session and generation match `financePublication`. Unpublished opening rows are rejected. Empty-cylinder, purchase payable, salary payable, and customer-credit documents are rejected as payment targets.

### 3.4 Business date (D9)

Call `validateHisabBusinessDate` with the published financial opening date and server `today` in Asia/Kolkata.

- Invalid, before opening, or future → reject.
- Do not silently clamp on write.

The same rule applies to payments, credit applications, and refunds, including approval-time revalidation.

### 3.5 Destination and reconciliation (D3)

Resolve `paymentMethodId` and `destinationAccountId` from agency settings. Copy display names from those records. Compatibility uses `isDestinationCompatibleWithPaymentMethod` in `shared/rules/payment-destinations.ts`. Reject unknown, inactive, or incompatible pairs.

The destination `financialBalances` document must exist and match the published session and generation.

`needsReconciliation` is a boolean on `FinancialBalanceDoc`. Publication initializes it to `false` (`post-opening.ts`). Later balance writes keep a boolean (`ledger-write.ts`: set true when the next balance is negative, otherwise keep the prior strict `=== true` value).

D3 blocks financial posting only. It does not block a staff pending submission.

| Operation | `needsReconciliation === true` |
|-----------|--------------------------------|
| Staff submit of a customer payment | Allowed when every other submit check passes. Creates a pending transaction only. No financial effect. |
| Admin immediate payment post | Reject. |
| Admin approval of a pending payment | Recheck and reject posting. Status stays `pending_approval`. §5.5 records `destination_needs_reconciliation`. |
| Customer-credit refund | Reject. |
| Credit application | No destination. This flag does not apply. |

`false` does not block. An absent flag does not block. A missing destination balance document is still an error on submit, post, approval, and refund.

If the flag is true at approval, or becomes true after staff submit, approval does not post. The pending payment remains until a later approval succeeds or an Admin rejects it.

### 3.6 Posting transaction (Admin create, or approval)

Single Firestore transaction:

1. Authorize, including registered-customer `customers.view` for staff (§7). Validate schema. Reject unauthorized idempotent replay before returning a stored result.
2. Re-read gate, publication, customer document or custom-name rules, destination, payment method, destination balance, and every target obligation.
3. Reject duplicate `obligationId` values in `proposedAllocations` before summing or reading line amounts (§2.1). Then derive snapshots (§3.8). Recompute each outstanding. Reject a line that is ineligible or greater than current outstanding. Reject a line whose kind is not `money`.
4. Calculate `creditCreatedPaise = amountPaise - sum(validated allocation amounts)`. Apply the registered versus walk-in rule in §2.1. Persist that calculated value. Ignore any client credit field.
5. Write immutable `paymentAllocations` for the validated amounts only.
6. Update each money obligation (§2.4). Do not settle `customer_credit` or `empty_cylinder` here.
7. If calculated `creditCreatedPaise > 0`, create or increase `credit_{customerId}` (§2.5).
8. Credit destination ledger and balance by the full `amountPaise`.
9. Set the transaction `posted`. If it was pending, set `approval: approved`, `decidedBy`, `decidedAt`, and clear `lastAttempt`.
10. Update `approvalRequests` when one exists.
11. Write audit and idempotency.

### 3.7 Pending submit (staff)

Run the same authorization, snapshot, date, destination existence, publication match, and allocation checks as posting, including the server credit calculation. Do not reject staff submit solely because `needsReconciliation === true` (§3.5). If walk-in remainder is positive, reject the submit. If registered remainder is positive, store the calculated `creditCreatedPaise` on the pending payload as a preview only.

Then write only:

- `transactions` pending document, including server-derived snapshot, names, and calculated `creditCreatedPaise`
- `approvalRequests` pending document
- audit submit
- idempotency

Do not write `paymentAllocations`, do not change the credit obligation, and do not write ledger or balances (master §41). Approval must calculate `creditCreatedPaise` again from the stored amount and stored proposals. The preview value is not an authorization to skip that recalculation.

### 3.8 Server-authoritative snapshots

| Field | Source |
|-------|--------|
| Registered `customerId` | Client id, accepted only after the customer document loads |
| Registered display name and consumer number | `customers/{id}` at the time of submit, and again at post/approval |
| Custom display name | `normalizeWhitespace(customCustomerName)` only |
| Custom consumer number | Always null |
| Custom `customerId` | Always null |
| Payment method name | Agency payment-method record for `paymentMethodId` |
| Destination name | Agency receiving-account record for `destinationAccountId` |

Receipts and history read these stored server snapshots. They do not read client-supplied names. Approval refreshes the registered snapshot from the customer document before the posted write so a renamed customer is shown as stored at post time.

---

## 4. Customer credit lifecycle

### 4.1 Create

Only a posted registered overpayment increases credit. Pending payments do not. Walk-in payments never do.

### 4.2 Apply

| Actor | Result |
|-------|--------|
| Admin | Posts immediately. |
| Staff with `payments.create` and `customers.view` | Pending until Admin approval (D2). |
| Anyone else | Denied. |

Rules:

- Registered active customer only.
- Reject duplicate target `obligationId` values in `proposedApplications` before summing amounts or comparing them with outstandings (§2.1).
- Uses `credit_{customerId}` outstanding.
- One or more eligible money obligations for that same customer (same eligibility as payments, including published opening receivables).
- `sum(applications) > 0` and `sum <= current credit outstanding`.
- Each application `<=` that obligation’s outstanding.
- Decreases credit outstanding and each target outstanding.
- Writes immutable `creditApplications`.
- Does not move cash, credit a destination, or create revenue.

Staff pending stores `proposedApplications` only.

### 4.3 Refund

Admin only. Reason required (trimmed, minimum length aligned with fund-transfer reversal reason: at least 3 characters, max 500).

- Amount `> 0` and `<=` credit outstanding.
- Destination balance exists, matches publication, `needsReconciliation !== true` (same §3.5 rule: block only explicit `true`), and `balancePaise >= amount`.
- Destination and method names, when shown, come from stored ids. Refunds have no payment method; the destination name is still loaded from the receiving-account record.
- Debit destination with `customer_credit_refund`.
- Increase credit `settledAmountPaise`.
- Not an expense.
- Idempotent.

Staff cannot refund, including by replaying an Admin idempotency key.

---

## 5. Approval and rejection lifecycle

### 5.1 States

```text
pending_approval → posted     (approve)
pending_approval → rejected   (reject)
```

No return to pending. Posted and rejected are terminal.

### 5.2 Approve

Admin only. Input: `transactionId`, `idempotencyKey`, optional note.

The callable runs the transaction in §5.5. It does not throw `failed-precondition` from inside that transaction after any write has been scheduled.

1. The transaction reads the business transaction and `approvalRequests/{transactionId}`.
2. Type must be `customer_payment` or `customer_credit_application`.
3. If already `posted` with this approval, the callback returns the original result and writes nothing. The callable returns that success. No second post.
4. If `rejected` or another terminal state, the callback returns a terminal failure and writes nothing, including no `lastAttempt`.
5. If still pending, revalidate permission, opening gate, business date, destination balance (payments only, including `needsReconciliation === true` as a post failure under D3), customer, duplicate targets, and current obligation and credit outstandings. Staff submit is not re-run; this check gates posting.
6. If revalidation fails, follow §5.5: commit only `lastAttempt` when both documents are still pending, then the callable returns `failed-precondition` after that commit.
7. If revalidation passes, perform §3.6 or the credit-application post, set `approvalRequests.status = approved`, and clear `lastAttempt` in that same transaction.

A second Admin calling approve after success gets the posted result, not a second ledger line.

### 5.3 Reject

Admin only. Reason required.

- Allowed only from `pending_approval`.
- Sets transaction `status: rejected`, `approval: rejected`, decision fields.
- Sets `approvalRequests` rejected and clears `lastAttempt`.
- Writes audit.
- Creates no allocation, credit change, ledger line, or balance delta.

Rejecting a posted transaction is an error. Rejecting twice returns the existing rejected result when the idempotency hash matches; it does not delete the pending history.

### 5.5 Failed approval and `lastAttempt`

No new financial status. The only transitions remain `pending_approval → posted` and `pending_approval → rejected`.

#### Transaction callback

`approveFinancialTransaction` calls `runTransaction`. The callback returns a structured outcome. It does not throw after `tx.update` / `tx.set` for a validation failure, because a throw aborts every write scheduled in that attempt, including `lastAttempt`.

1. Read `transactions/{id}` and `approvalRequests/{id}` first. Then read the gate, publication, customer, destination balance, credit obligation, and target obligations required for this type.
2. If the business transaction is already `posted`, return `{ outcome: 'posted', result }`. Schedule no financial writes. This key may store state `posted` for the same hash when it has no record yet or its record is still `validation_failed`. A different hash on an existing record returns a conflict and schedules no writes.
3. If it is `rejected` or not pending, return `{ outcome: 'terminal' }` and schedule no financial writes and no `lastAttempt`. This key may store state `terminal` for the same hash. A stored `terminal` or `posted` record cannot later become a new post.
4. Re-check that `approvalRequests.status` is still `pending`. If it is not, return `{ outcome: 'terminal' }` and schedule no writes.
5. Revalidate. Duplicate target ids are a validation failure (`duplicate_allocation_target`) before totals are calculated.
6. On validation failure, schedule only:

```text
approvalRequests/{id}.lastAttempt = { at: server timestamp, by: admin uid, code, message }
idempotencyRecords/{key} = { state: 'validation_failed', actorUid, requestHash, transactionId }
```

The idempotency write uses the same key and hash as §8.1. `state: validation_failed` is not a completed approval. Do not update `transactions/{id}` status, `approval`, balances, ledger, obligations, `paymentAllocations`, or `creditApplications`. Return `{ outcome: 'validation_failed', code, message }` from the callback so those two metadata writes can commit.

7. On success, write the financial effects once, set both documents to approved/posted, set `lastAttempt` to null, and set this key’s idempotency record to `posted` in that same transaction. Return `{ outcome: 'posted', result }`.

#### After the transaction

| Callback result | Callable behavior |
|-----------------|-------------------|
| Transaction rejects or throws before commit | Do not claim `lastAttempt` or the approval idempotency record was saved. Return the transaction error (`aborted` / `unavailable` as appropriate), not a fake `failed-precondition` that implies the metadata write landed. The same key may be retried. |
| `{ outcome: 'validation_failed' }` after commit | Return `failed-precondition` with that stable `code` and `message`. |
| `{ outcome: 'posted' }` | Return the posted result. |
| `{ outcome: 'terminal' }` | Return `failed-precondition` for an illegal state. Do not write `lastAttempt`. |

#### Retries and concurrent Admins

Firestore may rerun the callback if a document read in the transaction changes. Each attempt starts from fresh reads and schedules no writes until the new read set is checked.

- Concurrent approve that already posted: the retry reads `posted`, returns the posted result, and does not write `lastAttempt`.
- Concurrent reject: the retry reads `rejected` or `approvalRequests.status != pending`, returns `terminal`, and does not write `lastAttempt`.
- Two validation failures racing: both may commit `lastAttempt` only while the row is still pending. The later commit overwrites `lastAttempt`. Status stays `pending_approval`. Neither writes financial effects.
- A retry that finds the row no longer pending must not apply `lastAttempt` from the earlier attempt.

Successful approval (§5.2) and rejection (§5.3) clear `lastAttempt`.

#### Codes

| Code | When |
|------|------|
| `destination_needs_reconciliation` | `needsReconciliation === true` |
| `customer_not_eligible` | Missing, inactive, or no longer a registered customer when one is required |
| `obligation_changed` | Obligation missing, wrong kind, settled, reversed, or outstanding below the proposed amount |
| `credit_insufficient` | Credit outstanding below the proposed application total |
| `opening_or_date_invalid` | Gate, publication pointer, or business-date check failed |
| `allocation_not_money` | Target is `customer_credit`, `empty_cylinder`, or another non-money kind |
| `duplicate_allocation_target` | The same obligation id appears more than once on the stored proposal |

The Approvals row shows `lastAttempt.message` when present. The Admin can retry or reject. `lastAttempt` is not a financial effect.

### 5.4 What never enters this queue

`fund_transfer`, godown sales, empty returns, opening operations, inventory approvals, and refunds (refunds are Admin-immediate). Inventory approval remains on its existing callables.

---

## 6. Ledger and balance effects (summary)

| Operation | Obligations | Destination balance | Profit |
|-----------|-------------|---------------------|--------|
| Pending payment or credit application | unchanged | unchanged | unchanged |
| Rejected payment or credit application | unchanged | unchanged | unchanged |
| Posted payment | money dues decrease; credit may increase | increases by full amount | unchanged |
| Posted credit application | credit decreases; dues decrease | unchanged | unchanged |
| Posted refund | credit decreases | decreases by refund amount | unchanged |

Godown reversal continues to refuse a money obligation that has any `paymentAllocations` or `creditApplications` row. 5A writers must use those collections and field names so that guard keeps working.

---

## 7. Permissions and Rules

### 7.1 Server authorization

| Callable | Admin | Staff |
|----------|-------|-------|
| `receiveCustomerPayment` | post immediately | `payments.create` → pending |
| `applyCustomerCredit` | post immediately | `payments.create` → pending |
| `refundCustomerCredit` | post | deny |
| `approveFinancialTransaction` | approve 5A types only | deny |
| `rejectFinancialTransaction` | reject 5A types only | deny |
| `listPendingFinancialApprovals` | list 5A types | deny |
| `listCustomerDues` | all registered customers | `payments.create` and global `customers.view`: all registered customers, not a subset |
| `getCustomerPayment` | yes | Registered payment: `payments.create` and `customers.view`. Walk-in payment: `payments.create` |
| `listCustomerPaymentHistory` | same as dues | Registered history: both permissions, all registered customers. Walk-in history: `payments.create` |

`customers.view` is global. There is no per-customer owner or assignment. Staff with that flag may use every registered customer id. Staff without it receive `permission-denied` even if they send a known id. Admin follows `requirePermission`: the Admin role does not need the staff flag.

`godown.view` allows customer-master reads for sales (`canReadCustomerMaster` in `firestore.rules`). It does not authorize 5A dues, payments, or credit. Do not treat it as `customers.view`.

Walk-in payments have no customer document, so they are not filtered by a customer id. Staff with `payments.create` may submit and read walk-in payment records. That is the existing global-permission scope, not a new assignment system. Receipts still show only the one transaction’s snapshot.

### 7.2 Firestore Rules (implementation task, not done now)

- Keep client create/update/delete **false** for `financialLedger`, `financialBalances`, `obligations`, `paymentAllocations`, `creditApplications`, `approvalRequests`, `auditLogs`, and `idempotencyRecords`.
- Prefer callable reads for dues and approvals so money-obligation rules stay Admin-only for direct client reads. Do not widen client list rules in a way that exposes unpublished opening rows or other customers.
- Do not change empty-cylinder obligation read rules.
- Default deny remains.

### 7.3 Indexes to add with implementation

- `obligations`: `customerId + kind + status`
- `transactions`: `type + status + businessDate`
- `paymentAllocations`: `obligationId`; `paymentTransactionId`
- `creditApplications`: `targetObligationId`; `customerId`
- `approvalRequests`: `status + type`

Confirm against emulator query errors before deploying indexes. No index deploy in this planning step.

---

## 8. Concurrency and idempotency

### 8.1 Idempotency

Request hash includes actor uid, operation, customer id or normalized custom name, amount, business date, destination id (when used), payment method id (when used), allocation or application lines (obligation id + amount), and reason where relevant. Do not hash a client-supplied credit amount. The server may store the calculated credit on the result; a replay recomputes it.

- Same actor, same key, same hash → return the original result (pending or posted). Do this only after authorization succeeds.
- Same key, different hash → `already-exists` / failed-precondition conflict. No writes.
- Different actor presenting someone else’s key → `permission-denied`, even if a prior success exists.
- Approval uses its own idempotency key. Authorization runs before any stored approval result is returned. A different actor presenting that key is `permission-denied` and does not receive the stored result.
- Approval request hash is actor uid, operation `approve_financial_transaction`, `transactionId`, and the optional note. It does not include live balances or the reconciliation flag, so the same request can be retried after those facts change.
- Same key and same hash with a stored `posted` result: return that result. Do not post again.
- Same key and a different hash: conflict. No writes. This applies even when the stored state is `validation_failed`.
- Same key and same hash with stored state `validation_failed`: this is not a completed approval. Do not replay the old `failed-precondition` as the final result. Enter the transaction and revalidate. If the problem is fixed, post once and set that same record to `posted` in the posting transaction. If it still fails, refresh `lastAttempt`, leave the record `validation_failed`, and return `failed-precondition` after commit.
- No approval idempotency record yet: enter the transaction.
- A failed metadata transaction writes neither `lastAttempt` nor the idempotency record. Retry is allowed. Do not treat the attempt as stored.
- Same key after success, including a concurrent loser that sees `posted`: return the posted result. A different key that observes `posted` may store its own `posted` record pointing at the same result. Neither path writes a second ledger line, allocation, credit change, or balance delta.
- Approve of an already `rejected` transaction: terminal `failed-precondition`, no financial writes, no `lastAttempt`. The key may store state `terminal` so the same hash replays that terminal error. It cannot become `posted`.
- Concurrent calls, same or different keys, while still pending: Firestore retries the loser. One transaction posts. The other reads `posted` and returns that result. Financial effects stay exactly once.

### 8.2 Concurrency

All reads of obligations, credit, and destination balance happen inside the posting transaction before writes. Firestore transaction retry handles two payments against the same due: the second sees reduced outstanding and fails if it no longer fits (master T44). No over-settlement.

Two overpayments for the same customer update `credit_{customerId}` in the transaction. The retrying transaction re-reads `originalAmountPaise` and adds its own `creditCreatedPaise` once.

### 8.3 Stale proposals

Approval always re-reads outstandings and recalculates credit from the stored payment amount and stored proposals. Duplicate obligation ids on that stored proposal fail before the sum (§2.1, §4.2). A proposal that no longer fits does not partially post and does not change status. The failed-approval transaction in §5.5 commits only `lastAttempt` when the row is still pending. Nothing financial is posted on the failed attempt.

---

## 9. Receipt fields (D4)

Route (proposed): `/hisab/payments/:transactionId/receipt`  
Available only for `customer_payment` with `status: posted`. Pending and rejected payments have no receipt.

The page is print-styled (`@media print`). The browser print dialog is the only PDF path. No public token, no storage upload, no share API.

Show only:

- Agency name
- Title: Customer payment receipt
- Transaction id
- Business date
- This customer’s display name and consumer number from the posted server snapshot (registered), or the server custom name (walk-in). Never a client-supplied registered snapshot
- Amount received (paise formatted as INR)
- Payment method name and destination name from the posted server snapshot
- Each allocation: obligation business date, related sale or opening-receivable label, amount applied
- Server-calculated customer credit created on this payment, if non-zero
- Posted status
- Note/reference if present

Do not show other customers, full cashbook, destination balance, staff permission maps, or phone lists. “Received by” may show the actor’s display name for this transaction only.

Credit applications are not cash receipts. They have a detail view, not this receipt. Refunds may use the same print stylesheet as a “Customer credit refund” note with destination, amount, reason, and this customer only. That note is not a collection receipt and is not shared externally.

---

## 10. UI surfaces

| Surface | Behavior |
|---------|----------|
| Receive payment | Customer, amount, method, destination, date, note, allocation lines. Credit preview is display-only; the server calculates the remainder |
| Dues | List and detail: original, settled, outstanding, business date, related sale, status, payment history, credit applications, credit balance |
| Approvals | Admin queue of pending `customer_payment` and `customer_credit_application` only. Show `lastAttempt` when approval fails. Approve / reject with reason on reject |
| Payment detail | Posted, pending, or rejected. Link to receipt when posted |
| Apply credit | Registered customer, credit available, target dues |
| Refund credit | Admin, destination, amount, reason |
| Customer detail | Link to that customer’s dues when the actor may view the customer and use payments |
| Cashbook / Main Hisab | Link `customer_payment` and `customer_credit_refund` rows to the payment or refund detail. No profit classification change |
| Navigation | Enable `dues` and `approvals` routes. Approvals remains Admin-only. Dues follows §7.1 |

EN and HI strings. Desktop and mobile layouts consistent with current Hisab pages.

---

## 11. Callables (planned)

```text
receiveCustomerPayment
applyCustomerCredit
refundCustomerCredit
approveFinancialTransaction
rejectFinancialTransaction
listPendingFinancialApprovals
listCustomerDues
getCustomerDueDetail
getCustomerPayment
listCustomerPaymentHistory
```

All in `asia-south1`, Zod-validated, authenticated, permission-checked from trusted claims and the staff profile. Export from `functions/src/index.ts`. No client financial writes.

---

## 12. Test scenarios and edge cases

### 12.1 Master tests

| ID | Expected |
|----|----------|
| T37 | Full payment credits destination once and settles the obligation |
| T38 | Partial payment credits destination and leaves `partial` |
| T39 | Several allocations commit in one transaction or not at all |
| T40 | Registered excess increases the single running credit obligation; destination still increases by the full amount |
| T41 | Walk-in excess is rejected; no credit document |
| T42 | Credit application decreases credit and targets; destination unchanged |
| T43 | Admin refund debits destination, reduces credit, entry class is not expense |
| T44 | Concurrent payments cannot over-settle one obligation |
| T45 | Pending staff payment writes no allocation, credit, ledger, or balance |
| T46 | Approval revalidates and posts once |
| T47 | Rejection writes no financial effect |

### 12.2 Additional required cases

- Admin payment does not appear in Approvals (D1).
- Staff credit application is pending and has zero effect until approval (D2).
- Destination `needsReconciliation === true` blocks Admin payment posting, payment approval posting, and credit refunds (D3). It does not block staff pending submission. `false` and an absent flag do not block. A missing balance document still rejects.
- **T50 — Approval retry after validation failure.** First approve fails, commits `lastAttempt`, stores approval idempotency as `validation_failed`, and returns `failed-precondition`. After the cause is fixed, the same key and same hash posts once. A different key can also post if the first key has not yet posted. Replay of the successful key returns the posted result. A different hash for a key that already has a record conflicts. Concurrent approves produce one ledger, one allocation set, one credit effect, and one balance delta. Approve of a rejected transaction does not post. An aborted metadata transaction leaves no `lastAttempt` and no idempotency record.
- Receipt page prints only the fields in §9 (D4).
- No `payments` collection documents (D5).
- Second overpayment updates the same `credit_{customerId}` and leaves both payment transactions intact (D6).
- Staff with `payments.create` and without `customers.view` cannot read or pay any registered customer, including by raw id (D7). With `customers.view`, scope is all registered customers.
- Approvals list excludes `fund_transfer` (D8).
- Business date before opening or after today is rejected (D9).
- Published opening receivable can be allocated; unpublished opening cannot (D10).
- Empty-cylinder id as an allocation target is rejected.
- Unauthorized caller with a successful idempotency key is denied before replay.
- Idempotency hash mismatch conflicts.
- Double approve does not double-post.
- Approval after another payment consumed the outstanding fails with no financial writes. `lastAttempt` is committed only by the §5.5 transaction while the row is still pending. If that metadata transaction aborts, the callable does not claim `lastAttempt` was saved.
- **T48 — Duplicate payment targets.** `proposedAllocations` repeats one `obligationId`. The call is rejected before totals. No `paymentAllocations` row, no obligation or credit change, no ledger or destination balance change, and no posted `customer_payment`.
- **T49 — Duplicate credit-application targets.** `proposedApplications` repeats one `obligationId`. The call is rejected before totals. No `creditApplications` row, no obligation or credit change, no ledger or destination balance change, and no posted `customer_credit_application`.
- Refund above credit outstanding or above destination balance is rejected.
- Staff refund is denied.
- Posted payment still blocks godown reversal via existing allocation query.
- Main Hisab cash total includes the payment credit once and does not add profit.

### 12.3 UI checks

- Desktop and mobile receive, dues, approve, reject, receipt print preview.
- Staff session: no refund control, no other customer’s dues, pending payment does not change Hisab balance.
- EN and HI labels for the new entry classes and actions.

---

## 13. Implementation sequence

After explicit approval of this document:

1. Shared ids, Zod schemas, and pure settlement/identity helpers, with unit tests.
2. `receiveCustomerPayment` Admin post path and emulator T37–T41, T44.
3. Staff pending payment, `approvalRequests`, approve, reject, T45–T47.
4. `applyCustomerCredit` Admin post and staff pending, including approval revalidation, T42.
5. `refundCustomerCredit`, T43 and reconciliation block.
6. Read callables, dues UI, payment history, receipt page, Approvals UI, nav routes.
7. Cashbook and Main Hisab links for the new entry classes.
8. Rules comments or narrow read adjustments only if a callable cannot serve the UI. Indexes required by the queries.
9. Regression: Phase 5.0 opening tests and Phase 5F transfer/reversal tests still pass. Empty-cylinder reads unchanged.
10. Stop. Do not start Phase 5B.

`DATABASE_SCHEMA.md` should be updated in that implementation to remove the `payments` collection as the 5A payment store and to describe `customer_credit` plus immutable allocations. That doc edit is part of implementation, not part of this planning step.

---

## 14. Files expected to change during implementation

Planning only. Do not change them until implementation is approved.

Create:

- `functions/src/finance/receive-customer-payment.ts`
- `functions/src/finance/apply-customer-credit.ts`
- `functions/src/finance/refund-customer-credit.ts`
- `functions/src/finance/approve-financial-transaction.ts`
- `functions/src/finance/customer-dues-reads.ts`
- `shared/schemas/finance-customer-payments.ts`
- `shared/models` helpers for credit id and allocation ids (extend `shared/models/finance.ts` if that stays the finance model home)
- UI modules under `src/modules/finance/` and `src/modules/approvals/`
- `src/services/api/finance-customer-payments.ts`
- `tests/unit` and `tests/integration` for Stage 5A

Modify:

- `functions/src/index.ts`
- `shared/rules/permissions.ts`
- `src/app/App.tsx`
- `src/components/navigation/Sidebar.tsx`
- `src/i18n/en.ts`, `src/i18n/hi.ts`
- Hisab cashbook / Main Hisab link helpers
- `CustomerDetailPage.tsx` (link only)
- `firestore.indexes.json` and, only if required, `firestore.rules`
- `docs/DATABASE_SCHEMA.md`

Do not modify godown posting rules, opening publish, or fund-transfer reversal behavior except for regression tests that prove they still hold.

---

## 15. Stop

This architecture is ready for review.

No application code, Firebase data, Rules, indexes, migrations, or deployments were changed while writing it.

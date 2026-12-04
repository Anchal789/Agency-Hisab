# Stage 5B — Expenses and Expense Categories

**Document:** `docs/PHASE_5B_ARCHITECTURE.md`  
**Project:** Hisab — Miragpur Indane Gas Agency  
**Authority:** `docs/PHASE_5_MASTER_ARCHITECTURE.md` §11, §12, §50, §51, §71, §91  
**Date:** 2026-12-02  
**Status:** Revised after product-owner review, including mandatory receipt-signature rules. **Still not approved for implementation.**  
**Prior stage:** Stage 5A Steps 1–8 complete and accepted.

Owner decisions D1–D7 below replace the earlier open questions Q1–Q7. They are requirements, not recommendations.

---

## 1. Locked product decisions

| Id | Decision |
|----|----------|
| D1 | Payment method is required. The server accepts the expense only when that method is compatible with the selected destination, using the existing `isDestinationCompatibleWithPaymentMethod` rule. |
| D2 | An optional receipt photo is in scope. Limits are JPEG, PNG, WebP, and PDF, maximum 5 MiB. The server proves the format from the file signature, not from `contentType`. Path, size, upload, and failure behavior are specified in §8. Financial posting does not depend on a public URL. |
| D3 | Posting is rejected when the destination balance would become negative. Admin approval checks the live balance again. A staff pending row does not debit cash, so it may be stored while the balance is still too low. Approval then fails with no financial effect. |
| D4 | Staff with `expenses.create` may read only expenses they created. Admin may read all. List and detail callables enforce this. A staff read of another person’s expense returns not-found. |
| D5 | Paying destinations must be active and `ownership` `agency` or `third_party_held`. `portal` is rejected. A missing `ownership` is rejected. |
| D6 | Categories may be added, renamed, and deactivated. Stage 5B does not remove a category id, including an unused id. |
| D7 | A posted expense cannot be edited or reversed in Stage 5B. There is no correction callable and no reversal ledger line. A receipt cannot be attached after posting. |

---

## 2. Scope

In scope:

1. Admin category management on `settings/agency.expenseCategories[]` under D6.
2. `createExpense` for Admin (posts immediately) and staff with `expenses.create` (pending only).
3. Admin approval and rejection of pending expenses, with full revalidation.
4. Expense history, filters, and detail, under D4.
5. Optional receipt file under §8.
6. Main Hisab and cashbook show a posted expense once, as one `expense` debit.
7. English and Hindi. Mobile-first layout consistent with current Hisab pages.

Out of scope:

- Salary, accessory COGS, stock purchase, owner movements, portal funding, and fund transfers.
- Expense edit, reversal, and Historical Correction (D7).
- Phase 5G profit reports. Those reports will later sum posted `expense` lines. This stage does not build them.
- Fund-transfer approval retrofit.
- Any change to Stage 5A payment, credit, refund, dues, or approval behavior for those types.
- Any change to Stage 5F transfer and reversal behavior.

---

## 3. Accounting rules

| Rule | Source |
|------|--------|
| Integer paise. Business dates in `Asia/Kolkata`. | Master §11 |
| Only Cloud Functions write ledger, balances, and expense transactions | Master §11 |
| One posted expense creates one immutable ledger debit, `entryClass: expense`, and decreases that destination balance once | Master §50; `expense` is already a legal entry class and has no writer today |
| Pending and rejected expenses do not change balances, ledger, obligations, inventory, or profit | Master §11.9 and §50 |
| Approval revalidates gate, date, category, method, destination ownership, reconciliation, and balance before the debit | D3, D5, and the payment approval pattern |
| `needsReconciliation === true` blocks Admin post and approval. It does not block staff pending submit. `false` and a missing flag do not block | Same predicate as payments: `postingBlockedByReconciliation` |
| An expense is an operating expense. It does not create a customer due, inventory movement, supplier payable, owner-loan movement, or revenue line | Master §50 |
| Cashbook balance remains the server `financialBalances` value | Stage 5A Step 8 |
| Category snapshot on the expense is not rewritten when the category is renamed or deactivated | D6 |
| Portal destinations cannot pay an operating expense | D5 |

A destination **credit** increases cash (customer payment). A destination **debit** decreases cash (credit refund and this expense). The expense delta is `-amountPaise` once, through `commitBalanceDeltasInTx`, in the same transaction as the ledger line.

`balancePaise < amountPaise` fails the post. The comparison uses the balance document inside the transaction. A concurrent debit that wins first causes the later expense transaction to fail closed.

---

## 4. What already exists

| Piece | Inspected state |
|-------|-----------------|
| `expenseCategories` | `NamedConfigItem[]` on agency settings. Parsed. No Settings section and no `manageAgencyConfig` action writes it. |
| `expenses.create` | On the staff permission map, default false. Not wired to navigation. |
| Ledger class `expense` | Declared in `shared/models/finance.ts`. No callable emits it. |
| Approvals | `FINANCIAL_APPROVAL_TYPES` is only `customer_payment` and `customer_credit_application`. The pending list drops every other type. Approve and reject reject every other type. |
| Idempotency and `lastAttempt` | Payment create and approval already commit the idempotency record in the same transaction as the financial write. Validation failure on approval stores `lastAttempt` and does not post. |
| Dates and opening gate | `validateHisabBusinessDate`. Posts require gate `published` and a balance whose publication pointer matches. |
| Destination compatibility | `isDestinationCompatibleWithPaymentMethod` in `shared/rules/payment-destinations.ts`. |
| Cashbook | Reads `financialLedger` and shows `financialBalances`. English and Hindi already label `entryClass.expense`. There is no expense detail route, so a future debit would be unlabeled as a link until Step 8. |
| Storage client | `getFirebase().storage` exists. The default emulator port in `firebase.json` is 9199. The client connects to that port when `VITE_USE_EMULATORS=true`. |
| Storage rules | Clients may create only `expense-receipts/{actorUid}/{transactionId}/receipt` when `request.auth.uid` is that actor, `resource == null`, size is from 1 through 5 MiB, and the content type is JPEG, PNG, WebP, or PDF. Read, update, delete, list, and every other path stay denied. |
| Storage writers | `functions/src/finance/expense-receipt.ts` reads and deletes one receipt generation through the Admin SDK. It is not called by a callable. No screen calls `uploadBytes`. |
| Isolated Stage 5A emulator config | `firebase.5a-step2.json` starts Auth, Functions, and Firestore only. It does not start Storage. |

Receipt upload is limited to the rule in §8.5. The server verifier in `functions/src/finance/expense-receipt.ts` checks the bytes of that same generation. This planning section does not by itself turn on `createExpense`.

---

## 5. Data model

### 5.1 Categories

Stay on `settings/agency.expenseCategories[]`. No separate collection.

```text
{ id, name, active }
```

`setExpenseCategories` may add ids, rename, and set `active`. The set of ids in the payload must be a superset of the ids already stored. Removing an id is rejected even when no expense references it (D6). Duplicate ids and duplicate normalized names are rejected. Cap the list at 40 items, the same cap as payment methods.

New expenses and approval revalidation require `active === true`. Deactivation does not hide or rewrite existing expenses.

### 5.2 Expense transaction

Collection: `transactions`. Type: `expense`.

| Field | Meaning |
|-------|---------|
| `transactionId` | Document id. Client-supplied. Pattern `^[A-Za-z0-9_-]{8,80}$`, same as payments |
| `status` | `posted`, `pending_approval`, or `rejected` |
| `approval` | `null` for an Admin immediate post; otherwise `pending`, `approved`, or `rejected` |
| `businessDate` / `timezone` | Validated date. Timezone `Asia/Kolkata` |
| `recordScope` | `operational` |
| `createdBy` / `createdAt` | Actor. Staff list queries use `createdBy` |
| `decidedBy` / `decidedAt` / `decisionReason` | Approval or rejection |
| `amountsPaise.amountPaise` | Positive integer paise, max 1_000_000_000 |
| `categorySnapshot` | `{ categoryId, name }` copied at submit and never updated |
| `financePayload` | Below |
| `idempotencyKey` | Create key |

`financePayload`:

```text
accountId
destinationName          // snapshot
destinationOwnership     // agency | third_party_held
paymentMethodId
paymentMethodName        // snapshot
categoryId
categoryName             // same as categorySnapshot.name
note                     // nullable, max 500
receipt                  // null, or the object in §8
ledgerEntryId            // set only when posted
```

No customer, obligation, inventory, revenue, or owner-loan fields.

### 5.3 Ledger

On post only:

- Ledger id `expense_{transactionId}`.
- `direction: debit`, `entryClass: expense`, same amount, destination, business date, and `recordScope: operational`.
- One balance delta of `-amountPaise` for the current publication pointer.
- No second line and no credit line.

### 5.4 Approval request

Staff submits only. Admin immediate posts do not create `approvalRequests`.

```text
type: expense
status: pending | approved | rejected
submittedBy, submittedAt, businessDate, amountPaise
summary
customerId: null
lastAttempt: null or { code, message, by, at }
```

---

## 6. Callable contracts

Region `asia-south1`. Zod on the server. Permissions come from trusted claims and the staff profile.

### 6.1 `setExpenseCategories`

Admin only.

```text
{ action: 'setExpenseCategories', payload: { items: [{ id, name, active }] } }
```

### 6.2 `createExpense`

Auth: `expenses.create`. Admin posts. Staff with the permission stays pending. Staff without it is denied.

```text
{
  idempotencyKey,
  transactionId,
  accountId,
  paymentMethodId,
  categoryId,
  amountPaise,
  businessDate,
  note,                 // optional
  receiptPath           // optional; null when no file
}
```

The server ignores any client status, balance, category name, method name, or ownership.

When `receiptPath` is not null, finish §8 verification before `runTransaction` starts. Verification, upload, and deletion never run inside the transaction callback. If verification fails, do not start the financial transaction.

Inside one transaction, with no Storage calls:

1. Idempotency: same actor and same request hash returns the stored result. A different hash conflicts. Another actor’s key is denied.
2. Opening gate is `published` and the publication pointer exists.
3. `validateHisabBusinessDate`.
4. Category exists and is active. Copy the name.
5. Payment method exists and is active. Copy the name.
6. Destination exists, is active, ownership is `agency` or `third_party_held`, and `isDestinationCompatibleWithPaymentMethod` is true.
7. Balance document exists and matches the publication pointer.
8. Posting path only (Admin create, and later approval): reject when `needsReconciliation === true` or `balancePaise < amountPaise`.

A retry of that callback can run more than once. It still cannot write a second ledger line: the ledger id is `expense_{transactionId}`, and the idempotency record commits with the expense. Because the callback does not touch Storage, a retry cannot delete a receipt.

Admin writes the posted transaction, one ledger debit, one balance delta, the audit log, and the idempotency record.

Staff writes `pending_approval`, the approval request, the audit log, and the idempotency record. No ledger and no balance write. A committed pending row keeps its verified receipt. The receipt does not move cash.

After `runTransaction` returns, do not delete the receipt. Success, a definite failure, a conflict, and an ambiguous result all leave the object in place. §8.8 is the rule. A committed posted or pending expense keeps its object. A verified object that no expense references stays as an inaccessible orphan.

### 6.3 Approval and rejection

Extend `approveFinancialTransaction` and `rejectFinancialTransaction` with an `expense` branch. Do not add a second pair of callables. Do not change the `customer_payment` or `customer_credit_application` branches.

Approval input stays `{ idempotencyKey, transactionId, note? }`. Admin only.

Revalidate in the transaction: still pending, type `expense`, gate, business date, active category, active method, destination still compatible and not portal, publication pointer, reconciliation flag, and `balancePaise >= amountPaise`. Then the same single debit as an Admin post. Clear `lastAttempt`.

The approval transaction does not read, upload, or delete Storage. The receipt bytes were verified before the pending expense committed. A validation failure commits `lastAttempt`, returns `failed-precondition`, and writes no ledger line and no balance delta. The pending expense and its receipt stay. The same approval key can post later after the cause is fixed, matching Stage 5A. A successful approval does not move or replace the object. Approval retries follow the same ledger-id and idempotency rules as create, and they cannot delete the receipt.

Rejection input stays `{ idempotencyKey, transactionId, reason }` with reason length at least 3. It marks the transaction and the approval request rejected and stores the reason. No ledger and no balance delta. The receipt file, if any, stays stored and readable only under §8. Rejection does not delete posted history because nothing was posted.

### 6.4 Reads

| Callable | Admin | Staff with `expenses.create` | Anyone else |
|----------|-------|------------------------------|-------------|
| `listExpenses` | All expenses, paginated | `createdBy == caller` only | Deny |
| `getExpense` | Any id | Own id only; any other id is not-found | Deny |
| `getExpenseReceiptUrl` | Own or any, when a receipt exists | Own only | Deny |

Filters for list: business-date range, category id, destination id, status. `limit` max 50. Staff filters still apply on top of `createdBy`.

Cashbook and Main Hisab stay on their current read callables. A posted expense appears because it is a ledger debit. Link `entryClass === expense` to `/expenses/:transactionId`. Do not query `transactions` to build the cashbook.

---

## 7. Authorization

| Actor | Categories | Create | Approve / reject | List / detail / receipt URL |
|-------|------------|--------|------------------|-----------------------------|
| Signed out | deny | deny | deny | deny |
| Staff without `expenses.create` | deny | deny | deny | deny |
| Staff with `expenses.create` | deny | pending only | deny | own rows only |
| Admin | manage | post immediately | approve and reject | all |

Settings stay on the Admin settings route. Approvals stay Admin-only. `requireAdmin` on approve and reject remains the first check, before idempotency replay.

---

## 8. Receipt file

### 8.1 Current gap

The Storage SDK is already constructed. The bucket environment variable is already required. Clients may create only the exact receipt path in §8.5. `functions/src/finance/expense-receipt.ts` inspects that generation through the Admin SDK and is not yet called by a callable. The Stage 5A emulator config does not start Storage.

That is enough infrastructure to add a locked-down upload during implementation. It is not enough to accept a file today. Implementation must not put the file in Firestore, must not store a permanent public download URL, and must not open `/{allPaths=**}`.

### 8.2 Object

One optional object per expense:

```text
expense-receipts/{actorUid}/{transactionId}/receipt
```

`actorUid` is the signed-in user. `transactionId` is the same id sent to `createExpense`. The client cannot choose another prefix.

Allowed formats, locked for implementation:

| Format | `contentType` | Signature the server must find |
|--------|---------------|--------------------------------|
| JPEG | `image/jpeg` | First three bytes `FF D8 FF` |
| PNG | `image/png` | First eight bytes `89 50 4E 47 0D 0A 1A 0A` |
| WebP | `image/webp` | Bytes 0–3 are `RIFF` (`52 49 46 46`) and bytes 8–11 are `WEBP` (`57 45 42 50`) |
| PDF | `application/pdf` | First five bytes `%PDF-` (`25 50 44 46 2D`) |

Maximum size: 5 MiB (5_242_880 bytes). These limits stay as decided. `contentType` metadata is required and must name the same row as the signature. It is not proof of the format.

### 8.3 Mandatory checks

All of the following are required. A pass on metadata alone is a failure.

1. Do not treat the object’s `contentType` as proof of its format.
2. Read the signature bytes and accept the object only when those bytes match exactly one row in §8.2 and `contentType` names that same row. Reject an unrecognized body even when `contentType` is one of the four types. Reject a recognized signature paired with any other `contentType`.
3. Keep server-side size and exact-path checks. Metadata `size` must be an integer from 1 through 5_242_880. The path must be exactly `expense-receipts/{callerUid}/{transactionId}/receipt`, with no extra segment and no `..`.
4. Do not verify, upload, or delete Storage inside a Firestore transaction callback. The client upload happens before the callable. The callable’s Storage work happens before `runTransaction` or after it has returned.
5. Verify the object before starting the financial transaction. Once `runTransaction` has been started, do not delete the object, including when the transaction fails or its result is ambiguous.
6. A transaction retry must not write a second ledger line and must not delete a receipt. A read that finds no expense and no idempotency record is not proof that the object is unused: another request with the same actor, transaction id, and receipt path may commit it before a delete. §8.8 forbids that delete.

The signature read is a ranged read of the first 12 bytes through the Admin SDK, before the transaction, and only for the generation string taken from that object's metadata. The byte request and any pre-transaction delete send that same decimal string. `FileOptions.generation` is not used: this SDK converts it with `Number()` and can round a value above `Number.MAX_SAFE_INTEGER`. If that generation cannot be read, verification fails and does not delete. A newer live generation is not read or deleted as a fallback. If metadata `size` is above 5 MiB, reject without reading the body into memory. Do not download the object inside the transaction.

### 8.4 Upload sequence

1. The form keeps the file local until the user confirms submit.
2. The client checks type and size. That check is not authoritative.
3. The signed-in user uploads with `uploadBytes` to the path above, content type set to one of the four types. This upload is not inside a Firestore transaction.
4. `createExpense` receives `receiptPath` equal to that path, or `null` when the user attached nothing.
5. The function checks the path. A path for any other uid, or any other object name, fails immediately. Do not delete that other object.
6. For the caller’s exact path, the function reads size, generation, and the signature outside any transaction. The signature bytes and a mismatch delete both target that generation, not a newer live object. Acceptance requires §8.3. A definite mismatch of signature, `contentType`, or size deletes that inspected generation outside any transaction, then returns. Do not start `runTransaction`. Any other Storage error does not delete. A path that is not the caller’s exact object is never deleted.
7. Only a verified object, or a null receipt, may enter the transaction in §6.2. The callback stores `{ storagePath, generation, contentType, sizeBytes, uploadedAt }` on `financePayload.receipt` from the values already verified. `contentType` is the type confirmed by the signature. It does not store a download URL. The callback does not call Storage. The same transaction stores `receiptPath` and `receiptGeneration` on the idempotency record (§9).
8. If `runTransaction` commits, leave the object in place. A staff pending commit keeps it. An Admin post keeps it.
9. If `runTransaction` fails, or the function cannot tell whether it committed, do not delete the object. Do not read “no expense yet” as permission to delete. §8.8.
10. If the upload itself fails, the client does not call `createExpense`.

A later successful retry with the same key and the same existing object returns `reused: true`, writes nothing more, and does not delete the receipt. A pending expense may reference a verified object. The object still has no effect on cash.

### 8.5 Rules to add during implementation

Replace the blanket deny with a single match. Every other path stays denied.

- `read`: false for clients.
- `write`: signed-in user, path uid equals `request.auth.uid`, create only when `resource == null`, size `<= 5 MiB`, content type in the four types, no update and no client delete.
- No list.

The rules check is only a first gate. The server still rejects a file whose signature does not match `contentType`.

Admin SDK reads and deletes bypass these rules. `getExpenseReceiptUrl` is still required so the browser never receives a permanent URL. The callable checks D4, then returns a V4 signed URL that expires in 15 minutes. The URL is not written on the transaction.

### 8.6 Files and infrastructure implementation will touch

Planning does not change these. Implementation will:

| File | Change |
|------|--------|
| `storage.rules` | The single match in §8.5. No other path opened. |
| `firebase.5b.json` or the Stage 5B emulator config | Start Storage on a port that is not 9199 if 9199 is already taken, and not the Stage 5F.3 ports. Do not reset other emulators. |
| `functions/src/finance/expense-receipt.ts` | Admin SDK size, generation, and signature check. Delete only a definite pre-transaction mismatch of the caller’s own object. Never delete after a transaction starts. Signed URL only when an expense references that path and generation. No Storage call from a transaction callback. |
| `src/modules/expenses/ExpenseCreatePage.tsx` | Local file check and `uploadBytes` to the fixed path. |
| `src/services/firebase/client.ts` | Only if the Storage emulator port must be configurable. Do not point the app at production Storage during tests. |

`firebase-admin` 13 is already a Functions dependency and can call `getStorage()`. No new storage library is required for the design above.

### 8.7 Failure behavior

| Failure | Result |
|---------|--------|
| User submits with no file | Allowed. `receipt` is null. |
| Browser rejects type or size | Callable is not sent. |
| Upload fails | Callable is not sent. No expense document. |
| Valid file, matching `contentType` and signature | Metadata stored. No public URL. |
| Body is not one of the four signatures, while `contentType` is an allowed value | Create fails before the transaction. No financial write. Caller object deleted outside any transaction. |
| Signature is valid and `contentType` names a different type | Same rejection and caller-object delete. |
| Size above 5 MiB | Rejected from metadata before a body read. No financial write. Caller object deleted outside any transaction. |
| Path is not the caller’s exact object | Create fails. That object is not deleted. No financial write. |
| Verified upload, then the transaction fails (date, balance, reconciliation, conflict) | This attempt does not itself post. The object is retained. If nothing references it, it is an inaccessible orphan. It is not deleted. |
| Two creates, same actor, transaction id, and receipt path; one fails and the other commits | One expense. The failed call does not delete. The committed idempotency `receiptPath` and `receiptGeneration` match the object. |
| A cleanup attempt after that commit | No delete. The posted or pending expense still references the object. |
| Transaction result is ambiguous | Object retained. The same key is retried. Replay if the commit landed; otherwise one post is still possible. No delete either way. |
| Transaction callback retries | One ledger line at most. The receipt of a committed expense remains. |
| Same key retried after success, receipt still present | `reused: true`. No second debit and no second balance write. Receipt remains. |
| Approval fails validation | Pending expense and its receipt remain. No Storage delete. |
| Staff reads another user’s receipt URL | Not-found. No URL. |
| Posted expense | Receipt metadata is immutable (D7). |

### 8.8 Concurrent requests and cleanup

Two `createExpense` calls that use the same actor, the same `transactionId`, and the same receipt path share one object:

```text
expense-receipts/{actorUid}/{transactionId}/receipt
```

Storage rules allow create only, so that path is not overwritten while the object exists. Both calls can verify it and both can enter `runTransaction`. Firestore serializes the writes. The financial result is still one expense and, for an Admin post, one debit and one balance delta.

The committed idempotency record stores the exact object, not only a hash:

```text
receiptPath          // null, or expense-receipts/{actorUid}/{transactionId}/receipt
receiptGeneration    // null, or the generation string read before the transaction
```

The expense `financePayload.receipt` stores that same path as `storagePath` and the same `generation`. A later read treats the record as referring to this object only when both values match. The request hash includes both values and is not used as a substitute for them, because the hash cannot be reversed.

Inside the transaction, still with no Storage call:

- The same idempotency key, the same hash, and the same stored path and generation return the stored result. No further ledger or balance write. No delete.
- An expense document already committed for this transaction id by this actor, with that path and generation, is the one expense. The other call replays or conflicts. It does not delete.
- A different idempotency key with the same transaction id conflicts on the existing document. The winner’s receipt stays.

Automatic deletion after the transaction starts is unsafe. This interleaving is possible:

1. Request A’s transaction fails.
2. A reads and sees no expense and no idempotency record for the path.
3. Request B, with the same actor, transaction id, and receipt path, commits.
4. A deletes the object B just referenced.

A second read does not close that gap. A delay, a lease, or a sweeper does not close it either while another matching request may still commit. Stage 5B therefore does not delete on a transaction failure, a conflict, a retry, or an ambiguous result. The object stays.

If no expense references it, the object is an inaccessible orphan. Client Storage reads stay denied. `getExpenseReceiptUrl` returns a URL only when an expense the caller may read stores that path and generation. An orphan has no such expense, so the app cannot open it. It is not a financial record. Stage 5B does not add a sweeper.

An ambiguous `runTransaction` result means the function must not claim that the commit did not happen and must not delete. The client retries the same idempotency key, transaction id, and path. If the record is present and matches, the retry returns `reused: true` with the original posting and the original receipt. If it is absent, the retry may post once. Either way the object remains.

The only automatic delete is a definite pre-transaction mismatch of signature, `contentType`, or size, and only for the caller’s exact path. That object cannot be committed by a concurrent request, because every commit has to pass the same checks and the object cannot be replaced in place. A Storage error that is not a definite mismatch is not this case. Do not delete it. Do not apply this delete after `runTransaction` has started. Do not delete a different user’s object.

Objects left by a closed tab, before any callable, are the same kind of inaccessible orphan. Stage 5B does not sweep them.

---

## 9. Idempotency

Create hash includes actor uid, operation `create_expense`, account id, payment method id, category id, amount, business date, normalized note, normalized receipt path (or null), and receipt generation (or null).

The idempotency record is written in the same transaction as the expense. That transaction does not call Storage. For `create_expense` the record stores the existing fields plus:

```text
receiptPath
receiptGeneration
```

Both are null when the expense has no receipt. When it has one, they are the exact path and the generation verified before the transaction. The expense stores the same pair. Replay and conflict checks use those fields to see whether the committed record names that object. The hash alone cannot show the path or the generation.

Approval keeps the existing approval hash (actor, transaction id, note) so payment approval does not change. The expense branch must not replay a payment key as an expense. Approval records do not gain a receipt field and never delete Storage.

A successful retry returns `reused: true`, does not write a second ledger line or a second balance delta, and does not delete the receipt. Concurrent creates with one transaction id and one receipt path produce one document and leave that object in place, including when one of the calls fails. Concurrent approves produce one debit. A callback that runs twice is still one debit. No transaction outcome deletes the receipt (§8.8).

---

## 10. UI

| Surface | Behavior |
|---------|----------|
| Settings | Admin category name and active flag. No remove control. |
| `/expenses` | Own rows for staff. All rows for Admin. Status, snapshot names, amount, date. |
| `/expenses/new` | Category, amount, payment method, compatible non-portal destinations, date, note, optional file. Confirm dialog shows category, method, destination, and amount. Status comes from the callable. |
| `/expenses/:transactionId` | Detail. Pending and rejected are not labeled posted. Receipt opens through `getExpenseReceiptUrl` when present. No edit and no reverse. |
| Approvals | Third type `expense` only. Same confirm and reject-reason behavior as Stage 5A. Fund transfers stay out of this queue. |
| Main Hisab and cashbook | Posted debit links to the expense. Pending expenses are absent from day activity. |

Navigation: one `expenses` module, route `/expenses`, visible to Admin and to staff with `expenses.create`. Do not also add a second sidebar entry.

---

## 11. What must not change

- Stage 5A payment, credit-application, refund, dues, and receipt-print behavior.
- Payment and credit-application branches inside approve and reject.
- Stage 5F transfer and reversal math, eligibility, and entry classes.
- Financial opening publication.
- Godown and inventory writers.
- Client write access to `financialLedger`, `financialBalances`, `transactions`, and `approvalRequests`.
- The current deny on every Storage path other than the one match in §8.5, and that match is not applied in this planning pass.
- Salary and accessory entry classes. Do not post them as `expense`.

---

## 12. Decisions closed

D1–D7 are decided. The receipt allow-list is decided: JPEG, PNG, WebP, and PDF, maximum 5 MiB.

§8.3 and §8.8 are mandatory. No product question remains open.

Limitation: a verified receipt whose create did not commit, or whose commit status is unknown, stays in Storage. If no expense references it, it is an inaccessible orphan. Stage 5B does not sweep it, because a sweep can delete an object a concurrent create still commits. Implementation still waits for explicit approval.

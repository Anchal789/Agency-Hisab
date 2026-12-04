# Stage 5B — Implementation Readiness

**Document:** `docs/PHASE_5B_IMPLEMENTATION_READINESS.md`  
**Project:** Hisab — Miragpur Indane Gas Agency  
**Design:** `docs/PHASE_5B_ARCHITECTURE.md` (revised 2026-12-02 for receipt signatures, not yet approved to build)  
**Authority:** `docs/PHASE_5_MASTER_ARCHITECTURE.md`  
**Date:** 2026-12-02  
**Status:** Planning only. **Do not implement until this revision is explicitly approved.**

Owner decisions D1–D7 are now requirements. The earlier recommendations that omitted payment method, deferred photos, showed every staff member every expense, and allowed portal destinations are withdrawn.

---

## 0. Verdict

Stage 5B can be built on the current ledger, settings, idempotency, and approval code, plus one narrow Storage rule that does not exist yet.

`expenseCategories` is parsed and never edited. No callable writes `entryClass: expense`. `storage.rules` denies every read and write. The Storage client is already constructed, and `firebase-admin` can read object bytes, so receipt support does not need a new storage product. It does need the rule, a signature verifier that runs outside Firestore transactions, and a Storage emulator during tests. This pass does not add them.

The receipt allow-list is locked: JPEG, PNG, WebP, and PDF, maximum 5 MiB. `contentType` is not proof of format. Architecture §8.3 is mandatory. No product question remains open.

---

## 1. Documents and code inspected

Documents: Phase 5 master architecture §11–§12, §50–§51, §71, §91; Stage 5A architecture and Steps 1–8 reports; this file and `docs/PHASE_5B_ARCHITECTURE.md` before the revision.

Code confirmed for this revision:

| Area | Finding |
|------|---------|
| Settings | `manageAgencyConfig` has no expense-category action. `SettingsPage` has no expense-category section. |
| Permissions | `expenses.create` exists and is off by default. Settings and Approvals stay Admin-only. |
| Ledger | Reuse `prepareLedgerLinesInTx`, `commitLedgerLinesInTx`, and `commitBalanceDeltasInTx`. Expense debit matches the credit-refund direction, not the customer-payment credit. |
| Compatibility | `isDestinationCompatibleWithPaymentMethod` is the D1 check. |
| Reconciliation and dates | Unchanged helpers from Stage 5A. |
| Approvals | Type allow-list excludes `expense` today. Extending it with only `expense` is required. Fund transfers must stay excluded. |
| Storage | Client SDK and bucket env exist. Rules are deny-all. No upload call and no Admin Storage use. `firebase.5a-step2.json` does not start Storage. |
| Cashbook | Server balance plus ledger lines. Posted expense debits will appear once the writer exists. Pending rows will not, because they have no ledger line. |

---

## 2. Requirements after review

Create body:

```text
idempotencyKey, transactionId, accountId, paymentMethodId, categoryId,
amountPaise, businessDate, note, receiptPath
```

`transactionId` stays client-supplied and stable for one attempt, as with payments. `receiptPath` is null when there is no file.

The server validates method compatibility, destination ownership, balance, category, date, gate, reconciliation, and the receipt object. Receipt format comes from the file signature. Size and the exact path are checked on the server. Storage verification and the rare pre-transaction delete stay outside the Firestore transaction. After a transaction starts, the receipt is not deleted. The client does not write ledger or balance documents and does not treat a click as a post.

Pending staff expenses have zero financial effect. Approval repeats every post-time check against current data. Category snapshots stay on the expense. Posted rows are not editable.

---

## 3. Receipt gap

Safe to specify, not safe to call today.

| Present | Missing until implementation |
|---------|------------------------------|
| `getStorage()` in the web client | A rules match that allows one create on `expense-receipts/{uid}/{transactionId}/receipt` |
| Bucket env and Storage emulator port 9199 in `firebase.json` | A Stage 5B emulator config that starts Storage without resetting Stage 5F.3 |
| `firebase-admin` in Functions | Signature, size, generation, and exact-path check before the transaction. Delete only a definite pre-transaction mismatch. Never delete after a transaction starts. Signed URL only for a referenced generation. |
| Deny-all rules | Those rules must remain deny-all for every other path |

Rejected workarounds: Firestore file bytes, a permanent download URL on the transaction, a public object, or a client rule of `allow read, write: if request.auth != null`.

Files implementation must add or edit for receipts are listed in architecture §8.6.

---

## 4. Risks and tests

| Risk | Prevention | Test |
|------|------------|------|
| Second debit on retry | Ledger id `expense_{transactionId}` and the create hash include method and receipt path | Same key reuses; one debit; one balance delta |
| Staff expense posts early | Staff branch never calls the ledger helpers | Balance unchanged; no ledger line |
| Approval edit breaks Stage 5A or 5F | Expense branch only | Re-run Stage 5A approval, payment, credit, and refund suites, and fund-transfer unit tests |
| Inactive method, category, or destination | Re-read on create and on approval | Deactivate between submit and approve; pending remains; `lastAttempt` stored; balance unchanged |
| Portal destination | Reject `ownership === 'portal'` and missing ownership on the server even if the method matches | Callable rejected; no document when the create itself is the post |
| Client amount or status | Zod and server snapshots | Stored names come from settings, not the client |
| Future or pre-opening date | `validateHisabBusinessDate` on create and approval | No transaction document |
| Reconciliation skipped on approval | `postingBlockedByReconciliation` in the expense approval branch | Staff pending succeeds; approve fails; balance unchanged |
| Negative balance | `balancePaise < amountPaise` fails post and approval | No debit. Pending row may exist and stay pending |
| Staff reads another expense | Query constraint `createdBy == uid`; get returns not-found | Staff token cannot read an Admin or other staff id, including the receipt URL |
| Category id removed | Payload ids must include every existing id | Removing an unused id fails |
| History renamed away | Snapshot fields are not updated | `getExpense` returns the submit-time name after rename and deactivate |
| Cashbook double count | Do not merge `transactions` into the cashbook | Pending and rejected absent; posted debit once; displayed balance is the balance document |
| Photo accepted from `contentType` alone | Server reads the signature and requires the same type as `contentType`. Size and the exact path are checked too | E28–E30, E37, E38 |
| Storage work inside the transaction | Verify, and any pre-transaction mismatch delete, run outside `runTransaction`. The callback has no Storage calls | E40, E41 |
| Failed create deletes a receipt another request commits | No Storage delete after `runTransaction` starts. A missing expense on one read is not permission to delete. The idempotency record stores `receiptPath` and `receiptGeneration` | E44, E45, E46 |
| Retry or ambiguous failure deletes a posted receipt | Success, replay, conflict, and an unknown commit result do not delete. Replay requires the stored path and generation | E41, E42, E47 |
| Cleanup deletes another user’s file | A path mismatch returns before any delete | E39 |
| Public receipt | Client read stays false. Signed URL only, 15 minutes, after D4 | Direct Storage read by the client SDK is denied |
| Posted row edited | No update callable | A second create with the same posted id does not change category, amount, or receipt |
| False-green tests | Assert ledger id, direction, entry class, delta, and absence of obligation and inventory writes | Posting cases below |

---

## 5. Implementation sequence

Do not start until this revision is approved. Each step stops after its tests.

### Step 1 — Shared rules and schemas

**Depends on:** this approval. Receipt limits stay JPEG, PNG, WebP, and PDF, maximum 5 MiB.

**Create:** `shared/schemas/finance-expenses.ts`, `shared/rules/expenses.ts`.

Pure checks: positive paise, active category, method compatible with destination, ownership allow-list, would-not-go-negative, category id set may only grow, receipt path shape, cashbook link for `expense`.

**Unit tests:** those checks, including portal rejection and a staff/admin visibility predicate.  
**Regression:** `tests/unit/hisab-customer-entry.test.ts`.  
**Done when:** the helpers do not import Firebase.

### Step 2 — Category settings

**Depends on:** Step 1.

**Modify:** `shared/schemas/agency-settings.ts`, `functions/src/settings/manage-agency-config.ts`, `src/modules/settings/SettingsPage.tsx`, English and Hindi strings.

**Emulator:** `tests/integration/phase5b-expense-categories.emulator.test.ts`.

**Done when:** Admin can add, rename, and deactivate; cannot drop an id; staff settings call is denied.

### Step 3 — Receipt rules and verifier

**Depends on:** Step 1. Can run beside Step 2.

**Modify:** `storage.rules` only as architecture §8.5.  
**Create:** `functions/src/finance/expense-receipt.ts`.  
**Emulator config:** a Stage 5B config that starts Storage on a free port. Do not edit `firebase.5a-step2.json` in a way that starts Storage on the Stage 5F.3 project, and do not reset emulators.

**Tests:** rules unit test or emulator test that a client cannot read the object, cannot write another prefix, and cannot exceed size or type. Verifier accepts a matching signature and `contentType`. It rejects an invalid body with an allowed `contentType`, a valid signature with the wrong `contentType`, an oversized object, and another user’s path. A wrong-user path is not deleted. No financial collections are written in this step, and the verifier is not invoked from a transaction callback.

**Done when:** deny-all still holds for every path except that one create.

### Step 4 — Admin `createExpense`

**Depends on:** Steps 1–3.

**Create:** `functions/src/finance/create-expense.ts`. **Modify:** `functions/src/index.ts`.

Reuse opening-gate reads, date validation, reconciliation predicate, ledger and balance helpers, and `writeIdempotencyInTx`. The expense idempotency write adds `receiptPath` and `receiptGeneration` on that create record. Do not change the fields written for Stage 5A payment, credit, or refund keys. This is the safety adjustment inside Step 4. The nine steps stay nine.

**Emulator:** `tests/integration/phase5b-admin-expense.emulator.test.ts`. Cover one debit, balance delta, method mismatch, portal, negative balance, reconciliation, unpublished opening, bad date, inactive category, and a verified receipt kept on success. A definite transaction failure after a valid upload retains the object. Two concurrent creates with the same actor, transaction id, and receipt path produce one expense; if one fails and the other commits, the object remains and the committed idempotency path and generation match it. A cleanup attempt after that commit does not delete. An idempotent retry keeps one posting and the receipt. An ambiguous transaction failure retains the object and does not create a second debit on retry.

**Regression:** `tests/unit/customer-payment-foundation.test.ts` and fund-transfer unit tests.  
**Done when:** no obligation or inventory document is written.

### Step 5 — Staff pending create

**Depends on:** Step 4.

**Modify:** the staff branch of `create-expense.ts`.

**Emulator:** staff with permission writes pending and an approval request only, including when a receipt object was verified. Staff without permission is denied. Balance is unchanged even if the live balance is below the amount.

**Done when:** those assertions pass.

### Step 6 — Approve and reject

**Depends on:** Step 5.

**Modify:** `approve-financial-transaction.ts`, `reject-financial-transaction.ts`, and `FINANCIAL_APPROVAL_TYPES` by adding `expense` only.

Revalidate method, ownership, compatibility, balance, reconciliation, category, date, and gate.

**Emulator:** approve once; replay; validation failure then success with the same key; reject with reason and no ledger line; staff approve denied.

**Regression:** `phase5a-staff-approval.emulator.test.ts` and `phase5a-credit-application.emulator.test.ts`.  
**Done when:** those suites and the expense cases pass.

### Step 7 — History, detail, and receipt URL

**Depends on:** Steps 4–6.

**Create:** `functions/src/finance/expense-reads.ts`, `src/services/api/finance-expenses.ts`, `src/modules/expenses/ExpensesPage.tsx`, `ExpenseCreatePage.tsx`, `ExpenseDetailPage.tsx`.  
**Modify:** `src/app/App.tsx`, `shared/rules/permissions.ts`, `src/components/navigation/Sidebar.tsx`, i18n, and `firestore.indexes.json` only for the staff query `type + createdBy + businessDate` and the admin query that is actually used.

**Tests:** staff list and get omit other creators; Admin sees both; form sends method, destination, and optional path; upload uses the fixed path; no edit control on a posted row.

**Done when:** empty, loading, error, and permission-denied states exist, in English and Hindi.

### Step 8 — Approvals UI

**Depends on:** Step 6 and Step 7.

**Modify:** Approvals list and detail for `expense` (category, method, destination, amount, date, note, receipt link). Do not show fund transfers.

**Tests:** extend `tests/unit/financial-approvals.test.ts` and `tests/unit/approvals-ui.test.tsx`.  
**Done when:** the two Stage 5A types still approve through the same callable.

### Step 9 — Hisab and cashbook link, then stop

**Depends on:** Step 7.

**Modify:** the Hisab link helper so `expense` opens `/expenses/:transactionId`. Main Hisab may link to `/expenses/new` for actors who can create. Do not compute a second balance.

**Regression:** `tests/unit/hisab-entry-ui.test.tsx`, fund-transfer reversal unit tests, and one Stage 5A payment emulator file.  
**Done when:** one posted debit is visible, pending is absent, and transfer links are unchanged.

No Phase 5C.

---

## 6. Test matrix

Amounts are paise. “No financial effect” means no new ledger line, no balance change, and no obligation or inventory write.

| Id | Setup | Action | Expected | Financial effect |
|----|-------|--------|----------|------------------|
| C1 | Admin | Add category Tea | Stored active | None |
| C2 | Tea | Rename | Settings name changes | Existing snapshot unchanged |
| C3 | Any category | Deactivate | `active: false` | Existing rows still readable |
| C4 | Unused category | Remove its id | Rejected | None |
| C5 | Duplicate name | Save | Rejected | None |
| C6 | Staff | `setExpenseCategories` | Denied | None |
| E1 | Balance 50_000, compatible cash method, agency destination | Admin create 20_000 | `posted` | One `expense` debit; balance 30_000 |
| E2 | Same, staff with `expenses.create` | Create 20_000 | `pending_approval` | Balance stays 50_000 |
| E3 | E2 | Admin approve | `posted` | Then one debit; balance 30_000 |
| E4 | E2 | Reject with reason | `rejected` | Balance stays 50_000 |
| E5 | No `expenses.create` | Create | Denied | None |
| E6 | Staff | Approve | Denied | None |
| E7 | Future date or date before opening | Create or approve | Invalid argument | No post |
| E8 | Opening not published | Create | Failed precondition | None |
| E9 | Missing balance document | Create or approve | Failed precondition | None |
| E10 | `needsReconciliation === true` | Admin create; staff pending then approve | Posts rejected; pending create allowed | None |
| E11 | Balance 10_000 | Admin create 20_000, and approve of such a pending row | Rejected | None |
| E12 | Method not compatible with destination | Create or approve | Rejected | None |
| E13 | Portal destination, even if a method matches | Create or approve | Rejected | None |
| E14 | `third_party_held`, compatible method, sufficient balance | Admin create | Posted | One debit |
| E15 | Same create key and body | Retry | `reused: true` | Still one debit if the first posted |
| E16 | Same key, different amount or method | Retry | Conflict | First effect only |
| E17 | Two concurrent creates, one transaction id | Both | One document | One debit and one delta |
| E18 | Two concurrent approves | Both | One debit | One delta |
| E19 | Pending, then category or method deactivated | Approve | Still pending, `lastAttempt` set | None |
| E20 | E19 fixed, same approval key | Approve | Posts once | One debit |
| E21 | Posted, then rename and deactivate category | Staff owner and Admin `getExpense` | Snapshot name remains | No further delta |
| E22 | Staff A and staff B each have an expense | A lists and gets B’s id | A sees only A; B’s id is not-found | None |
| E23 | Admin | List | Both rows | None |
| E24 | Posted expense | Cashbook for that destination and date | One debit linked to the expense | Server balance, not a sum of rows |
| E25 | Pending and rejected | Cashbook and Main Hisab day list | Absent | None |
| E26 | Existing transfer and reversal | Cashbook | Unchanged | Unchanged |
| E27 | No file | Create | Success, `receipt` null | As E1 or E2 |
| E28 | JPEG at or under 5 MiB, `contentType` `image/jpeg`, signature `FF D8 FF`, caller’s exact path | Create | Metadata stored; no public URL | As E1 or E2 |
| E29 | PNG, WebP, or PDF, each with its matching `contentType` and signature, within 5 MiB | Create | Accepted | As E1 or E2 |
| E30 | Body is not JPEG, PNG, WebP, or PDF, while `contentType` is one of those four | Create | Rejected before the transaction; caller object deleted | None |
| E31 | Client Storage SDK reads the object | Read | Denied by rules | None |
| E32 | Owner or Admin `getExpenseReceiptUrl` | Request | Signed URL, about 15 minutes | None |
| E33 | Other staff `getExpenseReceiptUrl` | Request | Not-found | None |
| E34 | Posted expense | Attempt to change amount, category, or receipt | No such callable; retry does not mutate | Unchanged |
| E35 | English and Hindi | Settings, form, list, approvals, cashbook | Strings present | None |
| E36 | Narrow and wide layout | Form, file control, list, dialogs | Usable; table only from `md` up | None |
| E37 | Valid signature with a different allowed or disallowed `contentType` | Create | Rejected before the transaction; caller object deleted | None |
| E38 | Object larger than 5_242_880 bytes | Create | Rejected from size metadata; caller object deleted | None |
| E39 | `receiptPath` under another uid | Create | Rejected; that object is not deleted | None |
| E40 | Signature and path verified, then balance or reconciliation rejects the post | Create | This attempt does not post. Object retained. Not deleted | None |
| E41 | Posting callback is executed again after the commit | Firestore retries the transaction | One debit; the posted expense’s receipt still exists | One debit |
| E42 | Successful create, receipt still stored, same key and body | Retry the callable | `reused: true`. Stored `receiptPath` and `receiptGeneration` match the object. No second debit or balance write. Receipt remains | Still one debit |
| E43 | Staff pending expense with a verified receipt, then balance too low to approve | Approve | Pending remains; receipt remains; no Storage delete | None |
| E44 | Two in-flight creates, same actor, transaction id, and receipt path | Both call `createExpense` | One expense document. One debit if posted. Receipt remains | One debit and one delta, or none if both stay pending |
| E45 | Same pair; one transaction fails and the other commits | Loser returns after the winner commits | Loser does not delete. Winner’s expense and idempotency record name that path and generation | One posting |
| E46 | E45, then the failed request’s cleanup path runs | Delete is not invoked for that object | Object still present. Expense still references it | Unchanged |
| E47 | `runTransaction` ends without a known commit status | Retry the same key, transaction id, and path | Object retained. If the first attempt committed, `reused: true` and still one posting. If it did not, one post is allowed and the receipt remains | One posting at most |
| R1 | Stage 5A fixtures | Payment, staff payment, credit application, refund, approval | Previous assertions | Unchanged |
| R2 | Stage 5F fixtures | Transfer and reversal unit tests | Previous assertions | Unchanged |

---

## 7. Decisions closed

D1–D7 are closed. The receipt allow-list is closed: JPEG, PNG, WebP, and PDF, maximum 5 MiB. Signature checks, the transaction boundary in architecture §8.3, and the no-delete-after-transaction rule in §8.8 are mandatory. No product question remains open.

Limitation: a verified object whose create failed, or whose commit status is unknown, remains in Storage. Unreferenced objects are inaccessible orphans. Stage 5B does not sweep them. Do not implement until explicitly approved.

---

## 8. Must not change

Architecture §11. This planning revision does not change application code, Cloud Functions, Firestore rules, Storage rules, indexes, tests, emulator processes, production data, or Git state.

---

## 9. This revision

**Updated**

- `docs/PHASE_5B_ARCHITECTURE.md` — concurrent receipt cleanup. No delete after a transaction starts. Idempotency stores `receiptPath` and `receiptGeneration`. Orphans retained. §8.8.
- `docs/PHASE_5B_IMPLEMENTATION_READINESS.md` — same rule in the risk table, Step 4, and tests E40 and E42–E47. Nine implementation steps unchanged.

**Not modified:** application source, Firebase configuration, rules, indexes, functions, tests, data, and Git state.

No emulator was started or reset. Nothing was deployed, committed, or pushed.

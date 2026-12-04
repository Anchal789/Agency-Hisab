# Stage 5B Step 6 — Implementation Report

**Project:** Hisab — Miragpur Indane Gas Agency  
**Step:** Admin approval and rejection of staff expenses  
**Date:** 2026-12-04  
**Verdict:** **Pass.** Expense approval posts once. Expense rejection posts nothing. Stage 5A payment, credit, and refund behavior passed when those suites were run one file at a time. Step 7 has not been started.

---

## 1. Files created and modified

**Created**

- `functions/src/finance/approve-expense.ts`
- `tests/integration/phase5b-expense-approval.emulator.test.ts`
- `tests/unit/approve-expense.test.ts`
- `docs/PHASE_5B_STEP_6_IMPLEMENTATION_REPORT.md`

**Modified**

- `functions/src/finance/approve-financial-transaction.ts` — expense branch inside the existing callable. Admin is still checked before the transaction.
- `functions/src/finance/reject-financial-transaction.ts` — expense is an accepted rejection type. The rejection still creates no ledger or balance write.
- `shared/rules/financial-approvals.ts` — `FINANCIAL_APPROVAL_TYPES` now includes `expense`.
- `tests/unit/financial-approvals.test.ts` — allow-list expectation updated. `APPROVAL_QUEUE_TYPES` is unchanged.

`receiveCustomerPayment`, `applyCustomerCredit`, refund callables, and `writeIdempotencyInTx` were not modified. Customer-payment and credit-application branches inside approval were not rewritten.

---

## 2. Callable behavior

Both callables stay on `asia-south1`. Input schemas are unchanged.

`approveFinancialTransaction` input: `idempotencyKey`, `transactionId`, optional `note`.

`rejectFinancialTransaction` input: `idempotencyKey`, `transactionId`, `reason` of at least 3 characters.

Authorization order is unchanged and runs before idempotency:

| Caller | Approval and rejection |
|---|---|
| Signed out | `unauthenticated` |
| Staff without `payments.create` | `permission-denied` |
| Staff with `payments.create` | `permission-denied`, code `admin_required` |
| Admin | Allowed |

The amount, destination, method, category, and business date come from the stored expense. The client note is only a decision note. The client reason is only the rejection reason.

---

## 3. Expense validation and state transitions

Approval requires a pending expense and a pending `approvalRequests` document whose type is `expense` and whose transaction id, amount, and business date match the expense.

Inside the same transaction it revalidates the opening gate, publication pointer, business date, active category, active method, active destination, ownership (`agency` or `third_party_held` only), method compatibility, reconciliation flag, and sufficient balance.

Success sets the expense to `posted` and `approval: approved`, sets `financePayload.ledgerEntryId` to `expense_{transactionId}`, and sets the approval request to `approved` with `lastAttempt: null`. Category, destination, and payment-method snapshots are not rewritten. The receipt object is not read or deleted.

Rejection sets the expense and the approval request to `rejected`, stores the admin, time, and reason, and writes `finance.financial_transaction_rejected`. It does not set a ledger id.

A posted expense cannot be rejected. A rejected expense cannot be approved. A second look at an already posted expense returns the posted result and does not add another debit.

---

## 4. Atomic posting

One successful approval writes:

- one posted expense
- one approval request with status `approved`
- one ledger debit `expense_{transactionId}`, `entryClass: expense`, direction `debit`, the original amount, destination, business date, and `recordScope: operational`
- one balance decrease of that amount
- one audit row `finance.financial_transaction_approved`
- one approval idempotency record with `state: posted`

The emulator check showed balance `10000` to `7500` for a `2500` paise expense, one ledger row, and unchanged obligation, inventory, supplier-payable, and owner-loan sentinels.

---

## 5. `lastAttempt` and retry

A live validation failure updates only `approvalRequests.lastAttempt` and the approval idempotency record (`state: validation_failed`). The expense stays `pending_approval`. No ledger row is created. The balance is unchanged.

The same approval key, after the balance was restored, posted once and cleared `lastAttempt`. Covered failure codes included unpublished opening, future date, date before opening, invalid date, missing and inactive category, missing and inactive method, missing and inactive destination, portal ownership, missing ownership, unsupported ownership, incompatible method, publication mismatch, reconciliation, and insufficient balance.

A missing expense returns `transaction_not_found` and does not write an idempotency record. A missing approval request returns `approval_request_missing` and does not write one either.

---

## 6. Idempotency and concurrency

Observed on the isolated Firestore emulator:

- Same approval key and note: second call `reused: true`, one debit.
- Same key with a different note: `idempotency_conflict`.
- Another admin uid: `permission_denied`.
- Two concurrent identical approvals: one `reused: false`, one `reused: true`, one debit, balance decreased once.
- Two concurrent approval and rejection attempts: exactly one fulfilled. Posted means one debit and the balance decrease. Rejected means no debit and the original balance.
- Approval after rejection: `transaction_terminal`, no debit.
- Rejection after approval: `transaction_terminal`, the posted expense and its one debit remain.
- Same rejection key and reason: `reused: true`. Same key with another reason: `idempotency_conflict`. A new key on an already rejected expense returns the original reason and does not add a second audit row.

---

## 7. Rejection has no financial effect

A rejected expense stayed without a ledger document. Destination balance stayed `10000`. `ledgerEntryId` stayed null. The approval request status became `rejected`.

---

## 8. Receipt preservation

Approval and rejection do not call Storage. A pending expense stored generation `9007199254740993`. After approval, that generation and path were still on the expense. A rejection test stored generation `44`. The fake store recorded no deletes, and the generation remained on the rejected expense.

---

## 9. Stage 5A regression

These commands were run one file at a time against the isolated Stage 5A emulator. Each exited 0.

| Command | Result |
|---|---|
| `npx vitest run tests/integration/phase5a-staff-approval.emulator.test.ts --config vitest.rules.config.ts` | 12 passed |
| `npx vitest run tests/integration/phase5a-credit-application.emulator.test.ts --config vitest.rules.config.ts` | 17 passed |
| `npx vitest run tests/integration/phase5a-admin-payment.emulator.test.ts --config vitest.rules.config.ts` | 22 passed |
| `npx vitest run tests/integration/phase5a-credit-refund.emulator.test.ts --config vitest.rules.config.ts` | 13 passed |

An earlier single Vitest command that started all four files together failed 39 tests with `destination_not_eligible`. Those files share `settings/agency` on one emulator. The sequential rerun is the regression result.

---

## 10. Stage 5B regression

| Command | Result |
|---|---|
| `npx vitest run tests/unit/approve-expense.test.ts tests/unit/financial-approvals.test.ts tests/unit/create-expense.test.ts tests/unit/expenses-rules.test.ts` | 37 passed, exit 0 |
| `npx vitest run tests/integration/phase5b-expense-approval.emulator.test.ts --config vitest.rules.config.ts` | 9 passed, exit 0 |
| `npx vitest run tests/integration/phase5b-admin-expense.emulator.test.ts --config vitest.rules.config.ts` | 16 passed, exit 0 |
| `npx vitest run tests/integration/phase5b-staff-expense.emulator.test.ts --config vitest.rules.config.ts` | 9 passed, exit 0 |
| `npm --prefix functions run typecheck` | exit 0 |
| `npm --prefix functions run build` | exit 0 |

---

## 11. Tests not run

- The functions emulator already listening on port `5102` was not restarted, so `approveFinancialTransaction` was not called over that HTTP port. Expense tests called `runApproveFinancialTransaction` and `runRejectFinancialTransaction` in-process.
- `tests/integration/phase5a-customer-dues.emulator.test.ts` was not run. This step does not change due reads.
- Storage rules tests were not run. Storage rules were not changed.

---

## 12. Emulator configuration

- Expense tests: Firestore already listening on `127.0.0.1:8492`, project `hisab-9d3e4`. It was not restarted or cleared. Settings, the opening gate, and the publication pointer were saved and restored.
- Stage 5A regression: `npx firebase emulators:start --config firebase.5a-step2.json --only auth,functions,firestore --project hisab-9d3e4`. Auth `9391`, Firestore `8491`, Functions `5101`, hub `4411`. Those ports were free before startup. This process was left running.
- Default ports `8081` and `9199` were listening and were not used.

---

## 13. Production and git

- No production project was used.
- No Functions, rules, indexes, or other resource was deployed.
- No commit, push, or branch change. The branch remained `main`.

---

## 14. Limitations and verdict

- The read-boundary limitation below was corrected on 2026-12-04. See the correction section.
- The Stage 5B functions process on port `5102` does not contain this code until that process is restarted. The Stage 5A functions process on port `5101` was not restarted for the correction, so it still serves the build from before this change.

**Verdict: Pass.** An admin can approve a pending expense into exactly one debit, or reject it with no financial effect. A failed approval stays pending and can succeed later on the same key. Stage 5A payment, credit application, and refund suites passed when run separately.

Step 7 has not been started.

---

## 15. Correction — read allow-list split

`expense` is no longer part of the list and detail allow-list.

| List | Contents | Used by |
|---|---|---|
| `FINANCIAL_APPROVAL_READ_TYPES` / `FINANCIAL_APPROVAL_TYPES` | `customer_payment`, `customer_credit_application` | Pending list and detail |
| `FINANCIAL_APPROVAL_DECISION_TYPES` | those two, plus `expense` | `approveFinancialTransaction` and `rejectFinancialTransaction` |
| `APPROVAL_QUEUE_TYPES` | payment and credit application only | Unchanged. Expense was not added. |

`isFinancialApprovalType('expense')` is false. `isFinancialDecisionType('expense')` is true. List and detail still return `unsupported_type` for an expense and do not build the customer-shaped detail payload. Approve and reject still accept expense. Ledger, balance, rejection, idempotency, and receipt code were not changed.

**Files**

- `shared/rules/financial-approvals.ts`
- `functions/src/finance/list-pending-financial-approvals.ts` — list and detail call the read allow-list. Test entry points `runListPendingFinancialApprovals` and `runGetPendingFinancialApproval` take the same path.
- `functions/src/finance/approve-financial-transaction.ts` — decision allow-list only.
- `functions/src/finance/reject-financial-transaction.ts` — decision allow-list only.
- `tests/unit/financial-approvals.test.ts`
- `tests/integration/phase5b-approval-read-boundary.emulator.test.ts`

**Tests run for the correction**

| Command | Result |
|---|---|
| `npx vitest run tests/unit/financial-approvals.test.ts` | 5 passed, exit 0 |
| `npx vitest run tests/integration/phase5b-approval-read-boundary.emulator.test.ts --config vitest.rules.config.ts` | 2 passed, exit 0 |
| `npx vitest run tests/integration/phase5b-expense-approval.emulator.test.ts --config vitest.rules.config.ts` | 9 passed, exit 0 |
| `npx vitest run tests/integration/phase5a-staff-approval.emulator.test.ts --config vitest.rules.config.ts` | 12 passed, exit 0 |
| `npx vitest run tests/integration/phase5a-credit-application.emulator.test.ts --config vitest.rules.config.ts` | 17 passed, exit 0 |
| `npx vitest run tests/integration/phase5a-admin-payment.emulator.test.ts --config vitest.rules.config.ts` | 22 passed, exit 0 |
| `npx vitest run tests/integration/phase5a-credit-refund.emulator.test.ts --config vitest.rules.config.ts` | 13 passed, exit 0 |
| `npm --prefix functions run typecheck` | exit 0 |
| `npm --prefix functions run build` | exit 0 |

The read-boundary test approved one expense, rejected another, listed a pending payment and a pending credit application, omitted the expense from that list, returned the payment and credit details in the existing shape, and rejected expense detail with `unsupported_type`.

The Stage 5A commands used the emulator already listening on `8491` / `9391` / `5101`. They were run one file at a time. That functions process was not restarted, so those HTTP calls did not load this correction. They do not call the list or detail callables. The correction itself was executed in-process against Firestore `8492`.

**Not run**

- HTTP list and detail calls through port `5101` or `5102`. Those functions processes were not restarted.
- Approvals UI tests. The queue type list and the screen were not changed.

No deploy, commit, push, or branch change. Step 7 was not started.

---

## 16. Correction — query excludes expenses before the page limit

The previous list query was `status == pending`, ordered by `submittedAt` descending, with `limit + 20`, and then dropped unsupported types in memory. Expenses could fill that window, so a page of payments or credit applications could be short or empty.

The list now queries:

- `status == pending`
- `type in FINANCIAL_APPROVAL_READ_TYPES` (`customer_payment`, `customer_credit_application`)
- `orderBy submittedAt desc`
- `limit + 1`, so the requested page size is unchanged and the extra row only sets `hasMore`

The cursor is still the last returned id, passed to `startAfter`. Expense rows are not candidates, so they do not take slots. Detail is unchanged and still returns `unsupported_type` for an expense. `FINANCIAL_APPROVAL_DECISION_TYPES`, approval, rejection, ledger, balance, idempotency, and receipt behavior were not changed.

`firestore.indexes.json` gained the composite index `approvalRequests` `status + type + submittedAt desc` for that query. It was not deployed. The already-running Firestore emulator on port `8492` accepted the query.

**Tests**

| Command | Result |
|---|---|
| `npx vitest run tests/integration/phase5b-approval-read-boundary.emulator.test.ts --config vitest.rules.config.ts` | 3 passed, exit 0 |
| `npx vitest run tests/unit/financial-approvals.test.ts` | 5 passed, exit 0 |
| `npx vitest run tests/integration/phase5b-expense-approval.emulator.test.ts --config vitest.rules.config.ts` | 9 passed, exit 0 |
| Stage 5A staff approval, credit application, admin payment, and credit refund, each run alone | 12, 17, 22, and 13 passed, exit 0 |
| `npm --prefix functions run typecheck` | exit 0 |
| `npm --prefix functions run build` | exit 0 |

The new list case wrote 25 newer pending expenses and three older payment or credit rows. `limit: 2` returned the two newest eligible rows, in `submittedAt` descending order, with `hasMore: true`. The next page started at the third eligible row. `limit: 1` advanced one eligible row at a time. No expense id was returned.

There is still no expense-specific approval list or detail shape. That remains a later step. The Stage 5A functions process on port `5101` was not restarted, so it does not serve this query. The test called `runListPendingFinancialApprovals` in-process.

No deploy, commit, push, or branch change. Step 7 was not started.

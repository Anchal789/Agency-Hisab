# Stage 5B Step 5 — Implementation Report

**Project:** Hisab — Miragpur Indane Gas Agency  
**Step:** Staff pending expense creation  
**Date:** 2026-12-04  
**Verdict:** **Pass** for the staff pending path that was executed. Approval and rejection were not implemented. Step 6 has not been started.

---

## 1. Files created and modified

**Created**

- `tests/integration/phase5b-staff-expense.emulator.test.ts`
- `docs/PHASE_5B_STEP_5_IMPLEMENTATION_REPORT.md`

**Modified**

- `functions/src/finance/create-expense.ts` — staff pending branch on the existing `createExpense` callable.
- `tests/unit/create-expense.test.ts` — staff transaction does not call ledger or balance helpers.
- `tests/integration/phase5b-admin-expense.emulator.test.ts` — staff with `expenses.create` is now authorized as `pending` instead of `admin_posting_only`.

`functions/src/index.ts` already exported `createExpense` and was not changed in this step. Stage 5A approval callables, payment idempotency writes, Storage rules, and Stage 5F were not modified.

---

## 2. Staff authorization and pending behavior

`createExpense` remains an `asia-south1` callable. `authorizeCreateExpense` still requires a signed-in user with `expenses.create`.

| Caller | Result |
|---|---|
| Signed out | `unauthenticated` |
| Staff without `expenses.create` | `permission-denied` |
| Staff with `expenses.create` | `mode: pending`. One pending expense is created. |
| Admin | `mode: post`. `rejectNonAdminExpensePost` still runs before the posting function. |

A staff submission writes, in one Firestore transaction:

- `transactions/{transactionId}` with `type: expense`, `status: pending_approval`, `approval: pending`
- `approvalRequests/{transactionId}` with `type: expense`, `status: pending`
- one audit row, `finance.expense_submitted`
- one idempotency record

It does not call `prepareLedgerLinesInTx`, `commitLedgerLinesInTx`, `prepareBalanceDocsInTx`, or `commitBalanceDeltasInTx`.

---

## 3. Admin behavior preserved

The Admin transaction is the Step 4 function. It still writes one posted expense, one ledger debit `expense_{transactionId}`, one balance decrease, one `finance.expense_posted` audit row, and one idempotency record. It still creates no approval request.

Staff with `expenses.create` no longer receive `admin_posting_only` from `authorizeCreateExpense`. They cannot enter `createAdminExpense` through the callable. `rejectNonAdminExpensePost` still rejects a non-admin role before posting.

Regression: `tests/integration/phase5b-admin-expense.emulator.test.ts` — 16 passed, exit 0, after the authorization assertion was updated.

The Step 5 suite also posted one Admin expense and confirmed an approval request was not created. The same suite confirmed Admin still rejects `insufficient_balance` and `needs_reconciliation`.

---

## 4. Pending transaction and approval request

Server-derived fields:

- Category snapshot `{ categoryId, name }` from active settings.
- Destination name and ownership from the destination. Allowed ownership is `agency` or `third_party_held`.
- Payment method name from the active method.
- Business date from `validateHisabBusinessDate`. Timezone `Asia/Kolkata`. `recordScope: operational`.
- `amountsPaise.amountPaise` is the validated integer.
- `financePayload.ledgerEntryId` is `null`.
- Optional note is stored only after schema parsing. The client does not supply status, names, or ownership.

Approval request, using the Stage 5A document id and null decision fields:

- `type: expense`, `status: pending`
- `submittedBy`, `submittedAt`
- `businessDate`, `amountPaise`
- `summary`: `{category name} · {destination name} · {amount} paise`
- `customerId: null`
- `lastAttempt: null`
- `decision`, `decidedBy`, `decidedAt`, and `reason` are null

---

## 5. No ledger or balance write

A successful staff submission was checked against the isolated emulator:

- `financialLedger/expense_{transactionId}` does not exist.
- A ledger query for that transaction id returns no documents.
- Destination `balancePaise` is unchanged, including a third-party-held destination.
- No balance delta is written because the balance helper is not called.
- Sentinel documents for obligations, inventory, supplier payables, and owner loans were unchanged.
- The audit action is `finance.expense_submitted`, not `finance.expense_posted`.

Staff submission is allowed when `balancePaise` is below the amount and when `needsReconciliation === true`. In both cases the balance and the reconciliation flag stayed as they were.

The balance document is still read directly. A missing document returns `balance_missing`. A different publication pointer returns `publication_mismatch`. Those checks do not deduct money.

---

## 6. Receipt generation and cleanup

Receipt verification uses the Step 3 verifier and finishes before `runTransaction`. The staff callback contains no Storage read or delete.

Observed:

- Generation `9007199254740993` is stored on `financePayload.receipt.generation` and on `idempotencyRecords.receiptGeneration`. The request hash uses that same string.
- An invalid signature deletes the inspected generation and writes no expense or approval request.
- A path owned by another user returns `invalid_receipt_path` and does not read or delete.
- A pinned read failure returns `storage_read_failed`, does not delete, and does not fall back to another generation.
- A valid receipt followed by an inactive category returns `category_inactive` and does not delete.
- Aborting before writes, or after the writes are scheduled, leaves no expense, approval request, or idempotency record, and does not delete the receipt.

---

## 7. Idempotency and concurrency

- Same actor, same key, same request: `reused: true`, status `pending_approval`, one audit row, one approval request.
- Same key with a different amount: `idempotency_conflict`.
- Another actor using that key: `idempotency_actor_mismatch`.
- Two concurrent identical submissions: one `reused: false` and one `reused: true`. One expense, one approval request, one audit row, no ledger row, balance unchanged.
- A receipt replay keeps the original generation and does not add a second audit row.
- Admin and staff results stay separate: staff returns `pending_approval`; Admin returns `posted`.

---

## 8. Tests executed

| Command | Result |
|---|---|
| `npx vitest run tests/unit/create-expense.test.ts tests/unit/expense-receipt.test.ts tests/unit/expenses-rules.test.ts` | 3 files, 50 tests passed, exit 0 |
| `npx vitest run tests/integration/phase5b-staff-expense.emulator.test.ts --config vitest.rules.config.ts` | 1 file, 9 tests passed, exit 0 (final run, after the missing-balance assertion) |
| `npx vitest run tests/integration/phase5b-admin-expense.emulator.test.ts --config vitest.rules.config.ts` | 1 file, 16 tests passed, exit 0 |
| `npm --prefix functions run typecheck` | exit 0 |
| `npm --prefix functions run build` | exit 0 |

The staff emulator file covers authorization, the pending records, no financial effect, low balance, reconciliation, receipt generation, receipt failures, replay, payload conflict, cross-actor reuse, concurrent submission, validation failures, and transaction abort.

---

## 9. Tests not run

- The HTTP callable on port `5102` was not called. That functions process was already running and was not restarted, so it does not load this code. Tests called `authorizeCreateExpense`, `createStaffPendingExpense`, and `createAdminExpense` in-process.
- Storage rules tests were not re-run. Storage rules were not changed. Receipt tests used a fake bucket.
- Category settings emulator tests and the settings UI unit tests were not re-run. Those files were not changed.
- Stage 5A approval suites were not re-run. Approval code was not changed.

---

## 10. Emulator and safety

- Project `hisab-9d3e4`.
- Firestore emulator already listening on `127.0.0.1:8492` (pid 11224). It was not restarted or cleared.
- Auth and functions for that suite were already listening on `9392` and `5102` (pid 33044). They were not restarted.
- The staff tests set `FIRESTORE_EMULATOR_HOST=127.0.0.1:8492` and use the Functions package’s Firebase Admin SDK.
- `settings/agency`, `financialOpeningGate/default`, and `financePublication/current` were saved and restored.
- Unique account, transaction, and idempotency ids were used. Sentinel documents were deleted in `afterAll`.

---

## 11. Production and git

- Ports `8081` and `9199` were listening and were not used.
- No production project was used.
- No Functions, rules, or other resource was deployed.
- No commit, push, or branch change. The branch remained `main`.

---

## 12. Limitations and verdict

- Approval and rejection are still Step 6. A pending expense stays pending. `lastAttempt` is stored as null and is not updated here.
- The callable was not exercised over HTTP.
- A verified receipt whose transaction then fails stays in Storage. This step does not delete it.

**Verdict: Pass.** Staff with `expenses.create` can submit one pending expense and one approval request without a ledger entry or a balance change. Admin immediate posting still behaves as accepted in Step 4.

Step 6 has not been started.

# Stage 5B Step 4 — Implementation Report

**Project:** Hisab — Miragpur Indane Gas Agency  
**Step:** Admin expense creation and immediate posting  
**Date:** 2026-12-04  
**Verdict:** **Pass** for the Admin posting path that was executed. Staff pending expenses were not implemented. Step 5 has not been started.

---

## 1. Files created and modified

**Created**

- `functions/src/finance/create-expense.ts`
- `tests/unit/create-expense.test.ts`
- `tests/integration/phase5b-admin-expense.emulator.test.ts`
- `docs/PHASE_5B_STEP_4_IMPLEMENTATION_REPORT.md`

**Modified**

- `functions/src/index.ts` — exports `createExpense`.

`writeIdempotencyInTx` was not changed. Payment, credit, and refund idempotency records still omit receipt fields. The expense record writes those two fields itself, in the same transaction, in one `set`.

Storage rules, Firestore rules, indexes, Stage 5A, and Stage 5F were not modified.

---

## 2. Callable contract and authorization

`createExpense` is an `asia-south1` callable.

`authorizeCreateExpense` runs first:

- No auth: `unauthenticated`.
- Staff without `expenses.create`: `permission-denied` from `requirePermission`.
- Staff with `expenses.create`: `permission-denied`, code `admin_posting_only`. Pending expenses are Step 5.
- Admin: continues. `requirePermission` treats the admin role as authorized.

Input is `createExpenseSchema`. Unknown client fields are stripped. Status, names, ownership, and balances are not taken from the client.

Success result:

```text
{ transactionId, reused, status: 'posted', amountPaise, businessDate, accountId }
```

---

## 3. Validation

Inside the Firestore transaction, before any write:

1. Idempotency owner, hash, `receiptPath`, and `receiptGeneration`.
2. Transaction id not already used.
3. Opening gate `published`, with a publication pointer.
4. `validateHisabBusinessDate` against the agency opening date and today’s Kolkata date.
5. Active expense category via `validateActiveExpenseCategory`.
6. Payment method present and active.
7. Destination present and active.
8. `validateExpenseDestination`: `agency` or `third_party_held` only, and `isDestinationCompatibleWithPaymentMethod`.
9. Balance document matches the publication pointer.
10. `needsReconciliation === true` is rejected.
11. `validateExpenseDestinationBalance` rejects a balance below the amount. The balance is not allowed to go negative.

`parseAgencySettings` drops an ownership string other than `agency`, `third_party_held`, or `portal`. That destination is then rejected as `ownership_missing`. A `portal` destination is rejected as `ownership_not_allowed`.

---

## 4. Receipt generation pin and cleanup

If `receiptPath` is set, `verifyExpenseReceipt` runs before `runTransaction`. The callback does not call Storage.

The generation stored on the expense and on the idempotency record is the verifier’s decimal string. This step does not pass it through `Number()`. The request hash includes `receiptPath` and `receiptGeneration` and is not used as a substitute for those fields.

A definite signature, MIME, or size mismatch is deleted only by the Step 3 verifier, and only for that generation, before the transaction starts. A later validation failure does not delete the receipt. A transaction abort, conflict, retry, or missing record does not delete it. There is no second-read cleanup, lease, or sweeper.

---

## 5. Financial writes

One transaction writes:

- `transactions/{transactionId}`: `type: expense`, `status: posted`, `approval: null`, `timezone: Asia/Kolkata`, `recordScope: operational`, server `createdBy` / `createdAt`, integer `amountsPaise.amountPaise`, immutable `categorySnapshot`, destination and payment-method snapshots, note, receipt metadata or null, `ledgerEntryId`.
- `financialLedger/expense_{transactionId}`: one debit, `entryClass: expense`, same amount, destination, business date, and `recordScope: operational`.
- One balance delta of `-amountPaise` through `commitBalanceDeltasInTx`, after the sufficiency check. Publication ids on the balance document are not replaced.
- `auditLogs` action `finance.expense_posted`.
- `idempotencyRecords/{idempotencyKey}` with `actorUid`, `requestHash`, `transactionId`, `receiptPath`, `receiptGeneration`.

No customer, obligation, inventory, supplier, owner-loan, revenue, or commission write.

Same actor, same key, same hash, and the same receipt path and generation return `reused: true` and do not write again. A different hash is `idempotency_conflict`. Another actor is `idempotency_actor_mismatch`. A second transaction id that already exists is `transaction_id_used`.

---

## 6. Tests executed

| Command | Result |
|---------|--------|
| `npx vitest run tests/unit/create-expense.test.ts` | **1 file, 4 tests, exit 0** |
| `npx vitest run tests/integration/phase5b-admin-expense.emulator.test.ts --config vitest.rules.config.ts` | **1 file, 16 tests, exit 0** |
| `npx vitest run tests/unit/create-expense.test.ts tests/unit/expense-receipt.test.ts tests/unit/expenses-rules.test.ts tests/unit/settings-expense-categories.test.tsx tests/unit/agency-config.test.ts` | **5 files, 60 tests, exit 0** |
| `npm --prefix functions run typecheck` | **exit 0** |
| `npm --prefix functions run build` | **exit 0** |

The emulator file covered: post without a receipt; post to a third-party-held destination; post with generation `9007199254740993`; replay; same key with a different amount; cross-actor key; concurrent identical posts (one expense, one debit); concurrent posts against a balance that can pay only one; signed-out, staff without permission, and staff with permission; unpublished opening; future and pre-opening dates; missing and inactive category, method, and destination; portal; missing ownership; unknown ownership string; incompatible method; publication mismatch; reconciliation; insufficient balance; invalid signature with a generation-scoped delete and no expense; wrong receipt path; pinned read failure with no delete; a valid receipt kept when a later category check fails; abort before writes; abort after the writes are scheduled; receipt generation unchanged on replay.

`MetadataLookupWarning` (`ETIMEDOUT`, `ENOTFOUND`) was printed on an earlier failed run and is not a test failure. The passing run did not depend on it.

---

## 7. Tests not run

- The HTTP callable on the already running functions emulator at `127.0.0.1:5102`. That process was not restarted, so it does not load `createExpense`. The tests called `authorizeCreateExpense` and `createAdminExpense` directly against Firestore on `8492`.
- Stage 5A and Stage 5F emulator suites.
- Storage rules tests. Storage rules were not changed.
- Full `npm test` and the Vite production build.

---

## 8. Emulator

Firestore `127.0.0.1:8492` was already listening (isolated Stage 5B). Project id in the test app: `hisab-9d3e4`.

The test saved `settings/agency`, `financialOpeningGate/default`, and `financePublication/current`, used them during the run, and restored them in `afterAll`. It did not restart the emulator and did not clear other collections. Auth `9392` and Functions `5102` stayed up and were not called. Storage `9198` was not required because receipt bytes came from the Step 3 fake bucket.

---

## 9. Production and default emulator

The test refuses ports `8081`, `9099`, `5001`, `9199`, and the Stage 5A and Stage 5F.3 ports. `FIRESTORE_EMULATOR_HOST` was set to `127.0.0.1:8492`. Production Firestore and Storage were not used.

---

## 10. No deploy or Git change

No Functions deploy, no Storage rules deploy, no production data write, no commit, no push, and no branch change.

---

## 11. Limitations

- Staff with `expenses.create` are denied. The pending-approval path is Step 5.
- The running functions emulator was not reloaded, so the callable was not invoked over HTTP in this run.
- An ownership value outside `agency`, `third_party_held`, and `portal` is removed by `parseAgencySettings` and fails as `ownership_missing`.
- A verified receipt whose expense transaction never commits stays in Storage. This step does not delete it.

---

## 12. Verdict

**Pass.** Admin `createExpense` posts one expense, one debit, and one balance decrease, or it posts nothing. Receipt generation stays the verified decimal string, and nothing deletes that object after the Firestore transaction starts.

Step 5 has not been started.

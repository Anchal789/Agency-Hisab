# Stage 5A — Step 3 Implementation Report

**Date:** 2026-12-01  
**Scope:** Staff pending customer payments and Admin approval/rejection. Step 4 has not started.

## 1. Files changed

Created:

- `functions/src/finance/customer-payment-core.ts` — shared validation and financial write helpers for receive/approve
- `functions/src/finance/approve-financial-transaction.ts`
- `functions/src/finance/reject-financial-transaction.ts`
- `tests/integration/phase5a-staff-approval.emulator.test.ts`
- `docs/PHASE_5A_STEP_3_IMPLEMENTATION_REPORT.md`

Modified:

- `functions/src/finance/receive-customer-payment.ts` — Admin immediate post preserved; staff pending path added
- `functions/src/index.ts` — export `approveFinancialTransaction`, `rejectFinancialTransaction`
- `tests/integration/phase5a-admin-payment.emulator.test.ts` — staff-with-`payments.create` denial removed (Step 3 now owns that path); staff without permission and unauthenticated denial kept

Not modified: Phase 5.0 / Phase 5F finance modules, shared `ledger-write.ts` / `financial-ledger.ts` helpers, Firestore Rules, indexes, `firebase.json`, production config.

## 2. Callables

| Callable | Responsibility |
|----------|----------------|
| `receiveCustomerPayment` | Admin: immediate post (Step 2). Staff with `payments.create`: `pending_approval` only. Registered staff also needs `customers.view` |
| `approveFinancialTransaction` | Admin only. Revalidates and posts a pending `customer_payment` with §5.5 `lastAttempt` / idempotency states |
| `rejectFinancialTransaction` | Admin only. Rejects a pending `customer_payment` with reason; no financial effects |

## 3. Authorization

| Actor | Receive registered | Receive walk-in | Approve / reject |
|-------|--------------------|-----------------|------------------|
| Unauthenticated | denied | denied | denied |
| Staff without `payments.create` | denied | denied | denied |
| Staff with `payments.create`, without `customers.view` | denied | pending submit allowed | denied (`admin_required`) |
| Staff with both | pending submit | pending submit | denied (`admin_required`) |
| Admin | immediate post | immediate post | allowed |

Admin continues to short-circuit `requirePermission`. A raw customer id does not bypass `customers.view` for staff.

## 4. Pending transaction behavior

Staff submit runs the same validation as posting for date, destination existence, publication match, method/destination compatibility, customer snapshot, money-only allocations, duplicate ids, and server `creditCreatedPaise`, **except** `needsReconciliation === true` does not block submit.

Writes only:

- `transactions/{id}` with `status: pending_approval`, `approval: pending`, server snapshots, and calculated `creditCreatedPaise` (preview; `ledgerEntryId: null`)
- `approvalRequests/{id}` pending
- audit `finance.customer_payment_submitted`
- `idempotencyRecords/{key}`

Does **not** write ledger, destination balance, allocations, obligation settlement, or customer credit.

## 5. Approval and rejection

### Approval

- Admin only. Hash: actor uid, operation `approve_financial_transaction`, `transactionId`, optional note.
- Callback returns a structured outcome. It does not throw after scheduling `lastAttempt`.
- Validation failure commits only `approvalRequests.lastAttempt` and idempotency `state: validation_failed`. Transaction stays `pending_approval`. No financial writes.
- Same key + same hash + `validation_failed` may retry and post after the cause is fixed.
- Same key + different hash → conflict.
- Success posts once via shared financial commit, sets transaction `posted` / `approval: approved`, clears `lastAttempt`, sets idempotency `state: posted`.
- Already posted returns the posted result. Rejected / not pending → terminal; may store `state: terminal`.
- Destination posting still blocks only when `needsReconciliation === true`. Missing balance remains an error.

### Rejection

- Admin only. Reason required (3–500 characters after normalize).
- Sets transaction and approval request to rejected, clears `lastAttempt`, writes audit, stores reject idempotency as `terminal`.
- No ledger, balance, allocation, obligation, or credit changes.
- Matching reject replay returns the rejected result. Approve after reject returns `transaction_terminal`.

## 6. Idempotency and concurrency

Receive (staff/admin) keeps the Step 2 payment hash and `idempotencyRecords` pattern.

Approval uses keyed records with `state: validation_failed | posted | terminal`. Concurrent approvals against one pending payment produce one financial posting. Approval replay with the same key and hash does not double-post.

## 7. Financial effects and atomicity

Pending and rejected paths create no financial effects.

Approved posting uses `commitCustomerPaymentFinancialsInTx` inside one Firestore transaction: ledger credit of the full payment amount, destination balance increase, allocations, obligation settlement, optional `credit_{customerId}` increase, transaction/approval updates, audit, and idempotency. The orphan-ledger guard from Step 2 remains: an existing payment ledger row without a matching successful path returns `ledger_conflict` before balance updates.

Admin immediate receive still posts in one transaction with the same financial helper.

## 8. Tests

### Step 3 emulator

File: `tests/integration/phase5a-staff-approval.emulator.test.ts`

```text
npx vitest run tests/integration/phase5a-staff-approval.emulator.test.ts --config vitest.rules.config.ts
```

**Result: exit 0. 12 passed.**

| Test | Result |
|------|--------|
| T45 staff pending, zero financial effects, server snapshots, preview credit | passed |
| Unauthenticated / no `payments.create` / registered without `customers.view` | passed |
| Walk-in staff pending with `payments.create` only; walk-in remainder rejected | passed |
| Duplicate allocation ids on staff submit; no pending docs | passed |
| Staff submit allowed when reconciliation is true; approval blocked; same-key retry posts after clear | passed |
| T46 Admin approval posts atomically; replay does not double-post | passed |
| T47 rejection; no financial effects; reject replay; approve after reject denied | passed |
| Obligation settled after submit → `obligation_changed`, `lastAttempt`, `validation_failed` | passed |
| Missing destination balance on submit; approval hash conflict | passed |
| Concurrent approvals → one balance and one allocation | passed |
| Absent reconciliation flag: staff submit + Admin approve | passed |
| Staff cannot approve or reject | passed |

### Step 2 emulator

```text
npx vitest run tests/integration/phase5a-admin-payment.emulator.test.ts --config vitest.rules.config.ts
```

**Result: exit 0. 22 passed.**

### Step 1 + Phase 5.0 / 5F unit

```text
npx vitest run tests/unit/customer-payment-foundation.test.ts tests/unit/fund-transfer-reversal.test.ts tests/unit/fund-transfer.test.ts tests/unit/fund-transfer-exhaustive.test.ts tests/unit/hisab-date.test.ts tests/unit/money.test.ts tests/unit/finance-opening.test.ts tests/unit/opening-anchor.test.ts tests/unit/godown.test.ts
```

**Result: exit 0. 9 files, 122 passed.**

### Functions

| Command | Result |
|---------|--------|
| `npm --prefix functions run typecheck` | **exit 0** |
| `npm run build:functions` | **exit 0** |

## 9. Emulator

Config: `firebase.5a-step2.json` (isolated Stage 5A ports).

| Service | Address |
|---------|---------|
| Auth | `127.0.0.1:9391` |
| Firestore | `127.0.0.1:8491` |
| Functions | `127.0.0.1:5101` |

Shared ports `8081` / `9099` / `5001` were not used. The Stage 5F.3 emulator on `8382` was left running and not reset. The Step 3 emulator was stopped after verification. No production host was used.

## 10. Tests not run

| Suite | Reason |
|-------|--------|
| Phase 5F / 5.0 emulator integration | Would write shared or 5F.3 emulator data |
| Full `vitest run` | Includes other emulator suites |
| App `tsc -b` / `npm run build` | Pre-existing failures in `tests/unit/phase5f3-foundation-guards.test.ts`; not modified |
| Rules tests | No Rules changes |

## 11. Requirement classification

| Requirement | Status |
|-------------|--------|
| Staff pending submit with `payments.create` | PASS |
| Registered staff also needs `customers.view` | PASS |
| Admin immediate post preserved | PASS |
| Pending has zero financial effects | PASS |
| Admin approval revalidates and posts atomically | PASS |
| `needsReconciliation === true` blocks approval only | PASS |
| Missing destination balance is an error | PASS |
| Failed approval writes `lastAttempt` + `validation_failed` only | PASS |
| Same-key retry after fix posts once | PASS |
| Different hash conflicts | PASS |
| Concurrent approval posts once | PASS |
| Rejection terminal, no financial effects | PASS |
| Approve after reject denied | PASS |
| T45 / T46 / T47 | PASS |
| Phase 5.0 / 5F unit regressions | PASS |
| Functions typecheck and build | PASS |
| App-wide production build | NOT RUN (pre-existing 5F.3 type errors) |
| Emulator Phase 5F / 5.0 integration | NOT RUN |
| Step 4 / credit application / refund / UI | NOT STARTED |

## 12. Remaining limitations

- Approvals UI, dues UI, receipts, and list callables are Step 4+.
- Credit-application approve path is not implemented; approve accepts only `customer_payment` in this step.
- Composite indexes from architecture §7.3 were not added.
- `DATABASE_SCHEMA.md` still describes the older payments collection.
- Concurrent same-key approval is covered indirectly by different-key concurrency and sequential replay; a dedicated same-key concurrent approve race was not added as its own test.
- App-wide `tsc -b` remains blocked by the pre-existing Stage 5F.3 guard test.

## 13. Production and process controls

No production data was written. No deploy, commit, push, branch change, or emulator reset occurred.

## Step 4

Step 4 has not started. Waiting for owner review.

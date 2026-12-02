# Stage 5A — Step 5 Implementation Report

**Date:** 2026-12-01  
**Scope:** Admin-only customer-credit refunds. Next step (UI / dues / receipts / Approvals) has not started.

## 1. Files changed

Created:

- `functions/src/finance/refund-customer-credit.ts`
- `tests/integration/phase5a-credit-refund.emulator.test.ts`
- `docs/PHASE_5A_STEP_5_IMPLEMENTATION_REPORT.md`

Modified:

- `functions/src/finance/customer-payment-core.ts` — refund hash, validate/commit helpers, finance payload, destination-insufficient messaging
- `functions/src/index.ts` — export `refundCustomerCredit`

Not modified: Phase 5.0 / Phase 5F finance modules, shared `ledger-write.ts` / `financial-ledger.ts` helpers, Firestore Rules, indexes, `firebase.json`, production config, UI, dues, receipts, Approvals.

## 2. Callable

| Callable | Responsibility |
|----------|----------------|
| `refundCustomerCredit` | Admin-only immediate post of `customer_credit_refund`. Debits destination, reduces running customer credit, writes ledger `customer_credit_refund`. |

Always `status: posted`, `approval: not_required`. No pending path. No Approvals queue entry.

## 3. Authorization

| Actor | Result |
|-------|--------|
| Unauthenticated | denied |
| Staff (including staff with `payments.create` + `customers.view`) | denied (`permission-denied`, Admin only) |
| Admin | posts immediately |

Authorization uses `requireAdmin` before any stored idempotency result is returned. Staff cannot refund by replaying an Admin idempotency key.

## 4. Validation

Server re-reads inside one Firestore transaction:

- Published opening gate and publication pointer
- Agency settings / financial opening date / business date (`paymentBusinessDateCode`)
- Active receiving account for `destinationAccountId` (name from settings; no payment method)
- Destination balance existence, publication match, `needsReconciliation === true` block (D3)
- Destination `balancePaise >= amountPaise`
- Active registered customer snapshot
- Running `credit_{customerId}` outstanding via `nextCreditAfterConsume`

Client-supplied names, balances, and credit outstanding are ignored. Reason required (3–500 characters after normalize). Positive integer paise only.

## 5. Accounting effects

| Effect | Behavior |
|--------|----------|
| Customer credit | `settledAmountPaise += amount`; `outstandingAmountPaise -= amount`; status `settled` only when outstanding is 0 |
| Destination balance | decreases by refund amount |
| Ledger | one debit, entry class `customer_credit_refund`, id `{transactionId}_customer_credit_refund` |
| Revenue / expense | not recorded as either |
| Money obligations / inventory / cylinders / agents | unchanged |
| `creditApplications` / originating payments | immutable; not modified |

Transaction `financePayload`:

```text
customerId, creditObligationId, destinationAccountId, destinationName,
amountPaise, reason, ledgerEntryId
```

Audit: `finance.customer_credit_refund_posted`.

## 6. Atomicity, idempotency, concurrency

All financial writes occur in one Firestore transaction after every check passes. Failed validation throws before ledger, balance, credit, transaction, or idempotency writes.

Request hash: actor uid, operation `refund_customer_credit`, customer id, amount, business date, destination id, reason.

- Same Admin, same key, same hash → return posted result; no second debit or credit change
- Same key, different hash → `idempotency_conflict`; no writes
- Different actor with that key → `permission-denied` (Admin auth already blocks staff)
- Transaction id already used → `transaction_id_used` before financial writes
- Pre-existing `{transactionId}_customer_credit_refund` ledger without matching success path → `ledger_conflict` before balance/credit updates
- Concurrent refunds against the same credit outstanding → exactly one success; loser fails with insufficient credit

Shared Phase 5.0 / 5F ledger helpers were not modified.

## 7. Tests

### Step 5 emulator

File: `tests/integration/phase5a-credit-refund.emulator.test.ts`

```text
npx vitest run tests/integration/phase5a-credit-refund.emulator.test.ts --config vitest.rules.config.ts
```

**Result: exit 0. 13 passed.**

| Coverage | Result |
|----------|--------|
| T43 full refund; destination debit; credit settled; ledger not expense; unrelated money obligation unchanged | passed |
| Partial refund; credit remains open | passed |
| Refund without meaningful reason rejected; no writes | passed |
| Staff and unauthenticated denied; no writes | passed |
| Invalid customer / missing credit rejected | passed |
| Exceeding available credit rejected | passed |
| `needsReconciliation === true` blocked; `false` and absent allowed | passed |
| Missing destination balance rejected | passed |
| Invalid amount and future business date rejected | passed |
| Same-key replay / different-hash conflict | passed |
| Concurrent refunds post exactly once | passed |
| Reused transaction id with different key rejected | passed |
| Orphan ledger rejected before financial writes | passed |

Failure cases assert Firestore state (balance, credit, transaction absence, ledger/idempotency) in addition to callable errors.

### Step 2 emulator

```text
npx vitest run tests/integration/phase5a-admin-payment.emulator.test.ts --config vitest.rules.config.ts
```

**Result: exit 0. 22 passed.**

### Step 3 emulator

```text
npx vitest run tests/integration/phase5a-staff-approval.emulator.test.ts --config vitest.rules.config.ts
```

**Result: exit 0. 12 passed.**

### Step 4 emulator

```text
npx vitest run tests/integration/phase5a-credit-application.emulator.test.ts --config vitest.rules.config.ts
```

**Result: exit 0. 17 passed.**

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

## 8. Emulator

Config: `firebase.5a-step2.json` (isolated Stage 5A ports).

| Service | Address |
|---------|---------|
| Auth | `127.0.0.1:9391` |
| Firestore | `127.0.0.1:8491` |
| Functions | `127.0.0.1:5101` |

Shared ports `8081` / `9099` / `5001` were not used for these tests. Stage 5F.3 on `8382` / `9298` / `5003` was left running and not reset. No production host was used. Cleanup deleted only documents tracked by this suite.

## 9. Tests not run

| Suite | Reason |
|-------|--------|
| Phase 5F / 5.0 emulator integration | Would write shared or 5F.3 emulator data |
| Full `vitest run` | Includes other emulator suites |
| App `tsc -b` / `npm run build` | Pre-existing failures in `tests/unit/phase5f3-foundation-guards.test.ts`; not modified |
| Rules tests | No Rules changes |

## 10. Requirement classification

| Requirement | Status |
|-------------|--------|
| Admin-only refund callable | PASS |
| Staff / unauthenticated denied | PASS |
| Registered customer + running credit required | PASS |
| Positive integer paise; reason required | PASS |
| Business date validation | PASS |
| Destination balance required; publication match | PASS |
| Block only `needsReconciliation === true` | PASS |
| Missing balance document is an error | PASS |
| Server-authoritative snapshots; ignore client values | PASS |
| Reduce credit; debit destination; ledger `customer_credit_refund` | PASS |
| Not revenue or expense | PASS |
| Atomic financial writes | PASS |
| Idempotent replay; hash conflict | PASS |
| Concurrent refund posts once | PASS |
| Transaction id reuse rejected | PASS |
| Orphan ledger rejected before financial writes | PASS |
| Unrelated obligations / inventory unchanged | PASS |
| T43 and required edge cases | PASS |
| Steps 1–4 regressions | PASS |
| Phase 5.0 / 5F unit regressions | PASS |
| Functions typecheck and build | PASS |
| App-wide production build | NOT RUN (pre-existing 5F.3 type errors) |
| Emulator Phase 5F / 5.0 integration | NOT RUN |
| Dues UI / receipts / Approvals UI / next step | NOT STARTED |

## 11. Remaining limitations

- Dues UI, receipts, payment history UI, and Approvals UI remain later stages.
- Composite indexes from architecture §7.3 were not added.
- `DATABASE_SCHEMA.md` still describes the older payments collection.
- App-wide `tsc -b` remains blocked by the pre-existing Stage 5F.3 guard test.
- Emulator suites that share agency/publication docs must be run sequentially.

## 12. Production and process controls

No production data was written. No deploy, commit, push, branch change, or emulator reset occurred. Stage 5F.3 processes were left running.

## Next step

UI / dues / receipts / Approvals work has not started. Waiting for owner review.

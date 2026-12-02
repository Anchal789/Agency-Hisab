# Stage 5A — Step 2 Implementation Report

**Date:** 2026-11-30, corrected 2026-12-01  
**Scope:** Admin immediate customer-payment posting only. Step 3 has not started.

## 1. Files created and modified

Created:

- `functions/src/finance/receive-customer-payment.ts`
- `tests/integration/phase5a-admin-payment.emulator.test.ts`
- `firebase.5a-step2.json`
- `docs/PHASE_5A_STEP_2_IMPLEMENTATION_REPORT.md`

Modified:

- `functions/src/index.ts` — export `receiveCustomerPayment`

`firebase.json`, Firestore Rules, indexes, Phase 5.0 code, and Phase 5F code were not changed. `tests/unit/phase5f3-foundation-guards.test.ts` was not changed.

## 2. Callable

`receiveCustomerPayment` is an `asia-south1` callable.

An administrator posts one `customer_payment` immediately:

- `status: posted`
- `approval: not_required`
- `timezone: Asia/Kolkata`
- `recordScope: operational`

The callable parses `receiveCustomerPaymentSchema`. It ignores client `creditCreatedPaise`, customer snapshots, and destination names. `creditCreatedPaise` is `amountPaise - validatedAllocationTotalPaise` from `planPaymentAllocations`.

One Firestore transaction writes, only after every check passes:

- `transactions/{transactionId}`
- `paymentAllocations/{transactionId}_{obligationId}`
- money-obligation settlement through `nextMoneySettlement`
- `obligations/credit_{customerId}` only when the registered remainder is positive, through `nextCreditAfterCreate`
- one `financialLedger` credit, id `{transactionId}_customer_payment`, entry class `customer_payment`, amount equal to the full payment
- destination balance increased by that full amount through `commitBalanceDeltasInTx`
- audit `finance.customer_payment_posted`
- `idempotencyRecords/{idempotencyKey}`

No `payments` document and no `approvalRequests` document are written. A single allocation sets the ledger `obligationId`. Several allocations leave it null.

## 3. Permission and validation

Authorization runs before any stored idempotency result is returned.

| Caller | Result |
|--------|--------|
| Signed-out | `unauthenticated` |
| Staff, including staff with `payments.create` | `permission-denied`. No pending transaction |
| Admin | posting path |
| Different actor replaying someone else's key | `permission-denied` before the stored payment is returned |

This step does not implement the staff pending path. That remains Step 3. A staff caller cannot create a `pending_approval` payment through this callable.

Validation inside the transaction:

- Duplicate obligation ids are rejected before obligation reads. The schema also rejects them before the transaction.
- Business date uses `paymentBusinessDateCode`, which calls `validateHisabBusinessDate`. Opening date through today. No silent clamp.
- Registered customers must exist and be active. The snapshot is `displayName` or first plus last name, plus the stored consumer number. Custom payments use `normalizeWhitespace(customCustomerName)` and a null consumer number.
- Payment method and destination must be an active compatible pair (`isDestinationCompatibleWithPaymentMethod`). Names are copied from agency settings.
- Destination balance must exist and match the published session and generation.
- `postingBlockedByReconciliation` blocks only when `needsReconciliation === true`. `false` and a missing field do not block.
- Targets must be `kind: money`, open or partial, with `outstanding = original - settled`, and must match the payer. Published opening receivables must match the publication pointer.
- A line above outstanding is rejected. The line is not reduced.
- A custom/walk-in remainder above zero is rejected.

## 4. Accounting effects

| Scenario | Destination | Money obligation | Customer credit |
|----------|-------------|------------------|-----------------|
| T37 full allocation | increases by the full payment | `settled`, outstanding 0 | unchanged |
| T38 partial allocation equal to the payment | increases by the full payment | `partial` | unchanged |
| T39 several allocations | increases once by the full payment | each target settles in the same transaction | unchanged when the sum equals the payment |
| T40 registered remainder | increases by the full payment | target reduced by the allocation only | `credit_{customerId}` original and outstanding increase by the remainder; status `open` |
| Second overpayment for that customer | increases by the second full payment | second target settles | same credit document increases again; first business date is kept |
| Exact walk-in | increases by the full payment | target settles | no credit document |
| Walk-in remainder | unchanged | unchanged | no credit document |

Payments are not revenue or expense. The ledger direction is credit.

## 5. Atomicity and idempotency

A failed check throws before ledger, balance, allocation, obligation, credit, or transaction writes. Firestore then commits nothing. Covered cases: duplicate targets, allocation above outstanding, allocation sum above the payment, wrong payer, unpublished opening, empty-cylinder target, walk-in remainder, missing balance, reconciliation block, and one bad line inside a multi-allocation request.

The request hash is actor uid, operation `receive_customer_payment`, customer id or normalized custom name, amount, business date, destination id, payment method id, and allocation lines. It does not include a client credit amount. Note and reference are also excluded. That matches architecture §8.1, which lists the financial identity of the request and does not list note or reference. The hash was not changed, so existing idempotency records stay compatible. A retry with the same key and financial payload returns the original payment and does not overwrite its note.

- Same actor, same key, same hash: return the posted result. No second ledger line, allocation, credit change, or balance delta.
- Same key, different hash: `already-exists`, code `idempotency_conflict`. No writes.
- Different actor with that key: `permission-denied`.
- A transaction id that already exists under another key: `already-exists`, code `transaction_id_used`.
- Two concurrent calls with the same key and the same payload: one posts and the other reads the stored idempotency record and returns that result. Firestore retries the loser from the start of the transaction.
- A ledger document `{transactionId}_customer_payment` that already exists, while this attempt has no matching idempotency record, is `ledger_conflict`. The attempt writes nothing. A matching hash on that orphan row is not treated as replay, because replay requires the idempotency record and a posted `customer_payment`. `commitLedgerLinesInTx` still skips an identical existing line for other workflows; this callable does not reach that skip.

T44: two concurrent full payments against one obligation produce one success and one `obligation_changed` failure. Outstanding ends at 0. The destination increases once. One allocation row exists.

## 6. Tests

File: `tests/integration/phase5a-admin-payment.emulator.test.ts`  
Command:

```text
npx vitest run tests/integration/phase5a-admin-payment.emulator.test.ts --config vitest.rules.config.ts
```

**Final result: exit 0. 1 file, 22 tests passed.**

| Test | Result |
|------|--------|
| T37 full payment, destination increase, settled obligation, server snapshot, no approval row, no `payments` document | passed |
| T38 partial obligation, no credit | passed |
| T39 two allocations commit together; ledger `obligationId` is null | passed |
| T40 registered credit remainder, full destination credit, second overpayment updates the same credit document | passed |
| Exact walk-in payment | passed |
| T41 walk-in overpayment rejected; no new credit document | passed |
| T48 duplicate obligation id; no financial writes | passed |
| Allocation above outstanding | passed |
| Wrong customer | passed |
| D10 published opening receivable posts; unpublished opening is rejected | passed |
| Empty-cylinder target rejected | passed |
| `needsReconciliation === true` blocks and leaves the flag and balance unchanged | passed |
| `needsReconciliation === false` posts | passed |
| Absent `needsReconciliation` posts | passed |
| Missing destination balance rejected | passed |
| Incompatible payment method and destination rejected | passed |
| Allocation total above the payment rejected | passed |
| Multi-allocation failure leaves both obligations and the balance unchanged | passed |
| T44 concurrent payments do not over-settle | passed |
| Idempotent replay and hash conflict | passed |
| Concurrent identical idempotency key posts once and the other call returns the stored result | passed |
| Same transaction id with a second idempotency key returns `transaction_id_used` | passed |
| Pre-existing ledger row without an idempotency record returns `ledger_conflict` and does not increase the balance | passed |
| Stored idempotency replay and a different hash leave balance, transaction, ledger, allocation, obligation, credit, and the idempotency record unchanged | passed |
| Other admin cannot replay the first admin's key | passed |
| Staff with `payments.create`, staff without it, and a signed-out caller are denied; no pending payment | passed |
| Business date before opening and after today rejected | passed |
| Inactive registered customer rejected | passed |

An earlier rerun on the same isolated emulator failed T37 and T40 because those assertions assumed an empty credit balance left by the first passing run. The assertions were changed to a fresh customer for T40 and to an unchanged credit balance for T37. The final run above passed. That failure was leftover isolated test data, not a posting defect.

## 7. Emulator

Isolated config: `firebase.5a-step2.json`. `firebase.json` was not changed.

| Service | Address |
|---------|---------|
| Auth | `127.0.0.1:9391` |
| Firestore | `127.0.0.1:8491` |
| Functions | `127.0.0.1:5101` |
| Hub | `127.0.0.1:4411` |
| Logging | `127.0.0.1:4511` |

Before startup, `8081`, `9099`, and `5001` were not listening. The existing Stage 5F.3 emulator remained listening on `8382`, `9298`, and `5003` and was not reset or written. The Step 2 emulator was stopped after the tests. Those 5F.3 ports were still listening afterward.

The test process logged `MetadataLookupWarning` (`ETIMEDOUT`, `ENOTFOUND`) while resolving GCP metadata. No production Firestore host was configured. The calls under test used the isolated emulator.

## 8. Commands and results

| Command | Result |
|---------|--------|
| `npm --prefix functions run typecheck` | **exit 0** |
| `npm run build:functions` | **exit 0** |
| `npx firebase emulators:start --config firebase.5a-step2.json --only auth,functions,firestore --project hisab-9d3e4` | isolated emulators ready; not a deploy |
| `npx vitest run tests/integration/phase5a-admin-payment.emulator.test.ts --config vitest.rules.config.ts` | **exit 0, 22 passed** |
| `npx vitest run` on the unit files listed in section 10 | **exit 0, 9 files, 122 passed** |
| `npx tsc -b --pretty false` | **exit 2** |
| `npm run build` | **exit 2** |

## 9. Typecheck and build

Functions typecheck and `tsc -p functions/tsconfig.build.json` passed. The new callable is included by `functions/tsconfig.json` and `functions/tsconfig.build.json`.

App `tsc -b` and `npm run build` (`tsc -b && vite build`) both exit 2. All reported errors are the eight existing errors in `tests/unit/phase5f3-foundation-guards.test.ts` (TS7016 at line 22 and TS7006 at lines 51, 90, 100, 101, 111, 118, and 121). `vite build` did not start. This is not a successful production build.

## 10. Regression tests

Unit tests, no emulator:

- `tests/unit/customer-payment-foundation.test.ts`
- `tests/unit/fund-transfer-reversal.test.ts`
- `tests/unit/fund-transfer.test.ts`
- `tests/unit/fund-transfer-exhaustive.test.ts`
- `tests/unit/hisab-date.test.ts`
- `tests/unit/money.test.ts`
- `tests/unit/finance-opening.test.ts`
- `tests/unit/opening-anchor.test.ts`
- `tests/unit/godown.test.ts`

**9 files, 122 tests passed.**

## 11. Tests not run

| Suite | Reason |
|-------|--------|
| Phase 5F and Phase 5.0 emulator integration tests | They target the shared or Stage 5F.3 emulators and would write those databases |
| Full `vitest run` | The default include is unit tests only; the integration include would also start other emulator suites |
| Rules tests | No Rules changes |
| `npm run build` beyond the typecheck failure | `vite build` did not run because `tsc -b` failed on the existing 5F.3 test |

## 12. Remaining defects, risks, or deviations

- Staff with `payments.create` are denied with `admin_required`. The architecture's pending submission is Step 3 and is not implemented here.
- Named codes used by this callable that the architecture requires as outcomes but does not name: `destination_balance_missing`, `destination_not_eligible`, `allocation_exceeds_payment`, `walk_in_overpayment`, `customer_mismatch`, `idempotency_conflict`, `transaction_id_used`.
- Note and reference stay out of `paymentRequestHash` because architecture §8.1 does not include them. A same-key retry does not overwrite the posted note.
- A pre-existing `{transactionId}_customer_payment` ledger row without a matching idempotency record is rejected as `ledger_conflict` before any balance, allocation, obligation, credit, or transaction write. The shared ledger helper was not changed, so Phase 5F fund transfers keep their own same-hash handling.
- `DATABASE_SCHEMA.md` still describes the older payments collection. It was not edited in this step.
- Composite indexes in architecture §7.3 were not added. This callable reads documents by id.
- `customer_credit` is still not part of the existing `OBLIGATION_KINDS` union. The posted credit document stores `kind: customer_credit` directly.
- App production build remains blocked by the pre-existing Stage 5F.3 guard test.

## 13. Out of scope confirmation

Not implemented: staff payment submission, pending-approval customer payments, approval or rejection, customer-credit applications, customer-credit refunds, Approvals UI, dues UI, receipts, cashbook, Main Hisab integration, and any later step.

## 14. Production and deployment

No production data was written. No deploy command was run. No shared emulator was reset. The isolated Step 2 emulator was stopped after verification.

## Step 3

Step 3 has not started. Waiting for owner review before staff submission or approval work.

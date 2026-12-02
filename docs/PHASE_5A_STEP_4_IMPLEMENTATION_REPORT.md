# Stage 5A — Step 4 Implementation Report

**Date:** 2026-12-01  
**Scope:** Customer-credit application and approval integration. Step 5 has not started.

## 1. Files changed

Created:

- `functions/src/finance/apply-customer-credit.ts`
- `tests/integration/phase5a-credit-application.emulator.test.ts`
- `docs/PHASE_5A_STEP_4_IMPLEMENTATION_REPORT.md`

Modified:

- `functions/src/finance/customer-payment-core.ts` — credit-application hash, validate/commit helpers, finance payload helper, `credit_insufficient` messaging
- `functions/src/finance/approve-financial-transaction.ts` — approve `customer_credit_application` with §5.5 `lastAttempt` / idempotency
- `functions/src/finance/reject-financial-transaction.ts` — reject credit applications; no financial effects
- `functions/src/index.ts` — export `applyCustomerCredit`

Not modified: Phase 5.0 / Phase 5F finance modules, shared `ledger-write.ts` / `financial-ledger.ts` helpers, Firestore Rules, indexes, `firebase.json`, production config, UI, refunds.

## 2. Callables

| Callable | Responsibility |
|----------|----------------|
| `applyCustomerCredit` | Admin: immediate post. Staff with `payments.create` + `customers.view`: `pending_approval` only |
| `approveFinancialTransaction` | Admin only. Posts pending `customer_payment` (Step 3) or `customer_credit_application` (Step 4) |
| `rejectFinancialTransaction` | Admin only. Rejects pending payment or credit application; no financial effects |

## 3. Authorization

| Actor | Apply credit | Approve / reject |
|-------|--------------|------------------|
| Unauthenticated | denied | denied |
| Staff without `payments.create` | denied | denied |
| Staff with `payments.create`, without `customers.view` | denied | denied (`admin_required`) |
| Staff with both | pending submit | denied (`admin_required`) |
| Admin | immediate post | allowed |

Registered-customer access always requires global `customers.view` for staff. Admin short-circuits `requirePermission` as before.

## 4. Credit application behavior

### Request / validation

- Schema: `applyCustomerCreditSchema` (registered `customerId` only; `proposedApplications`).
- Duplicate target obligation ids rejected before totals (`duplicate_allocation_target`).
- Server re-reads gate, publication, customer, running `credit_{customerId}`, and each target.
- Targets must be eligible `kind: money` only. Non-money kinds (`empty_cylinder`, `customer_credit`, `purchase_payable`, `salary_payable`, others) → `allocation_not_money`.
- Integer paise only. Application total must be `> 0` and `<=` credit outstanding. Each line `<=` target outstanding.
- Client-supplied names, balances, and totals are ignored.
- Deterministic ids: `creditApplications/{applicationTransactionId}_{targetObligationId}`, transaction id from client UUID, credit obligation `credit_{customerId}`.

### Staff pending

Writes only:

- `transactions/{id}` with `type: customer_credit_application`, `status: pending_approval`, `approval: pending`, server snapshot, stored `proposedApplications` / `totalPaise`
- `approvalRequests/{id}` pending
- audit `finance.customer_credit_application_submitted`
- `idempotencyRecords/{key}`

Does **not** write `creditApplications`, change credit or money obligations, write ledger, or change destination balances.

### Admin immediate post

Atomically:

- Writes immutable `creditApplications` rows
- Reduces target money obligations via `nextMoneySettlement`
- Consumes credit via `nextCreditAfterConsume` (status `settled` only when outstanding returns to 0)
- Sets transaction `posted` / `approval: not_required`
- Audit `finance.customer_credit_application_posted`

No destination balance change. No cash ledger entry. Not revenue or expense.

## 5. Approval and rejection

### Approval

- Admin only. Accepts `customer_payment` and `customer_credit_application` only.
- Revalidates credit and targets inside the Firestore transaction.
- Validation failure commits only `approvalRequests.lastAttempt` + idempotency `state: validation_failed`. No financial writes. Transaction stays pending.
- Same key + same hash + `validation_failed` may retry and post after the cause is fixed.
- Same key + different hash → conflict.
- Success posts once, clears `lastAttempt`, sets idempotency `posted`.
- Already posted returns the posted result. Rejected / not pending → terminal.
- Credit-application approval creates no cash movement.
- Customer-payment approval from Step 3 is preserved.

### Rejection

- Admin only. Reason required.
- Sets transaction and approval request to rejected; clears `lastAttempt`.
- No `creditApplications`, obligation, credit, ledger, or balance changes.
- Approve after reject returns `transaction_terminal`.

## 6. Idempotency and concurrency

Apply hash: actor uid, operation `apply_customer_credit`, `customerId`, business date, application lines (obligation id + amount).

Approval hash unchanged from Step 3: actor uid, operation `approve_financial_transaction`, `transactionId`, optional note.

- Same actor / key / hash → return stored pending or posted result after auth.
- Same key / different hash → conflict; no writes.
- Concurrent approvals against one pending application produce one set of `creditApplications` and one credit/obligation effect.
- Successful approval replay does not double-apply.

## 7. Financial integrity

- All financial mutations atomic inside one Firestore transaction.
- Integer paise preserved.
- Settled money obligations are not reopened.
- Pending and rejected applications have zero financial effects.
- No `payments` collection documents.
- Phase 5.0 / 5F ledger helpers untouched.

## 8. Tests

### Step 4 emulator

File: `tests/integration/phase5a-credit-application.emulator.test.ts`

```text
npx vitest run tests/integration/phase5a-credit-application.emulator.test.ts --config vitest.rules.config.ts
```

**Result: exit 0. 17 passed** (verified twice).

| Test | Result |
|------|--------|
| T42 Admin applies credit immediately; destination unchanged; no cash ledger | passed |
| Staff pending credit application; zero financial effects | passed |
| Admin approves pending credit application; replay does not double-apply | passed |
| Admin rejects pending application; no financial effects; approve after reject denied | passed |
| Partial credit application | passed |
| Full credit application settles credit at zero | passed |
| Multiple money-obligation targets | passed |
| T49 duplicate target ids rejected; no writes | passed |
| Non-money targets rejected; Firestore unchanged | passed |
| Insufficient customer credit rejected | passed |
| Insufficient target outstanding rejected | passed |
| Credit/obligation change before approval → `lastAttempt` / `validation_failed`; same-key retry posts | passed |
| Concurrent approvals post exactly once | passed |
| Different approval hash conflicts | passed |
| Staff without `payments.create` / without `customers.view` / unauthenticated denied | passed |
| Admin apply idempotent replay and hash conflict | passed |
| Staff cannot approve | passed |

Firestore assertions inspect transactions, obligations, credit, `creditApplications`, ledger absence, destination balance, and idempotency state — not only callable errors.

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

Note: running Step 2 and Step 3 in one vitest process can race on shared emulator agency/publication docs. Sequential runs are required on the isolated emulator.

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

Shared ports `8081` / `9099` / `5001` were not used. The Stage 5F.3 emulator on `8382` / `9298` / `5003` remained running and was not reset. No production host was used. Test cleanup deleted only documents tracked by this suite.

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
| Credit application callable with auth + `payments.create` | PASS |
| Registered staff also needs `customers.view` | PASS |
| Admin immediate apply; staff pending | PASS |
| Money-only targets; non-money rejected | PASS |
| Duplicate targets rejected before totals | PASS |
| Integer paise and amount boundaries | PASS |
| Insufficient credit / target outstanding rejected | PASS |
| Server re-reads authoritative records; ignores client snapshots/totals | PASS |
| Deterministic application and credit obligation ids | PASS |
| Pending / rejected have zero financial effects | PASS |
| Posted application: no cash ledger / destination change | PASS |
| Admin approval revalidates and applies atomically | PASS |
| `lastAttempt` + `validation_failed` retry behavior | PASS |
| Concurrent approval posts once | PASS |
| Approval replay / hash conflict / rejected terminal | PASS |
| Customer-payment approval from Step 3 preserved | PASS |
| No `payments` collection; Phase 5.0/5F helpers untouched | PASS |
| T42 and required edge cases | PASS |
| Step 1 / 2 / 3 regressions | PASS |
| Phase 5.0 / 5F unit regressions | PASS |
| Functions typecheck and build | PASS |
| App-wide production build | NOT RUN (pre-existing 5F.3 type errors) |
| Emulator Phase 5F / 5.0 integration | NOT RUN |
| Step 5 / refunds / UI / receipts / dues | NOT STARTED |

## 12. Remaining limitations

- Approvals UI, dues UI, receipts, refunds, and list callables remain later steps.
- Composite indexes from architecture §7.3 were not added.
- `DATABASE_SCHEMA.md` still describes the older payments collection.
- App-wide `tsc -b` remains blocked by the pre-existing Stage 5F.3 guard test.
- Emulator suites that share agency/publication docs must be run sequentially.

## 13. Production and process controls

No production data was written. No deploy, commit, push, branch change, or emulator reset occurred. Stage 5F.3 processes were left running.

## Step 5

Step 5 has not started. Waiting for owner review.

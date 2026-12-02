# Stage 5A — Step 7 Implementation Report

**Date:** 2026-12-02  
**Scope:** Admin Approvals UI for `customer_payment` and `customer_credit_application` only. Main Hisab/Cashbook integration and Stage 5B were not started.

## 1. Files changed

Created:

- `functions/src/finance/list-pending-financial-approvals.ts` — Admin-only list + detail read callables
- `shared/schemas/finance-approvals.ts` — bounded list/detail request schemas
- `shared/rules/financial-approvals.ts` — supported type helpers
- `src/services/api/finance-approvals.ts` — client wrappers for list/detail/approve/reject
- `src/modules/approvals/ApprovalsPage.tsx` — pending queue (mobile cards + desktop table)
- `src/modules/approvals/ApprovalDetailPage.tsx` — review, approve, reject flows
- `tests/unit/financial-approvals.test.ts`
- `tests/unit/approvals-ui.test.tsx`
- `docs/PHASE_5A_STEP_7_IMPLEMENTATION_REPORT.md`

Modified:

- `functions/src/index.ts` — export `listPendingFinancialApprovals`, `getPendingFinancialApproval`
- `firestore.indexes.json` — `approvalRequests` status+submittedAt / status+type
- `shared/rules/permissions.ts` — `canAccessFinancialApprovals`; Approvals nav Admin-only + implemented
- `src/app/App.tsx` — `/approvals` and `/approvals/:transactionId` behind ApprovalsGate
- `src/components/navigation/Sidebar.tsx` — wire `to: '/approvals'`
- `src/components/common/ConfirmationDialog.tsx` — optional `confirmDisabled`
- `src/i18n/en.ts`, `src/i18n/hi.ts` — Approvals strings
- `tests/setup.ts` — explicit RTL cleanup between tests

Not modified: accepted Steps 1–6 write callables, Phase 5F.3 modules/tests, Firestore Rules write policy, production config, Main Hisab/Cashbook pages.

## 2. Routes and navigation

| Route | Page | Gate |
|-------|------|------|
| `/approvals` | Pending Approvals list | `canAccessFinancialApprovals` (Admin only) |
| `/approvals/:transactionId` | Approval detail / decide | same |

- Sidebar `approvals` → `/approvals` (implemented; no duplicate entry).
- Staff do not see Approvals nav; Staff hitting the route see the permission-denied state via `PermissionRoute`.
- Backend callables remain authoritative (`requireAdmin`).

## 3. Pending list and detail behavior

**List (`listPendingFinancialApprovals`):**

- Queries `approvalRequests` where `status == pending`, ordered by `submittedAt` desc, with cursor pagination (limit ≤ 50, UI uses 25).
- Filters to `customer_payment` and `customer_credit_application` only.
- Shows type badge (payment vs credit application), customer name, consumer number, amount, business date, submitted at, submitted by, note/reference, pending status, lastAttempt message when present.
- Mobile card layout + desktop table; Load more for pagination.
- Does not return unrelated ledger or other customers’ data.

**Detail (`getPendingFinancialApproval`):**

- Payment: identity, amount, method, destination, proposed allocations, expected credit preview, business date, submitted by, note/reference.
- Credit application: identity, requested amount, proposed applications, credit-at-submission notice (not stored on payload → explicit “not stored / revalidated at approval”), business date, submitted by.
- Revalidation notice always shown; submission-time balances are not presented as current guarantees.
- Approve/Reject controls only while transaction + approval remain pending.

## 4. Approve / reject callable integration

| Action | Callable | Client args |
|--------|----------|-------------|
| Approve | `approveFinancialTransaction` | `idempotencyKey`, `transactionId`, optional `note` |
| Reject | `rejectFinancialTransaction` | `idempotencyKey`, `transactionId`, `reason` (≥ 3 chars) |

- Explicit confirmation dialogs show type, customer, and amount.
- Reject confirm disabled until a meaningful reason is entered.
- Mutations disable duplicate clicks while pending.
- Success/error derived from callable result (toast); UI does not assume a click posted the transaction.
- On failure, pending controls remain; list/detail invalidated so `lastAttempt` can surface.
- No browser writes to financial collections.

## 5. Idempotency behavior

- Approve and reject keys generated with `crypto.randomUUID()` and retained in `useRef` for the attempt session.
- Key created when opening the dialog / first mutate; ordinary re-renders do not mint a new key.
- Failed approval keeps the same key for retry (no automatic rehash).
- Successful completion clears the key.
- Concurrent/already-decided outcomes rely on backend responses (`reused`, validation failures, conflicts).

## 6. Mobile / desktop UI evidence

- List: `md:hidden` card stack for phones; `hidden md:block` DataTable for desktop; shared Load more.
- Detail: single-column → two-column summary grid; allocation/application rows wrap; full-width actions on small screens.
- Covered by UI unit tests for card testids, pagination, and detail fields.

## 7. Validation

### Commands run

```text
npx vitest run tests/unit/approvals-ui.test.tsx tests/unit/financial-approvals.test.ts tests/unit/permissions.test.ts tests/unit/nav-permissions.test.ts tests/unit/customer-dues.test.ts tests/unit/customer-payment-foundation.test.ts
→ 6 files, 60 tests passed

npm --prefix functions run typecheck
→ exit 0

npm run build:functions
→ exit 0

npx tsc -b --pretty false
→ failed (pre-existing app-wide limitation; see below)
```

### Tests not run (and why)

- Stage 5A Steps 1–6 emulator suites: not re-executed in this step; backend write/approve/reject behavior was accepted earlier and was not rewritten. Isolated Stage 5A emulator ports were free; long-running Stage 5F.3 emulators on 8382/9298/5003 were left untouched (no reset).
- Full `npm run build` / clean app typecheck: blocked by known unrelated errors (Phase 5F.3 foundation-guards `.mjs` typing; existing `customer-dues` PermissionMap partials in tests).
- Production deploy / live data checks: out of scope.

### Environment note

- Inspected terminals before work: Vite and Stage 5F.3 emulators were running; Stage 5A ports (8491/9391/5101) were not reset or contested for this UI/unit-focused step.
- Production Firebase project was not deployed to; no production data changes.

## 8. Requirement classification

| # | Requirement | Result |
|---|-------------|--------|
| 1 | Admin Approvals nav + page | **PASS** |
| 2 | Pending approval list (bounded/paginated) | **PASS** |
| 3 | Only `customer_payment` + `customer_credit_application` | **PASS** |
| 4 | Payment review detail | **PASS** |
| 5 | Credit-application review detail | **PASS** |
| 6 | Approve revalidation notice (no guaranteed submission balances) | **PASS** |
| 7 | Approve confirmation + `approveFinancialTransaction` | **PASS** |
| 8 | Reject reason + confirmation + `rejectFinancialTransaction` | **PASS** |
| 9 | Stable idempotency key per attempt; no duplicate clicks | **PASS** |
| 10 | Backend validation failure shown; pending preserved | **PASS** |
| 11 | Success refreshes list/detail; approved/rejected leave pending queue | **PASS** (UI invalidation + list filters pending only) |
| 12 | Pagination without leaking unrelated customer info | **PASS** |
| 13 | Mobile + desktop usable layouts | **PASS** |
| 14 | English + Hindi strings | **PASS** |
| 15 | Admin can access / Staff cannot | **PASS** |
| 16 | No Main Hisab/Cashbook integration | **PASS** (not implemented) |
| 17 | No fund-transfer / refund / godown retrofit | **PASS** |
| 18 | No Firestore Rules widening for UI | **PASS** |
| 19 | No production deploy / emulator reset / commit | **PASS** |
| 20 | Steps 1–6 unit regression | **PASS** (`customer-payment-foundation`, `customer-dues`, permissions/nav) |
| 21 | Steps 1–6 emulator regression this session | **NOT RUN** (accepted backend unchanged; 5F.3 left alone) |
| 22 | App-wide production build | **BLOCKED** (pre-existing 5F.3 / dues test typing) |
| 23 | Functions typecheck/build after backend list/detail add | **PASS** |

## 9. Known limitations

- Credit available at submission is not stored on `customer_credit_application` financePayload today; UI states that explicitly and relies on approval-time revalidation.
- List over-fetches slightly (`limit + 20`) then filters supported types client-side in the callable to keep the queue bounded without a composite type+status+submittedAt query requirement beyond the added indexes.
- App-wide `tsc -b` / `npm run build` remain blocked by unrelated Phase 5F.3 test typing and existing dues PermissionMap test typings — recorded separately; not introduced by Step 7 UI sources after the `formatPaise` language fix.

## 10. Production confirmation

Production was untouched: no deploy, no production data writes, no emulator wipe, no git commit/push.

## 11. Next step

Stop after Step 7. Await explicit approval before Stage 5B or Main Hisab/Cashbook Approvals integration.

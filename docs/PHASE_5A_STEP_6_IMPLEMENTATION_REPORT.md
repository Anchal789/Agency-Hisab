# Stage 5A — Step 6 Implementation Report

**Date:** 2026-12-01  
**Scope:** Customer dues, payment history, credit visibility, secure read APIs, and printable receipts. Approvals UI and Main Hisab/Cashbook integration were not started.

## 1. Files changed

Created:

- `functions/src/finance/customer-dues-reads.ts`
- `shared/schemas/finance-customer-dues.ts`
- `shared/rules/customer-dues.ts`
- `src/services/api/finance-customer-dues.ts`
- `src/modules/finance/CustomerDuesPage.tsx`
- `src/modules/finance/CustomerDueDetailPage.tsx`
- `src/modules/finance/CustomerPaymentDetailPage.tsx`
- `src/modules/finance/CustomerPaymentReceiptPage.tsx`
- `tests/unit/customer-dues.test.ts`
- `tests/integration/phase5a-customer-dues.emulator.test.ts`
- `docs/PHASE_5A_STEP_6_IMPLEMENTATION_REPORT.md`

Modified:

- `functions/src/index.ts` — export dues/history/payment read callables
- `shared/rules/permissions.ts` — `canViewCustomerDues`, `canViewWalkInPayment`; enable `dues` nav
- `firestore.indexes.json` — `obligations` kind+status; `transactions` customerId+businessDate
- `src/app/App.tsx` — dues and payment/receipt routes + gates
- `src/components/navigation/Sidebar.tsx` — wire `/dues`
- `src/modules/customers/CustomerDetailPage.tsx` — link to customer dues when permitted
- `src/i18n/en.ts`, `src/i18n/hi.ts` — dues/receipt strings

Not modified: Phase 5.0 / 5F posting modules, Steps 1–5 write callables, Approvals UI, Main Hisab/Cashbook pages, production config, Firestore Rules write policy.

## 2. Read APIs and authorization

| Callable | Purpose |
|----------|---------|
| `listCustomerDues` | Paginated registered-customer outstanding money-dues summary + credit available |
| `getCustomerDueDetail` | One customer’s open/partial money dues, credit summary, recent history |
| `listCustomerPaymentHistory` | Paginated customer payment / credit-application / refund history |
| `getCustomerPayment` | One transaction detail for UI + receipt (allocations/applications) |

Authorization:

| Actor | Registered dues/history/detail | Walk-in payment detail/receipt |
|-------|--------------------------------|--------------------------------|
| Unauthenticated | denied | denied |
| Staff without `payments.create` | denied | denied |
| Staff with `payments.create`, without `customers.view` | denied (raw id does not bypass) | allowed |
| Staff with both | allowed (all registered customers) | allowed |
| Admin | allowed | allowed |

No `payments` collection. No client financial writes. Responses omit destination balances, full ledger, and other customers’ data.

## 3. UI routes and navigation

| Route | Page |
|-------|------|
| `/dues` | Customer dues list |
| `/dues/:customerId` | Customer due detail (dues + credit + history) |
| `/hisab/payments/:transactionId` | Payment / application / refund detail |
| `/hisab/payments/:transactionId/receipt` | Printable payment receipt or refund note |

- Sidebar `dues` → `/dues` (implemented). Approvals remains “Later”.
- Customer detail links to `/dues/:customerId` when the actor may view dues.
- Route gates: dues list/detail require `canViewCustomerDues`; payment/receipt routes allow dues or walk-in payment permission.

## 4. Dues, history, and credit behavior

- Money dues list/detail include only eligible `kind: money` with status `open` or `partial` and consistent outstanding.
- Excludes empty-cylinder, customer-credit, purchase/salary payables, settled rows, and unpublished opening receivables.
- Published opening receivables included once via publication pointer match (D10).
- Customer credit shown separately; not folded into money dues; not editable in UI.
- History uses `transactions` of types `customer_payment`, `customer_credit_application`, `customer_credit_refund`.
- Pending/rejected rows are labeled and are not receipt-eligible.
- Allocations loaded from `paymentAllocations` for posted payments (no double-counting ledger lines).

## 5. Receipts

- Posted `customer_payment` → “Customer payment receipt” (architecture §9).
- Posted `customer_credit_refund` → “Customer credit refund” note with same print stylesheet.
- Credit applications: detail view only; not a cash receipt.
- Pending/rejected → redirected/blocked from final receipt (`receiptEligible: false`).
- Browser `window.print()` only. No share URLs, WhatsApp, or email.

## 6. Pagination and query bounds

- Dues list: aggregates up to 200 open + 200 partial money obligations, pages customers (limit ≤ 50, default 25), optional search.
- History: `customerId` + `businessDate desc`, page size ≤ 50.
- Detail obligation queries limited to 100 per status.
- Allocations/applications per transaction limited to 100.

## 7. Tests

### Step 6 unit

```text
npx vitest run tests/unit/customer-dues.test.ts
```

**Result: exit 0. 5 passed.**

### Step 6 emulator

```text
npx vitest run tests/integration/phase5a-customer-dues.emulator.test.ts --config vitest.rules.config.ts
```

**Result: exit 0. 7 passed.**

Coverage includes Admin/staff access, denial without `payments.create` / `customers.view`, raw-id denial, money vs non-money filtering, settled exclusion, opening receivable handling, credit separation, history status/receipt eligibility, allocation count, and customer isolation.

### Regressions (sequential on isolated emulator)

| Suite | Result |
|-------|--------|
| Step 2 admin payment | **22 passed** |
| Step 3 staff approval | **12 passed** |
| Step 4 credit application | **17 passed** |
| Step 5 credit refund | **13 passed** |
| Unit (dues + Step 1 + Phase 5.0/5F) | **127 passed** |

### Functions

| Command | Result |
|---------|--------|
| `npm --prefix functions run typecheck` | **exit 0** |
| `npm run build:functions` | **exit 0** |

## 8. Emulator

Config: `firebase.5a-step2.json`

| Service | Address |
|---------|---------|
| Auth | `127.0.0.1:9391` |
| Firestore | `127.0.0.1:8491` |
| Functions | `127.0.0.1:5101` |

Stage 5F.3 ports were not used for these tests. No emulator reset. No production host.

## 9. Tests not run

| Suite | Reason |
|-------|--------|
| Full app `tsc -b` / `npm run build` | Pre-existing Stage 5F.3 guard test type errors; not modified |
| Dedicated React component screenshot tests | No UI screenshot harness; coverage via emulator auth/data + shared helpers |
| Phase 5F / 5.0 emulator integration | Would write shared/5F.3 emulator data |
| Approvals / cashbook UI tests | Out of scope for Step 6 |

## 10. Requirement classification

| Requirement | Status |
|-------------|--------|
| Secure read APIs with architecture permissions | PASS |
| Staff need `payments.create` + `customers.view` for registered dues | PASS |
| Raw customer id cannot bypass access | PASS |
| No cross-customer history/credit leak | PASS |
| Money dues only; non-money excluded | PASS |
| Settled excluded from outstanding | PASS |
| Opening receivables not double-counted | PASS |
| Credit separate from dues | PASS |
| History includes payment / application / refund | PASS |
| Pending/rejected not shown as posted receipts | PASS |
| Printable payment receipt + refund note | PASS |
| Credit application not treated as cash receipt | PASS |
| Pagination / bounded queries | PASS |
| Loading / empty / error / permission states | PASS |
| Steps 1–5 regressions | PASS |
| Functions typecheck/build | PASS |
| App-wide production build | NOT RUN (pre-existing 5F.3 errors) |
| Approvals UI | NOT STARTED |
| Main Hisab / Cashbook integration | NOT STARTED |

## 11. Known limitations

- Dues list aggregation scans bounded open/partial obligation sets (200 each); very large agencies may need a dedicated summary index later.
- Receive-payment / apply-credit / refund create forms remain later UI work; this step is read + receipt only.
- Approvals nav stays unimplemented.
- App-wide `tsc -b` still blocked by pre-existing Stage 5F.3 guard test.

## 12. Production and process controls

No production data was written. No deploy, commit, push, or emulator reset occurred.

## Next step

Approvals UI / Main Hisab-Cashbook payment links remain for later stages. Waiting for owner review before Step 7+.

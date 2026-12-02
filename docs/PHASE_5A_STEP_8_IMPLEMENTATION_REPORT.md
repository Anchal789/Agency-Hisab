# Stage 5A — Step 8 Implementation Report

**Date:** 2026-12-02  
**Scope:** Main Hisab and Cashbook integration for accepted customer payments, credit applications, and credit refunds. Stage 5B was not started.

Stage 5A is complete for the approved scope. Remaining limits are listed in section 9.

## 1. Main Hisab integration

| Route | Behavior |
|-------|----------|
| `/hisab/payments/new` | Receive a registered or walk-in payment |
| `/hisab/credit/apply` | Apply customer credit to open money dues |
| `/hisab` | Buttons for receive payment, apply credit, transfer, and opening |

- Registered customers load open money obligations and available credit separately through `getCustomerDueDetail`.
- Allocations are entered per obligation. A registered amount above the allocations is shown as expected customer credit. The server still calculates the posted remainder.
- Walk-in payments that would create credit are blocked in the form before the callable. The server remains the authority and still rejects walk-in overpayment.
- Payment methods filter compatible destinations with `destinationsForPaymentMethod`.
- Amounts are integer paise via `rupeesToPaise`.
- Submit calls existing `receiveCustomerPayment` / `applyCustomerCredit`. The browser does not write ledger, balances, or obligations.
- Admin results with `status: posted` are shown as posted. Staff results with `status: pending_approval` are shown as pending and are not treated as posted.
- Confirmation dialogs name the customer and amount. Idempotency and transaction ids stay stable while the payload is unchanged and are replaced only when the payload changes.

## 2. Credit-application entry

- Entry from Main Hisab and from the customer dues detail page (`?customerId=`).
- Shows available credit and eligible money obligations only (the dues read already excludes non-money rows).
- Full or partial lines are allowed up to available credit.
- Calls `applyCustomerCredit`. Admin posts immediately. Staff stays pending.
- The page states that credit application does not move cash. No destination balance is written by this UI.

## 3. Cashbook integration

Cashbook and the Main Hisab day list already read `financialLedger` through `listHisabCashbook` and `getMainHisabDashboard`. Posting was not changed.

| Entry class | Cashbook treatment |
|-------------|--------------------|
| `customer_payment` | Money received (ledger credit). Links to `/hisab/payments/:id` |
| `customer_credit_refund` | Money paid (ledger debit). Links to the same payment/refund detail. Not labeled as an expense |
| `customer_credit_application` | No ledger line, so it does not appear as cash in or cash out |
| Pending / rejected payment or application | No ledger line, so they do not appear as posted cashbook activity |
| Fund transfer and reversal | Existing detail links preserved |

Destination balance remains the server `financialBalances` figure. The UI does not sum history into a second balance. Date filtering is the existing cashbook query.

## 4. Navigation and permissions

- Receive payment: `canViewWalkInPayment` (Admin, or staff with `payments.create`). Registered customer selection also requires `canViewCustomerDues`.
- Apply credit: `canViewCustomerDues` (Admin, or staff with `payments.create` and `customers.view`).
- Hisab and cashbook reads stay on `finance.viewBalances`. Staff who can take payments but cannot view Hisab still get a business date from the agency timezone and do not need the Hisab dashboard callable.
- No new sidebar item. No duplicate routes. English and Hindi strings added.

## 5. Files changed

Created:

- `shared/rules/hisab-customer-entry.ts`
- `src/services/api/finance-customer-payments.ts`
- `src/modules/finance/use-agency-settings.ts`
- `src/modules/finance/ReceiveCustomerPaymentPage.tsx`
- `src/modules/finance/ApplyCustomerCreditPage.tsx`
- `tests/unit/hisab-customer-entry.test.ts`
- `tests/unit/hisab-entry-ui.test.tsx`
- `scripts/lib/phase5f3-foundation-guards.d.mts`
- `docs/PHASE_5A_STEP_8_IMPLEMENTATION_REPORT.md`

Modified:

- `src/app/App.tsx` — payment and credit-application routes
- `src/modules/finance/MainHisabPage.tsx` — entry actions and ledger links
- `src/modules/finance/HisabCashbookPage.tsx` — payment and refund links
- `src/modules/finance/CustomerDueDetailPage.tsx` — receive and apply links
- `src/i18n/en.ts`, `src/i18n/hi.ts`
- `tests/unit/customer-dues.test.ts` — full `PermissionMap` fixtures (typing only)

Not modified: payment/credit/refund/approval posting functions, Phase 5F ledger helpers, Firestore Rules, production config, fund-transfer behavior.

## 6. Validation

### Commands and results

```text
npx vitest run tests/unit/hisab-customer-entry.test.ts tests/unit/hisab-entry-ui.test.tsx
→ 10 passed

npx vitest run tests/unit/hisab-customer-entry.test.ts tests/unit/hisab-entry-ui.test.tsx tests/unit/customer-dues.test.ts tests/unit/approvals-ui.test.tsx tests/unit/financial-approvals.test.ts tests/unit/customer-payment-foundation.test.ts tests/unit/nav-permissions.test.ts tests/unit/permissions.test.ts
→ 70 passed (after the text-matcher fix; final UI file re-run 4/4)

npx vitest run tests/unit/finance-opening.test.ts tests/unit/opening-anchor.test.ts tests/unit/fund-transfer.test.ts tests/unit/fund-transfer-exhaustive.test.ts tests/unit/fund-transfer-reversal.test.ts tests/unit/hisab-date.test.ts tests/unit/money.test.ts tests/unit/godown.test.ts tests/unit/phase5f3-foundation-guards.test.ts
→ 9 files, 113 passed

npx vitest run --config vitest.rules.config.ts --fileParallelism false
  tests/integration/phase5a-admin-payment.emulator.test.ts
  tests/integration/phase5a-staff-approval.emulator.test.ts
  tests/integration/phase5a-credit-application.emulator.test.ts
  tests/integration/phase5a-credit-refund.emulator.test.ts
  tests/integration/phase5a-customer-dues.emulator.test.ts
→ 5 files, 71 passed
   Isolated ports 8491 / 9391 / 5101. Stage 5F.3 ports 8382 / 9298 / 5003 were left running and were not reset.

npx tsc -b --pretty false
→ exit 0 (after the .d.mts declaration and dues PermissionMap fixture fix)

npm run build
→ exit 0

npm --prefix functions run typecheck
→ exit 0 (no Cloud Function source changes in this step)
```

Baseline before the typing fix: `tsc -b` failed on `phase5f3-foundation-guards.mjs` (no declaration) and on partial `PermissionMap` objects in `customer-dues.test.ts`. Both were typing-only. Posting and 5F.3 assertions were not weakened. Final `tsc -b` and `npm run build` passed.

### Not run

- A new emulator test that calls `listHisabCashbook` after a payment. Cashbook membership is the existing ledger read. Steps 2–5 emulator tests still assert one payment ledger credit, no credit-application cash line, and one refund debit. UI tests assert the new links.
- Live browser click-through of the new forms. Layout follows the existing mobile-first Hisab pages; unit tests exercise the form and cashbook links in jsdom.
- Production deploy.

## 7. Requirement classification

| # | Requirement | Result |
|---|-------------|--------|
| 1 | Admin payment from Main Hisab posts via callable | **PASS** (UI test + existing admin emulator suite) |
| 2 | Staff payment stays pending | **PASS** |
| 3 | Registered dues load on the payment form | **PASS** |
| 4 | Multiple obligation allocation | **PASS** |
| 5 | Registered overpayment shows expected credit | **PASS** |
| 6 | Walk-in cannot create credit | **PASS** |
| 7 | Payment method filters destinations | **PASS** |
| 8 | Admin credit application posts immediately | **PASS** (existing emulator suite; UI calls the same callable) |
| 9 | Staff credit application stays pending | **PASS** (existing emulator suite) |
| 10 | Credit application creates no cash movement | **PASS** |
| 11 | Customer payment appears once in cashbook | **PASS** (one ledger credit; cashbook reads ledger) |
| 12 | Credit refund appears once as money paid | **PASS** |
| 13 | Credit application is not cash activity | **PASS** |
| 14 | Pending/rejected payments are not posted cashbook rows | **PASS** |
| 15 | Transfers and reversals unchanged | **PASS** (unit + link helper) |
| 16 | Destination balance stays server-authoritative | **PASS** |
| 17 | Date filtering preserved | **PASS** |
| 18 | Admin/staff permissions preserved | **PASS** |
| 19 | Mobile and desktop layouts | **PASS** (responsive existing layout; jsdom, not a device browser) |
| 20 | No duplicate ledger or balance effects | **PASS** (posting functions unchanged; emulator 71/71) |
| 21 | Steps 1–7 unit/UI regression | **PASS** |
| 22 | Steps 2–6 emulator regression | **PASS** (71 tests) |
| 23 | Phase 5.0 / 5F unit regression | **PASS** (113 tests) |
| 24 | App-wide `tsc -b` and production build | **PASS** |
| 25 | No production deploy, no emulator reset, no Stage 5B | **PASS** |

## 8. Prior workflows

Steps 1–7 payment, approval, credit, refund, dues, and Approvals behavior were not rewritten. Emulator suites for Steps 2–6 passed on the isolated Stage 5A emulators.

## 9. Remaining limitations

- Submission-time credit available is still not stored on a credit-application payload. Approval revalidates credit.
- Cashbook shows the current server destination balance beside the filtered ledger lines. It does not invent a second running total from the visible rows.
- The new receive/apply screens were not clicked in a physical phone or desktop browser in this session.

## 10. Production

Production was not deployed and production data was not written. The isolated Stage 5A emulators were started for regression only. Stage 5F.3 emulators were not reset or stopped.

## 11. Next step

Stop. Stage 5A implementation steps 1–8 are complete. Do not start Stage 5B without explicit approval.

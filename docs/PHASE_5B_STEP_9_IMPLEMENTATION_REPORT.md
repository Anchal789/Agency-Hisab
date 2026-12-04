# Phase 5B Step 9 — Main Hisab and cashbook integration

Verdict: **Pass**

A posted expense is shown from the existing `financialLedger` debit only. Pending and rejected expenses have no ledger line, so they are not shown as Main Hisab or cashbook activity. The row opens the existing expense detail route. This step did not write ledger entries, balances, or expense transactions.

## 1. Files created and modified

Created:

- `src/modules/expenses/ExpenseDetailPage.tsx`
- `src/app/routes/ExpenseDetailGate.tsx`
- `tests/unit/expense-detail-ui.test.tsx`
- `tests/unit/expense-detail-route.test.tsx`
- `docs/PHASE_5B_STEP_9_IMPLEMENTATION_REPORT.md`

Modified:

- `shared/rules/permissions.ts` — `canOpenExpenseDetail`: admin, or staff with `expenses.create`
- `shared/rules/hisab-customer-entry.ts` — `entryClass: expense` uses `expenseCashbookDetailPath`
- `src/app/App.tsx` — `/expenses/:transactionId` uses `ExpenseDetailGate`
- `src/modules/finance/MainHisabPage.tsx` — outgoing label on an expense debit
- `src/modules/finance/HisabCashbookPage.tsx` — same outgoing label
- `src/i18n/en.ts`, `src/i18n/hi.ts` — outgoing label and expense-detail copy
- `tests/unit/hisab-customer-entry.test.ts`
- `tests/unit/hisab-entry-ui.test.tsx`
- `tests/integration/phase5b-approval-read-boundary.emulator.test.ts` — monotonic fixture timestamps only

Not modified: `functions/src/finance/main-hisab-reads.ts`, ledger writes, expense posting, expense approval, destination balances, Stage 5A approval reads, and Stage 5F transfer or reversal code.

## 2. Main Hisab integration

`getMainHisabDashboard` already loads operational `financialLedger` lines for the selected business date. It does not filter by entry class, so a posted expense debit is already in `dayActivity`. The page was not given a second expense query.

An expense row shows:

- the existing entry-class label, English “Expense” and Hindi “खर्च”
- “Outgoing” / “जावक”
- the current destination name from the destination list, the same source used for other rows
- the amount as a debit: `formatPaise` of the negated integer paise, in red

The row is a React Router `Link` when `hisabLedgerDetailPath` returns a path. For an expense that path is `/expenses/{transactionId}`. Payment, refund, transfer, and reversal paths are unchanged. Date filtering, the Asia/Kolkata hint, and the existing mobile list layout are unchanged.

The ledger document does not store the category snapshot, payment method, or note. Those fields stay on the expense transaction and are shown on the detail page through `getExpense`. The dashboard contract was not extended and `transactions` is not read to build the day list.

## 3. Cashbook integration

`listHisabCashbook` still reads `financialLedger` for the destination. The page does not query `transactions`. An expense debit is rendered with the same outgoing label, debit sign, and `/expenses/{transactionId}` link.

The displayed balance is the callable’s `balancePaise`. The page does not add up rows. Pagination, opening lines, and the treatment of transfers, reversals, payments, and refunds are unchanged. `cashbookMoneyDirection('expense')` remains `null`; the outgoing presentation is the existing debit sign plus the new label.

## 4. Ledger source of truth and duplicate prevention

A posted expense is one ledger debit, id `expense_{transactionId}`, `entryClass: expense`, `direction: debit`. Main Hisab and the cashbook render that line once. There is no client filter that drops rows, and no second activity built from the expense transaction.

Pending, rejected, failed, and not-yet-posted expenses do not have that debit. They cannot appear in these views. The UI tests use a ledger payload that contains the posted debit and omits pending and rejected ids; the pages do not invent those ids.

## 5. Expense detail route and authorization

Route: `/expenses/:transactionId`, rendered by `ExpenseDetailPage`. No expense list, create page, or new sidebar item was added.

`ExpenseDetailGate` uses `canOpenExpenseDetail`. An admin can open the route. A staff member can open it only with `expenses.create`. A staff member who has `finance.viewBalances` and does not have `expenses.create` sees the existing access-denied page and the detail page does not mount. Hisab and cashbook stay behind `canViewHisabBalances`. `getExpense` was not changed: it still requires `expenses.create`, admin readers see every expense, and a staff reader sees only an expense whose `createdBy` is their uid. Another staff member’s expense and a missing expense both return `not-found` / `transaction_not_found` / “Transaction not found.” The page shows that callable message and does not show the expense body.

The detail page calls `getExpense({ transactionId })`. It shows the stored category snapshot, destination snapshot, payment-method snapshot, note, business date, and timezone. A posted amount is shown as an outgoing debit. A pending or rejected expense is labeled as not posted and is not shown as a balance change. A receipt opens only through `getExpenseReceiptUrl({ transactionId })`. The signed URL stays in component state. The page does not render the ledger id, storage path, generation, or idempotency key.

## 6. English, Hindi, and mobile UI

Activity labels reuse `mainHisab.entryClass.expense` (“Expense” / “खर्च”) and `mainHisab.outgoing` (“Outgoing” / “जावक”). Detail status copy is `expenseDetail.posted`, `pending`, `rejected`, and `notPosted` in both languages. Amounts use `formatPaise`. Dates use `formatBusinessDate`.

Rows remain the existing stacked mobile list. The expense link is an anchor, so it is keyboard focusable. The unit test reaches it with `getByRole('link')` and checks the Hindi strings after `changeLanguage('hi')`.

A signed-in browser session was not run. There is no admin login in this environment. The rendered behavior above is from the Vitest UI tests.

## 7. Tests run

| Command | Result |
| --- | --- |
| `npx vitest run tests/unit/expense-detail-route.test.tsx tests/unit/expense-detail-ui.test.tsx tests/unit/hisab-entry-ui.test.tsx tests/unit/hisab-customer-entry.test.ts` | 4 files, 18 passed |
| `npx vitest run tests/unit/hisab-date.test.ts tests/unit/fund-transfer.test.ts tests/unit/fund-transfer-reversal.test.ts tests/unit/fund-transfer-exhaustive.test.ts tests/unit/expense-reads.test.ts tests/unit/create-expense.test.ts tests/unit/approve-expense.test.ts tests/unit/expenses-rules.test.ts tests/unit/customer-payment-foundation.test.ts tests/unit/payment-destinations.test.ts` | 10 files, 99 passed |
| `npx vitest run tests/integration/phase5b-expense-reads.emulator.test.ts --config vitest.rules.config.ts` | 13 passed on Firestore `8492` (pid 11224), not reset |
| `npx vitest run tests/integration/phase5b-approval-read-boundary.emulator.test.ts --config vitest.rules.config.ts` | 3 passed on Firestore `127.0.0.1:8492` (pid 11224), not reset |
| `npx tsc -b` then `npm run build` | exit 0 after the route correction. Vite built the client |
| `npm run typecheck` in `functions` | exit 0 |
| `npm run build` in `functions` | exit 0 |

The route tests cover an admin, a staff member with `expenses.create`, and a staff member with `finance.viewBalances` only. The Hisab UI tests cover one posted expense on its business date, the debit amount `-₹200.00`, the outgoing label, the `/expenses/exp_posted` link, unchanged payment and transfer links, a cashbook refund link, the server balance `₹4,000.00`, the Asia/Kolkata date hint, Hindi labels, and the absence of pending ids, rejected ids, receipt paths, and idempotency text. The detail tests cover the category snapshot, the receipt callable, a pending expense that is not labeled posted, and the not-found message.

## 8. Tests not run

- Stage 5F emulator suites (`phase5f-main-hisab`, `phase5f-fund-transfer`, `phase5f2-exhaustive`, `phase5f3-fund-transfer-reversal`). Their default host is `127.0.0.1:8081`, which is the banned default port and was not listening. They were not started. The Stage 5F unit files in section 7 passed.
- Stage 5A emulator suites for admin payment, staff approval, credit application, and credit refund. Those functions were not modified. Their unit files in section 7 passed. Firestore `8491` was left running and was not reset.
- Expense posting and approval emulator suites (`phase5b-admin-expense`, `phase5b-staff-expense`, `phase5b-expense-approval`). Posting and approval code was not modified. The matching unit files passed. The expense-read emulator suite passed.
- Signed-in mobile browser. No authenticated session was available.
- HTTP calls to the functions emulator on `5102`. That process was not restarted, and this step did not change a callable.

## 9. Balances and ledger records

This step did not create or edit ledger lines, destination balances, expense transactions, category snapshots, business dates, customer dues, agent dues, inventory, supplier payables, owner loans, revenue, or transfer reversals. The read callables were not changed. The UI only displays the balance returned by the existing cashbook callable.

## 10. Stage 5A and Stage 5F regression

Stage 5F unit tests for transfers, reversals, and the exhaustive cases passed. The Stage 5F emulator was not run, for the reason in section 8. Transfer and reversal routes in `hisabLedgerDetailPath` were not changed. The cashbook UI test still expects the refund row at `/hisab/payments/refund_posted` and the transfer row at `/hisab/transfers/xfer_1`.

Stage 5A payment unit tests passed. The approval read-boundary emulator file now passes all 3 tests on Firestore `8492`. Expenses stay out of the Stage 5A list, `getPendingFinancialApproval` still returns `unsupported_type` for an expense, and the current run’s payment and credit rows occupy the first page even when 25 newer expense requests exist. The fixture reads the latest stored `submittedAt` and places this run after it. No approval request was deleted, and `listPendingFinancialApprovals` was not edited.

## 11. Production, deployment, and Git

Nothing was deployed. Firestore rules, Storage rules, indexes, and Functions were not deployed. No commit, push, or branch change was made. The isolated emulators on `8491` and `8492` were not reset. The functions emulator on `5102` was not restarted.

## 12. Known limitations

- Main Hisab and cashbook rows cannot show the immutable category snapshot. `serializeLedgerDoc` returns id, account, amount, direction, entry class, business date, scope, transaction id, related customer, opening ids, and created time. Category, payment method, note, receipt, and generation are not on that contract. They are shown on `/expenses/:transactionId` through `getExpense`. The read contract was left unchanged.
- The destination name on an activity row is the current destination list name, as it is for every other ledger row. The historical destination snapshot is on the detail page.
- The receipt viewer is still an iframe fed by the short-lived signed URL.

## Stop

Stage 5C was not started. Full end-to-end testing was not started.

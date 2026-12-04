# Phase 5B Step 8 — Expense approvals UI

Verdict: **Pass**

Expense requests appear in the existing Admin approvals screen. Decisions still use `approveFinancialTransaction` and `rejectFinancialTransaction`. The Stage 5A list and detail callables still return only customer payments and credit applications.

## 1. Files created and modified

Created:

- `src/services/api/finance-expenses.ts`
- `src/modules/approvals/ExpenseApprovalQueue.tsx`
- `src/modules/approvals/ExpenseApprovalReview.tsx`
- `src/modules/approvals/approval-time.ts`
- `docs/PHASE_5B_STEP_8_IMPLEMENTATION_REPORT.md`

Modified:

- `src/modules/approvals/ApprovalsPage.tsx` — expense section beside the existing queue
- `src/modules/approvals/ApprovalDetailPage.tsx` — expense review when `kind=expense`, or when the Stage 5A detail callable returns `unsupported_type`
- `src/i18n/en.ts`, `src/i18n/hi.ts`
- `functions/src/finance/expense-reads.ts` — safe `lastAttempt` on expense list and detail reads
- `tests/unit/approvals-ui.test.tsx`
- `tests/unit/expense-reads.test.ts`
- `tests/integration/phase5b-expense-reads.emulator.test.ts`

No approval decision code, ledger code, balance code, Storage rules, or Stage 5A read allow-list was changed.

## 2. Routes and UI components

Routes are unchanged:

- `/approvals` — existing queue plus the expense section
- `/approvals/:transactionId` — existing payment or credit review
- `/approvals/:transactionId?kind=expense` — expense review

`ExpenseApprovalQueue` is the expense section. `ExpenseApprovalReview` is the expense review. Payment and credit review stay in `ApprovalDetailPage`.

## 3. Queue integration and pagination

The Stage 5A queue is still `listPendingFinancialApprovals`, ordered by `submittedAt`, with its own cursor and `hasMore`. Expense rows are not loaded by that callable and are not filtered out of it in the browser.

Pending expenses come from `listExpenses` with `status: 'pending_approval'`, limit 25, and that callable’s own cursor. Sort remains business date descending, then document id. Each section has its own load-more control. A full expense page cannot take a payment or credit slot, and a payment page cannot hide an expense.

`getExpense` and `listExpenses` now attach `lastAttempt` from `approvalRequests/{transactionId}` only when that request’s type is `expense`. The fields are `code`, `message`, `by`, and `at`. The read does not return the approval request’s idempotency key or hash.

## 4. Backend callable names and payloads

| Action | Callable | Payload |
| --- | --- | --- |
| Expense queue | `listExpenses` | `{ status: 'pending_approval', cursor, limit: 25 }` |
| Expense review | `getExpense` | `{ transactionId }` |
| Receipt | `getExpenseReceiptUrl` | `{ transactionId }` only |
| Approve | `approveFinancialTransaction` | `{ idempotencyKey, transactionId, note: null }` |
| Reject | `rejectFinancialTransaction` | `{ idempotencyKey, transactionId, reason }` |

Stage 5A rows still use `listPendingFinancialApprovals` and `getPendingFinancialApproval`. Those contracts were not given an expense branch.

## 5. Authorization and route protection

`/approvals` remains behind `ApprovalsGate`, which allows only `canAccessFinancialApprovals` (`role === 'admin'`). Staff do not get the nav link or the route. Approve and reject stay Admin-only on the server. The review shows decision buttons only while `status` is `pending_approval`.

A staff member can still call `listExpenses` / `getExpense` for their own expenses. That does not show Admin decision controls.

## 6. Receipt access

The review shows “No receipt” when `receiptPresent` is false. Otherwise a button calls `getExpenseReceiptUrl`. The client does not build a Storage URL and does not send a path or generation. The signed URL is held in component state and shown in a titled iframe so the browser can display an image or a PDF. It is not written into the expense query cache. If `expiresAt` is within 5 seconds, the next open requests a new URL.

## 7. Approval and rejection state handling

The confirmation names the stored category, amount, and destination. Approval text says the expense will be posted and the destination balance reduced. Rejection text says no balance changes.

The approved toast and the approved badge run only after the callable returns `status: 'posted'` and `getExpense` then shows `posted`. A validation error, including insufficient balance, reconciliation, opening, or configuration, leaves the request pending, shows “Not posted” plus the server message, and keeps the same idempotency key so a later retry matches the stored validation-failure record. `idempotency_conflict` or `already-exists` clears the key so the next attempt can use a new one.

Rejection requires at least 3 characters, matching the backend schema. The rejected toast says no balance changed. After a successful reject, the review shows the rejected state and the stored reason, and the decision buttons are gone.

If another Admin already decided the expense, the callable error is shown and success is not shown. The refetched expense then shows the decided state.

## 8. English and Hindi

New labels, statuses, errors, confirmations, and receipt actions are in `en.ts` and `hi.ts`. Amounts use `formatPaise`. Dates use `formatBusinessDate`. Ownership uses the existing ownership labels, and an unknown stored value is shown as stored.

## 9. Mobile viewport evidence

Expense cards use the same mobile-first pattern as the existing queue: a `grid gap-3 md:hidden` card list and a `hidden md:block` table. The unit test asserts the expense card sits in the `md:hidden` container. Long notes use `break-words`.

A signed-in narrow browser pass was not run. The approvals route requires an Admin session, and no signed-in browser session was available.

## 10. Tests run

| Command | Result |
| --- | --- |
| `npx vitest run tests/unit/approvals-ui.test.tsx tests/unit/expense-reads.test.ts tests/unit/financial-approvals.test.ts` | 31 passed |
| `npx vitest run tests/integration/phase5b-expense-reads.emulator.test.ts --config vitest.rules.config.ts` | 13 passed, exit 0 |
| `npx vitest run tests/integration/phase5b-approval-read-boundary.emulator.test.ts --config vitest.rules.config.ts` | 3 passed |
| `npm --prefix functions run typecheck` | exit 0 |
| `npm --prefix functions run build` | exit 0 |
| `npx tsc -b` | exit 0 |
| `npm run build` | exit 0. Vite reported the existing large-chunk warning |

Firestore `8492` was already listening (pid 11224) and was not reset. The first expense-read run reported an unhandled rejection from two not-found calls started together. The assertions had passed. Those calls are now awaited one at a time, and the re-run exited 0.

## 11. Tests not run

- Signed-in mobile browser flow. Reason in section 9.
- HTTP calls against the functions emulator on port `5102`. That process was not restarted, so it does not serve the `lastAttempt` field or these UI callables.
- Stage 5A payment, credit, refund, and dues emulator suites. Their functions were not modified. The UI tests still cover payment approval, credit-application detail, and payment pagination. The read-boundary emulator test still expects the Stage 5A list to return only payment and credit rows.

## 12. Stage 5A behavior and backend contracts

`FINANCIAL_APPROVAL_READ_TYPES` is still `customer_payment` and `customer_credit_application`. `listPendingFinancialApprovals` and `getPendingFinancialApproval` were not edited. Expense is still rejected by the Stage 5A detail callable with `unsupported_type`. The UI then uses `getExpense` instead of forcing an expense into the customer-shaped payload.

Approve and reject payloads are the existing ones. No ledger, balance, or receipt object is written by this step. The only backend change is the read-only `lastAttempt` field on the expense read callables.

## 13. Production, deployment, and Git status

Nothing was deployed. No commit, push, or branch change was made. The running functions emulators were not restarted.

## 14. Known limitations

- The expense section sorts by business date, which is the `listExpenses` contract. It is not merged into the Stage 5A `submittedAt` cursor.
- `lastAttempt` is also returned to a staff member reading their own expense. It does not include a decision control.
- The receipt viewer is an iframe. The URL response does not include a content type, so the browser decides image versus PDF.
- The functions emulator on `5102` will not show `lastAttempt` until it is restarted.

## Stop

Step 9 and Stage 5C were not started.

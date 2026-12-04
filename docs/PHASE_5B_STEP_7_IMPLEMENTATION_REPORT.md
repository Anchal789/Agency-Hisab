# Phase 5B Step 7 — Expense history, detail, and receipt access

Verdict: **Pass**

Step 7 is read-only. It adds expense history, expense detail, and a generation-pinned receipt URL. It does not post, approve, reject, or change a balance. Step 8 and Step 9 were not started.

## 1. Files created and modified

Created:

- `functions/src/finance/expense-reads.ts`
- `tests/integration/phase5b-expense-reads.emulator.test.ts`
- `tests/unit/expense-reads.test.ts`
- `docs/PHASE_5B_STEP_7_IMPLEMENTATION_REPORT.md`

Modified:

- `functions/src/finance/expense-receipt.ts` — V4 GET sign request that keeps the generation as a decimal string
- `functions/src/index.ts` — exports the three callables
- `shared/schemas/finance-expenses.ts` — list and detail input schemas
- `firestore.indexes.json` — expense history composites, not deployed
- `tests/integration/phase5b-approval-read-boundary.emulator.test.ts` — per-run timestamp so leftover rows from earlier runs do not occupy the page

No UI, Storage rules, ledger, balance, approval, or Stage 5A payment code was changed.

## 2. Callable names and contracts

Region `asia-south1`.

`listExpenses`

- Input: optional `businessDateFrom`, `businessDateTo`, `categoryId`, `accountId`, `status` (`posted`, `pending_approval`, `rejected`), `cursor`, and `limit` (integer 1–50, default 25).
- Output: `{ items, nextCursor, hasMore }`.
- Each item: `transactionId`, `businessDate`, `amountPaise`, `status`, `categorySnapshot`, `destination` (`accountId`, `name`, `ownership`), `paymentMethod` (`id`, `name`), `note`, `createdAt`, `createdBy`, `decidedBy`, `decidedAt`, `decisionReason`, `receiptPresent`.

`getExpense`

- Input: `{ transactionId }`.
- Output: the list fields plus `approval`, `timezone`, and `ledgerEntryId`.
- `ledgerEntryId` is the stored id only when `status` is `posted`. Pending and rejected return `null` even if a ledger id is present on the document.

`getExpenseReceiptUrl`

- Input: `{ transactionId }`. The client cannot send a path, generation, bucket, or URL.
- Output: `{ url, expiresAt, method: 'GET' }`.
- `expiresAt` is 15 minutes after the server clock used to sign.

Unknown client fields are ignored by the schemas. `createdBy`, status, and receipt metadata are never taken from the request.

## 3. Authorization behavior

Every callable calls `requirePermission(context, 'expenses.create')` before a read.

| Caller | Result |
| --- | --- |
| Signed out | `unauthenticated` |
| Staff without `expenses.create` | `permission-denied` |
| Staff with `expenses.create` | Own expenses only (`createdBy === caller uid`) |
| Admin | Every expense. Admin is not granted by a staff permission flag |

A staff read of another user's expense, or of a missing id, returns `not-found` / `transaction_not_found` with the message `Transaction not found.` A staff receipt request for another user's expense uses that same response and does not sign a URL. A cursor that is missing, not an expense, or not visible to the caller returns `invalid-argument` / `invalid_cursor` for both cases.

## 4. History filtering and pagination

The query is `transactions` where `type == expense`. Optional equality filters are `categorySnapshot.categoryId`, `financePayload.accountId`, and `status`. The date filter is an inclusive range on `businessDate`. Staff queries also include `createdBy == caller`. Those constraints are in the Firestore query. The page is not an admin page filtered in memory.

Sort is `businessDate` descending, then document id descending. The cursor is that document snapshot (`startAfter`). One extra row sets `hasMore`. Equal business dates therefore cannot skip or repeat a visible row, and another staff member's rows cannot fill a staff page.

Dates, ids, status, cursor, and page size are validated with Zod. `from > to`, a bad date, `limit` outside 1–50, and a malformed cursor are `invalid-argument`.

Names come from the stored snapshots. The read does not load current category or account settings.

## 5. Detail response and field-exposure audit

Returned fields are listed in section 2. The view is built field by field. It does not spread the Firestore document.

Not returned:

- `financePayload.receipt.storagePath` or `generation`
- signed URL
- `idempotencyKey` or request hash
- audit or security fields
- ledger id unless the expense is `posted`

`receiptPresent` is a boolean. List results do not contain a URL.

## 6. Receipt generation-pinned URL design

`@google-cloud/storage` 8.4.0 `File` constructor runs `Number(generation)`. `9007199254740993` would become `9007199254740992`. The signer therefore does not pass `FileOptions.generation`.

`expenseReceiptReadSignRequest` keeps the stored generation only when `exactGenerationString` returns that same string. The file handle is `bucket.file(storagePath)` with no generation option. `getSignedUrl` receives:

- `action: 'read'` (GET)
- `version: 'v4'`
- `expires` at 15 minutes
- `queryParams.generation` set to the exact decimal string

The stored path must equal `expense-receipts/{createdBy}/{transactionId}/receipt`, using the expense's `createdBy`, not a client path. A missing receipt is `not-found` / `receipt_missing`. A bad path is `invalid_receipt_path`. A missing or non-decimal generation is `receipt_generation_invalid`. If the returned URL does not contain `generation=` plus that exact string, the call fails closed. There is no fallback to the live object.

## 7. Signed URL method and expiry evidence

Unit test: generation `9007199254740993` is the query parameter, `action` is `read`, `version` is `v4`, and expiry is `now + 900000` ms. `String(Number(generation))` is a different value and is not used. The signer source calls `bucket.file(input.storagePath)` and does not call `Number(`.

Emulator test, with an injected signer and `nowMs = 1700000000000`: the URL contains `generation=9007199254740993`, `expiresAt` is the ISO time of `1700000900000` (`nowMs + 900000`), and `method` is `GET`. A signer that returns a different generation is rejected. The stored generation is unchanged and the URL is not in the expense document.

The real `getSignedUrl` call needs service-account credentials. Emulator tests do not call it. The production function uses the same sign request and then rejects a URL that lost the exact generation.

## 8. Proof that no financial or accounting effects occur

`expense-reads.ts` only reads. It does not call ledger, balance, approval, or Storage delete helpers. The receipt signer does not write Firestore. Tests re-read the expense and a sentinel balance (`paise: 4242`) after detail and URL calls. Both were unchanged, and the signed URL was not stored.

## 9. Indexes added and deployment status

Sixteen `transactions` composites were added to `firestore.indexes.json` and were not deployed. Each one is `type`, then `createdBy` for the staff family, then the equality filters actually used (`categorySnapshot.categoryId`, `financePayload.accountId`, `status`) in that fixed order, then `businessDate` descending and `__name__` descending. The running emulator accepted the queries without a restart. A production deploy is still required before these queries are relied on outside the emulator.

## 10. Test commands and results

Firestore `8492` was already listening (pid 11224). It was not reset. Stage 5A used the already running `8491` emulator. Suites that share one emulator were run one file at a time.

| Command | Result |
| --- | --- |
| `npx vitest run tests/unit/expense-reads.test.ts` | 3 passed |
| `npx vitest run tests/integration/phase5b-expense-reads.emulator.test.ts --config vitest.rules.config.ts` | 12 passed |
| `npx vitest run tests/integration/phase5b-admin-expense.emulator.test.ts --config vitest.rules.config.ts` | 16 passed |
| `npx vitest run tests/integration/phase5b-staff-expense.emulator.test.ts --config vitest.rules.config.ts` | 9 passed |
| `npx vitest run tests/integration/phase5b-expense-approval.emulator.test.ts --config vitest.rules.config.ts` | 9 passed |
| `npx vitest run tests/integration/phase5b-approval-read-boundary.emulator.test.ts --config vitest.rules.config.ts` | 3 passed after the timestamp isolation below |
| `npx vitest run tests/integration/phase5a-staff-approval.emulator.test.ts --config vitest.rules.config.ts` | 12 passed |
| `npx vitest run tests/integration/phase5a-credit-application.emulator.test.ts --config vitest.rules.config.ts` | 17 passed |
| `npx vitest run tests/integration/phase5a-admin-payment.emulator.test.ts --config vitest.rules.config.ts` | 22 passed |
| `npx vitest run tests/integration/phase5a-credit-refund.emulator.test.ts --config vitest.rules.config.ts` | 13 passed |
| `npx vitest run tests/unit/expense-receipt.test.ts` | 19 passed |
| `npx vitest run tests/integration/phase5b-expense-receipt.rules.test.ts --config vitest.rules.config.ts` | 3 passed |
| `npm --prefix functions run typecheck` | exit 0 |
| `npm --prefix functions run build` | exit 0 |

The first read-boundary run failed one test: an older pending payment at the same fixed `2100-02-01` timestamp occupied the second page slot. The returned rows were still payments, not expenses. The test now uses a per-run base in year 2300 and does not delete those older rows. The re-run passed 3 tests.

`MetadataLookupWarning` (`ETIMEDOUT` / `ENOTFOUND`) appeared during the Stage 5A runs. Those suites still exited 0.

## 11. Tests not run and reasons

- Vite production build: no UI or client bundle file was changed.
- HTTP callables on functions port `5102`: that emulator was already running (pid 33044) and was not restarted, so it does not load these callables. Tests called the exported `run*` functions in-process against Firestore `8492`.
- `tests/integration/phase5a-customer-dues.emulator.test.ts`: customer due reads were not modified.
- Stage 5F transfer and reversal suites: those functions were not modified.
- `tests/integration/firestore.rules.test.ts`: Firestore rules were not modified. Storage rules were run because receipt access depends on them staying closed.

## 12. Emulator ports and isolation

| Port | Use | Action |
| --- | --- | --- |
| 8492 | Stage 5B Firestore, pid 11224 | Reused. Not reset |
| 8491 | Stage 5A Firestore, pid 28524 | Reused for the four 5A suites. Not reset |
| 9198 | Storage rules emulator, pid 14696 | Reused for the existing 3 rules tests |
| 5101, 5102 | Functions emulators | Not restarted |
| 8081, 9199, 9099, 5001, 8382, 9298, 5003 | Other reserved emulators | Not used |

Step 7 tests wrote only their own users, expenses, one non-expense marker, and one sentinel balance, then deleted those documents. They did not replace `settings/agency`.

## 13. Production, deployment, and Git status

Nothing was deployed. Indexes and rules were not published. No commit, push, or branch change was made. The functions emulator was not reloaded, so production and the running functions emulators do not serve `listExpenses`, `getExpense`, or `getExpenseReceiptUrl` yet.

## 14. Known limitations

- The live Cloud Storage `getSignedUrl` call was not executed. Tests lock the sign request, the exact generation string, and the source that avoids `FileOptions.generation`. A URL that drops or changes that generation fails closed.
- The sixteen indexes are local only until a future deploy.
- The readiness note also names expense pages and navigation. This step implemented the three callables only. Those pages were not started.
- These reads do not write an audit event. The architecture does not require one for a receipt URL, and the URL is not stored.
- Creator display is the stored `createdBy` uid. The read does not look up another user's profile.

## Stop

Step 8, Step 9, and Stage 5C were not started.

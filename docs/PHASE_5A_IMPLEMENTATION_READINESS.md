docs\PHASE_5A_IMPLEMENTATION_READINESS.md

# Stage 5A — Customer Payments and Dues  
## Implementation Readiness Report

**Document:** `docs/PHASE_5A_IMPLEMENTATION_READINESS.md`  
**Project:** Hisab — Miragpur Indane Gas Agency  
**Authority:** `docs/PHASE_5_MASTER_ARCHITECTURE.md`  
**Date:** 2026-11-30 (Asia/Kolkata)  
**Status:** Owner decisions **locked** (2026-11-30). Design authority: `docs/PHASE_5A_ARCHITECTURE.md`. **No implementation performed.**  
**Prior stage:** Stage 5F.3 complete and pushed (`6553e38` on `main`)  
**Sequence:** 5.0 → 5F → **5A** → 5B → 5C-a → 5C-b → 5D → 5E → 5G  

---

## 0. Verdict

Stage 5A decisions in §10 are **locked**. Detailed design is in `docs/PHASE_5A_ARCHITECTURE.md`. Implementation waits for explicit approval of that architecture.

Foundation already present from Phase 5.0 / 5F:

- Published financial opening gate and destination balances.
- Money obligations (`kind: 'money'`) from opening receivables and post-publication godown dues.
- Immutable `financialLedger` / `financialBalances` writers.
- Idempotency, Asia/Kolkata business dates, integer paise, permission keys.
- Main Hisab / cashbook read paths.
- Empty-cylinder obligations kept separate (must remain untouched as money logic).

Stage 5A must **newly implement** receive-payment posting, multi-allocation, customer credit, credit application, Admin refund, dues UI, receipts, payment history, and the first **financial Approvals** path for staff payments.

**Do not start coding until `docs/PHASE_5A_ARCHITECTURE.md` is explicitly approved.**

---

## 1. Exact requirements (Stage 5A scope)

Source: Master §40–§45, §65–§66, §71, §78–§80, §84–§85, §87, §90, §99 (T37–T47).

### 1.1 In scope

| # | Requirement |
|---|-------------|
| R1 | Receive customer payment **only after** financial opening is published |
| R2 | Payment form: registered/custom customer, amount, payment method, receiving destination, business date, notes/reference, allocations to one or more eligible money obligations |
| R3 | Identity: `Sum(allocations) + new customer credit = payment amount`; destination receives **full** payment amount |
| R4 | Registered overpayment → remainder becomes **customer credit** obligation |
| R5 | Walk-in / custom customer overpayment → **reject** (no anonymous credit) |
| R6 | Staff payment with `payments.create` → `pending_approval` with **no** financial effects until approval |
| R7 | Approval atomically posts allocations, credit, destination ledger credit, obligation updates; revalidates outstanding amounts |
| R8 | Rejection creates **no** financial effect |
| R9 | Apply customer credit: registered customer only; decreases credit + target money obligations; **no cash movement**; immutable `creditApplications` |
| R10 | Refund customer credit: **Admin-only**; debit destination; reduce credit; entry class `customer_credit_refund`; not an expense; reason + idempotency |
| R11 | Customer dues UI: original / settled / outstanding, business date, related sale, payment history, credit applications, status |
| R12 | Shareable payment/collection receipts without exposing unrelated customer data |
| R13 | Customer payment history |
| R14 | Server-side authz, idempotency, audit, concurrency (no over-settlement) |
| R15 | Relevant Rules / indexes / tests for the above |

### 1.2 Explicitly out of scope (later stages)

| Item | Stage |
|------|-------|
| Expenses | 5B |
| Accessory inventory / New Connection / Accessories Sale | 5C/5D |
| Salary | 5E |
| Full Phase 5G report suite (profit, commission, cash closing, etc.) | 5G |
| Fund-transfer / owner / portal **staff pending-approval** retrofit | Deferred historically as “5F.5”; do **not** expand into 5A unless owner orders it |
| Historical Correction workflow | Outside 5A |
| Changing Phase 5.0 opening or 5F transfer/reversal behavior | Forbidden |

### 1.3 Mandatory invariants

- Money in **integer paise** only.
- Business dates in **Asia/Kolkata**.
- `outstandingPaise = originalPaise - settledPaise`.
- Settled obligations cannot be settled again.
- Empty-cylinder obligations never allocated against.
- Salary payable never appears in customer dues.
- Customer payments / credit create or application are **not** revenue or operating expense.
- Pending transactions never affect balances, obligations, ledger, or credit.
- Cloud Functions are the only financial writers.
- Idempotent retries must not duplicate allocations, credit, ledger, or audit.

---

## 2. Existing functionality that can be reused

### 2.1 Backend / shared

| Asset | Location | Reuse for 5A |
|-------|----------|--------------|
| Opening gate + publication pointer | `functions/src/finance/opening-context.ts` | Refuse payments before published opening |
| Ledger prepare/commit | `functions/src/finance/ledger-write.ts` | Destination `customer_payment` / `customer_credit_refund` lines |
| Balance prepare/commit | same | Credit destination / debit on refund |
| Money obligation create/claims | `functions/src/finance/money-obligation-claims.ts` | Pattern for credit obligation create; settlement updates must be new helpers |
| Godown reversal allocation guards | `functions/src/finance/apply-godown-finance.ts` | Already queries `paymentAllocations` / `creditApplications` — 5A writers must stay compatible |
| Entry classes already listed | `shared/models/finance.ts` | `customer_payment`, `customer_credit_refund` already in `FINANCIAL_ENTRY_CLASSES` |
| Money obligation shape | `money-obligation-claims.ts` commit payload | `kind: 'money'`, paise fields, `customerKind`, `recordScope`, status machine |
| Payment method ↔ destination rules | `shared/rules/payment-destinations.ts` | Same compatibility checks as godown |
| Hisab business date helpers | `shared/rules/hisab-date.ts` | Resolve/validate payment business date |
| Permission key | `shared/rules/permissions.ts` | `payments.create` already exists; dues nav maps to it |
| Auth guards | `functions/src/auth/*` | `requirePermission` / `requireAdmin` patterns from transfers |
| Idempotency + request hash | Fund transfer / opening patterns | Actor-scoped keys + fingerprint |
| Inventory approve/reject pattern | `functions/src/inventory/post-inventory.ts` | Template for financial approve/reject (revalidate then post) — **do not** mix inventory and finance queues |

### 2.2 Frontend

| Asset | Reuse |
|-------|-------|
| Main Hisab / cashbook pages | Show `customer_payment` / refund lines once posted; link patterns |
| Customer search / detail | Registered customer picker |
| Godown payment method + destination selectors | Form controls and validation UX |
| i18n stubs | `nav.dues`, `permissions.payments.create`, entry-class labels already partially present |
| Dashboard Approvals empty state | Replace with real pending financial list in 5A |
| Sidebar | `dues` and `approvals` nav keys exist but have **no routes** (`IMPLEMENTED_NAV_MODULES` excludes them) |

### 2.3 Data / Rules already stubbed

| Collection / rule | Status |
|-------------------|--------|
| `paymentAllocations`, `creditApplications` | Denied client R/W in `firestore.rules` (Functions-only) — correct |
| `obligations` money reads | **Admin-only** today — staff dues UI cannot safely query client-side without Rules change or Function reads |
| Opening money obligations | Materialized and published in 5.0 |

### 2.4 Already implemented that is **not** Stage 5A

- Opening dues review / materialization UI (`FinancialOpeningPage`) — opening workflow only.
- Fund transfer + reversal (5F / 5F.3).
- Godown sale_collection posting (not customer_payment).

---

## 3. Missing functionality

| Area | Gap |
|------|-----|
| Callables | `receiveCustomerPayment`, `applyCustomerCredit`, `refundCustomerCredit` (§71) |
| Approval callables | Financial `approvePendingTransaction` / `rejectPendingTransaction` (or payment-specific equivalents) + list pending |
| Obligation settlement helpers | Atomic settle/partial update for `kind: 'money'` and new `kind: 'customer_credit'` |
| Customer credit create | New obligation type `customer_credit` (master §31) |
| Allocation writers | Immutable `paymentAllocations/{id}` with deterministic IDs |
| Credit application writers | Immutable `creditApplications/{id}` |
| Schemas | Zod for receive / allocate / apply credit / refund / approve / reject |
| Permissions helpers | `canCreateCustomerPayment`, `canRefundCustomerCredit`, dues view helpers |
| Approvals UI | No module/page/route yet (nav is “Later”) |
| Dues UI | No `/dues` (or equivalent) routes |
| Payment create / detail / receipt UI | Missing |
| Payment history UI | Missing (customer + dues contexts) |
| Function read APIs | List customer dues, credit balance, payment history (needed if Rules stay Admin-only for money) |
| Indexes | Customer+kind+status obligation queries; pending `customer_payment` queue; allocations by obligation/payment |
| Rules updates | Possibly staff-safe money/credit reads **or** keep Functions-only reads; never allow client financial writes |
| Tests | Unit + emulator T37–T47; UI matrix for payment/dues/approvals/receipts |
| Docs updates | `DATABASE_SCHEMA.md` drift (`payments` collection vs transactions-centric design) |

---

## 4. Required files and proposed changes

### 4.1 Likely create

```text
functions/src/finance/receive-customer-payment.ts
functions/src/finance/apply-customer-credit.ts
functions/src/finance/refund-customer-credit.ts
functions/src/finance/approve-financial-transaction.ts   # or payment-specific
functions/src/finance/customer-dues-reads.ts
functions/src/finance/obligation-settlement.ts           # shared settle helpers
shared/schemas/finance-customer-payments.ts
shared/models/customer-payments.ts                      # IDs, types, status helpers
src/modules/finance/CustomerDuesPage.tsx
src/modules/finance/ReceiveCustomerPaymentPage.tsx
src/modules/finance/CustomerPaymentDetailPage.tsx
src/modules/finance/CustomerPaymentReceiptPage.tsx
src/modules/finance/ApplyCustomerCreditPage.tsx         # or modal on dues
src/modules/finance/RefundCustomerCreditPage.tsx        # Admin
src/modules/approvals/ApprovalsPage.tsx
src/services/api/finance-customer-payments.ts
tests/unit/customer-payment*.test.ts
tests/integration/phase5a-customer-payment.emulator.test.ts
docs/PHASE_5A_ARCHITECTURE.md                           # optional locked decisions before coding
```

### 4.2 Likely modify

```text
functions/src/index.ts
shared/models/finance.ts                  # credit obligation ID helpers; maybe entry helpers
shared/rules/permissions.ts               # canCreateCustomerPayment; mark dues/approvals implemented
shared/rules/hisab-date.ts                # only if payment date rules need shared helpers
src/app/App.tsx                           # routes
src/components/navigation/Sidebar.tsx     # wire dues/approvals links
src/i18n/en.ts / hi.ts
src/modules/finance/MainHisabPage.tsx     # optional deep-links for payment entry classes
src/modules/finance/HisabCashbookPage.tsx # link customer_payment / refund rows
src/modules/customers/CustomerDetailPage.tsx  # dues/credit/payment history summary
src/modules/dashboard/DashboardPage.tsx   # pending approvals count/list
firestore.rules                           # targeted read policy if needed
firestore.indexes.json                    # new composites
docs/DATABASE_SCHEMA.md                   # align payments/credit model
```

### 4.3 Must not modify (unless a proven 5A defect)

- Godown posting rules / empty-cylinder obligation semantics.
- Opening seal/publish algorithm.
- Fund transfer create/reverse posting rules.
- Unrelated inventory / settings / users modules.

---

## 5. Accounting and ledger flows

### 5.1 Posted receive payment (Admin immediate, or after staff approval)

Atomic Firestore transaction:

1. Validate opening gate = published; publication pointer; actor permission; schema; business date.
2. Load customer; load selected money obligations; verify eligible (`kind: 'money'`, open/partial, matching customer, not reversed).
3. Validate allocations ≤ each outstanding; sum allocations + creditRemainder = amountPaise.
4. Custom/walk-in: creditRemainder must be 0.
5. Create/update:
   - `transactions/{paymentId}` type `customer_payment`, status `posted`
   - `paymentAllocations/*` immutable lines
   - For each allocation: increase `settledAmountPaise`, decrease `outstandingAmountPaise`, status `partial`/`settled`
   - If creditRemainder > 0: create/increase `obligations` `kind: 'customer_credit'`
   - `financialLedger` credit destination, entry class `customer_payment`, amount = **full** payment
   - `financialBalances` destination += amount
   - Audit + idempotency record
6. No revenue entry. No expense entry.

### 5.2 Staff pending payment

1. Create `transactions/{id}` with `status: pending_approval`, `approval: pending`.
2. Store proposed allocations / credit remainder as **proposal payload** only.
3. Optionally create `approvalRequests/{transactionId}` summary for queue UI.
4. **Do not** write allocations, credit obligations, ledger, or balances.
5. On approve: re-run §5.1 validations against **current** outstandings; then post atomically; mark posted.
6. On reject: mark rejected; no financial writes.

### 5.3 Apply customer credit

1. Registered customer only.
2. Debit (reduce) customer credit obligation; allocate to money obligations.
3. Write immutable `creditApplications`.
4. No destination ledger; no cash; not revenue.

### 5.4 Refund customer credit (Admin)

1. Require reason + idempotency.
2. Debit selected destination (`customer_credit_refund`).
3. Reduce customer credit outstanding.
4. Not an operating expense.

### 5.5 Interaction with existing godown finance

- Godown received-at-sale money remains `sale_collection`.
- Due remainder remains money obligation until customer payment / credit application settles it.
- Payment allocation / credit application **blocks** godown financial reversal (already coded).

```text
Sale posted after opening
  ├─ sale_collection (received now) → destination ↑
  └─ money obligation (due)
        ├─ customer_payment allocation → destination ↑ (collection later)
        └─ credit application ← customer_credit ↓ + money ↓ (no cash)
```

---

## 6. Permissions and approval requirements

| Action | Actor | Permission / rule |
|--------|-------|-------------------|
| Create payment (staff) | Staff | `payments.create` → **pending_approval** |
| Create payment (Admin) | Admin | **Posts immediately** (locked D1) |
| Approve / reject payment or credit application | Admin only | Approvals module; 5A types only (locked D2, D8) |
| Apply customer credit (Admin) | Admin | Posts immediately; no cash movement |
| Apply customer credit (staff) | Staff with `payments.create` | **Pending until Admin approval**; zero financial effect before approval (locked D2) |
| Refund customer credit | Admin only | Explicit Admin-only (§44, §79). Blocked when destination `needsReconciliation` (locked D3) |
| View dues / payment history | Admin: all registered customers. Staff: `payments.create` and global `customers.view` (locked D7). That flag is not per-customer. See architecture §7 | Function reads |
| View destination balances | Admin or `finance.viewBalances` | Existing; unchanged |
| Client writes to ledger/balances/obligations/allocations/credit/audit | Nobody | Rules deny; Functions only |

### Approvals module note

Master §65 asked for Approvals in Phase 5F. Fund transfers already shipped with `approval: not_required`. **Locked D8:** Stage 5A implements Approvals for `customer_payment` and `customer_credit_application` only. The queue is extensible by transaction type. Do not retrofit fund transfers or other existing types. Existing Phase 5.0 and 5F posting behavior stays unchanged.

---

## 7. Edge cases and failure scenarios

| Case | Expected behavior |
|------|-------------------|
| Opening not published | Reject payment create/approve |
| Destination missing / wrong publication pointer | Reject |
| Destination `needsReconciliation === true` | Does not block staff pending submit. Rejects Admin payment posting, payment approval posting, and credit refunds (locked D3). `false` and an absent flag do not block. A missing balance document still rejects. Credit application has no destination |
| Allocation to empty-cylinder obligation | Reject |
| Allocation to another customer’s obligation | Reject |
| Allocation > outstanding | Reject |
| Concurrent two payments on same due | One succeeds; other fails/revalidates; no over-settle (T44) |
| Duplicate idempotency same hash after a completed post | Return the original posted result after authorization |
| Approval idempotency after validation failure | Same key and same hash may be retried. Do not replay the failure as a completed result. A different hash conflicts. See architecture §8.1 |
| Duplicate idempotency different hash | Conflict |
| Walk-in overpayment | Reject (T41) |
| Registered overpayment | Credit remainder (T40) |
| Apply credit with insufficient credit balance | Reject |
| Refund > credit outstanding or > destination balance | Reject |
| Double approve | Second is no-op / terminal; no double post (T46 / §87) |
| Reject after already posted | Reject transition |
| Pending payment then obligation settled by another payment | Approval revalidation fails; status stays pending; `lastAttempt` commits only as in architecture §5.5 |
| Duplicate `obligationId` on a payment or credit application | Reject before totals (T48, T49). No partial financial writes and no posted transaction |
| Payment against reversed obligation | Reject |
| Staff tries refund | `permission-denied` |
| Unauthorized idempotent replay | Reject before replay (§67 pattern from 5F.3) |

---

## 8. Test plan

### 8.1 Unit

- Allocation math: sum allocations + credit = amount.
- Walk-in overpayment schema/rule rejection.
- Obligation status transitions open → partial → settled.
- Credit application does not produce ledger lines.
- Refund entry class and permission helper.
- Idempotency fingerprint stability.
- Pending payload does not imply settlement helpers run.
- Duplicate obligation ids are rejected before allocation or credit totals are summed.

### 8.2 Integration (emulator) — map to master T37–T47

| ID | Test |
|----|------|
| T37 | Full payment settles obligation; destination credited once |
| T38 | Partial payment → partial status; destination credited |
| T39 | Multi-allocation atomic |
| T40 | Registered overpayment → credit obligation |
| T41 | Walk-in overpayment rejected |
| T42 | Credit application: credit + money decrease; no destination movement |
| T43 | Admin refund debits destination; not expense |
| T44 | Concurrent payments cannot over-settle |
| T45 | Pending payment creates no financial effects |
| T46 | Approval revalidates and posts atomically |
| T47 | Rejection creates no financial effect and clears `lastAttempt` |
| T48 | Duplicate payment allocation targets rejected; no partial financial writes; no posted payment |
| T49 | Duplicate credit-application targets rejected; no partial financial writes; no posted application |
| T50 | Failed approval then successful retry; same key; different key; concurrent approves; successful replay; rejected-transaction approve; no duplicate ledger, allocation, credit, or balance effects |

Additional:

- Idempotent retry of posted payment.
- Approval conflict / double approve.
- Payment blocks godown reversal when allocation exists (regression on existing guard).
- Opening gate unpublished rejection.
- Non-Admin refund denial.
- Main Hisab / cashbook shows payment credit after post.
- Failed approval commits `lastAttempt` and an approval idempotency record in state `validation_failed` only while the row is still pending, then returns `failed-precondition`. It does not post. The same key and hash can be retried after the cause is fixed. A completed post replays without a second financial write. An aborted metadata transaction is not reported as a saved `lastAttempt` or idempotency record.
- Staff may submit a pending payment while the destination `needsReconciliation` flag is true. Posting and refunds still reject that flag (D3).

### 8.3 UI

- Receive payment form (desktop + mobile).
- Multi-obligation allocation UX and validation messages.
- Staff submit → appears in Approvals; balances unchanged.
- Admin approve/reject flows.
- Dues list + detail (outstanding, history, credit apps).
- In-app printable receipt (browser print / save as PDF). No share URL or WhatsApp (locked D4). No unrelated customer fields.
- Staff without `payments.create` cannot open dues route.
- EN/HI strings for new flows.
- Cashbook/Main Hisab link to payment detail for `customer_payment` lines.

---

## 9. Dependencies and implementation risks

| Risk | Severity | Mitigation |
|------|----------|------------|
| First financial Approvals subsystem is larger than “payment form only” | High | Treat Approvals as explicit 5A sub-deliverable; reuse inventory approve patterns carefully without sharing collections |
| Money obligation Rules are Admin-only | High | Prefer Function read APIs for dues (consistent with Main Hisab); avoid broad client list rules |
| Concurrent settlement races | High | All settlement inside single Firestore transaction; re-read outstandings |
| Schema drift (`payments` collection vs `transactions`) | Resolved for design | Locked D5: no `payments` collection. Update `DATABASE_SCHEMA.md` during implementation |
| Credit obligation model | Resolved for design | Locked D6: one running `customer_credit` obligation per registered customer |
| Accidental revenue double-count | High | Never post revenue on customer_payment; only destination collection entry |
| Breaking empty-cylinder flows | High | Filter `kind == 'money' \| 'customer_credit'` everywhere; never touch empty_cylinder writers |
| Staff pending proposals going stale | Medium | Revalidate on approve. Failed approval uses architecture §5.5: return the failure from the transaction, commit only `lastAttempt`, do not throw after that write, and do not change financial status |
| Duplicate allocation lines | Medium | Reject repeated `obligationId` before sums (T48, T49) so deterministic allocation ids cannot collide |
| Index gaps causing query failures | Medium | Add indexes with the Feature, tested on emulator |
| Retrofitting fund-transfer approval | Closed | Locked D8: do not retrofit |
| Receipt mechanism | Resolved for design | Locked D4: in-app print / save as PDF only |

---

## 10. Locked architectural decisions

Locked by the product owner on 2026-11-30. Detail and document shapes: `docs/PHASE_5A_ARCHITECTURE.md`.

| ID | Decision |
|----|----------|
| D1 | Admin-created customer payments post immediately. |
| D2 | Staff with `payments.create` may apply customer credit. The application stays pending until Admin approval. No financial effects before approval. |
| D3 | Block payment posting and customer-credit refunds when the destination has `needsReconciliation === true`. |
| D4 | Receipts are an in-app printable page (browser print / save as PDF). No external share URL or WhatsApp in this stage. |
| D5 | Transactions-centric model. Do not create a `payments` collection. |
| D6 | One running customer-credit obligation per registered customer. Individual credit creation stays on the originating payment transaction. Credit applications are immutable. |
| D7 | Staff with `payments.create` see registered-customer dues only when they also have `customers.view`. That permission is global (every registered customer or none). It is not a per-customer assignment. A raw customer id does not bypass a missing `customers.view`. |
| D8 | Approvals covers customer payments and credit applications only. Extensible for later workflows. Do not retrofit fund transfers or other existing types. |
| D9 | Business dates follow Main Hisab rules: Asia/Kolkata, financial opening date through today, no future dates, no ordinary pre-opening posting. |
| D10 | Published opening receivables are valid allocation targets. |

### Resolved inconsistencies (no silent change to prior locked behavior)

| Topic | Resolution |
|-------|------------|
| Master §65 placed Approvals in Phase 5F | 5F transfers remain `approval: not_required`. 5A introduces Approvals for the two new types only (D8). |
| Master §45 “shareable receipts” | Satisfied by in-app print / save as PDF for the paying customer only (D4). No public URL. |
| `DATABASE_SCHEMA.md` `payments` collection and “unallocated remainder” | Superseded for 5A by D5. Amount identity is allocations + credit created. No remainder left unallocated. Schema doc update is an implementation task. |
| Master obligation machine has no `settled → open` | Unchanged for `kind: money`. `kind: customer_credit` may return to `open` when a later overpayment increases the running balance (D6). |
| Master §40 form lists registered customers; §42 also covers walk-in | Both are in scope. Walk-in/custom overpayment is rejected. Credit exists only for registered customers. |
| “Every staff-created financial transaction requires Admin approval” | Applies to new 5A staff payments and staff credit applications. Does not change godown immediate post or existing 5F transfer posting. |

---

## 11. Proposed implementation sequence (after architecture approval)

1. Implement only after explicit approval of `docs/PHASE_5A_ARCHITECTURE.md`.
2. Shared models/schemas + obligation settlement helpers.
3. `receiveCustomerPayment` (Admin post path) + emulator T37–T41.
4. Pending path + approve/reject + T45–T47.
5. `applyCustomerCredit` + T42.
6. `refundCustomerCredit` + T43.
7. Read APIs + dues / payment history / receipt UI.
8. Approvals UI + nav route enablement.
9. Rules/indexes as required; regression on 5.0/5F suites.
10. Stop for Stage 5A verification / acceptance — **do not start 5B**.

---

## 12. Stop condition

Decisions are locked and the architecture document is the design to review.

- No application code implemented.
- No Firebase data, Rules, indexes, or deployments changed.
- No Stage 5B+ work started.

**Await explicit approval of `docs/PHASE_5A_ARCHITECTURE.md` before any Stage 5A coding.**
`)
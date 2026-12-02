docs\PHASE_5A_FINAL_ARCHITECTURE_REVIEW.md

# Stage 5A — Final Architecture Review

**Date:** 2026-11-30 (Asia/Kolkata)  
**Reviewed:** `docs/PHASE_5A_ARCHITECTURE.md`  
**Clarified:** `docs/PHASE_5A_IMPLEMENTATION_READINESS.md` §6 and §10 D7  
**Work performed:** Repository inspection and documentation corrections only  
**Not performed:** Application code, Firebase data, Rules, indexes, migrations, deploys, or Phase 5A/5B implementation

**Recommendation: READY FOR OWNER APPROVAL**

This file includes the earlier review and the correction passes below. D1–D10 are unchanged. The D3 row in §5 below is superseded by the clarification pass: staff pending submit is not blocked by `needsReconciliation === true`. Phase 5.0, Phase 5F, the implementation sequence, and the Phase 5B boundary are unchanged.

---

## Clarification pass — D3 scope and approval retry

Documentation only. No application code, tests, Firebase configuration, Rules, indexes, emulator data, or production data were modified. No owner decision was changed.

### Sections changed

| Document | Sections |
|----------|----------|
| `docs/PHASE_5A_ARCHITECTURE.md` | §3.5, §3.7, §5.2 step 5, §5.5 validation-failure writes and aborted-transaction row, §8.1, §12.2 |
| `docs/PHASE_5A_IMPLEMENTATION_READINESS.md` | §7 destination and idempotency rows, §8.2 T50 and additional notes |
| `docs/PHASE_5A_FINAL_ARCHITECTURE_REVIEW.md` | This pass and the §5 D3 cell |

### Final D3 behavior

`needsReconciliation === true` blocks Admin immediate payment posting, Admin approval posting of a customer payment, and customer-credit refunds. It does not block staff submission of a pending payment. `false` and an absent flag do not block. A missing destination balance document remains an error. Credit applications have no destination, so the flag does not apply to them.

### Approval idempotency

Authorize the Admin before any stored approval result is returned. A failed validation commits `lastAttempt` and an idempotency record with state `validation_failed` for that actor, key, and request hash. That state is not a completed approval. The same key and same hash is revalidated on retry and may post once the cause is fixed. A different hash for an existing key conflicts. A stored `posted` result replays with no second ledger, allocation, credit, or balance write. Concurrent same-key or different-key approvals rely on the transaction retry: one post wins, the other observes `posted`. An already rejected transaction returns a terminal error and cannot post. If the metadata transaction aborts, neither `lastAttempt` nor the idempotency record is claimed saved.

### New test case

T50 covers failed approval then success, same key, different key, concurrent approval, successful replay, approval of a rejected transaction, and the absence of duplicate financial effects.

### Remaining unresolved questions

None from this pass.

---

## Final correction pass

Documentation only. No application code, tests, Firebase configuration, Rules, indexes, emulator data, or production data were modified.

### Files changed

- `docs/PHASE_5A_ARCHITECTURE.md`
- `docs/PHASE_5A_IMPLEMENTATION_READINESS.md`
- `docs/PHASE_5A_FINAL_ARCHITECTURE_REVIEW.md`

### Sections corrected

| Document | Sections |
|----------|----------|
| Architecture | §2.1 payment and credit-application payloads, §2.2, §2.3, §3.6 step 3, §4.2, §5.2, §5.3, §5.5, §8.3, §12.2 |
| Readiness | §7 edge cases, §8.1, §8.2 (T48, T49), §8.2 additional approval note, §9 risks |
| This review | This pass |

### Failed approval metadata

`approveFinancialTransaction` uses one Firestore transaction. The callback reads the business transaction and `approvalRequests/{id}` before any write. On validation failure it schedules only `approvalRequests.lastAttempt` and **returns** `{ outcome: 'validation_failed', code, message }`. It does not throw after that write, so the metadata update is not rolled back. The callable returns `failed-precondition` only after `runTransaction` commits. If `runTransaction` throws or aborts, the callable must not claim that `lastAttempt` was saved. No ledger, balance, obligation, allocation, credit-application, or transaction-status write occurs on that path.

Successful approval and rejection clear `lastAttempt` in their own committing transactions.

### Concurrent approval and rejection

Each transaction attempt re-reads both documents. Firestore retries the callback when the read set changes.

- A retry that sees `posted` returns the posted result and does not write `lastAttempt`.
- A retry that sees `rejected`, or an approval request that is no longer `pending`, returns a terminal outcome and does not write `lastAttempt`.
- Two failed approvals may each commit `lastAttempt` only while the row is still pending. The later metadata write wins. Status stays `pending_approval`.

### Duplicate allocation targets

Before any total or per-line outstanding check:

- `proposedAllocations` may not repeat an `obligationId`.
- `proposedApplications` may not repeat a target `obligationId`.

The server rejects `duplicate_allocation_target` and does not create a posted or pending transaction. Deterministic ids `{paymentTransactionId}_{obligationId}` and `{applicationTransactionId}_{targetObligationId}` stay one document per target. Approval of a stored proposal with duplicates uses the §5.5 failure path and does not post.

### New required backend tests

| ID | Assert |
|----|--------|
| T48 | Duplicate payment targets: call rejected; no allocation rows; no obligation or credit change; no ledger or destination balance change; no posted payment |
| T49 | Duplicate credit-application targets: call rejected; no credit-application rows; no obligation or credit change; no ledger or destination balance change; no posted credit application |

### D1–D10

Unchanged. This pass does not alter who posts, who approves, reconciliation, receipts, the transactions-centric model, the single credit obligation, global `customers.view`, Approvals scope, business dates, or published opening receivables.

### Phase 5.0, Phase 5F, sequence, and Phase 5B

Unchanged. Opening publish, fund-transfer post, and fund-transfer reversal are not modified. Implementation sequence in architecture §13 is unchanged. Work still stops before Phase 5B.

### Remaining unresolved architectural questions

None from this pass. No new owner decision was required. No additional material issue was turned into a design change.

### Recommendation

**READY FOR OWNER APPROVAL**

---

## 1. Earlier corrections (still in force)

| # | Issue | Correction |
|---|--------|------------|
| 1 | Client could appear to supply `creditCreatedPaise` | Client request lists amount and proposed allocations only. Server sets `creditCreatedPaise = amountPaise - sum(validated allocation amounts)`. Walk-in positive remainder is rejected. Registered positive remainder becomes credit. Approval recalculates from stored amount and stored proposals. Client credit is ignored. |
| 2 | Dues text implied per-customer restrictions | Documented the real helper: `customers.view` is global. Staff registered-customer payment, credit application, dues, history, and payment detail require `payments.create` and `customers.view`. A raw customer id does not bypass a missing flag. No new assignment system. |
| 3 | Snapshots and names were under-specified | §3.8: registered name and consumer number come from `customers/{id}`. Method and destination names come from settings ids via `isDestinationCompatibleWithPaymentMethod`. Custom sales accept only `customCustomerName`, force `customerId` null, and cannot settle registered obligations. Receipts use posted server snapshots. |
| 4 | Refund required `needsReconciliation === false` while payment blocked on `=== true` | One rule for submit, Admin post, approval, and refund: block only when `needsReconciliation === true`. `false` and an absent field do not block. A missing balance document still rejects. Matches publication initialization and fund-transfer checks. |
| 5 | Failed approval had no durable explanation | Status stays `pending_approval`. `approvalRequests.lastAttempt` stores code and message. No new financial status and no financial writes. UI lists reconciliation, customer, obligation, credit, opening/date, and non-money target failures. |
| 6 | Credit and empty-cylinder could be misread as allocation targets | Architecture now states payment and credit-application targets are `kind: money` only. |

---

## 2. Files and helpers inspected

| Path | What was checked |
|------|------------------|
| `shared/rules/permissions.ts` | `canViewCustomers`, `STAFF_PERMISSION_KEYS`, `payments.create` |
| `functions/src/auth/permission-guards.ts` | `requirePermission`: Admin short-circuit, staff profile permission |
| `firestore.rules` | `canViewCustomers()`, `canReadCustomerMaster()` (`customers.view` or `godown.view`), `match /customers` |
| `functions/src/godown/post-godown.ts` | `resolveCustomerSnapshot` for registered vs custom |
| `shared/schemas/godown.ts` | `refineSaleFields`: registered requires id; custom forbids id and requires name |
| `shared/models/customer.ts` | `normalizeWhitespace`; no owner/assignment fields on `CustomerDoc` |
| `shared/rules/payment-destinations.ts` | `isDestinationCompatibleWithPaymentMethod` |
| `shared/models/finance.ts` | `FinancialBalanceDoc.needsReconciliation: boolean` |
| `functions/src/finance/post-opening.ts` | Balance create sets `needsReconciliation: false` |
| `functions/src/finance/ledger-write.ts` | Absent/false stays unflagged; `=== true` stays sticky; negative balance sets true |
| `functions/src/finance/create-fund-transfer.ts` | Block when `needsReconciliation === true` |
| `functions/src/finance/apply-godown-finance.ts` | Reversal stops when `paymentAllocations` or `creditApplications` exist for a money obligation |
| `docs/PHASE_5_MASTER_ARCHITECTURE.md` | §40–§45, §31–§32, §65–§71, §78–§80, T37–T47 |
| `docs/PHASE_5A_IMPLEMENTATION_READINESS.md` | Locked D1–D10 |

---

## 3. Existing authorization behavior

- **No customer ownership or assignment.** `CustomerDoc` has no owner, assignee, or allowed-staff list. No helper filters by customer id.
- **`canViewCustomers` (`shared/rules/permissions.ts`)** is global: Admin, or staff with `customers.view`. True means every customer document.
- **Rules `canViewCustomers()`** matches that global staff flag.
- **Rules `canReadCustomerMaster()`** is wider: Admin, `customers.view`, or `godown.view`, still for every customer. It exists so godown sales can look up the customer master. Stage 5A does not treat `godown.view` as permission to take payments or read dues.
- **`requirePermission`** grants Admin without the staff key. Staff must have the named permission on `users/{uid}`.
- **Godown custom sales** accept a trimmed custom name only, require `customerId` to be empty, and build the snapshot on the server. Registered sales load the customer document and reject inactive customers.
- **Resulting 5A scope:** staff with both `payments.create` and `customers.view` can address every active registered customer. Staff missing `customers.view` cannot. Walk-in payments have no customer row; `payments.create` is the gate. Admin behavior matches existing Admin bypass.

This preserves D7 without claiming a per-customer restriction the repository does not have.

---

## 4. Remaining assumptions

These follow the locked decisions and the current code. They are not new owner questions.

| Assumption | Basis |
|------------|--------|
| An allocation line that exceeds current outstanding fails the whole operation | Server must not invent a smaller allocation or a larger credit to force a fit |
| Pending submit stores calculated credit as a preview; approval calculates it again | Stops a stale preview from becoming the posted credit |
| `lastAttempt` on `approvalRequests` is non-financial metadata | Needed so the failure reason survives refresh without a new status |
| Walk-in payment reads are agency-wide for staff with `payments.create` | No customer document exists to filter |
| Absent `needsReconciliation` does not block | Same predicate as fund transfers (`=== true` only) |

No locked decision was changed.

---

## 5. D1–D10 preserved

| ID | Still true after correction |
|----|-----------------------------|
| D1 | Admin payments post immediately |
| D2 | Staff credit applications stay pending with no financial effect until approval |
| D3 | Superseded by the clarification pass. Staff pending submit is not blocked. Admin payment post, payment approval posting, and credit refunds reject when `needsReconciliation === true`. |
| D4 | In-app print / save as PDF only |
| D5 | No `payments` collection |
| D6 | One running credit obligation per registered customer; origin stays on the payment; applications stay immutable |
| D7 | Registered-customer access uses existing global `customers.view` plus `payments.create`; id does not bypass |
| D8 | Approvals types remain payment and credit application only |
| D9 | Hisab business-date window unchanged |
| D10 | Published opening receivables remain eligible money targets |

---

## 6. Phase 5.0 and 5F unchanged

The architecture still does not alter opening publish, money-obligation creation, fund-transfer posting, or fund-transfer reversal. Godown sales and empty-cylinder returns stay immediate and outside this Approvals queue. Godown reversal still keys off `paymentAllocations.obligationId` and `creditApplications.targetObligationId`. Those writes remain money-obligation links only.

Empty-cylinder documents stay `kind: empty_cylinder` and are not allocation targets. `kind: customer_credit` is not an allocation target. Only `kind: money` is.

---

## 7. Risks to watch during implementation

| Risk | Why it still matters |
|------|----------------------|
| Using the pending preview credit at approval time | Approval must recompute from stored amount, stored lines, and current outstandings |
| Settling `customer_credit` or `empty_cylinder` by mistake | Kind check has to sit in the posting transaction, not only in the UI |
| Treating `godown.view` as dues access | Callables must require `customers.view` for registered customers |
| Partial approval writes | Failed revalidation may update only `lastAttempt` |
| Idempotency hash including a client credit field | Hash the client inputs listed in §8.1, then calculate credit |
| Walk-in name equal to a registered display name | Allowed, as in godown, but the custom path must keep `customerId` null and must not settle registered obligations |
| Index and Rules edits | Still an implementation task. This review did not change them |

---

## 8. Recommendation

**READY FOR OWNER APPROVAL**

`docs/PHASE_5A_ARCHITECTURE.md` now matches the six corrections and the inspected authorization and reconciliation behavior. D1–D10 and Phase 5.0 / 5F behavior are intact.

Do not start Stage 5A implementation until that approval is explicit.

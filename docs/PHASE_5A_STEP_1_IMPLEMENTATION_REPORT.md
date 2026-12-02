# Stage 5A — Step 1 Implementation Report

**Date:** 2026-11-30  
**Scope:** Shared foundation only, then a source audit of that foundation. Step 2 has not started.

## 1. Audit findings

The 100-line cap lived only in `proposedLinesSchema` inside `shared/schemas/finance-customer-payments.ts` (`z.array(...).max(100)`). It applied to both `proposedAllocations` and `proposedApplications`. `planPaymentAllocations` and `planCreditApplications` had no line-count cap.

No allocation-count maximum exists in `docs/PHASE_5A_ARCHITECTURE.md`, `docs/PHASE_5A_FINAL_ARCHITECTURE_REVIEW.md`, `docs/PHASE_5A_IMPLEMENTATION_READINESS.md`, or `docs/PHASE_5_MASTER_ARCHITECTURE.md`. The only other `.max(100)` in shared schemas is the opening-history query page size in `shared/schemas/finance-opening.ts`. That is not an allocation rule.

A second source mismatch was the custom-customer name. The architecture requires `customCustomerName` after `normalizeWhitespace`, matching godown sales. The schema only trimmed the string, so internal spaces survived on the client contract while `customCustomerSnapshot` collapsed them.

Other checks against the source, not the earlier report:

| Check | Result |
|-------|--------|
| Transaction types `customer_payment`, `customer_credit_application`, `customer_credit_refund` | Match §2.1 |
| Statuses `posted`, `pending_approval`, `rejected` and approvals `not_required`, `pending`, `approved`, `rejected` | Match §2.1 |
| IDs `credit_{customerId}`, `{paymentTransactionId}_{obligationId}`, `{applicationTransactionId}_{targetObligationId}`, `{transactionId}_customer_payment`, `{transactionId}_customer_credit_refund`, approval id = transaction id | Match §§2.2–2.5 and §2.1 |
| Unknown client fields | Zod object schemas strip them. `creditCreatedPaise`, `customerSnapshot`, and `destinationName` are not schema fields and are dropped |
| Integer paise | `positivePaiseSchema` and `isPositiveIntegerPaise` reject zero, negatives, fractions, and non-finite values. Remainder is `amountPaise - validatedSum` with a safe-integer sum |
| Duplicate targets | Both planners return `duplicate_allocation_target` before any sum or obligation lookup |
| Allocation kind | Non-`money` returns `allocation_not_money`, including `empty_cylinder`, `customer_credit`, `purchase_payable`, and `salary_payable` |
| Payer match | Registered obligations must share `customerId`. Custom obligations must have `customerId == null`, `customerKind == custom`, and the same normalized name |
| Outstanding | Eligible only when it is a safe integer greater than zero and equal to `originalAmountPaise - settledAmountPaise`. A line above outstanding fails; it is not shrunk |
| Published opening receivable | `recordScope == opening` is eligible only when session and generation match the publication pointer. Anything else in that branch is `opening_or_date_invalid` |
| Identity mix | Registered input requires `customerId` and rejects a custom name. Custom input rejects `customerId` and requires a normalized name. Apply-credit and refund take only `customerId` |
| Remainder | Registered remainder is `creditCreatedPaise`. Custom remainder above zero is `walk_in_overpayment` |
| Running credit | Create increases original and outstanding and sets status `open`, including after a settled balance. Consume increases settled and sets `settled` only at zero |
| Money settlement | Next status is `partial` or `settled` only. A settled or reversed status is `obligation_changed` |
| Snapshots | Registered name and consumer number come from the customer record. Inactive or blank names are `customer_not_eligible`. Custom consumer number is always null |
| Reconciliation | `postingBlockedByReconciliation` is true only for `=== true` |
| Business date | `paymentBusinessDateCode` calls `validateHisabBusinessDate` and maps every failure to `opening_or_date_invalid` |
| Approve / reject / apply / refund | Approve is `transactionId`, `idempotencyKey`, and optional note. Reject and refund require a reason of 3–500 characters. None of these schemas accept a transaction type, so a client cannot submit `fund_transfer` or another type through them |
| Reversed obligations | `OBLIGATION_STATUSES` includes `reversed`. Eligibility allows only `open` or `partial`, so reversed rows fail as `obligation_changed`, which is the architecture code for that case |

Schema parse order is narrower than the planner. Zod validates each line's `amountPaise` before the array duplicate check. The planners still reject duplicates first. A non-positive duplicate line fails closed at the schema either way; it does not change a total.

## 2. Corrections made and reasons

1. Removed `.max(100)` from `proposedLinesSchema`. The cap was an implementation convenience, not an accounting rule.
2. `customCustomerName` now trims, enforces the existing 120-character godown limit, then runs `normalizeWhitespace`. Blank results become null. This is the custom-name contract in architecture §3.2 and §3.8.

No other behavior was changed. No new line-count cap was added.

## 3. Allocation limit

**Removed.**

Evidence after the correction:

- `shared/schemas/finance-customer-payments.ts` has no `.max(100)` and no other allocation-count maximum.
- `shared/rules/customer-payment.ts` has no allocation-count maximum.
- `tests/unit/customer-payment-foundation.test.ts` parses a payment with 101 distinct allocation lines and expects success.
- The remaining `.max(100)` under `shared/schemas` is `finance-opening.ts` `limit`, a query page size left unchanged.

The existing money ceiling `max(1_000_000_000)` paise was retained. It is the same ceiling already used by `shared/schemas/finance-hisab.ts`, godown, and opening schemas. It is not an allocation-count limit.

## 4. Architecture compliance

Step 1 matches the locked Stage 5A decisions that apply to shared models, schemas, and pure helpers.

Documented code names that the architecture requires as outcomes but does not name:

| Code | Meaning | Reason |
|------|---------|--------|
| `allocation_exceeds_payment` | Allocation sum is above `amountPaise` | §2.1 requires rejection and forbids a negative credit remainder |
| `walk_in_overpayment` | Custom remainder is above zero | §2.1 and §3.2 forbid walk-in credit |
| `customer_mismatch` | Obligation payer does not match the payment or application | §3.2 requires same-customer matching. This is separate from `customer_not_eligible`, which is the customer-record failure |
| `invalid_amount` | Amount is not a positive safe integer, or a credit-application total is not positive | §2.1 and §4.2 require positive integer amounts and `sum > 0` |

An empty payment allocation list remains valid at the schema. A registered payment then treats the whole amount as credit. A custom payment fails in the planner as `walk_in_overpayment`. An empty credit-application list parses, then `planCreditApplications` returns `invalid_amount` because the total is not positive. Insufficient credit remains `credit_insufficient`.

`customer_credit` was not added to the existing `OBLIGATION_KINDS` union in `shared/models/transaction.ts`. That union still governs current godown and opening obligations. Expanding it is posting work and was left for a later step so Phase 5.0 behavior stays unchanged.

## 5. Tests

Command:

```text
npx vitest run tests/unit/customer-payment-foundation.test.ts tests/unit/fund-transfer-reversal.test.ts tests/unit/hisab-date.test.ts tests/unit/money.test.ts
```

**Result: exit 0. 4 files, 39 tests passed, 0 failed.**

The foundation file now includes the previous 23 cases plus:

- 101 unique allocation lines are accepted.
- `  Walk   in ` is stored as `Walk in`, with no client consumer number.

Non-emulator regressions in the same command:

- `tests/unit/fund-transfer-reversal.test.ts`
- `tests/unit/hisab-date.test.ts`
- `tests/unit/money.test.ts`

No emulator was started, reset, or written. Full `vitest run` was not used because it includes emulator suites. Firestore Rules tests were not run because Rules were not changed.

## 6. Independent type-safety verification

`tsconfig.app.json` includes `shared` and `tests/unit`, so all four Step 1 source and test files are in the app TypeScript project.

Command:

```text
npx tsc -b --pretty false
```

**Result: exit 2.** The compiler reported eight errors, all in `tests/unit/phase5f3-foundation-guards.test.ts`:

- Line 22: TS7016, no declaration for `scripts/lib/phase5f3-foundation-guards.mjs`
- Lines 51, 90, 100, 101, 111, 118, and 121: TS7006, implicit `any`

No Step 1 file appears in that error list. `git log -1` for the 5F.3 test is `6553e38` (`feat(finance): complete Stage 5F.3 fund transfer reversal`, 2026-11-30 22:51 +0530), which predates Step 1. That file was not modified.

## 7. Build result

Command:

```text
npm run build
```

This is local `tsc -b && vite build`. It does not deploy and does not access production data.

**Result: exit 2.** `tsc -b` stopped on the same pre-existing `phase5f3-foundation-guards.test.ts` errors. `vite build` did not start. The Stage 5F.3 test was not edited to force a passing build.

## 8. Remaining failures or limitations

- Production build and `tsc -b` still fail on the pre-existing Stage 5F.3 guard test.
- T48, T49, and T50 remain specified in the architecture and are not callable or emulator tests. Step 1 covers the pure duplicate, settlement, and date behavior only.
- Zod reports a bad line amount before a duplicate-id issue. Posting must keep using `planPaymentAllocations` and `planCreditApplications`, which check duplicates first.
- The `1_000_000_000` paise ceiling, 8–80 character ids, 120-character custom names, and 500-character notes are existing schema conventions reused here. They are not Stage 5A accounting rules.
- Payment snapshots in this step carry `displayName` and `consumerNumber` only. Address and city are not client-writable fields on these schemas.

## 9. Files changed

Step 1 files:

- `shared/models/customer-payments.ts`
- `shared/schemas/finance-customer-payments.ts`
- `shared/rules/customer-payment.ts`
- `tests/unit/customer-payment-foundation.test.ts`
- `docs/PHASE_5A_STEP_1_IMPLEMENTATION_REPORT.md`

This audit edited the schema, the foundation test, and this report.

Untracked Stage 5A documents from the earlier architecture work, not modified by this audit:

- `docs/PHASE_5A_ARCHITECTURE.md`
- `docs/PHASE_5A_FINAL_ARCHITECTURE_REVIEW.md`
- `docs/PHASE_5A_IMPLEMENTATION_READINESS.md`

No existing application, Phase 5.0, or Phase 5F source file was modified. Firebase configuration, Firestore Rules, indexes, production data, and emulator data were not changed.

## 10. Step 2

Step 2 has not started.

Not implemented: payment posting, Cloud Functions, Firebase financial writes, approval or rejection execution, credit application or refund workflows, UI, receipts, Firestore Rules, indexes, or deployment.

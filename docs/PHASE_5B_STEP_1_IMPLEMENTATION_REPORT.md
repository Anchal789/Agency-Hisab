
# Stage 5B Step 1 — Implementation Report

**Project:** Hisab — Miragpur Indane Gas Agency  
**Step:** Shared rules and schemas  
**Date:** 2026-12-02  
**Status:** Implemented. Stopped before Step 2.

---

## Files created and modified

**Created**

- `shared/schemas/finance-expenses.ts`
- `shared/rules/expenses.ts`
- `tests/unit/expenses-rules.test.ts`
- `docs/PHASE_5B_STEP_1_IMPLEMENTATION_REPORT.md`

**Modified**

- `shared/rules/hisab-customer-entry.ts` — `hisabLedgerDetailPath` now returns the expense detail route for `entryClass === 'expense'`. Payment, refund, transfer, and reversal routes are unchanged.

No Cloud Functions, Firestore rules, Storage rules, Firebase configuration, indexes, UI, or data files were changed.

---

## Schema definitions

`createExpenseSchema` accepts `idempotencyKey`, `transactionId`, `accountId`, `paymentMethodId`, `categoryId`, `amountPaise`, `businessDate`, optional `note`, and nullable `receiptPath`.

Unknown client fields are stripped. A parsed create input has no status, category name, destination name, ownership, balance, or ledger id.

Also defined:

- `EXPENSE_TRANSACTION_TYPE` = `expense`
- `expenseStatusSchema`: `posted`, `pending_approval`, `rejected`
- `expenseCategorySnapshotSchema`: `{ categoryId, name }`
- `expenseReceiptMetadataSchema`: `{ storagePath, generation, contentType, sizeBytes, uploadedAt }`

Receipt content types are JPEG, PNG, WebP, and PDF. Maximum size is 5,242,880 bytes. The create schema does not accept those metadata fields. A path string is not treated as a verified object.

Amounts use the existing `positivePaiseSchema`: positive integer paise, maximum 1,000,000,000. Notes are trimmed, internal whitespace is collapsed, and the maximum length is 500. Empty notes become null.

---

## Pure helpers

| Helper | Behavior |
|--------|----------|
| `validateExpenseAmountPaise` | Accepts a positive integer up to the shared maximum. Rejects zero, negatives, fractions, NaN, infinity, and values above the maximum. |
| `validateActiveExpenseCategory` | Requires a `NamedConfigItem` with that id and `active === true`. |
| `validateExpenseDestination` | Calls `isDestinationCompatibleWithPaymentMethod`. Then allows only `agency` and `third_party_held`. |
| `validateExpenseDestinationBalance` | Rejects when `balancePaise < amountPaise`. An exact balance is allowed and the pure result is zero. No balance is written. |
| `validateExpenseCategoryIdSet` | Proposed ids must include every existing id. Rename and deactivation are allowed. Duplicate ids, duplicate normalized names, and a list above 40 are rejected. |
| `validateExpenseReceiptPath` | Null is allowed. Otherwise the path must be exactly `expense-receipts/{actorUid}/{transactionId}/receipt`. |
| `canViewExpense` | Admin may view every creator. Staff need `expenses.create` and `createdBy === callerUid`. The transaction id does not grant access. |
| `expenseCashbookDetailPath` | `expense` with a transaction id links to `/expenses/{transactionId}`. Every other entry class returns null. |

These modules do not import Firebase, Firestore, Storage, Cloud Functions, or browser APIs.

---

## Existing helpers reused

- `positivePaiseSchema` from `shared/schemas/finance-customer-payments.ts`
- `normalizeWhitespace` from `shared/models/customer.ts`
- `NamedConfigItem`, `PaymentMethod`, and `ReceivingAccount` from `shared/models/agency-config.ts`
- `isDestinationCompatibleWithPaymentMethod`
- `normalizeConfigName`
- `isAdminRole`, `hasStaffPermission`, `emptyPermissions`, and `PermissionMap`
- `hisabLedgerDetailPath` for the existing payment and transfer routes

`cashbookMoneyDirection('expense')` remains null. That assertion is part of Stage 5A and was not changed. The expense route is a separate helper.

---

## Unit tests and results

Command:

```text
npx vitest run tests/unit/expenses-rules.test.ts tests/unit/hisab-customer-entry.test.ts tests/unit/customer-payment-foundation.test.ts tests/unit/payment-destinations.test.ts
```

Result: **4 files passed, 68 tests passed, exit code 0.**

| File | Tests |
|------|-------|
| `tests/unit/expenses-rules.test.ts` | 26 passed |
| `tests/unit/hisab-customer-entry.test.ts` | 6 passed |
| `tests/unit/customer-payment-foundation.test.ts` | 25 passed |
| `tests/unit/payment-destinations.test.ts` | 11 passed |

The new file covers the required amount, category, compatibility, ownership, balance, category-id growth, receipt-path, visibility, and cashbook-link cases. Existing assertions in the regression files were not removed or weakened.

---

## Typecheck

Command:

```text
npx tsc -b --pretty false
```

Result: **exit code 0.** No type errors.

---

## Deviations

- `categoryId` uses the named-config id rule (1–80 characters). `idempotencyKey`, `transactionId`, `accountId`, and `paymentMethodId` use the existing financial id rule (8–80). A category id is a settings id, not a transaction id.
- `uploadedAt` on receipt metadata is a non-empty string. The shared schema does not use a Firestore timestamp type.
- `generation` is a numeric string, which is the Storage object generation.
- The expense branch was added to `hisabLedgerDetailPath` in this step because the shared link helper is the cashbook route. No Main Hisab or Cashbook UI file was edited. Screens that do not use this helper are still Step 9.

---

## Unresolved issues

None in Step 1. Receipt bytes, Storage rules, category settings, and posting are later steps. A client `receiptPath` is still only a shape check.

---

## Confirmation

No Firebase, Firestore, Storage, Cloud Functions, emulator, production data, deployment, commit, or push was performed.

Step 2 has not been started.

# Stage 5B Step 2 — Implementation Report

**Project:** Hisab — Miragpur Indane Gas Agency  
**Step:** Expense category settings  
**Date:** 2026-12-02  
**Status:** Implemented. Stopped before Step 3.

---

## Files created and modified

**Created**

- `tests/integration/phase5b-expense-categories.emulator.test.ts`
- `tests/unit/settings-expense-categories.test.tsx`
- `firebase.5b-step2.json` — isolated Auth 9392, Firestore 8492, Functions 5102. No Storage. Does not use Stage 5A or Stage 5F.3 ports.
- `docs/PHASE_5B_STEP_2_IMPLEMENTATION_REPORT.md`

**Modified**

- `shared/schemas/agency-settings.ts` — `setExpenseCategories` action.
- `functions/src/settings/manage-agency-config.ts` — Admin transaction that writes only `expenseCategories`.
- `src/modules/settings/SettingsPage.tsx` — Admin category section.
- `src/services/api/agency-settings.ts` — callable result may include the saved items.
- `src/i18n/en.ts` and `src/i18n/hi.ts`
- `tests/unit/agency-config.test.ts` — schema cases for the new action.

Step 1 helpers were not rewritten. `validateExpenseCategoryIdSet` is called as accepted.

---

## Callable and authorization

Action: `setExpenseCategories`.

Payload: `{ items: [{ id, name, active }] }`.

`requireAdmin` runs before any write. A signed-out caller is `unauthenticated`. A staff caller is `permission-denied`, including a staff member with `expenses.create`.

The handler reads `settings/agency` inside a Firestore transaction, compares the stored ids with the proposed list, and merges only `expenseCategories`, `updatedAt`, and `updatedBy`. It returns `{ ok: true, action, items }` with the saved list.

Other `manageAgencyConfig` actions are unchanged.

---

## Validation and concurrency

The transaction uses `validateExpenseCategoryIdSet` against the stored list, not a list supplied as “current” by the client.

- Every stored id must remain.
- Ids and normalized names must be unique.
- The list cannot exceed 40.
- An existing inactive category cannot be set active again. Rename of an inactive category is still allowed.

Two concurrent proposals that each add a different id cannot both commit. The loser is rejected with `removed_category_id` because its payload does not contain the id the winner just stored. The winner’s ids stay.

---

## Settings UI and translations

The Settings page shows Expense categories to an administrator: add, rename, and deactivate. Active and inactive states are labeled. There is no delete control and no activate control.

A non-admin sees a permission-denied message instead of those controls. The server remains the boundary.

Empty names are rejected before the call. Duplicate names, removed ids, reactivation, and the 40-item cap show translated errors. The save control stays disabled while a save is in progress. On success the page applies the returned list and then reloads settings.

English and Hindi strings were added for the new title, description, errors, and active/inactive labels.

---

## Tests executed

| Command | Result |
|---------|--------|
| `npx vitest run tests/unit/settings-expense-categories.test.tsx tests/unit/agency-config.test.ts tests/unit/expenses-rules.test.ts tests/unit/hisab-customer-entry.test.ts tests/unit/settings-uniqueness.test.ts tests/unit/payment-destinations.test.ts` | **6 files, 65 tests, exit 0** |
| `npx vitest run tests/unit/customer-payment-foundation.test.ts` | **1 file, 25 tests, exit 0** |
| `npx vitest run tests/integration/phase5b-expense-categories.emulator.test.ts --config vitest.rules.config.ts` | **1 file, 6 tests, exit 0** |
| `npm --prefix functions run typecheck` | **exit 0** |
| `npm --prefix functions run build` | **exit 0** |
| `npx tsc -b --pretty false` | **exit 0** |
| `npm run build` | **exit 0** |

The emulator file covers add, rename, deactivate, removal of an active id, removal of an inactive id, duplicate ids, duplicate normalized names, 41 categories, staff denial, staff with `expenses.create`, signed-out denial, a fabricated shorter list, unchanged payment methods and destinations, concurrent updates, and an unchanged category snapshot, ledger row, and balance row.

UI tests cover loading, load error, admin add/rename/deactivate, a disabled save while the call is in flight, staff hiding, and the Hindi heading.

An earlier UI run hit the 5 second default timeout on the long admin flow. The test now uses no typing delay and a 20 second limit. The rerun above passed. No assertion was removed.

**Not run:** Stage 5A and Stage 5F emulator suites. Those emulators were already listening and were not restarted or reset.

---

## Historical integrity

The emulator seeds a transaction with `categorySnapshot.name` `Tea`, plus a ledger row and a destination balance. After the category is renamed to Chai, those three documents are unchanged. The settings write does not post an expense.

---

## Deviations and limitations

- Reactivation is rejected in the callable. `validateExpenseCategoryIdSet` still allows an `active` change, which is the accepted Step 1 behavior. This step adds the extra block because the locked operation is deactivate, not activate.
- `firebase.5b-step2.json` was added so this step could run without using ports 9391/8491/5101 or 9298/8382/5003. `firebase.json` and `firebase.5a-step2.json` were not edited.
- The isolated emulator was started for the test and left running. It was not a production deploy.

---

## Not changed

No `createExpense`, ledger posting, balance update, staff pending expense, approval branch, receipt upload, Storage rule, expense list, expense form, Approvals UI, or Main Hisab/Cashbook change.

No production data, deploy, commit, push, or branch change.

Step 3 has not been started.

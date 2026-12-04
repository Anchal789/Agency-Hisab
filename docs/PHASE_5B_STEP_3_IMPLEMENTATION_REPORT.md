# Stage 5B Step 3 — Implementation Report

**Project:** Hisab — Miragpur Indane Gas Agency  
**Step:** Receipt rules and verifier  
**Date:** 2026-12-02  
**Status:** Generation pin corrected on 2026-12-04. Stopped before Step 4.

---

## Files created and modified

**Created**

- `functions/src/finance/expense-receipt.ts`
- `firebase.5b-storage.json`
- `tests/unit/expense-receipt.test.ts`
- `tests/integration/phase5b-expense-receipt.rules.test.ts`
- `docs/PHASE_5B_STEP_3_IMPLEMENTATION_REPORT.md`

**Modified**

- `storage.rules` — deny-all remains for every path except one create on the exact receipt object.
- `firebase.5b-step2.json` — Storage rules file and emulator port `9198` added. Auth `9392`, Firestore `8492`, Functions `5102`, hub `4412`, and logging `4512` are unchanged.

`firebase.json`, `firebase.5a-step2.json`, Firestore rules, indexes, `functions/src/index.ts`, financial collections, Stage 5A, and Stage 5F were not modified. The verifier is not exported as a callable.

---

## Storage rules

Clients may create one object only at `expense-receipts/{actorUid}/{transactionId}/receipt`.

Create requires:

- `request.auth != null`
- `request.auth.uid == actorUid`
- `resource == null` (the object must not already exist)
- size from 1 through 5,242,880 bytes
- `contentType` exactly `image/jpeg`, `image/png`, `image/webp`, or `application/pdf`

Read, update, delete, and list are false on that path. Every other path stays `allow read, write: if false`. Objects are not public. No download URL is written.

`contentType` in these rules is only the first gate. The verifier checks the bytes.

`resource == null` is what stops a second upload on this Storage emulator. Without it, a second `uploadBytes` to the same path succeeded. With it, that second upload is denied. Production also treats a write onto an existing object as an update, and `allow update: if false` denies that.

---

## Verifier

`verifyExpenseReceipt` takes the actor UID, transaction ID, receipt path, an optional expected generation, and a Storage reader. It calls `validateExpenseReceiptPath` before any Storage read.

On success it returns `storagePath`, `generation` as a decimal string, the signature-confirmed `contentType`, and `sizeBytes`. It does not create an expense, write Firestore, issue a signed URL, or start a Firestore transaction.

Failure codes:

| Code | When | Deleted |
|------|------|---------|
| `invalid_receipt_path` | Path, actor, or transaction id does not match the exact receipt path | No. Storage is not called. |
| `missing_object` | The exact object is absent | No |
| `storage_read_failed` | The read throws, generation is not a decimal string, or size is not a safe integer | No |
| `generation_mismatch` | `expectedGeneration` is set and is not the object's generation | No. The other generation is not returned. |
| `oversized` | Size is above 5,242,880 | Yes, only that exact object |
| `unsupported_mime` | `contentType` is not one of the four types | Yes, only that exact object |
| `invalid_signature` | Size is below 1, or the leading bytes match none of the four signatures | Yes, only that exact object |
| `metadata_signature_mismatch` | The bytes identify a different allowed type than `contentType` | Yes, only that exact object |

A delete that itself throws still returns the mismatch code with `deleted: false`. Receipt bytes are not logged.

Signature checks use the object bytes, not the file extension and not `contentType` alone:

- JPEG: `FF D8 FF`
- PNG: `89 50 4E 47 0D 0A 1A 0A`
- WebP: `RIFF` at bytes 0–3 and `WEBP` at bytes 8–11
- PDF: `%PDF-`

`createExpenseReceiptStoreFromBucket` reads live metadata first and keeps that generation as a decimal string. It does not pass the generation through `Number()`. When size is missing, not an integer, or above 5 MiB, it does not download the body. Otherwise it reads bytes 0 through 11 of that generation only. A failure of that read is `storage_read_failed` and does not fall back to the live object. `createAdminExpenseReceiptStore` sends the same string on `file.requestStream` and, for a mismatch, on `file.request` `DELETE`. It does not use `FileOptions.generation`, because `@google-cloud/storage` 8.4.0 converts that option with `Number()` and can round it. No test and no function calls a production bucket.

---

## Generation

The generation returned to the caller is the decimal string of the generation whose bytes were read, or, when the object is oversized and the body is not read, the decimal string of the metadata generation that will be deleted. It must match `/^[0-9]+$/`. A string is kept unchanged, including values above `Number.MAX_SAFE_INTEGER`. A numeric metadata generation is accepted only when `Number.isSafeInteger` is true, so an already-rounded number is not treated as exact. A missing or non-numeric generation is `storage_read_failed` and is not deleted. If the caller passes `expectedGeneration` and it differs from that pinned generation, the result is `generation_mismatch` and nothing is deleted. The function does not substitute another generation.

`9007199254740993` is above `Number.MAX_SAFE_INTEGER`. `String(Number('9007199254740993'))` is `9007199254740992`. The pinned request uses `9007199254740993`.

---

## Deletion and transaction boundary

Documented at the top of `functions/src/finance/expense-receipt.ts` and covered by the unit tests:

- Verification runs before any Firestore transaction.
- This module does not import Firestore and does not call `runTransaction`.
- A definite mismatch of size, MIME type, or signature may be deleted only after the path has been validated as the caller's exact object, and only for the generation that was inspected.
- The delete call requires that generation string. It does not delete the current live object when that generation is gone. A delete error, including a missing generation, keeps the original verification code and returns `deleted: false`.
- A wrong user, wrong transaction id, wrong prefix, or extra path segment is rejected and not deleted.
- A missing object, a Storage read failure, unusable size or generation metadata, and a generation mismatch are not deleted.
- There is no cleanup after a Firestore transaction, and no sweeper, lease, delay, or second read. Once a later step starts `runTransaction`, that step must not delete the receipt. A failed commit, a conflict, a retry, a missing expense read, or an unknown commit result is not permission to delete.
- A verified object that is never committed can remain in Storage. Clients cannot read it.

Step 4 is where `receiptPath` and `receiptGeneration` will be stored on the expense and the create-idempotency record. This step does not write those fields.

---

## Tests

| Command | Result |
|---------|--------|
| `npx vitest run tests/unit/expense-receipt.test.ts` | **1 file, 14 tests, exit 0** |
| `npx vitest run tests/integration/phase5b-expense-receipt.rules.test.ts --config vitest.rules.config.ts` | **1 file, 3 tests, exit 0** |
| `npx vitest run tests/unit/expense-receipt.test.ts tests/unit/expenses-rules.test.ts tests/unit/settings-expense-categories.test.tsx tests/unit/agency-config.test.ts` | **4 files, 48 tests, exit 0** before the last three verifier cases were added. Those three files were not edited afterward. The final verifier file is the 14-test run above. |
| `npx vitest run tests/integration/phase5b-expense-categories.emulator.test.ts --config vitest.rules.config.ts` | **1 file, 6 tests, exit 0**. `MetadataLookupWarning` (`ETIMEDOUT`, `ENOTFOUND`) was printed and is not a failure. |
| `npx vitest run tests/integration/firestore.rules.test.ts --config vitest.rules.config.ts` | **1 file, 17 tests, exit 0** |
| `npm --prefix functions run typecheck` | **exit 0** |
| `npm --prefix functions run build` | **exit 0** |

Verifier unit tests cover JPEG, PNG, WebP, and PDF acceptance; an invalid body with an allowed `contentType`; a valid signature with the wrong `contentType`; an unsupported MIME type; an object over 5 MiB; the exact path; a wrong uid, wrong transaction id, wrong prefix, and extra segment without a read or delete; a missing object; a Storage read failure; unusable generation and size without deletion; generation returned as a string and not substituted; no body download above 5 MiB; a 12-byte ranged read under the cap; and no Firestore transaction or financial write in the module source.

Storage rules tests cover owner create on the exact path, denied read, denied metadata update, denied second upload, denied delete, denied list, denied sibling and unrelated paths, denied anonymous create, denied create under another uid, denied oversize upload, and denied `text/plain`.

The rules-unit-testing `clearStorage()` helper lists only the bucket root, so it does not remove `expense-receipts/...` objects. The rules test deletes those nested objects with rules disabled before each case. That cleanup is test-only.

### Generation pin correction — 2026-12-04

The receipt file now has 19 tests. Five of them are the generation race cases, plus the delete-throws case:

| Case | Result |
|------|--------|
| A. Metadata generation `11` is JPEG; an unpinned read would be PDF. The adapter reads `11` and success returns `"11"`. | Covered |
| B. Oversized metadata generation `11`. The only delete is generation `11`. A byte read is not made. | Covered |
| C. Generation `11` read fails. Result is `storage_read_failed`, `deleted: false`. No live fallback. | Covered |
| D. Generation `11` is gone and the live generation becomes `12`. Only `11` is read. `12` is not deleted. | Covered |
| E. Generation `9007199254740993` stays that string in the pinned query and in the success result. `String(Number(...))` is not used. | Covered |
| Delete of the inspected generation throws. The result stays `invalid_signature` with `deleted: false`. | Covered |

| Command | Result |
|---------|--------|
| `npx vitest run tests/unit/expense-receipt.test.ts` | **1 file, 19 tests, exit 0** |
| `npx vitest run tests/unit/expense-receipt.test.ts tests/unit/expenses-rules.test.ts tests/unit/settings-expense-categories.test.tsx tests/unit/agency-config.test.ts` | **4 files, 56 tests, exit 0** |
| `npx vitest run tests/integration/phase5b-expense-receipt.rules.test.ts --config vitest.rules.config.ts` | **1 file, 3 tests, exit 0** against the already listening emulator on `127.0.0.1:9198` |
| `npm --prefix functions run typecheck` | **exit 0** |
| `npm --prefix functions run build` | **exit 0** |

Storage rules were not changed. No emulator was restarted.

**Not run:** Stage 5A emulator suites, Stage 5F.3 emulator suites, the full `npm test` suite, and the Vite production build. No assertion from Step 1 or Step 2 was weakened.

---

## Emulator isolation

Inspected listeners before starting Storage. Left running and not restarted:

- Stage 5B Step 2: Auth `9392`, Firestore `8492`, Functions `5102`, hub `4412`, logging `4512`
- Default suite: Auth `9099`, Functions `5001`, Firestore `8081`, Storage `9199`, hosting `5000`

`9198` was free. Hub `4412` was already taken, so `firebase emulators:start --config firebase.5b-step2.json` would have collided with the running Step 2 suite. Storage was started instead with `firebase.5b-storage.json`:

- Storage `127.0.0.1:9198`
- Hub `127.0.0.1:4414`
- Logging `4514`
- Project `hisab-5b-storage-rules`
- Command: `npx firebase emulators:start --config firebase.5b-storage.json --only storage --project hisab-5b-storage-rules`

That process was left running. It does not bind the Step 2, Stage 5A, Stage 5F.3, or default ports. The app client still points at Storage emulator port `9199` when emulators are enabled. Tests did not retarget it and did not use a production bucket.

At verification time, Stage 5A ports `9391`, `8491`, and `5101`, and Stage 5F.3 ports `8382`, `9298`, and `5003`, were not listening. This step did not start, stop, or reset those suites.

The Firestore rules run cleared only project `hisab-rules-test` on the already-running default Firestore emulator at `8081`.

---

## Deviations and limitations

- `firebase.5b-storage.json` exists so Storage can start while the Step 2 hub stays on `4412`. `firebase.5b-step2.json` already records Storage on `9198` for a later full start. The running Step 2 process was not restarted and is not serving Storage.
- `docs/PHASE_5B_ARCHITECTURE.md` §4, §8.1, §8.3, §8.4, and §8.5 now describe the receipt create rule, `resource == null`, and the generation-pinned read and delete. Other architecture decisions are unchanged.
- Rules cannot prove a file signature. A client can still upload an allowed `contentType` whose bytes are wrong. The server verifier rejects that object. Nothing in this step calls the verifier from `createExpense`, because that callable is Step 4.
- An empty object (size below 1) on the caller's exact path is `invalid_signature` and may be deleted. A non-integer size is `storage_read_failed` and is not deleted.
- A numeric generation that is not a safe integer is rejected with no read and no delete. The original decimal is already lost once it has been stored as a JavaScript number. A decimal string of any length is kept and sent as that string.
- The Admin SDK call is typechecked and built. The race tests use `createExpenseReceiptStoreFromBucket` with a fake bucket. They do not call a production bucket or the Storage emulator.

---

## Not changed

No `createExpense`, ledger posting, balance update, staff pending expense, approval or rejection, expense read API, signed URL, receipt upload UI, expense form, expense history, or Main Hisab/Cashbook change.

No financial record was written. No production Storage or Firestore data was used. Rules were not deployed. No commit, push, or branch change was made.

Step 4 has not been started.

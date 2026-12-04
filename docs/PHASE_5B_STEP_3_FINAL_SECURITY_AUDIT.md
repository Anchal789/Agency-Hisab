# Stage 5B Step 3 — Final Security Audit

**Project:** Hisab — Miragpur Indane Gas Agency  
**Date:** 2026-12-02. Generation pin corrected 2026-12-04.  
**Mode:** The original audit made no code change. The correction below is implemented.  
**Verdict:** The generation-pin defect is corrected. Step 3 can be accepted after review of this correction. Step 4 has not been started.

The 2026-12-02 audit found that metadata generation and the downloaded bytes were not the same object version. The correction pins both the 12-byte read and the mismatch delete to the metadata generation string. `@google-cloud/storage` 8.4.0 `File` constructor passes `generation` through `Number()` (`file.js` lines 573–580). Values above `Number.MAX_SAFE_INTEGER` would be rounded. This code does not use `FileOptions.generation`. It sends the original decimal string on `file.requestStream` (`alt=media`, `generation`, `Range: bytes=0-11`) and `file.request` (`DELETE`, `generation`). A generation that is not a decimal string, or a numeric metadata generation that is not a safe integer, fails as `storage_read_failed` with no byte read and no delete. The stale Storage sentences in `docs/PHASE_5B_ARCHITECTURE.md` §4, §8.1, §8.3, §8.4, and §8.5 were updated. Storage rules were not changed.

Correction tests on 2026-12-04, with the existing Storage emulator left on `127.0.0.1:9198`:

| Command | Result |
|---------|--------|
| `npx vitest run tests/unit/expense-receipt.test.ts` | **1 file, 19 tests, exit 0** |
| `npx vitest run tests/unit/expense-receipt.test.ts tests/unit/expenses-rules.test.ts tests/unit/settings-expense-categories.test.tsx tests/unit/agency-config.test.ts` | **4 files, 56 tests, exit 0** |
| `npx vitest run tests/integration/phase5b-expense-receipt.rules.test.ts --config vitest.rules.config.ts` | **1 file, 3 tests, exit 0** |
| `npm --prefix functions run typecheck` | **exit 0** |
| `npm --prefix functions run build` | **exit 0** |

The 19 receipt tests include pinned read, pinned oversized delete, pinned read failure, replacement by generation 12 without deleting it, the unsafe generation `9007199254740993`, and a thrown delete that still returns `invalid_signature` with `deleted: false`.

The findings below are the original 2026-12-02 audit. They describe the defect before this correction.

---

## Original findings

| Area | Result |
|------|--------|
| Generation pin between metadata and bytes | **FAIL — must fix before Step 4** |
| Expected generation checked against the downloaded object | **FAIL — same defect** |
| Mismatch delete targets the live object, not the checked generation | **FAIL — same defect** |
| Path, actor, and transaction checks before Storage access | **PASS** |
| Deletion decision table inside `verifyExpenseReceipt` | **PASS** |
| Deletion failure still returns the original verification code | **PASS** |
| No Firestore transaction or expense write in this module | **PASS** |
| Storage rules | **PASS** |
| No second Storage ruleset grants access | **PASS** |
| Unit regression | **PASS** |
| Storage rules emulator test | **PASS** |
| Planning document still describes the pre-Step-3 rules | **WARNING** |
| Delete-throws path is implemented and not unit-tested | **WARNING** |

---

## 1. Generation consistency — FAIL

### What the code does

`createExpenseReceiptStoreFromBucket` in `functions/src/finance/expense-receipt.ts`:

1. `bucket.file(storagePath)` with no generation.
2. `exists()` on that live file.
3. `getMetadata()` and keeps `size`, `contentType`, and `generation` from that response.
4. If size is not a safe integer or is above 5,242,880, it returns that metadata with an empty header and does not download.
5. Otherwise `file.download({ start: 0, end: 11 })` on the same unscoped file.

`createAdminExpenseReceiptStore` calls `selected.file(storagePath)`. It never passes `FileOptions.generation`.

The installed `@google-cloud/storage` reader adds `generation` to the media query only when the `File` was constructed with one (`file.js`, `query.generation = this.generation`). `download({ start, end })` has no generation argument. A ranged read also skips checksum validation. An unscoped download therefore returns whatever generation is live at download time.

`verifyExpenseReceipt` then:

1. Trusts `object.generation` and `object.header` as one version.
2. Compares `expectedGeneration` to `object.generation.trim()` before using the header.
3. Returns that same metadata generation on success.

There is no second metadata read after the download.

### Answers

1. Metadata is read, and generation is taken from that response. **Yes.**
2. The following byte download is guaranteed to be that generation. **No.**
3. A replacement between `getMetadata()` and `download()` can combine generation, size, and `contentType` from one version with bytes from another. **Yes.**
4. The returned generation always identifies the bytes whose signature was verified. **No.**
5. `expectedGeneration` is enforced against the downloaded object's generation. **No.** It is enforced only against the earlier metadata generation. The header is already attached by `read()` before that comparison.

Client rules deny update and require `resource == null`, so a normal client cannot replace the object. That does not cover an Admin SDK write, which bypasses Storage rules. The value Step 4 will store is still this unpinned generation.

### Smallest fix (not implemented)

Keep generation as a string. After metadata is read:

- If generation is missing or not `/^[0-9]+$/`, throw `ExpenseReceiptReadError`. Do not download and do not delete.
- Open the bytes with `bucket.file(storagePath, { generation })`, then `download({ start: 0, end: 11 })` on that handle only.
- Change `ExpenseReceiptStore.delete` so it requires that same generation string. Delete with `bucket.file(storagePath, { generation }).delete(...)`, not `bucket.file(storagePath).delete(...)`.
- If that generation-scoped read or delete fails, return the existing failure code and `deleted: false`. Do not delete the live object as a fallback.
- Compare `expectedGeneration` only after the pinned read has succeeded, and return the generation that was passed to `file()`.

`FileOptions.generation` in this SDK is stored with `Number(...)`. Refuse a generation that is not `Number.isSafeInteger(Number(generation))` as `storage_read_failed`, with no download and no delete, so a value above `Number.MAX_SAFE_INTEGER` is not rounded into a different generation.

### Test to add with that fix

One adapter test, using `createExpenseReceiptStoreFromBucket` and a fake `file(path, options)`:

- `getMetadata()` returns generation `'11'`, `contentType: 'image/jpeg'`, and a small size.
- `download()` returns JPEG bytes only when `options.generation === '11'`.
- `download()` returns `%PDF-` bytes when called without generation `'11'`.
- `delete()` records the generation it was given.

Assert:

- Success returns generation `'11'` and `image/jpeg`.
- The download call that supplied those JPEG bytes was made with generation `'11'`.
- `delete` was not called.

Second assertion on the same fake, for the failure path:

- Metadata says generation `'11'`, `image/jpeg`, size `5242881`, so no byte read is allowed.
- The only acceptable delete call is generation `'11'`.
- An unscoped delete fails the test.

A third assertion: metadata generation `'11'` is valid JPEG, but the generation-scoped download throws. The result is `storage_read_failed`, `deleted: false`. The unpinned PDF bytes must not produce `metadata_signature_mismatch` and must not delete the live path.

Today the first assertion cannot pass, because `file()` is only called with a path.

---

## 2. Deletion safety

| Check | Result |
|-------|--------|
| Invalid path returns `invalid_receipt_path` before `store.read` | **PASS.** `validateExpenseReceiptPath` runs first. A null path, a slash in the uid or transaction id, `.`, `..`, a wrong prefix, or an extra segment never reaches Storage. |
| Wrong uid or transaction id cannot delete | **PASS.** Those paths fail the same check. The unit test uses a store that throws if `read` is called, and it is not called. |
| Only a definite size, MIME, or signature mismatch on the exact caller path deletes | **PASS** for the decision in `verifyExpenseReceipt`. Empty size uses `invalid_signature` and deletes. Over size, a `contentType` outside the four types, an unrecognized signature, and a signature that disagrees with `contentType` delete. |
| Missing object, generation mismatch, non-numeric generation, non-integer size, and a thrown read do not delete | **PASS.** |
| A thrown `delete()` does not replace the verification code | **PASS.** `deleteOwnObject` returns `deleted: false` and the mismatch code is still returned. |
| No Firestore transaction or expense creation in this module | **PASS.** The file imports `firebase-admin/storage` only. It contains no `runTransaction(` call. It is not exported from `functions/src/index.ts`. |

**WARNING.** No unit test makes `delete()` throw. The catch path is present and was read; it was not executed by the suite.

The **FAIL** in section 1 still applies to deletion: `store.delete(path)` does not receive a generation, so the Admin adapter deletes the live object. A mismatch decided from one generation can remove a later generation. The decision table itself is not the defect. The delete handle is.

---

## 3. Storage rules — PASS

`storage.rules` is the only `service firebase.storage` ruleset in the repository. `firebase.json`, `firebase.5b-step2.json`, and `firebase.5b-storage.json` all point at that file.

For `expense-receipts/{actorUid}/{transactionId}/receipt`:

- Create requires `request.auth != null`, `request.auth.uid == actorUid`, `resource == null`, size from 1 through 5,242,880, and `contentType` in `image/jpeg`, `image/png`, `image/webp`, `application/pdf`.
- Read, update, delete, and list are `if false`.
- `/{allPaths=**}` is `allow read, write: if false`.

There is no authenticated-user wildcard and no public read. The specific create rule is what allows the owner upload; the wildcard does not grant it. The emulator test confirmed owner create, denied second upload, denied metadata update, denied read, denied delete, denied list, denied anonymous create, denied another uid, denied another object name, denied `text/plain`, and denied a 5,242,881-byte upload.

`firebase.5b-storage.json` binds Storage to `127.0.0.1:9198`, hub `4414`, and logging `4514`. `firebase.5b-step2.json` keeps Auth `9392`, Firestore `8492`, Functions `5102`, hub `4412`, and logging `4512`, and names the same Storage port `9198`. Neither file points at a production bucket.

**WARNING.** `firebase.json` references the same `storage.rules` for the default project and emulator port `9199`. Those rules were not deployed by this audit. A later deploy of that file would publish the receipt create rule.

---

## 4. Regression tests

The isolated Storage emulator was already listening on `127.0.0.1:9198` (hub `4414`). It was not restarted. Ports `9199`, `9392`, `8492`, `5102`, and `4412` were left running.

| Command | Result |
|---------|--------|
| `npx vitest run tests/unit/expense-receipt.test.ts tests/unit/expenses-rules.test.ts tests/unit/settings-expense-categories.test.tsx tests/unit/agency-config.test.ts` | **4 files, 51 tests, exit 0** |
| `npx vitest run tests/integration/phase5b-expense-receipt.rules.test.ts --config vitest.rules.config.ts` | **1 file, 3 tests, exit 0** |

These tests do not simulate a generation change between metadata and download. Their pass does not cover the section 1 defect.

---

## 5. Documentation correction required before Step 4

Do not treat `docs/PHASE_5B_ARCHITECTURE.md` §4 or §8.1 as the current system.

Exact stale text:

- §4, Storage rules row: "`storage.rules` denies every read and write (`allow read, write: if false`)."
- §4, Storage writers row: "No function uses the Admin Storage SDK. No screen calls `uploadBytes`."
- §8.1: "Rules deny every client read and write. No function inspects objects."

Replace those three sentences with the implemented state: clients may create only the exact receipt path under §8.5; read, update, delete, list, and every other path stay denied; `functions/src/finance/expense-receipt.ts` reads objects through the Admin SDK and is not yet called by a callable. §8.5 should also say create requires `resource == null`.

Add one sentence to §8.3 before Step 4 implements `createExpense`: the ranged read and any pre-transaction delete must use the same generation that will be stored, and a generation change between metadata and bytes is `storage_read_failed` with no delete.

`docs/PHASE_5B_STEP_3_IMPLEMENTATION_REPORT.md` was not edited. It does not describe this race.

---

## Verdict

**Step 3 remains unaccepted pending the generation pin.**

Storage rules, the path check, and the verifier's deletion decision table can stay. Before Step 4, pin both the 12-byte read and the mismatch delete to the metadata generation, and add the test in section 1. No Step 4 work was started.

# Stage 5F.3 — Git and Credential Hygiene Readiness Report

**Date:** 2026-11-29  
**Scope:** Prepare completed Stage 5F.3 work for a safe Git commit.  
**Actions taken:** Credential hygiene only. No application logic, Firebase data, architecture, or test-assertion changes. **No commit, push, deploy, or Git reset performed.**

---

## 1. Complete changed / untracked file inventory

### 1.1 Modified (tracked)

| Path | Role |
|------|------|
| `.gitignore` | Added Stage 5F.3 local-credential ignore rules |
| `docs/PHASE_5F_3_ARCHITECTURE.md` | Stage architecture |
| `docs/PHASE_5_MASTER_ARCHITECTURE.md` | Master architecture § updates |
| `functions/src/finance/create-fund-transfer.ts` | Transfer create wiring for reversal support |
| `functions/src/index.ts` | Export `reverseFundTransfer` |
| `shared/models/finance.ts` | Reversal model helpers |
| `shared/rules/hisab-date.ts` | Business-date helpers for reversal eligibility |
| `shared/rules/permissions.ts` | Reversal permission notes |
| `shared/schemas/finance-hisab.ts` | Reversal request schema |
| `src/i18n/en.ts` / `src/i18n/hi.ts` | UI strings |
| `src/modules/finance/FundTransferDetailPage.tsx` | Reverse UI |
| `src/modules/finance/HisabCashbookPage.tsx` | Cashbook links/labels |
| `src/modules/finance/MainHisabPage.tsx` | Hisab links/labels |
| `src/services/api/finance-hisab.ts` | API client for reverse |
| `src/services/firebase/client.ts` | Emulator / client wiring used by UI runs |

### 1.2 Staged

**None.** Staging area is empty.

### 1.3 Untracked — recommended for commit (product + evidence)

**Config (safe template only)**

- `config/phase5f3-emulator.credentials.example.json`

**Functions / shared / scripts / tests**

- `functions/src/finance/reverse-fund-transfer.ts`
- `scripts/bootstrap-emulator-5f3-isolated.mjs`
- `scripts/restore-emulator-5f3-foundation.mjs`
- `scripts/lib/phase5f3-foundation-guards.mjs`
- `scripts/lib/phase5f3-emulator-credentials.mjs`
- `tests/integration/phase5f3-fund-transfer-reversal.emulator.test.ts`
- `tests/unit/fund-transfer-reversal.test.ts`
- `tests/unit/phase5f3-foundation-guards.test.ts`

**Firebase emulator profiles (isolated ports; no secrets)**

- `firebase.5f3-accept.json`
- `firebase.5f3-accept-min.json`
- `firebase.5f3-disposable.json`

**Stage docs (verification / audit)**

- `docs/PHASE_5F_3_BOOTSTRAP_SAFETY_AUDIT.md`
- `docs/PHASE_5F_3_BOOTSTRAP_SAFETY_CORRECTIONS.md`
- `docs/PHASE_5F_3_COMPLETE_BACKEND_VERIFICATION_REPORT.md`
- `docs/PHASE_5F_3_FINAL_ACCEPTANCE_AUDIT.md`
- `docs/PHASE_5F_3_FINAL_VERIFICATION_REPORT.md`
- `docs/PHASE_5F_3_FIRST_ISOLATED_BOOTSTRAP_REPORT.md`
- `docs/PHASE_5F_3_ISOLATED_BOOTSTRAP_REVIEW.md`
- `docs/PHASE_5F_3_UI_ADMIN_AUTH_DIAGNOSIS.md`
- `docs/PHASE_5F_3_UI_VERIFICATION_REPORT.md`
- `docs/PHASE_5F_3_GIT_READINESS_REPORT.md` (this file)

**Screenshots and balance evidence (preserved)**

- `docs/evidence/phase5f3_accept_desktop_form.png`
- `docs/evidence/phase5f3_accept_desktop_reversed.png`
- `docs/evidence/phase5f3_final_balances.json`
- `docs/evidence/phase5f3_ui_admin_access_ok.png`
- `docs/evidence/phase5f3_ui_desktop_reverse_form.png`
- `docs/evidence/phase5f3_ui_mobile_390x844_reversed.png`
- `docs/evidence/phase5f3_ui_ver_cashbook_en.png`
- `docs/evidence/phase5f3_ui_ver_cashbook_hi.png`
- `docs/evidence/phase5f3_ui_ver_desktop_reverse_form.png`
- `docs/evidence/phase5f3_ui_ver_desktop_reversed.png`
- `docs/evidence/phase5f3_ui_ver_insuff_balance_toast.png`
- `docs/evidence/phase5f3_ui_ver_mobile_reverse_form.png`
- `docs/evidence/phase5f3_ui_ver_staff_no_reverse.png`

**Review package**

- `docs/review/phase5f3/**` (README, audits, patches, sources — password literals in review test snapshot/patch redacted to placeholders)

### 1.4 Untracked — must remain local / uncommitted

| Path | Reason |
|------|--------|
| `config/phase5f3-emulator.credentials.local.json` | Local emulator Auth passwords (gitignored) |
| `docs/evidence/_5f3_ui_fixtures.json` | Ephemeral UI fixture dump; passwords removed and file gitignored |
| `firebase.restore-probe.json` | Local disposable emulator probe config (gitignored) |
| `.env.local` | Already ignored; contains `INITIAL_ADMIN_PASSWORD` and client Firebase keys |

---

## 2. Credential findings and corrections

### 2.1 Findings (pre-hygiene)

| Location | Finding |
|----------|---------|
| `scripts/lib/phase5f3-foundation-guards.mjs` | Exported literal `ADMIN_PASSWORD = 'Admin@123'` |
| `scripts/restore-emulator-5f3-foundation.mjs` / `bootstrap-emulator-5f3-isolated.mjs` | Used that hardcoded Admin password |
| `tests/integration/phase5f3-fund-transfer-reversal.emulator.test.ts` | Hardcoded `Admin@123`, `Admin2@123`, `Staff@123` |
| `docs/evidence/_5f3_ui_fixtures.json` | Contained Admin and Staff password fields |
| `docs/review/phase5f3/sources/...emulator.test.ts` and `03_tests.patch` | Snapshot copies of the same literals |
| Historical Stage 5F.3 markdown reports | Narrative mentions of emulator passwords (left as historical text) |
| `.env.local` | `INITIAL_ADMIN_PASSWORD` present locally (already ignored) |
| Prior-phase **tracked** suites | Still contain `Admin@123` (Phase 5 / 5F / 5F.2) — see Remaining risks |

No production Firebase Admin private keys, service-account JSON, or live API secrets were found in Stage 5F.3 product paths.

### 2.2 Corrections applied

1. **Local-only credentials mechanism**
   - Example (commit-safe): `config/phase5f3-emulator.credentials.example.json`
   - Local (gitignored): `config/phase5f3-emulator.credentials.local.json`
   - Loader: `scripts/lib/phase5f3-emulator-credentials.mjs`
   - Resolution: `HISAB_5F3_ADMIN_PASSWORD` / `HISAB_5F3_ADMIN2_PASSWORD` / `HISAB_5F3_STAFF_PASSWORD` env → else local JSON → **fail closed**
2. **Removed hardcoded Admin password export** from `phase5f3-foundation-guards.mjs`.
3. **Restore + isolated bootstrap** load Admin password via the loader (fixture/bootstrap workflow preserved when local file or env is present).
4. **Stage 5F.3 integration suite** loads all three passwords via the same loader; **assertions unchanged**.
5. **`_5f3_ui_fixtures.json`** — password fields removed; non-secret IDs/phones preserved; file gitignored.
6. **Review archive test source + `03_tests.patch`** — password literals replaced with `<LOCAL_EMULATOR_*_PASSWORD>` placeholders (evidence kept, secrets not).

### 2.3 Fixture workflow after hygiene

```text
1. Copy config/phase5f3-emulator.credentials.example.json
     → config/phase5f3-emulator.credentials.local.json
2. Fill emulator-only passwords (must match Auth emulator users)
3. Run restore / bootstrap / suite as before
   Optional overrides: HISAB_5F3_ADMIN_PASSWORD, HISAB_5F3_ADMIN2_PASSWORD, HISAB_5F3_STAFF_PASSWORD
```

Loader verified locally: `{ ok: true, source: "local-json" }`.

---

## 3. Git ignore verification

`.gitignore` additions:

```gitignore
config/phase5f3-emulator.credentials.local.json
docs/evidence/_5f3_ui_fixtures.json
firebase.restore-probe.json
```

Pre-existing (still effective): `.env`, `.env.local`, `.env.*.local`, `service-account*.json`, `*-firebase-adminsdk-*.json`.

**Verified with `git check-ignore -v`:**

| File | Ignored by |
|------|------------|
| `config/phase5f3-emulator.credentials.local.json` | `.gitignore:20` |
| `docs/evidence/_5f3_ui_fixtures.json` | `.gitignore:21` |
| `firebase.restore-probe.json` | `.gitignore:22` |
| `.env.local` | `.gitignore:10` |

`config/phase5f3-emulator.credentials.example.json` is **not** ignored (intended for commit).

---

## 4. Evidence preservation verification

| Artifact class | Status |
|----------------|--------|
| UI verification screenshots (`phase5f3_ui_ver_*.png`, accept/admin PNGs) | Present, untracked, recommended for commit |
| `phase5f3_final_balances.json` | Present, recommended for commit |
| Stage 5F.3 verification / audit markdown | Present, recommended for commit |
| `docs/review/phase5f3/**` | Present; passwords redacted in snapshot/patch only |
| `_5f3_ui_fixtures.json` | Preserved locally (sanitized + gitignored), not deleted |

No evidence files were deleted to hide credentials.

---

## 5. Files recommended for commit

- All modified tracked files listed in §1.1 (including `.gitignore`).
- All untracked product/test/script/firebase/docs/evidence/review files listed in §1.3.
- **Include:** `config/phase5f3-emulator.credentials.example.json`
- **Exclude:** everything in §1.4

Suggested commit grouping (when the user explicitly requests a commit later): Stage 5F.3 reverse-fund-transfer implementation + isolated emulator tooling + verification evidence + credential hygiene.

---

## 6. Files that must remain local and uncommitted

1. `config/phase5f3-emulator.credentials.local.json`
2. `docs/evidence/_5f3_ui_fixtures.json`
3. `firebase.restore-probe.json`
4. `.env.local` (and any other `.env.*.local`)
5. Any future dumps that reintroduce Auth passwords, tokens, or refresh tokens

---

## 7. Remaining risks

| Risk | Severity | Notes |
|------|----------|-------|
| Prior-phase **already tracked** emulator tests still hardcode `Admin@123` | Medium (repo hygiene) | `phase5-opening-acceptance`, `phase5f-fund-transfer`, `phase5f-main-hisab`, `phase5f2-exhaustive`. Out of Stage 5F.3 functional scope; optional follow-up to migrate to the same local-credentials pattern. |
| Historical Stage 5F.3 docs still **mention** emulator password strings in narrative tables | Low | Audit/bootstrap review docs describe what was used during verification. Not executable secrets. Optional scrub. |
| Local credentials file still holds the historical emulator passwords | Expected | Required for restore/suite continuity; protected by gitignore. |
| Accidental `git add -f` of ignored credential files | Process | Do not force-add ignored paths. |
| Review patches are no longer byte-identical to the original password-bearing snapshots | Accepted | Intentional redaction for safe commit; live suite uses the loader. |

---

## 8. Explicit non-actions (this task)

- No Git commit
- No push
- No deploy
- No `git reset`
- No Firebase data mutation
- No Stage 5F.3 assertion or product-behavior changes beyond credential loading / ignore / evidence sanitization

---

## 9. Verdict

**Git-ready for Stage 5F.3** after excluding the local credential and ephemeral fixture files listed in §1.4 / §6.

Stop here. Await explicit user instruction before committing.

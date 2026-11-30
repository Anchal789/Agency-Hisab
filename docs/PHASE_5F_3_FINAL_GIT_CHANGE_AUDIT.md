# Stage 5F.3 — Final Git Change Necessity Audit

**Audit type:** Strictly read-only Git working-tree inspection  
**Date:** 2026-11-30 (Asia/Kolkata)  
**Branch:** `main` (tracks `origin/main`; dirty; nothing staged)  
**Actions performed:** Inspect diffs, untracked contents, dependency references, credential ignore status  
**Actions not performed:** No file edits (except creating this report), no staging, no commit, no push, no delete, no `git reset` / `git clean`, no Firebase data/config/deploy changes  

**Scope of Stage 5F.3:** Fund transfer reversal (Admin-only, same-day Asia/Kolkata, compensating ledger, UI + backend + isolated emulator verification).

---

## 0. Executive verdict

| Question | Answer |
|----------|--------|
| Safe to prepare for staging? | **Yes**, after excluding the **D** and ignored-local paths below |
| Must exclude from Git? | Local credentials, ephemeral fixtures, restore-probe config, unused alternate Firebase JSON profiles, stale review patches/source snapshots |
| Unrelated earlier-stage product changes? | **No** — all modified tracked product files support Stage 5F.3 reversal |
| Implementation files that should not be committed? | **No** — every application/shared/functions/UI change inspected is required for the feature |
| Working tree currently staged? | **No** (staging area empty) |

---

## 1. Inventory method

1. `git status --porcelain` / `git ls-files --others --exclude-standard`
2. Full `git diff` for every modified tracked path
3. Content inspection of every untracked candidate path
4. Cross-reference of scripts ↔ Firebase configs ↔ tests ↔ docs
5. Credential scan of candidate commit paths (literals searched; **secret values not printed**)
6. `git check-ignore` for known local-only artifacts
7. Hash comparison of live sources vs `docs/review/phase5f3/sources/*`

---

## 2. Classification key

| Class | Meaning |
|-------|---------|
| **A — Must commit** | Required application implementation, essential tests, or required configuration |
| **B — Recommended commit** | Important architecture, final verification documentation, or primary evidence |
| **C — Optional** | Useful supporting documentation or intermediate evidence; not essential |
| **D — Do not commit** | Temporary artifacts, redundant/stale review copies, local-only files, credentials, unused configs |
| **E — Investigate** | Cannot safely determine necessity without more inspection |

---

## 3. File-by-file audit

### 3.1 Modified tracked files

| Path | Why it exists / Stage 5F.3 requirement | Role | Class | Reason |
|------|----------------------------------------|------|-------|--------|
| `.gitignore` | Ignore local emulator credentials, UI fixture dump, restore-probe | Required config | **A** | Credential hygiene for safe commit |
| `functions/src/finance/create-fund-transfer.ts` | `getFundTransfer` returns reversal metadata fields for UI/detail | App impl | **A** | Required by reverse UI; tiny additive change only |
| `functions/src/index.ts` | Exports `reverseFundTransfer` callable | App impl | **A** | Feature entrypoint |
| `shared/models/finance.ts` | Reversal entry classes + deterministic IDs | App impl | **A** | Core domain model |
| `shared/rules/hisab-date.ts` | `isSameDayFundTransferReversalEligible` | App impl | **A** | D2 same-day eligibility |
| `shared/rules/permissions.ts` | `canReverseFundTransfer` (Admin only) | App impl | **A** | D1 permission |
| `shared/schemas/finance-hisab.ts` | `reverseFundTransferSchema` | App impl | **A** | Request validation |
| `src/services/api/finance-hisab.ts` | Client callable + get response types | App impl | **A** | UI → Functions bridge |
| `src/modules/finance/FundTransferDetailPage.tsx` | Reverse form, confirmations, status | App impl | **A** | Primary reverse UI |
| `src/modules/finance/HisabCashbookPage.tsx` | Link reversal ledger rows to original transfer | App impl | **A** | Cashbook consistency |
| `src/modules/finance/MainHisabPage.tsx` | Same for Main Hisab day activity | App impl | **A** | Day-activity consistency |
| `src/i18n/en.ts` | EN reverse strings + entry-class labels | App impl | **A** | Required UI copy |
| `src/i18n/hi.ts` | HI reverse strings + entry-class labels | App impl | **A** | Required UI copy |
| `src/services/firebase/client.ts` | Emulator ports via `VITE_*_EMULATOR_PORT` (defaults preserved) | Required config for isolated UI workflow | **A** | Used by UI verification against `firebase.5f3-accept.json` ports; not unrelated rewrite |
| `docs/PHASE_5F_3_ARCHITECTURE.md` | Stage architecture (locked D1–D8 + workflow) | Architecture | **B** | Authoritative stage design (header status text still pre-implementation wording; content is the approved design) |
| `docs/PHASE_5_MASTER_ARCHITECTURE.md` | §46.1 + entry classes + T48b | Architecture | **B** | Master amendment for reversal |

**Special attention — `create-fund-transfer.ts`:** Diff only extends `getFundTransfer` response with `reversedByTransactionId`, `reverseReason`, `reversedBy`, `reversedAt`, `reversalOf`. No forward-transfer posting rule changes. **Must commit.**

**Special attention — `client.ts`:** Diff only makes Auth/Firestore/Functions emulator ports env-overridable; default ports remain `9099` / `8081` / `5001`. Required for isolated Stage 5F.3 UI runs. **Must commit** with implementation/test infra (not an unrelated earlier-stage feature).

**Special attention — `.gitignore`:** Adds three ignore rules only. **Must commit.**

### 3.2 Untracked — application / tests / scripts / config

| Path | Why it exists | Role | Class | Reason |
|------|---------------|------|-------|--------|
| `functions/src/finance/reverse-fund-transfer.ts` | Server callable: Admin, eligibility, atomic compensating entries, idempotency | App impl | **A** | Core Stage 5F.3 feature |
| `tests/unit/fund-transfer-reversal.test.ts` | Unit coverage for IDs, schema, permissions, same-day helper | Essential tests | **A** | Business-critical unit guards |
| `tests/unit/phase5f3-foundation-guards.test.ts` | Unit coverage for isolated bootstrap/restore safety guards | Essential tests | **A** | Protects emulator isolation invariants |
| `tests/integration/phase5f3-fund-transfer-reversal.emulator.test.ts` | Full emulator matrix (E-suite); loads credentials via loader | Essential tests | **A** | Primary backend acceptance suite |
| `scripts/lib/phase5f3-foundation-guards.mjs` | Host/identity/foundation skip/Admin repair planning | Test infra | **A** | Imported by bootstrap, restore, unit tests |
| `scripts/lib/phase5f3-emulator-credentials.mjs` | Fail-closed local/env credential loader | Test infra | **A** | Required by restore, bootstrap, integration suite |
| `scripts/restore-emulator-5f3-foundation.mjs` | Restore publication + 5F.2 balances + Admin Auth on isolated hosts | Test infra | **A** | Suite/UI foundation; invoked by bootstrap |
| `scripts/bootstrap-emulator-5f3-isolated.mjs` | Orchestrates isolated accept-port bootstrap | Test infra | **A** | Final verification workflow entry |
| `config/phase5f3-emulator.credentials.example.json` | Safe template (placeholders only) | Required config | **A** | Documents local credential setup without secrets |
| `firebase.5f3-accept.json` | Isolated Auth 9298 / Firestore 8382 / Functions 5003 | Required config | **A** | Final backend + UI verification profile |
| `firebase.5f3-accept-min.json` | Auth/Firestore-only alternate ports (9198/8282); no Functions | Unused by final workflow | **D** | Not referenced by bootstrap/suite/scripts; intermediate probe profile |
| `firebase.5f3-disposable.json` | Disposable alternate ports (9109/8181) | Unused by final workflow | **D** | Not referenced by final workflow; temporary alternate |

### 3.3 Untracked — Stage docs

| Path | Why it exists | Role | Class | Reason |
|------|---------------|------|-------|--------|
| `docs/PHASE_5F_3_COMPLETE_BACKEND_VERIFICATION_REPORT.md` | Two fresh isolated unfiltered suite runs, 22/22 | Final verification | **B** | Supersedes earlier backend “PASS WITH GAPS” |
| `docs/PHASE_5F_3_UI_VERIFICATION_REPORT.md` | UI01–UI14 PASS with screenshot refs | Final verification | **B** | Final UI acceptance evidence |
| `docs/PHASE_5F_3_FINAL_ACCEPTANCE_AUDIT.md` | Cross-check architecture vs code vs evidence | Final acceptance | **B** | Stage acceptance summary |
| `docs/PHASE_5F_3_GIT_READINESS_REPORT.md` | Credential hygiene readiness | Hygiene evidence | **B** | Documents safe-commit exclusions |
| `docs/PHASE_5F_3_FINAL_GIT_CHANGE_AUDIT.md` | This audit | Final commit guidance | **B** | Necessity classification for staging |
| `docs/PHASE_5F_3_FIRST_ISOLATED_BOOTSTRAP_REPORT.md` | First successful isolated bootstrap | Bootstrap evidence | **B** | Proves isolated foundation path |
| `docs/PHASE_5F_3_BOOTSTRAP_SAFETY_CORRECTIONS.md` | Hardening of bootstrap/restore after audit | Safety trail | **B** | Explains why current scripts are safe |
| `docs/PHASE_5F_3_UI_ADMIN_AUTH_DIAGNOSIS.md` | Auth recovery before UI matrix | Intermediate | **C** | Useful context; summarized in UI report |
| `docs/PHASE_5F_3_BOOTSTRAP_SAFETY_AUDIT.md` | Pre-correction safety review | Intermediate | **C** | Superseded for “current state” by corrections + first bootstrap |
| `docs/PHASE_5F_3_ISOLATED_BOOTSTRAP_REVIEW.md` | Pre-execution bootstrap design review | Intermediate | **C** | Historical; contains narrative emulator password strings |
| `docs/PHASE_5F_3_FINAL_VERIFICATION_REPORT.md` | Earlier 2026-11-26 “PASS WITH GAPS” | Intermediate | **C** | Explicitly superseded for acceptance by complete backend + UI reports |

### 3.4 Untracked — evidence screenshots / balances

| Path | Why it exists | Role | Class | Reason |
|------|---------------|------|-------|--------|
| `docs/evidence/phase5f3_final_balances.json` | Post-suite balance/publication snapshot | Primary evidence | **B** | Referenced by acceptance/backend reports; no secrets |
| `docs/evidence/phase5f3_ui_admin_access_ok.png` | Admin shell connected | Primary UI evidence | **B** | Cited by acceptance/UI trail |
| `docs/evidence/phase5f3_ui_ver_desktop_reverse_form.png` | UI01 form evidence | Primary UI evidence | **B** | Cited by UI verification report |
| `docs/evidence/phase5f3_ui_ver_mobile_reverse_form.png` | Mobile form | Primary UI evidence | **B** | Cited |
| `docs/evidence/phase5f3_ui_ver_desktop_reversed.png` | Post-reverse desktop | Primary UI evidence | **B** | Cited |
| `docs/evidence/phase5f3_ui_ver_insuff_balance_toast.png` | UI08 | Primary UI evidence | **B** | Cited |
| `docs/evidence/phase5f3_ui_ver_cashbook_en.png` | Cashbook EN | Primary UI evidence | **B** | Cited |
| `docs/evidence/phase5f3_ui_ver_cashbook_hi.png` | Cashbook HI | Primary UI evidence | **B** | Cited |
| `docs/evidence/phase5f3_ui_ver_staff_no_reverse.png` | Staff gate | Primary UI evidence | **B** | Cited |
| `docs/evidence/phase5f3_accept_desktop_form.png` | Earlier accept-pass screenshot | Intermediate | **C** | Distinct hash from `ui_ver_*`; redundant for acceptance if `ui_ver_*` committed |
| `docs/evidence/phase5f3_accept_desktop_reversed.png` | Earlier accept-pass screenshot | Intermediate | **C** | Same |
| `docs/evidence/phase5f3_ui_desktop_reverse_form.png` | Pre-`ui_ver` capture | Intermediate | **C** | Superseded by `ui_ver_desktop_reverse_form.png` |
| `docs/evidence/phase5f3_ui_mobile_390x844_reversed.png` | Pre-`ui_ver` mobile | Intermediate | **C** | Superseded by mobile `ui_ver_*` set |

### 3.5 Untracked — `docs/review/phase5f3/`

| Path | Why it exists | Role | Class | Reason |
|------|---------------|------|-------|--------|
| `docs/review/phase5f3/README.md` | Index for independent review package | Review packaging | **C** | Optional archive index |
| `docs/review/phase5f3/TEST_MATRIX_MAPPING.md` | E01–E50 mapping notes | Review packaging | **C** | Useful; not required to run product |
| `docs/review/phase5f3/RESTORATION_AUDIT.md` | Restore impact analysis | Review packaging | **C** | Useful historical review |
| `docs/review/phase5f3/01_backend.patch` | Snapshot diff for reviewers | Temporary review | **D** | Superseded by live tree; not source of truth |
| `docs/review/phase5f3/02_shared_logic.patch` | Snapshot diff | Temporary review | **D** | Same |
| `docs/review/phase5f3/03_tests.patch` | Snapshot diff (passwords redacted) | Temporary review | **D** | Stale vs live loader-based suite |
| `docs/review/phase5f3/04_restore_and_evidence.patch` | Snapshot diff | Temporary review | **D** | Live restore script has diverged substantially |
| `docs/review/phase5f3/05_ui.patch` | Snapshot diff | Temporary review | **D** | Same |
| `docs/review/phase5f3/sources/reverse-fund-transfer.ts` | Frozen source copy | Temporary review | **D** | Hash mismatch vs live (`17777` vs `26688` bytes) |
| `docs/review/phase5f3/sources/phase5f3-fund-transfer-reversal.emulator.test.ts` | Frozen suite copy (placeholders) | Temporary review | **D** | Stale; live suite uses credential loader |
| `docs/review/phase5f3/sources/restore-emulator-5f3-foundation.mjs` | Early restore snapshot | Temporary review | **D** | Still defaults to `8081`/`9099`; live script refuses default ports |

### 3.6 Present locally but not in `git status` (ignored)

| Path | Class | Reason |
|------|-------|--------|
| `config/phase5f3-emulator.credentials.local.json` | **D** (keep local) | Real emulator Auth passwords; **gitignored**; never force-add |
| `docs/evidence/_5f3_ui_fixtures.json` | **D** (keep local) | Ephemeral UI fixture dump; passwords omitted; **gitignored** |
| `firebase.restore-probe.json` | **D** (keep local) | Local probe leftover; **gitignored**; unused by final workflow |
| `.env.local` | **D** (keep local) | Local env including admin/client secrets; already ignored |

### 3.7 E — Investigate

| Item | Why E | Recommended resolution |
|------|-------|------------------------|
| Whether optional **C** intermediate docs/screenshots should land in the same docs commit as **B** finals | Preference / repo noise, not safety | Prefer commit **B** first; add **C** only if the owner wants the full historical trail |
| Whether `docs/PHASE_5F_3_ARCHITECTURE.md` header should later be updated from “Implementation not authorized” | Documentation consistency, not commit exclusion | Commit as-is (**B**); optional follow-up edit after merge, not a blocker |

No **E** paths block staging of **A**/**B**.

---

## 4. Duplication and redundancy findings

| Finding | Detail | Git recommendation |
|---------|--------|--------------------|
| Superseded verification report | `PHASE_5F_3_FINAL_VERIFICATION_REPORT.md` (“PASS WITH GAPS”) superseded by complete backend + UI reports | Optional (**C**) only |
| Intermediate bootstrap trail | Safety audit + isolated review precede corrections + first bootstrap success | Optional (**C**) |
| Early vs final UI screenshots | `accept_*` / early `ui_*` are **not** byte-identical to `ui_ver_*`, but acceptance cites `ui_ver_*` | Commit `ui_ver_*` (**B**); early shots optional (**C**) |
| Review package vs live tree | Review `sources/*` hashes **do not match** live implementation/tests/restore | Do **not** commit patches/sources (**D**); mapping markdown optional (**C**) |
| Unused Firebase profiles | `firebase.5f3-accept-min.json`, `firebase.5f3-disposable.json`, ignored `firebase.restore-probe.json` | Do **not** commit (**D**) |
| Scripts still referenced | Bootstrap → restore → guards + credentials loader; unit tests read bootstrap/restore source; integration suite imports credentials loader | All live scripts/libs **A** — do not exclude |

**Do not delete anything.** Classification is commit necessity only.

---

## 5. Implementation dependency check (before excluding any source)

| Candidate | Depends on it? | Exclude? |
|-----------|----------------|----------|
| `reverse-fund-transfer.ts` | Exported from `index.ts`; exercised by emulator suite | **No** |
| Shared models/rules/schemas | Imported by reverse callable, UI, unit tests | **No** |
| `create-fund-transfer.ts` get fields | UI detail/status after reverse | **No** |
| `client.ts` port env | UI verification on accept ports | **No** |
| Bootstrap / restore / guards / credentials | Final verification workflow + unit guards + suite | **No** |
| `firebase.5f3-accept.json` | Documented + port-aligned with bootstrap constants | **No** |
| `firebase.5f3-accept-min.json` / `disposable` | **Not** imported or spawned by scripts/tests | **Yes (D)** |
| Review patches/sources | Not imported by app or tests | **Yes (D)** |
| Local credentials / fixtures / restore-probe | Local-only; ignored | **Yes (D)** |

Earlier-stage modifications that remain in this tree are still Stage 5F.3-related (no orphan Phase 4/5F.2 product edits found in the dirty set).

---

## 6. Credential and security audit

### 6.1 Safe to commit (verified)

| Path | Finding |
|------|---------|
| `config/phase5f3-emulator.credentials.example.json` | Placeholders only (`REPLACE_WITH_…`) |
| `scripts/lib/phase5f3-emulator-credentials.mjs` | Loader only; no hardcoded passwords |
| Live restore/bootstrap/integration suite | Passwords loaded via loader / env; **no** `Admin@123` / `Staff@123` literals in those candidate product/test files |
| `firebase.5f3-*.json` | Ports/rules only; no secrets |
| `docs/evidence/phase5f3_final_balances.json` | Account IDs + balances + publication ids; no passwords/keys |
| Review `03_tests.patch` + review suite source | Password literals replaced with `<LOCAL_EMULATOR_*_PASSWORD>` placeholders |

### 6.2 Must remain local / excluded

| Path | Finding |
|------|---------|
| `config/phase5f3-emulator.credentials.local.json` | Contains real emulator Auth password fields (exists; **gitignored**) |
| `docs/evidence/_5f3_ui_fixtures.json` | Local fixture dump; password fields removed; still local-only (**gitignored**) |
| `firebase.restore-probe.json` | Local probe config (**gitignored**) |
| `.env.local` | Local secrets (**gitignored**) |

**Never force-add ignored credential paths.**

### 6.3 Narrative password mentions in docs (not executable secrets)

These markdown reports still **mention** historical emulator password strings in narrative tables:

- `docs/PHASE_5F_3_ISOLATED_BOOTSTRAP_REVIEW.md`
- `docs/PHASE_5F_3_BOOTSTRAP_SAFETY_AUDIT.md`
- `docs/PHASE_5F_3_FINAL_ACCEPTANCE_AUDIT.md` (describes pre-hygiene state)
- `docs/PHASE_5F_3_GIT_READINESS_REPORT.md` (describes findings/corrections)

They are documentation of what was used during verification, not credential stores. Classification remains **B/C** as above. Optional future scrub is hygiene, not a staging blocker for **A** files.

### 6.4 Out of Stage 5F.3 dirty-tree scope (noted)

Prior-phase **already tracked** emulator tests may still hardcode emulator passwords. That is separate repo hygiene, not introduced by this Stage 5F.3 dirty set’s new suite (which uses the loader).

### 6.5 Production secrets

No Firebase Admin private keys, service-account JSON, or live API keys found in Stage 5F.3 candidate commit paths.

---

## 7. Exact classification lists

### 7.1 A — Must commit

```text
.gitignore
functions/src/finance/create-fund-transfer.ts
functions/src/finance/reverse-fund-transfer.ts
functions/src/index.ts
shared/models/finance.ts
shared/rules/hisab-date.ts
shared/rules/permissions.ts
shared/schemas/finance-hisab.ts
src/i18n/en.ts
src/i18n/hi.ts
src/modules/finance/FundTransferDetailPage.tsx
src/modules/finance/HisabCashbookPage.tsx
src/modules/finance/MainHisabPage.tsx
src/services/api/finance-hisab.ts
src/services/firebase/client.ts
config/phase5f3-emulator.credentials.example.json
firebase.5f3-accept.json
scripts/bootstrap-emulator-5f3-isolated.mjs
scripts/restore-emulator-5f3-foundation.mjs
scripts/lib/phase5f3-emulator-credentials.mjs
scripts/lib/phase5f3-foundation-guards.mjs
tests/integration/phase5f3-fund-transfer-reversal.emulator.test.ts
tests/unit/fund-transfer-reversal.test.ts
tests/unit/phase5f3-foundation-guards.test.ts
```

### 7.2 B — Recommended commit

```text
docs/PHASE_5F_3_ARCHITECTURE.md
docs/PHASE_5_MASTER_ARCHITECTURE.md
docs/PHASE_5F_3_COMPLETE_BACKEND_VERIFICATION_REPORT.md
docs/PHASE_5F_3_UI_VERIFICATION_REPORT.md
docs/PHASE_5F_3_FINAL_ACCEPTANCE_AUDIT.md
docs/PHASE_5F_3_GIT_READINESS_REPORT.md
docs/PHASE_5F_3_FINAL_GIT_CHANGE_AUDIT.md
docs/PHASE_5F_3_FIRST_ISOLATED_BOOTSTRAP_REPORT.md
docs/PHASE_5F_3_BOOTSTRAP_SAFETY_CORRECTIONS.md
docs/evidence/phase5f3_final_balances.json
docs/evidence/phase5f3_ui_admin_access_ok.png
docs/evidence/phase5f3_ui_ver_desktop_reverse_form.png
docs/evidence/phase5f3_ui_ver_mobile_reverse_form.png
docs/evidence/phase5f3_ui_ver_desktop_reversed.png
docs/evidence/phase5f3_ui_ver_insuff_balance_toast.png
docs/evidence/phase5f3_ui_ver_cashbook_en.png
docs/evidence/phase5f3_ui_ver_cashbook_hi.png
docs/evidence/phase5f3_ui_ver_staff_no_reverse.png
```

### 7.3 C — Optional

```text
docs/PHASE_5F_3_UI_ADMIN_AUTH_DIAGNOSIS.md
docs/PHASE_5F_3_BOOTSTRAP_SAFETY_AUDIT.md
docs/PHASE_5F_3_ISOLATED_BOOTSTRAP_REVIEW.md
docs/PHASE_5F_3_FINAL_VERIFICATION_REPORT.md
docs/evidence/phase5f3_accept_desktop_form.png
docs/evidence/phase5f3_accept_desktop_reversed.png
docs/evidence/phase5f3_ui_desktop_reverse_form.png
docs/evidence/phase5f3_ui_mobile_390x844_reversed.png
docs/review/phase5f3/README.md
docs/review/phase5f3/TEST_MATRIX_MAPPING.md
docs/review/phase5f3/RESTORATION_AUDIT.md
```

### 7.4 D — Do not commit

```text
config/phase5f3-emulator.credentials.local.json
docs/evidence/_5f3_ui_fixtures.json
firebase.restore-probe.json
.env.local
firebase.5f3-accept-min.json
firebase.5f3-disposable.json
docs/review/phase5f3/01_backend.patch
docs/review/phase5f3/02_shared_logic.patch
docs/review/phase5f3/03_tests.patch
docs/review/phase5f3/04_restore_and_evidence.patch
docs/review/phase5f3/05_ui.patch
docs/review/phase5f3/sources/reverse-fund-transfer.ts
docs/review/phase5f3/sources/phase5f3-fund-transfer-reversal.emulator.test.ts
docs/review/phase5f3/sources/restore-emulator-5f3-foundation.mjs
```

### 7.5 E — Further investigation (non-blocking)

```text
(none blocking)
# Preference only: whether C paths share the docs commit; whether architecture header status text is updated later
```

### 7.6 Keep locally, exclude from Git

1. `config/phase5f3-emulator.credentials.local.json`
2. `docs/evidence/_5f3_ui_fixtures.json`
3. `firebase.restore-probe.json`
4. `.env.local`
5. Any future dumps that reintroduce Auth passwords, tokens, or refresh tokens

### 7.7 Unrelated changes to handle separately

**None found** in the current dirty working tree. All modified tracked product files are Stage 5F.3 reversal-related. Unused Firebase JSON profiles and review snapshots are Stage 5F.3 *temporary artifacts*, not separate feature work requiring a different branch.

---

## 8. Proposed commit structure

Prefer three commits (implementation / test infra / docs+evidence). Do **not** create these commits until the user explicitly requests them.

### Commit 1 — Application implementation

**Message intent:** Add Admin same-day fund transfer reversal (callable, shared rules, UI).

**Exact files:**

```text
functions/src/finance/reverse-fund-transfer.ts
functions/src/finance/create-fund-transfer.ts
functions/src/index.ts
shared/models/finance.ts
shared/rules/hisab-date.ts
shared/rules/permissions.ts
shared/schemas/finance-hisab.ts
src/services/api/finance-hisab.ts
src/modules/finance/FundTransferDetailPage.tsx
src/modules/finance/HisabCashbookPage.tsx
src/modules/finance/MainHisabPage.tsx
src/i18n/en.ts
src/i18n/hi.ts
src/services/firebase/client.ts
```

### Commit 2 — Test infrastructure and credential hygiene

**Message intent:** Add isolated emulator bootstrap/restore, Stage 5F.3 suites, and local-credential loading.

**Exact files:**

```text
.gitignore
config/phase5f3-emulator.credentials.example.json
firebase.5f3-accept.json
scripts/bootstrap-emulator-5f3-isolated.mjs
scripts/restore-emulator-5f3-foundation.mjs
scripts/lib/phase5f3-emulator-credentials.mjs
scripts/lib/phase5f3-foundation-guards.mjs
tests/integration/phase5f3-fund-transfer-reversal.emulator.test.ts
tests/unit/fund-transfer-reversal.test.ts
tests/unit/phase5f3-foundation-guards.test.ts
```

### Commit 3 — Architecture and final verification evidence

**Message intent:** Record Stage 5F.3 architecture amendment and final verification/acceptance evidence.

**Exact files:**

```text
docs/PHASE_5F_3_ARCHITECTURE.md
docs/PHASE_5_MASTER_ARCHITECTURE.md
docs/PHASE_5F_3_COMPLETE_BACKEND_VERIFICATION_REPORT.md
docs/PHASE_5F_3_UI_VERIFICATION_REPORT.md
docs/PHASE_5F_3_FINAL_ACCEPTANCE_AUDIT.md
docs/PHASE_5F_3_GIT_READINESS_REPORT.md
docs/PHASE_5F_3_FINAL_GIT_CHANGE_AUDIT.md
docs/PHASE_5F_3_FIRST_ISOLATED_BOOTSTRAP_REPORT.md
docs/PHASE_5F_3_BOOTSTRAP_SAFETY_CORRECTIONS.md
docs/evidence/phase5f3_final_balances.json
docs/evidence/phase5f3_ui_admin_access_ok.png
docs/evidence/phase5f3_ui_ver_desktop_reverse_form.png
docs/evidence/phase5f3_ui_ver_mobile_reverse_form.png
docs/evidence/phase5f3_ui_ver_desktop_reversed.png
docs/evidence/phase5f3_ui_ver_insuff_balance_toast.png
docs/evidence/phase5f3_ui_ver_cashbook_en.png
docs/evidence/phase5f3_ui_ver_cashbook_hi.png
docs/evidence/phase5f3_ui_ver_staff_no_reverse.png
```

### Optional Commit 4 — Historical trail (only if owner wants full archive)

**Exact files (all class C):**

```text
docs/PHASE_5F_3_UI_ADMIN_AUTH_DIAGNOSIS.md
docs/PHASE_5F_3_BOOTSTRAP_SAFETY_AUDIT.md
docs/PHASE_5F_3_ISOLATED_BOOTSTRAP_REVIEW.md
docs/PHASE_5F_3_FINAL_VERIFICATION_REPORT.md
docs/evidence/phase5f3_accept_desktop_form.png
docs/evidence/phase5f3_accept_desktop_reversed.png
docs/evidence/phase5f3_ui_desktop_reverse_form.png
docs/evidence/phase5f3_ui_mobile_390x844_reversed.png
docs/review/phase5f3/README.md
docs/review/phase5f3/TEST_MATRIX_MAPPING.md
docs/review/phase5f3/RESTORATION_AUDIT.md
```

---

## 9. Staging safety checklist (when the user later requests commit)

1. Stage only **A** + **B** (and optionally **C**) paths listed above.
2. Confirm ignored paths stay untracked:  
   `git check-ignore -v config/phase5f3-emulator.credentials.local.json docs/evidence/_5f3_ui_fixtures.json firebase.restore-probe.json .env.local`
3. Do **not** `git add -f` any ignored credential/fixture file.
4. Do **not** stage `firebase.5f3-accept-min.json`, `firebase.5f3-disposable.json`, or `docs/review/phase5f3/**/*.patch` / `sources/*`.
5. Re-run `git status` and confirm no unexpected paths.

---

## 10. Final statements

- **Working tree is safe to prepare for staging** of Stage 5F.3, provided **D** paths and ignored locals are excluded.
- **Must exclude:** local credentials, `_5f3_ui_fixtures.json`, `firebase.restore-probe.json`, `.env.local`, unused `firebase.5f3-accept-min.json` / `firebase.5f3-disposable.json`, and stale `docs/review/phase5f3` patches/source snapshots.
- **Unrelated product changes remaining:** **None.**
- **Implementation files that should not be committed:** **None.** Every inspected application/shared/functions/UI change is required for Stage 5F.3 fund transfer reversal.
- **Stricter than the prior git-readiness report:** this audit classifies unused alternate Firebase profiles and review patches/sources as **D**, and treats early screenshots / intermediate reports as **C** rather than required.

**STOP.** No staging, modification (beyond this report), deletion, or commit was performed.
`)
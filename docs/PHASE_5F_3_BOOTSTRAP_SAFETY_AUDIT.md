# Stage 5F.3 — Isolated Bootstrap Safety Audit

**Audit type:** Read-only code review  
**Audited:** 2026-11-29 (Asia/Kolkata)  
**Scripts executed:** none  
**Emulators started:** none  
**Data modified:** none  

**Files inspected:**
- `scripts/bootstrap-emulator-5f3-isolated.mjs`
- `scripts/restore-emulator-5f3-foundation.mjs`
- `docs/PHASE_5F_3_ISOLATED_BOOTSTRAP_REVIEW.md`
- `firebase.5f3-accept.json`
- Suite dependencies in `tests/integration/phase5f3-fund-transfer-reversal.emulator.test.ts`

**Verdict (audit-time):** Conditionally safe to execute against a **fresh** isolated emulator that was started from `firebase.5f3-accept.json`, provided the operator does not pass `--allow-default-emulator` and does not point any other process at production. Not unconditionally safe for every polluted/non-empty isolated dataset without `--force`, and several residual risks remain (listed below).

**Correction status (2026-11-29):** The five primary risks in §6 items 1–5 (and §7) were addressed in code. See `docs/PHASE_5F_3_BOOTSTRAP_SAFETY_CORRECTIONS.md`. Live bootstrap/restore still has not been executed after those corrections.

---

## 1. Execution path (traced)

### Bootstrap → restore

1. `bootstrap-emulator-5f3-isolated.mjs` hardcodes:
   - Project `hisab-9d3e4` (L21)
   - Firestore `127.0.0.1:8382` (L22)
   - Auth `127.0.0.1:9298` (L23)
   - Functions `127.0.0.1:5003` (L24)
   - Hub `4408` (L25)
2. It TCP-probes Firestore and Auth (L178–179), then Functions and hub (L180–187). Failure exits without calling restore.
3. `runRestore()` (L84–116) spawns:
   - `node scripts/restore-emulator-5f3-foundation.mjs` [+ `--force` if requested]
   - with env overrides after `...process.env`:
     - `HISAB_RESTORE_FIRESTORE_HOST=127.0.0.1:8382`
     - `HISAB_RESTORE_AUTH_HOST=127.0.0.1:9298`
     - `FIRESTORE_EMULATOR_HOST=127.0.0.1:8382`
     - `FIREBASE_AUTH_EMULATOR_HOST=127.0.0.1:9298`
     - `GOOGLE_CLOUD_PROJECT` / `GCLOUD_PROJECT=hisab-9d3e4`
     - `NO_GCE_CHECK=true`  
   Explicit keys override any parent env values of the same name.
4. Restore validates hosts (L43–82, L87–107), loads evidence, seeds Auth, optionally writes foundation docs, verifies sign-in.
5. Bootstrap then re-verifies Admin password sign-in against hardcoded `9298` (L64–81, L194) and re-reads Firestore via Admin SDK with `FIRESTORE_EMULATOR_HOST=8382` (L119–175, L195).

### Emulator config alignment

`firebase.5f3-accept.json` L13–18 matches the bootstrap constants: Auth 9298, Firestore 8382, Functions 5003, hub 4408. Bootstrap does **not** start the emulator and does **not** parse this JSON at runtime; it only assumes the operator started that config.

---

## 2. Target isolation checks

| Check | Result | Evidence |
|-------|--------|----------|
| Firestore restricted to `127.0.0.1:8382` via bootstrap | **PASS** | Hardcoded L22; forced into child env L95–97 |
| Auth restricted to `127.0.0.1:9298` via bootstrap | **PASS** | Hardcoded L23; forced L96–98 |
| Functions restricted to `127.0.0.1:5003` | **PASS (listen check only)** | Bootstrap fails if not listening L180–184; restore does not call Functions |
| Project ID must be `hisab-9d3e4` | **PASS** | Bootstrap L21, L93–94; restore `PROJECT_ID` L31 and requireLocalEmulator L99–106 |
| Config intended: `firebase.5f3-accept.json` | **PASS with operator dependency** | Documented L10; ports match JSON; not enforced in code |
| Missing restore host vars → immediate fail | **PASS** | restore `localHost` L44–47 |
| Default ports `8081`/`9099`/`5001` rejected | **PASS unless bypass flag** | restore L32, L53–56 |
| Non-`127.0.0.1` hosts rejected | **PASS** | restore L49–50 |
| Silent fallback to default hosts | **PASS (removed)** | No default host assignment; hosts required |
| Silent redirect to another project | **PASS for project ID** | Mismatch of `GCLOUD_PROJECT` / `GOOGLE_CLOUD_PROJECT` fails L99–106 |
| Production Firebase endpoints | **PASS if emulator env sticks** | Hosts must be local emulator; Admin SDK uses `FIRESTORE_EMULATOR_HOST` / `FIREBASE_AUTH_EMULATOR_HOST` L81–82 |

### Isolation bypasses / unsafe conditions

1. **`--allow-default-emulator` on restore** (`restore` L30, L53–56) re-enables `8081`/`9099`/`5001`. Bootstrap never adds this flag (L86–87 only forwards `--force`). Direct restore invocation with that flag is unsafe for this acceptance path. **Do not use it.**
2. **Direct restore without bootstrap** can target any `127.0.0.1` port that is not banned (e.g. `8181`). Isolation to `8382`/`9298` is guaranteed only when using the bootstrap orchestrator (or manually setting those exact hosts).
3. **TCP listen checks are not protocol checks** (bootstrap L37–52). Any process accepting TCP on `8382`/`9298`/`5003`/`4408` satisfies the probe. A wrong service on those ports is not detected.
4. **Parent `...process.env` spread** (bootstrap L91) is overridden for the critical host/project keys, so a polluted parent env for those keys is not a bypass. Unrelated env vars still pass through (low risk).
5. Classic Admin SDK risk remains in theory if emulator env vars were unset; these scripts set them before `initializeApp` / child spawn. No code path unsets them after validation.

---

## 3. Authentication safety

| Check | Result | Evidence |
|-------|--------|----------|
| Admin email | `919876543210@users.hisab.internal` | restore L34; bootstrap L26; suite L274 |
| Password | `Admin@123` | restore L35; bootstrap L27; suite L274 |
| Created only where Auth emulator host points | **PASS when hosts are isolated** | `getAuth()` after `FIREBASE_AUTH_EMULATOR_HOST` set; sign-in URL uses that host L232–234 / bootstrap L65–66 |
| Password not in production config / deploy settings | **PASS for deploy configs reviewed** | Appears in test/scripts/docs only; not in `firebase.5f3-accept.json`. Still committed in repo source |
| Admin role claim set | **PASS** | `setCustomUserClaims(..., { role: 'admin', name })` L214, L225 |
| Password sign-in verified | **PASS** | restore L232–249 before skip/restore return; bootstrap L64–81 after restore |
| Does not alter production/default-emulator users when hosts are isolated | **PASS** | Mutations go to emulator Auth/Firestore indicated by env |
| Repeated execution user consistency | **CONDITIONAL** | Existing user: claims refreshed, profile merged, **password not reset** (L212–216). If password was changed, sign-in verification fails clearly |

`users/{uid}` is merged with `role: 'admin'`, `status: 'active'` (L191–206). Suite Admin callables do not require this doc; it is still useful and consistent.

---

## 4. Financial foundation restoration

### Writes (restore only; when not skipped)

| Write | Mode | Lines |
|-------|------|-------|
| `settings/agency` | `set(..., { merge: true })` | L318–340 |
| `financePublication/current` | `set` (full) | L342–346 |
| `financialOpeningGate/default` | `set` (full) | L347–353 |
| `openingSessions/{session}` | `set(..., { merge: true })` | L354–365 |
| `financialBalances/{id}` (each evidence row) | `set` (full doc) | L367–378 |
| `users/{adminUid}` | `set(..., { merge: true })` | L191–206 |

No `financialLedger` deletes. No artificial `sale_collection` seed (L380). Evidence JSON files are read-only inputs (L84–85, L254–255).

### Consistency checks

| Check | Result |
|-------|--------|
| Publication session/generation from 5.0 + 5F.2 evidence cross-checked | **PASS** L143–161 |
| Receiving accounts from 5F.2 balance rows | **PASS** L305–311 |
| Gate + session written with same session/gen | **PASS** L347–365 |
| Balance docs match evidence amounts (post-write) | **PASS** L388–392, L411–412 |
| Immutable ledger history overwritten/deleted | **PASS (not done)** |
| Skip path without `--force` when session/gen match and balances non-empty | **RISK** — does **not** re-validate balance amounts before skip (L179–181) |
| Bootstrap post-check exact total `640000` | **FAIL / gap** — only asserts `configuredTotal > 0` (bootstrap L162) |
| Bootstrap post-check gate document | **FAIL / gap** — `financialOpeningGate/default` not re-read in `verifyFoundation` |
| Deterministic repeat on fresh empty emulator | **PASS** |
| Deterministic repeat on polluted matching-session dataset without `--force` | **RISK** — skip may leave wrong balances |

### Sufficiency for complete Stage 5F.3 suite `beforeAll`

| Dependency | Covered by bootstrap/restore? |
|------------|-------------------------------|
| Admin email/password sign-in | Yes |
| Admin `role` claim | Yes |
| Publication session/gen constants | Yes |
| Agency cash/bank/upi active agency-owned | Yes (forced `active: true`) |
| Positive configured balances | Yes (from 5F.2 evidence) |
| Gate `published` | Written by restore; not re-verified by bootstrap |
| `getMainHisabDashboard` callable | Requires Functions emulator up (bootstrap listen check) + Admin token |
| Admin2 / staff users | Created by suite itself |
| Inventory baseline | Suite creates temporary markers; empty inventory OK |
| Prior transfer history | Not required |

Overall: **sufficient for a fresh isolated foundation**, assuming Functions is up and gate write succeeded.

---

## 5. Failure behavior

| Condition | Behavior |
|-----------|----------|
| Required isolated port not listening | Bootstrap `fail` before restore (L55–60, L182–186) |
| Emulator not running | Same |
| Missing `HISAB_RESTORE_*` (direct restore) | Immediate `fail` L44–47 |
| Incorrect project ID in env | Restore `fail` L99–106 |
| Auth create/ensure succeeds, Firestore writes fail later | Process exits non-zero; Auth user may remain on **that** Auth emulator; no host fallback |
| Partial Firestore restore (crash mid-balance loop) | Partial docs possible; next run without `--force`: if publication exists and some balances exist with matching session → **skip** may hide incomplete/wrong amounts; with mismatched/empty combination → fail asking for `--force` |
| Publication marker mismatch after write | Added to `missingPrerequisites`; exit 1 L413–417, L451–453 |
| Receiving account / cash-bank-upi missing | exit 1 L420–421 |
| Balance amount mismatch after write | exit 1 L411–412 |
| Fallback to another environment on failure | **Not observed** in code paths |

Occupied port: bootstrap only checks that the target port accepts connections. It does not detect “port occupied by the wrong process” beyond “something is listening.”

---

## 6. Risks summary

1. **Skip-without-amount-validation:** ~~Matching publication + any non-empty balances skips rewrite~~ → **CORRECTED** via `evaluateFoundationSkip` (exact balances, gate, session, accounts).
2. **Bootstrap total check is weak:** ~~`> 0`~~ → **CORRECTED** — exact evidence `totalConfiguredBalancePaise` (640000 paise).
3. **Gate not verified in bootstrap post-check.** → **CORRECTED** — gate + opening session re-read and verified.
4. **`--allow-default-emulator` bypass** → **CORRECTED** — rejected by bootstrap and restore; not forwardable.
5. **TCP probe ≠ service identity.** → **CORRECTED (practical)** — hub `/emulators` + Auth config + Functions identity checks; residual process-identity limitation remains.
6. **Existing Auth user password not rotated** → **CORRECTED** — isolated Auth password probe + reset when sign-in fails.
7. **`settings/agency` merge** can retain unexpected prior fields on a polluted emulator. *(remaining)*
8. **Test password committed in repo** (already used by the suite); acceptable for emulator-only, not a production secret store, but still visible in source. *(remaining)*
9. **Operator must start the correct emulator config**; hub identity now checks ports/project alignment, but the operator still starts the process. *(partially mitigated)*
10. **No transactional multi-doc commit** for foundation writes; partial failure is possible. *(remaining)*

None of these redirect to production when the isolated bootstrap path is used as written. Details: `docs/PHASE_5F_3_BOOTSTRAP_SAFETY_CORRECTIONS.md`.

---

## 7. Required corrections before calling it fully hardened

**Implemented** in the Bootstrap Safety Corrections stage (see `docs/PHASE_5F_3_BOOTSTRAP_SAFETY_CORRECTIONS.md`):

1. Skip path verifies each expected balance amount, gate `state === 'published'`, session linkage, accounts, and evidence total — or refuses skip.
2. Bootstrap `verifyFoundation` asserts exact configured total from evidence and reads `financialOpeningGate/default` + opening session.
3. Isolated bootstrap hardcodes and identity-checks `8382`/`9298`/`5003`/`4408` + project `hisab-9d3e4`.
4. `--allow-default-emulator` is rejected on acceptance bootstrap and restore; documented as forbidden.
5. Existing Admin on isolated Auth: password sign-in probe; reset credentials when needed; verify admin claim and sign-in.

Live bootstrap after these corrections has **not** been executed in the corrections stage.

---

## 8. Safe-to-execute assessment

| Scenario | Safe? |
|----------|-------|
| Fresh isolated emulator from `firebase.5f3-accept.json`, then `node scripts/bootstrap-emulator-5f3-isolated.mjs` (no `--allow-default-emulator`) | **Yes, conditionally** — isolation and Auth/foundation path are sound on code review |
| Re-run without `--force` on already-bootstrapped matching session with unknown balance drift | **Not fully safe** — skip risk |
| Direct restore with `--allow-default-emulator` | **No** for this acceptance goal |
| Any run without emulator hosts / against production | **Blocked by host checks** when following these scripts |

**Complete suite fixture readiness after a successful fresh bootstrap:** Yes for documented `beforeAll` dependencies, subject to Functions remaining up and gate write succeeding.

---

## 9. Recommended execution commands (do not execute in this audit)

```powershell
# 1) Start isolated emulators (separate terminal)
$env:NO_GCE_CHECK='true'
Set-Location "d:\Project\Agency HIsab"
& node "C:\Users\ancha\AppData\Roaming\npm\node_modules\firebase-tools\lib\bin\firebase.js" `
  -c "D:\Project\Agency HIsab\firebase.5f3-accept.json" `
  emulators:start --only auth,functions,firestore --project hisab-9d3e4

# 2) After "All emulators ready"
$env:NO_GCE_CHECK='true'
Set-Location "d:\Project\Agency HIsab"
node scripts/bootstrap-emulator-5f3-isolated.mjs

# 3) Later full suite (separate authorization)
$env:NO_GCE_CHECK='true'
$env:HISAB_FIRESTORE_EMULATOR_HOST='127.0.0.1:8382'
$env:HISAB_AUTH_EMULATOR_HOST='127.0.0.1:9298'
$env:HISAB_FUNCTIONS_EMULATOR_HOST='127.0.0.1:5003'
npx vitest run --config vitest.rules.config.ts tests/integration/phase5f3-fund-transfer-reversal.emulator.test.ts
```

Do **not** pass `--allow-default-emulator`.  
Do **not** use ports `8081`, `9099`, or `5001`.

---

## 10. Stop

No bootstrap, restore, test, deploy, or data mutation was performed during this audit. Only this report file was written.

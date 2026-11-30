# Stage 5F.3 — Isolated Emulator Bootstrap Review

**Captured:** 2026-11-29 (Asia/Kolkata)  
**Status:** Bootstrap procedure prepared. **Not executed.**

## 1. Why the unfiltered suite cannot start on a fresh emulator

`tests/integration/phase5f3-fund-transfer-reversal.emulator.test.ts` `beforeAll` does the following before any `it(...)` runs:

1. Signs in as `919876543210@users.hisab.internal` / `Admin@123` against the Auth emulator.
2. Asserts `financePublication/current` session `9b618b21-824a-4d16-934f-c93754447648` and generation `gen_mws7ampa_mnapjzo9`.
3. Reads `settings/agency.receivingAccounts` and requires active agency-owned **cash**, **bank**, and **upi**.
4. Sums configured `financialBalances`.
5. Calls `getMainHisabDashboard` with the Admin token and asserts `today === todayHisabBusinessDate()`.
6. Creates suite-owned Admin2 and staff users for later cases.

A fresh Auth/Firestore emulator has none of items 1–4, so sign-in fails with `EMAIL_NOT_FOUND` and Vitest skips every test.

The suite creates Admin2/staff itself. It does **not** seed the primary Admin, publication, agency config, or balances.

## 2. Exact initialization dependencies

### Environment (suite import-time)

| Variable | Isolated value required |
|----------|-------------------------|
| `HISAB_FIRESTORE_EMULATOR_HOST` | `127.0.0.1:8382` |
| `HISAB_AUTH_EMULATOR_HOST` | `127.0.0.1:9298` |
| `HISAB_FUNCTIONS_EMULATOR_HOST` | `127.0.0.1:5003` |
| `NO_GCE_CHECK` | `true` recommended |

Defaults in the suite file are `8081` / `9099` / `5001`. Those must never be used for isolated acceptance.

### Auth

| Item | Value / finding |
|------|-----------------|
| Email | `919876543210@users.hisab.internal` |
| Password | `Admin@123` |
| Method | Auth emulator email/password REST (`accounts:signInWithPassword`) |
| Required UID | **No fixed UID.** Suite accepts any UID returned by sign-in. |
| Custom claims | `role: 'admin'` (and optional `name`) |
| `users/{uid}` | **Not required for Admin callables.** `requireAdmin` and Admin `requirePermission` paths use the Auth token role only. Staff paths do require `users/{uid}`. |
| Creation process in repo | Documented in `scripts/restore-emulator-5f3-foundation.mjs` (`ensureAuthUsers`) and historically used by emulator restores. Production bootstrap uses phone mapping via `scripts/bootstrap-admin.mjs` and `.env.local`; that is a different path. |

Authorization for reverse:

- `reverseFundTransfer` → `requireAdmin` → `context.auth.token.role === 'admin'`.
- `getMainHisabDashboard` → `requirePermission(..., 'finance.viewBalances')` → Admin token role short-circuits without reading Firestore profile.

### Firestore documents required before `beforeAll` succeeds

| Path | Purpose |
|------|---------|
| `settings/agency` | Receiving accounts (cash/bank/upi agency-owned, active), timezone, `financialOpeningDate`, payment methods |
| `financePublication/current` | `publishedSessionId`, `publishedGenerationId` |
| `financialOpeningGate/default` | `state: 'published'`, session pointer (needed by reverse callable, not only `beforeAll`) |
| `openingSessions/{sessionId}` | Published session metadata |
| `financialBalances/{accountId}` | One doc per receiving account with matching publication pointers and `balancePaise` |

### Not required as pre-seeded content

| Item | Why |
|------|-----|
| Prior fund-transfer transactions | Tests create their own |
| `sale_collection` ledger rows | Count may be zero; E26 checks stability |
| Inventory docs | E27/E28 create a temporary marker themselves |
| Admin2 / staff Auth users | Created in `beforeAll` |
| Fixed Admin UID matching Phase 5.0 `createdBy` | Not asserted by the suite |

### Evidence sources for foundation

| File | Used for |
|------|----------|
| `docs/evidence/phase5_0_published_opening_emulator.json` | Session/generation IDs, opening date, fence/epoch |
| `docs/evidence/phase5f2_final_balances.json` | Receiving-account ids/names/kinds/ownership and `balancePaise` totals |
| `docs/evidence/phase5f3_final_balances.json` | Post-run snapshot only; **not** a bootstrap input |

Copying balance JSON alone is insufficient. The suite also needs Auth Admin + publication + gate + opening session + agency settings.

## 3. Restore script findings (before / after this preparation)

### Gaps found in the previous restore behavior

1. Silent fallback to `127.0.0.1:8081` and `127.0.0.1:9099` when restore host env vars were unset.
2. Did not refuse default ports by default.
3. Seeded Auth Admin and claims, but did not write `users/{uid}` and did not verify password sign-in.
4. Could be pointed at the wrong emulator if env was already set inconsistently.
5. Did not assert active cash/bank/upi presence after restore.

### Corrections made in this task

`scripts/restore-emulator-5f3-foundation.mjs`:

- Requires explicit `HISAB_RESTORE_FIRESTORE_HOST` and `HISAB_RESTORE_AUTH_HOST` (no silent default ports).
- Refuses ports `8081`, `9099`, `5001` unless `--allow-default-emulator` is passed.
- Refuses mismatched pre-set `FIRESTORE_EMULATOR_HOST` / `FIREBASE_AUTH_EMULATOR_HOST`.
- Verifies `GCLOUD_PROJECT` / `GOOGLE_CLOUD_PROJECT` = `hisab-9d3e4`.
- Ensures Admin Auth user, custom claims, and `users/{uid}` admin profile.
- Verifies Admin password sign-in against the targeted Auth emulator.
- After restore, asserts active agency-owned cash/bank/upi accounts exist.
- Still refuses silent overwrite of a non-matching non-empty dataset without `--force`.
- Still does **not** create artificial `sale_collection` ledger lines.
- Still does **not** delete evidence files or production data.

New orchestrator:

`scripts/bootstrap-emulator-5f3-isolated.mjs`

- Hardcodes isolated ports only (`8382` / `9298` / `5003` / hub `4408`).
- Requires those ports to be listening before running.
- Invokes the restore script with isolated env vars only.
- Re-verifies Admin sign-in and publication/accounts/balances.
- Never falls back to default ports.

## 4. Eventual isolated bootstrap commands (do not run yet)

### A. Start a fresh isolated emulator

Use the Node CLI entrypoint (PowerShell `firebase.ps1` previously failed to apply `-c` in this environment):

```powershell
$env:NO_GCE_CHECK='true'
Set-Location "d:\Project\Agency HIsab"
& node "C:\Users\ancha\AppData\Roaming\npm\node_modules\firebase-tools\lib\bin\firebase.js" `
  -c "D:\Project\Agency HIsab\firebase.5f3-accept.json" `
  emulators:start --only auth,functions,firestore --project hisab-9d3e4
```

Wait for `All emulators ready`.

Confirm listeners: `8382`, `9298`, `5003`, `4408`.

### B. Bootstrap foundation (not executed in this task)

```powershell
$env:NO_GCE_CHECK='true'
Set-Location "d:\Project\Agency HIsab"
node scripts/bootstrap-emulator-5f3-isolated.mjs
```

Fresh empty emulator: no `--force`.  
Intentional overwrite of matching/non-matching isolated data: add `--force`.

Equivalent direct restore (also not executed here):

```powershell
$env:NO_GCE_CHECK='true'
$env:GOOGLE_CLOUD_PROJECT='hisab-9d3e4'
$env:GCLOUD_PROJECT='hisab-9d3e4'
$env:HISAB_RESTORE_FIRESTORE_HOST='127.0.0.1:8382'
$env:HISAB_RESTORE_AUTH_HOST='127.0.0.1:9298'
$env:FIRESTORE_EMULATOR_HOST='127.0.0.1:8382'
$env:FIREBASE_AUTH_EMULATOR_HOST='127.0.0.1:9298'
node scripts/restore-emulator-5f3-foundation.mjs
```

### C. Later full suite (out of scope for this task)

```powershell
$env:NO_GCE_CHECK='true'
$env:HISAB_FIRESTORE_EMULATOR_HOST='127.0.0.1:8382'
$env:HISAB_AUTH_EMULATOR_HOST='127.0.0.1:9298'
$env:HISAB_FUNCTIONS_EMULATOR_HOST='127.0.0.1:5003'
npx vitest run --config vitest.rules.config.ts tests/integration/phase5f3-fund-transfer-reversal.emulator.test.ts
```

No `-t` filter.

## 5. Safety checks that prevent default-emulator / production access

| Check | Behavior |
|-------|----------|
| Host must be `127.0.0.1:<port>` | Non-local hosts refused |
| Ports `8081` / `9099` / `5001` | Refused unless `--allow-default-emulator` |
| Explicit restore host env required | No silent fallback |
| Pre-set mismatched emulator env | Refused |
| Project ID | Must be `hisab-9d3e4` |
| Isolated bootstrap | Hardcoded isolated ports only |
| No emulator hosts | Admin SDK would hit production; scripts refuse / require emulator hosts |
| Evidence files | Read-only inputs; not rewritten by bootstrap |
| Immutable ledgers | Bootstrap does not delete ledger history; does not seed fake sale collections |

## 6. Remaining unknowns / blockers

1. **Bootstrap and restore were not executed** in this task. Live sign-in and foundation verification remain unproven until the next authorized run.
2. PowerShell `firebase` shim may ignore `-c`; use the `node .../firebase.js` entrypoint for isolated starts.
3. Functions emulator warns that other services (database/hosting/pubsub/storage) are not emulated. This suite’s callables use Auth + Firestore only; still do not start Functions without those two emulators.
4. Primary Admin UID will be newly generated on a fresh Auth emulator. That is acceptable for the suite. It will not match historical Phase 5.0 `createdBy` UIDs in evidence JSON, and the suite does not require that match.
5. `scripts/bootstrap-admin.mjs` defaults to the default emulator and reads `.env.local`. Do **not** use it for isolated 5F.3 acceptance; use the isolated bootstrap path above.
6. Whether a later UI acceptance pass needs additional seeded UI users beyond Admin is outside this backend bootstrap scope.

## 7. Files changed

- `scripts/restore-emulator-5f3-foundation.mjs` — isolated-safe host requirements, default-port refusal, Admin profile + sign-in verification, cash/bank/upi post-checks
- `scripts/bootstrap-emulator-5f3-isolated.mjs` — **created**; isolated-only orchestrator
- `docs/PHASE_5F_3_ISOLATED_BOOTSTRAP_REVIEW.md` — **created**; this report

No application accounting code, tests, evidence files, architecture docs, or production configuration were modified. Bootstrap was not run. The test suite was not run.

# Stage 5F.3 — First Isolated Bootstrap Report

**Executed:** 2026-11-29 (Asia/Kolkata)  
**Outcome:** **SUCCESS**  
**Vitest suite:** not run  
**UI verification:** not run  
**Production / default emulator:** not touched  

---

## Exact outcome

Isolated Auth / Functions / Firestore were started from `firebase.5f3-accept.json` on project `hisab-9d3e4` at ports `9298` / `5003` / `8382` (hub `4408`).  
`node scripts/bootstrap-emulator-5f3-isolated.mjs` exited **0**.  
Independent post-read verification confirmed Admin sign-in, admin claim, agency accounts, publication, gate, opening session, and every expected balance (**640000** paise total).  
Emulator ports were confirmed down after shutdown. Published evidence file hashes were unchanged.

---

## 1. Pre-start isolation

| Port | Service | Status before start |
|------|---------|---------------------|
| 8382 | Firestore | **FREE** |
| 9298 | Auth | **FREE** |
| 5003 | Functions | **FREE** |
| 4408 | Hub | **FREE** |
| 4508 | Logging (config) | **FREE** |

No unidentified processes were killed before start.  
Default ports `8081` / `9099` / `5001` were not used.  
`--allow-default-emulator` was not passed.

---

## 2. Exact commands

### Start emulator

```powershell
$env:NO_GCE_CHECK='true'
$env:GOOGLE_CLOUD_PROJECT='hisab-9d3e4'
$env:GCLOUD_PROJECT='hisab-9d3e4'
Set-Location "d:\Project\Agency HIsab"
node "C:\Users\ancha\AppData\Roaming\npm\node_modules\firebase-tools\lib\bin\firebase.js" `
  -c "D:\Project\Agency HIsab\firebase.5f3-accept.json" `
  emulators:start --only auth,functions,firestore --project hisab-9d3e4
```

### Bootstrap

```powershell
$env:NO_GCE_CHECK='true'
Set-Location "d:\Project\Agency HIsab"
node scripts/bootstrap-emulator-5f3-isolated.mjs
```

(No extra host args; bootstrap hardcodes isolated hosts and spawns restore with `HISAB_RESTORE_*` / emulator env set to `8382` / `9298`.)

### Independent verification (temporary one-shot; not retained)

Re-read Auth + Firestore against `127.0.0.1:9298` / `127.0.0.1:8382` using `evaluateFoundationSkip` and Admin password sign-in. Exit code **0**.

### Shutdown

Parent emulator shell was stopped; remaining identified listeners (`node` Auth/Functions/hub and `java` Firestore) on the isolated ports were then stopped. All of `8382`, `9298`, `5003`, `4408`, `4508`, `9150`, `8230` confirmed **DOWN**.

---

## 3. Emulator project and ports

| Item | Value |
|------|-------|
| Config | `firebase.5f3-accept.json` |
| Project | `hisab-9d3e4` |
| Authentication | `127.0.0.1:9298` |
| Functions | `127.0.0.1:5003` |
| Firestore | `127.0.0.1:8382` |
| Hub | `127.0.0.1:4408` |
| Startup result | `All emulators ready` |
| Identity guards | Hub hosts matched; Auth config HTTP 200; Functions root HTTP 404 (accepted as emulator Express identity) |

---

## 4. Bootstrap output and exit code

**Exit code:** `0`

### Restore child report (excerpt)

- `restored: true`, `forced: false`, `skipped: false`
- Emulator: Firestore `127.0.0.1:8382`, Auth `127.0.0.1:9298`, project `hisab-9d3e4`
- Publication session `9b618b21-824a-4d16-934f-c93754447648`
- Publication generation `gen_mws7ampa_mnapjzo9`
- Gate `published` / activeSessionId matching session
- Opening session `published` / generation matching
- `accountCount: 8`
- `totalConfiguredBalancePaise: 640000`
- Admin created: `919876543210@users.hisab.internal`, uid `OabqRP4LuyjdhNlXPcQ0WIV0ULEu`, sign-in ok
- `allowDefaultEmulator: false`

### Bootstrap orchestrator report (excerpt)

- Identity hub ok for `8382` / `9298` / `5003`
- Admin sign-in ok (same uid)
- Foundation post-check: publication, gate, opening session, 8 accounts, total `640000`, `balanceDocCount: 8`
- `allowDefaultEmulator: false`

---

## 5. Independent verification (not script exit alone)

| Check | Result |
|-------|--------|
| Admin password sign-in | **PASS** (`localId` `OabqRP4LuyjdhNlXPcQ0WIV0ULEu`) |
| Admin custom claim `role` | **PASS** (`admin`) |
| `users/{uid}` profile | **PASS** (`role: admin`, `status: active`, matching auth email) |
| Agency-owned cash / bank / UPI | **PASS** |
| `financePublication/current` session/gen | **PASS** |
| `financialOpeningGate/default` state + session | **PASS** (`published` + expected session) |
| `openingSessions/{session}` state/gen/date | **PASS** (`published`, expected gen, `2026-11-19`) |
| Every expected balance paise | **PASS** (8/8 match evidence) |
| Evidence total 640000 paise | **PASS** (expected = actual) |
| `evaluateFoundationSkip` | **PASS** (`ok: true`, `canSkip: true`, `problems: []`) |

### Balance matches (paise)

| Account | Expected | Actual |
|---------|----------|--------|
| `ra_1063acd8-…` (agency cash) | 352550 | 352550 |
| `ra_1e2b38c5-…` (third_party cash) | 0 | 0 |
| `ra_2c614f5d-…` (agency bank) | 86185 | 86185 |
| `ra_4e9554a8-…` (portal) | 0 | 0 |
| `ra_5a2c83d2-…` (agency cash) | 101165 | 101165 |
| `ra_5f44999c-…` (agency UPI) | 100000 | 100000 |
| `ra_94b230e3-…` (agency UPI) | 100 | 100 |
| `ra_b1371980-…` (third_party UPI) | 0 | 0 |
| **Total** | **640000** | **640000** |

---

## 6. Warnings

1. Firebase Tools: `It seems that you are running multiple instances of the emulator suite for project hisab-9d3e4.`  
   - Required isolated ports were **FREE** before start.  
   - Hub identity still reported the expected isolated hosts/ports.  
   - Treated as a tooling warning (possible stale suite lock), not a port conflict on `8382`/`9298`/`5003`/`4408`.
2. Functions: other emulators (database/hosting/pubsub/storage) not running — expected for `--only auth,functions,firestore`.
3. Functions: outdated `firebase-functions` package notice; Node version mismatch (package wants 20, host used 24).
4. `MetadataLookupWarning` / `ETIMEDOUT, ENOTFOUND` from Admin SDK metadata lookup (common with `NO_GCE_CHECK` on emulator). Did not fail bootstrap or verification.
5. Emulator UI disabled in config (expected).
6. Clean shutdown of the parent shell left child listeners briefly; identified leftover `node`/`java` on isolated ports were stopped and reconfirmed down.

---

## 7. Evidence file hashes (before / after)

Published evidence inputs used by restore (plus Stage 5F.3 final balances snapshot for completeness):

| File | SHA-256 before | SHA-256 after | Changed? |
|------|----------------|---------------|----------|
| `docs/evidence/phase5f2_final_balances.json` | `F1DDA8473B4413598361B6FA2252596289A34CFCC3AFEB36E828387E2A0DBA32` | same | **No** |
| `docs/evidence/phase5_0_published_opening_emulator.json` | `41FCF74A6F4DDBEE31ECEEFBC5A1345310AFBBA27A0887BC06E3D3E0DE125F80` | same | **No** |
| `docs/evidence/phase5f3_final_balances.json` | `13B7625560A3AB3242202B8AA47B5158C882A66721D1AFCB96A693C6F0C0CCD4` | same | **No** |

No published evidence files were modified.

---

## 8. Partial writes

None observed as failure. Foundation restore reported a full successful write (`restored: true`) and independent evaluator matched the complete expected foundation.

---

## 9. Stop condition compliance

| Action | Done? |
|--------|-------|
| Successful bootstrap verification | Yes |
| Stop isolated emulator | Yes (ports confirmed down) |
| Run Vitest suite | **No** |
| Start UI verification | **No** |
| Run restore separately | **No** (only via bootstrap spawn) |
| Deploy / modify production | **No** |

---

## 10. Next step (not executed)

Authorized Stage 5F.3 suite execution against a freshly bootstrapped isolated emulator would use:

```powershell
$env:NO_GCE_CHECK='true'
$env:HISAB_FIRESTORE_EMULATOR_HOST='127.0.0.1:8382'
$env:HISAB_AUTH_EMULATOR_HOST='127.0.0.1:9298'
$env:HISAB_FUNCTIONS_EMULATOR_HOST='127.0.0.1:5003'
# after starting firebase.5f3-accept.json and re-running bootstrap if the emulator was wiped
npx vitest run --config vitest.rules.config.ts tests/integration/phase5f3-fund-transfer-reversal.emulator.test.ts
```

Await explicit authorization before running that suite.

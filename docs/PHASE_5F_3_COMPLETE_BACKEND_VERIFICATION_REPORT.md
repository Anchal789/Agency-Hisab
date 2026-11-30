# Stage 5F.3 — Complete Backend Verification Report

**Executed:** 2026-11-29 (Asia/Kolkata)  
**Verdict:** **VERIFIED** — both independent fresh isolated runs passed the complete unfiltered suite (22/22 each).  
**UI verification:** not started  
**Implementation changes:** none  
**Production / default emulator:** not targeted  

---

## Acceptance summary

| Condition | Result |
|-----------|--------|
| Both independent runs complete | **Yes** |
| Both run entire suite without `-t` / name filter | **Yes** |
| All required tests pass | **Yes** (22/22 × 2) |
| No skips from setup/hook failures | **Yes** (0 skipped each run) |
| Both Vitest exits successful | **Yes** (exit 0) |
| Publication evidence unchanged | **Yes** (SHA-256 identical before/after) |

---

## Shared configuration (both runs)

| Item | Value |
|------|-------|
| Config | `firebase.5f3-accept.json` |
| Project | `hisab-9d3e4` |
| Firestore | `127.0.0.1:8382` |
| Auth | `127.0.0.1:9298` |
| Functions | `127.0.0.1:5003` |
| Hub | `127.0.0.1:4408` |
| Default ports `8081`/`9099`/`5001` | **Not used** |
| `--allow-default-emulator` | **Not used** |

### Environment variables for Vitest (both runs)

```
NO_GCE_CHECK=true
HISAB_FIRESTORE_EMULATOR_HOST=127.0.0.1:8382
HISAB_AUTH_EMULATOR_HOST=127.0.0.1:9298
HISAB_FUNCTIONS_EMULATOR_HOST=127.0.0.1:5003
```

### Vitest command (both runs, unfiltered)

```powershell
npx vitest run --config vitest.rules.config.ts tests/integration/phase5f3-fund-transfer-reversal.emulator.test.ts --reporter=verbose
```

### Emulator start command (both runs)

```powershell
$env:NO_GCE_CHECK='true'
$env:GOOGLE_CLOUD_PROJECT='hisab-9d3e4'
$env:GCLOUD_PROJECT='hisab-9d3e4'
node "C:\Users\ancha\AppData\Roaming\npm\node_modules\firebase-tools\lib\bin\firebase.js" `
  -c "D:\Project\Agency HIsab\firebase.5f3-accept.json" `
  emulators:start --only auth,functions,firestore --project hisab-9d3e4
```

### Bootstrap command (both runs)

```powershell
$env:NO_GCE_CHECK='true'
node scripts/bootstrap-emulator-5f3-isolated.mjs
```

---

## Evidence file hashes

| File | SHA-256 before | SHA-256 after | Changed? |
|------|----------------|---------------|----------|
| `docs/evidence/phase5f2_final_balances.json` | `F1DDA8473B4413598361B6FA2252596289A34CFCC3AFEB36E828387E2A0DBA32` | same | **No** |
| `docs/evidence/phase5_0_published_opening_emulator.json` | `41FCF74A6F4DDBEE31ECEEFBC5A1345310AFBBA27A0887BC06E3D3E0DE125F80` | same | **No** |
| `docs/evidence/phase5f3_final_balances.json` | `13B7625560A3AB3242202B8AA47B5158C882A66721D1AFCB96A693C6F0C0CCD4` | same | **No** |

---

## Run 1 — Fresh isolated instance

### Ports before start

All of `8382`, `9298`, `5003`, `4408`, `4508` were **FREE**.

### Emulator identity

- Startup: `All emulators ready`
- Hub identity: Firestore `127.0.0.1:8382`, Auth `127.0.0.1:9298`, Functions `127.0.0.1:5003`
- Auth config HTTP 200; Functions root HTTP 404 (accepted emulator identity)

### Bootstrap

- Exit: **0**
- `restored: true` (fresh empty foundation write)
- Admin uid: `nyjldpuSwAbGoJWjT14jAQSu4FKz` (created)
- Publication session `9b618b21-824a-4d16-934f-c93754447648` / gen `gen_mws7ampa_mnapjzo9`
- Gate `published`; total configured balance **640000** paise
- Independent verify: Admin sign-in + claim + profile + `evaluateFoundationSkip` **ok**

### Fresh dataset confirmation

New Auth Admin uid (`nyjldpu…`) after a stopped prior emulator; foundation restored with `restored: true` / `skipped: false`.

### Vitest results

| Metric | Value |
|--------|-------|
| Exit code | **0** |
| Duration (Vitest wall) | **61.66s** reported; PowerShell stopwatch **66167 ms** |
| Passed | **22** |
| Failed | **0** |
| Skipped | **0** |
| Total | **22** |
| Filter | **none** |

#### Every test name and result

| # | Test | Result | Duration |
|---|------|--------|----------|
| 1 | E01–E07 / E24 / E42 / E43 / E44 happy path accounting, cashbooks, audit | **PASS** | 31126ms |
| 2 | E08 / E21 / E22 / E32 / E33 / E42 idempotency behaviors | **PASS** | 771ms |
| 3 | E09 / E39 concurrent different keys → one success, one audit, one ledger pair | **PASS** | 5239ms |
| 4 | E10 insufficient destination balance rejects with no writes | **PASS** | 399ms |
| 5 | E11 / E30 / E34 / E35 inactive accounts still reverse when other checks pass | **PASS** | 290ms |
| 6 | E12 / E13 needsReconciliation blocks reverse | **PASS** | 602ms |
| 7 | E14–E18 / E40 unauthorized and schema rejects; staff cannot reuse Admin idempotency | **PASS** | 369ms |
| 8 | E19 / E20 / E36 / E37 / E38 ledger and id integrity | **PASS** | 978ms |
| 9 | original ledger rejects wrong transactionId, businessDate, and recordScope | **PASS** | 666ms |
| 10 | identical source and destination account IDs are rejected | **PASS** | 94ms |
| 11 | E25 / E31 / E41 / E48 same-day, midnight, future, and mismatch cases | **PASS** | 1201ms |
| 12 | E26–E29 / E04 conservation and non-effects; publication preserved | **PASS** | 334ms |
| 13 | E45 cross-Admin idempotency key reuse is rejected | **PASS** | 338ms |
| 14 | E46 / E47 publication and account-config failures | **PASS** | 358ms |
| 15 | E49 / E50 pointer mismatch and deterministic audit id | **PASS** | 484ms |
| 16 | incomplete replay state is rejected (missing tx / metadata / audit / bad idempotency) | **PASS** | 1211ms |
| 17 | E23 injected abort before write leaves no partial effects; same key retry succeeds | **PASS** | 485ms |
| 18 | E09 same-key concurrency yields one reversal and one idempotent replay | **PASS** | 1100ms |
| 19 | E34 inactive source only still reverses | **PASS** | 313ms |
| 20 | E35 inactive destination only still reverses | **PASS** | 283ms |
| 21 | E41 injectable clock immediately before and after Asia/Kolkata midnight | **PASS** | 443ms |
| 22 | E27 / E28 inventory and non-finance documents stay unchanged | **PASS** | 497ms |

### Warnings (Run 1)

- Admin SDK `MetadataLookupWarning` / `ETIMEDOUT, ENOTFOUND` (emulator metadata noise)
- Functions package / Node version notices at emulator start
- Possible Firebase “multiple instances” tooling warning with free ports (identity still matched isolated ports)

### Shutdown (Run 1)

Isolated listeners on `8382` / `9298` / `5003` / `4408` / `4508` / `9150` / `8230` confirmed **DOWN** before Run 2.

---

## Run 2 — Separate fresh isolated instance

### Ports before start

All of `8382`, `9298`, `5003`, `4408`, `4508` were **FREE** (confirmed in emulator start log).

### Emulator identity

- Startup: `All emulators ready`
- Hub identity matched isolated ports
- Auth config HTTP 200; Functions root HTTP 404

### Bootstrap

- Exit: **0**
- `restored: true` (fresh foundation; not a reuse of Run 1 memory)
- Admin uid: `JbGfYzwKfaohoMJVbcIHlCUDb3rb` (**different** from Run 1 → fresh Auth)
- Same publication session/gen; gate `published`; total **640000** paise
- Independent verify: Admin sign-in + claim + profile + evaluator **ok**

### Fresh dataset confirmation

Run 1 emulator fully stopped and ports cleared; Run 2 created a **new** Admin uid and restored foundation again (`restored: true`). Run 1 Firestore/Auth data was not reused.

### Vitest results

| Metric | Value |
|--------|-------|
| Exit code | **0** |
| Duration (Vitest wall) | **57.06s** reported; PowerShell stopwatch **60322 ms** |
| Passed | **22** |
| Failed | **0** |
| Skipped | **0** |
| Total | **22** |
| Filter | **none** |

#### Every test name and result

| # | Test | Result | Duration |
|---|------|--------|----------|
| 1 | E01–E07 / E24 / E42 / E43 / E44 happy path accounting, cashbooks, audit | **PASS** | 29860ms |
| 2 | E08 / E21 / E22 / E32 / E33 / E42 idempotency behaviors | **PASS** | 695ms |
| 3 | E09 / E39 concurrent different keys → one success, one audit, one ledger pair | **PASS** | 5360ms |
| 4 | E10 insufficient destination balance rejects with no writes | **PASS** | 429ms |
| 5 | E11 / E30 / E34 / E35 inactive accounts still reverse when other checks pass | **PASS** | 264ms |
| 6 | E12 / E13 needsReconciliation blocks reverse | **PASS** | 469ms |
| 7 | E14–E18 / E40 unauthorized and schema rejects; staff cannot reuse Admin idempotency | **PASS** | 311ms |
| 8 | E19 / E20 / E36 / E37 / E38 ledger and id integrity | **PASS** | 899ms |
| 9 | original ledger rejects wrong transactionId, businessDate, and recordScope | **PASS** | 567ms |
| 10 | identical source and destination account IDs are rejected | **PASS** | 76ms |
| 11 | E25 / E31 / E41 / E48 same-day, midnight, future, and mismatch cases | **PASS** | 1115ms |
| 12 | E26–E29 / E04 conservation and non-effects; publication preserved | **PASS** | 349ms |
| 13 | E45 cross-Admin idempotency key reuse is rejected | **PASS** | 281ms |
| 14 | E46 / E47 publication and account-config failures | **PASS** | 383ms |
| 15 | E49 / E50 pointer mismatch and deterministic audit id | **PASS** | 484ms |
| 16 | incomplete replay state is rejected (missing tx / metadata / audit / bad idempotency) | **PASS** | 1100ms |
| 17 | E23 injected abort before write leaves no partial effects; same key retry succeeds | **PASS** | 499ms |
| 18 | E09 same-key concurrency yields one reversal and one idempotent replay | **PASS** | 1167ms |
| 19 | E34 inactive source only still reverses | **PASS** | 266ms |
| 20 | E35 inactive destination only still reverses | **PASS** | 250ms |
| 21 | E41 injectable clock immediately before and after Asia/Kolkata midnight | **PASS** | 426ms |
| 22 | E27 / E28 inventory and non-finance documents stay unchanged | **PASS** | 412ms |

### Warnings (Run 2)

Same class as Run 1: Admin SDK metadata lookup noise; Functions package / Node version notices at emulator start.

### Shutdown (Run 2)

Isolated listeners confirmed **DOWN** after stop.

---

## Coverage checklist (executed in both runs)

| Requirement | Test case(s) executed | Run 1 | Run 2 |
|-------------|----------------------|-------|-------|
| Happy path, accounting, cashbooks, audit | E01–E07 / E24 / E42 / E43 / E44 … | PASS | PASS |
| Idempotency and replay | E08 / E21 / E22 / E32 / E33 / E42 … | PASS | PASS |
| Different-key concurrency | E09 / E39 concurrent different keys … | PASS | PASS |
| Same-key concurrency | E09 same-key concurrency … | PASS | PASS |
| Insufficient destination balance | E10 … | PASS | PASS |
| Inactive accounts | E11 / E30 / E34 / E35 …; E34 only; E35 only | PASS | PASS |
| Reconciliation restrictions | E12 / E13 … | PASS | PASS |
| Authorization and schema validation | E14–E18 / E40 … | PASS | PASS |
| Ledger and transaction integrity | E19 / E20 / E36 / E37 / E38 … | PASS | PASS |
| Original ledger validation | original ledger rejects wrong transactionId… | PASS | PASS |
| Same source/destination rejection | identical source and destination… | PASS | PASS |
| Same-day and midnight boundaries | E25 / E31 / E41 / E48 …; E41 injectable clock … | PASS | PASS |
| Conservation and publication preservation | E26–E29 / E04 … | PASS | PASS |
| Cross-Admin idempotency | E45 … | PASS | PASS |
| Configuration failures | E46 / E47 … | PASS | PASS |
| Pointer mismatch and deterministic audit IDs | E49 / E50 … | PASS | PASS |
| Incomplete replay state rejection | incomplete replay state is rejected … | PASS | PASS |
| Atomic failure and retry | E23 injected abort … | PASS | PASS |
| Inventory and non-finance non-effects | E27 / E28 … | PASS | PASS |

All checklist items **executed** (not merely present in source).

---

## Isolation confirmations

- Default emulator ports were never targeted.
- Production Firebase was not accessed or deployed.
- Each run used a separately started emulator after ports were free and prior instance stopped.
- Distinct Admin Auth UIDs prove Auth data was not shared across runs.
- Restore was invoked only via the isolated bootstrap workflow.

---

## Stop

Isolated emulators stopped. Complete backend verification report written.  
UI verification and further Phase 5 stages were **not** started.

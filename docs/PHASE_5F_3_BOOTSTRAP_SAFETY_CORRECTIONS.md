# Stage 5F.3 — Bootstrap Safety Corrections

**Date:** 2026-11-29 (Asia/Kolkata)  
**Scope:** Isolated bootstrap/restore scripts, focused unit tests, safety documentation only.  
**Not executed:** bootstrap, restore against emulators, emulator start/reset, complete Phase 5F.3 suite, production Firebase.

---

## Corrections overview

| Audit risk | Correction |
|------------|------------|
| 1. Skip on publication + non-empty balances | `evaluateFoundationSkip` requires exact session/generation, gate state + activeSessionId, opening session, every receiving account property, every balance paise + publication markers, and evidence total |
| 2. Weak post-restore / bootstrap verify | Restore and bootstrap re-read gate, opening session, publication, accounts, and balances; compare via the same evaluator against evidence |
| 3. TCP-only emulator identity | Bootstrap still TCP-probes, then requires hub `/emulators` host/port match, Auth `/emulator/v1/projects/{projectId}/config`, and Functions root identity |
| 4. Existing Admin password assumed | Isolated Auth: create if absent; password sign-in probe; reset password + claims on isolated Auth only; verify sign-in and role claim |
| 5. `--allow-default-emulator` bypass | Removed from acceptance path: both scripts exit 1 if the flag is present; bootstrap never forwards it; `assertIsolatedHosts` rejects `allowDefaultEmulator: true` |

Shared helpers live in `scripts/lib/phase5f3-foundation-guards.mjs`.

---

## 1. Publication skip path

**Implementation**

- `buildExpectedFoundation(evidence5f2, evidence5f0)` loads authoritative expected values.
- `totalConfiguredBalancePaise` is the sum of evidence `balances[].balancePaise` (must equal evidence `totalConfiguredBalancePaise` when present). That value is **640000 integer paise** across configured destinations — not a hardcoded “₹6,400” money UI assumption.
- Skip is allowed only when `evaluateFoundationSkip` returns `canSkip: true`.
- Otherwise restore fails closed (or requires `--force` on the intended isolated hosts).

**Tests:** incorrect generation; incorrect gate; incorrect balance; missing account; correctly prepared fixture skip.

---

## 2. Post-restoration gate and balance verification

**Implementation**

- After writes (or after a candidate skip), restore re-reads Firestore and runs `evaluateFoundationSkip`.
- Bootstrap `verifyFoundation` re-reads publication, gate, opening session, agency accounts, and balances, then runs the same evaluator.
- A successful write API response alone is insufficient.

**Tests:** covered by evaluator cases (gate/balance/account/generation). Live post-write I/O is not exercised in focused unit tests.

---

## 3. Emulator identity

**Implementation**

- Hosts must be `127.0.0.1` and must not use banned default ports `8081` / `9099` / `5001`.
- Isolated bootstrap requires exact accept ports (`8382` / `9298` / `5003` / `4408`) and project `hisab-9d3e4`.
- Hub JSON must report matching Firestore/Auth/Functions host:port.
- Auth config route and Functions root responses are checked for emulator-like identity; production-looking Auth HTML is rejected.
- No fallback to default emulator ports or production.

**Tests:** unexpected host; wrong project ID; hub mismatch; Auth production-like body; Functions Express 404 accepted.

**Limitation:** Identity checks prove the listening services respond like the Firebase Emulator Suite on the expected ports/project. They cannot cryptographically prove process binary identity.

---

## 4. Deterministic Admin test-user behavior

**Implementation (isolated Auth emulator only)**

1. Lookup by email.
2. If absent → create with expected password + admin claim + profile merge.
3. If present → password sign-in probe against isolated Auth host.
4. On failed sign-in → reset password on that Auth emulator; refresh admin claim.
5. On wrong role → set admin claim.
6. Re-verify claim + password sign-in; fail closed on incompatible identity (email mismatch / missing claim after repair).

**Tests:** plan create; plan password reset; plan role repair; `evaluateAdminUserState` wrong role.

**Limitation:** Live Auth create/reset/sign-in against a real emulator was not run in this correction stage.

---

## 5. Default-emulator bypass removal

**Acceptance path**

- `bootstrap-emulator-5f3-isolated.mjs` rejects `--allow-default-emulator` and never forwards it to restore.
- `restore-emulator-5f3-foundation.mjs` rejects `--allow-default-emulator` (exit 1). Default ports remain banned always.

**Development distinction**

- There is no remaining acceptance-safe way to target `8081`/`9099`/`5001` through these Stage 5F.3 scripts.
- Any future non-acceptance development restore must be a separate script/workflow, not an inherited flag on the acceptance bootstrap.

**Tests:** `assertIsolatedHosts` forbid; static source assertions that both scripts reject the flag and bootstrap does not forward it.

---

## Focused verification

```powershell
Set-Location "d:\Project\Agency HIsab"
npx vitest run tests/unit/phase5f3-foundation-guards.test.ts
```

Do **not** treat this as proof that the live isolated bootstrap succeeded.

---

## Remaining risks / untested behavior

1. Live hub/Auth/Functions identity against a running `firebase.5f3-accept.json` suite — not executed here.
2. Live Admin create/reset/sign-in on Auth emulator — not executed here.
3. Live foundation write + post-read against Firestore emulator — not executed here.
4. Partial mid-write crash still possible (writes are not one multi-doc transaction).
5. `settings/agency` merge can retain unexpected unrelated prior fields on a polluted emulator (balances/publication/gate are fully verified).
6. Operator must still start the correct emulator config before bootstrap.
7. Test Admin password remains in repo sources for emulator-only use.

---

## Eventual isolated bootstrap commands (do not run until authorized)

```powershell
# Terminal 1 — start isolated emulators
$env:NO_GCE_CHECK='true'
Set-Location "d:\Project\Agency HIsab"
& node "C:\Users\ancha\AppData\Roaming\npm\node_modules\firebase-tools\lib\bin\firebase.js" `
  -c "D:\Project\Agency HIsab\firebase.5f3-accept.json" `
  emulators:start --only auth,functions,firestore --project hisab-9d3e4

# Terminal 2 — after "All emulators ready"
$env:NO_GCE_CHECK='true'
Set-Location "d:\Project\Agency HIsab"
node scripts/bootstrap-emulator-5f3-isolated.mjs
# optional: node scripts/bootstrap-emulator-5f3-isolated.mjs --force
```

Do **not** pass `--allow-default-emulator`.  
Do **not** use ports `8081`, `9099`, or `5001`.

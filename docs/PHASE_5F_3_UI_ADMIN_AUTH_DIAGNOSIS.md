# Stage 5F.3 — UI Admin Authentication Diagnosis

**Date:** 2026-11-29 (Asia/Kolkata)  
**Outcome:** **RESOLVED** — Admin session authenticated; Main Hisab accessible.  
**UI01–UI14:** not started (stopped after auth fix, as required).

---

## Actual cause

The isolated Admin account was **valid**. The browser was **not** using a healthy Admin session.

1. Vite client logs showed `auth/invalid-refresh-token` while talking to Firestore.
2. That indicates **stale Firebase Auth persistence** from a previous Auth emulator instance (or prior session) after the isolated suite was restarted with empty Auth data.
3. With a bad refresh token, Firestore profile reads for `users/{uid}` fail.
4. `AuthProvider` then sets status `unprovisioned` (no usable agency profile/role).
5. Routing shows `/access-denied` with “This sign-in is not an agency account…”.

This was a **test-session / emulator-persistence mismatch**, not missing Admin claims on the bootstrap user, and not a wrong Vite emulator port configuration.

Authorization logic was **not** changed.

---

## Browser session (after correction)

| Field | Value |
|-------|--------|
| UID | `znoHtMK5xEqrdnpf0yehayeaXD2J` |
| Email | `919876543210@users.hisab.internal` |
| ID token claim `role` | `admin` |
| Matches bootstrap Admin | **Yes** (same UID/email as Auth emulator) |
| Page | `/hisab` — Administrator shell, Connected |

Sensitive tokens/passwords are not recorded here.

---

## Emulator endpoint verification (runtime)

Inspected via the live Vite page Firebase client:

| Service | Runtime target |
|---------|----------------|
| Project | `hisab-9d3e4` |
| Auth emulator | `http://127.0.0.1:9298` |
| Firestore emulator | `127.0.0.1:8382` |
| Functions emulator origin | `http://127.0.0.1:5003` |
| Default ports `9099`/`8081`/`5001` | **Not used** |
| Production Auth/Firestore | **Not used** |

Vite was started with:

`VITE_USE_EMULATORS=true`, `VITE_AUTH_EMULATOR_PORT=9298`, `VITE_FIRESTORE_EMULATOR_PORT=8382`, `VITE_FUNCTIONS_EMULATOR_PORT=5003`.

---

## Admin authorization inspection

| Check | Result |
|-------|--------|
| Auth emulator user `919876543210@users.hisab.internal` | Present |
| Custom claims | `{ role: "admin", name: "Administrator" }` |
| Firestore `users/{uid}` | Exists, `role: admin`, `status: active` |
| Frontend gate | Requires Auth user **and** parseable `users/{uid}` profile with role; claim role feeds `parseUserProfile` |
| Denial path | `unprovisioned` → `AccessDeniedPage` (`auth.provisionTitle` / `auth.provisionBody`) |

---

## Changes made

| Change | Scope |
|--------|-------|
| Cleared/replaced broken browser Auth session | Browser only |
| Signed in with isolated Admin phone `9876543210` (maps to verified Auth email) | Isolated Auth emulator only |
| Application authorization / accounting / production | **Unchanged** |

---

## Access verification

- No `/access-denied` page after login.
- Dashboard and **Hisab** load with Administrator identity.
- Status shows **Connected**.
- Frontend still on isolated emulator endpoints above.

**Screenshot:** `docs/evidence/phase5f3_ui_admin_access_ok.png`

---

## Stop

Stopped after successful Admin access. UI01–UI14 not executed in this task.

# Stage 5F.3 — UI Verification Report (UI01–UI14)

**Executed:** 2026-11-29 (Asia/Kolkata)  
**Verdict:** **PASS** — all UI01–UI14 cases executed with real browser interaction and passed.  
**Implementation changes:** none  
**Production / default emulator:** not used  

---

## Environment

| Item | Value |
|------|-------|
| App | `http://127.0.0.1:5173` (Vite) |
| Project | `hisab-9d3e4` |
| Auth | `127.0.0.1:9298` |
| Firestore | `127.0.0.1:8382` |
| Functions | `127.0.0.1:5003` |
| Admin session | `919876543210@users.hisab.internal` / claim `role: admin` / shell **Administrator** / **Connected** |
| Staff session | `919888877766@users.hisab.internal` / claim `role: staff` / shell **UI Staff** |
| Desktop viewport | 1366 × 768 |
| Mobile viewport | 390 × 844 (CDP device metrics) |
| Browser | Cursor IDE browser automation |

Confirmed before testing via live Firebase client runtime (not env files alone).

---

## Methodology

- **Primary:** automated real browser interaction (navigate, fill/click, DOM event validation, screenshots).
- **Not used as pass criteria alone:** source inspection, backend suite results, or static screenshots without interaction.
- Staff restriction tested with a **real staff login**, not by editing UI state.
- Isolated emulator test transfers only.

---

## Counts

| Result | Count |
|--------|-------|
| PASS | **14** |
| FAIL | **0** |
| BLOCKED | **0** |
| NOT TESTED | **0** |

---

## Test data IDs

| Purpose | Transaction / account |
|---------|------------------------|
| Eligible reverse (UI01, UI03–UI07, UI10–UI11, UI13–UI14) | `5338bfc3-af06-40be-99d0-dd8813e1cd7b` |
| Reversal id (after success) | `5338bfc3-af06-40be-99d0-dd8813e1cd7b_reversal` |
| Staff view (UI02) | `9487ee0f-214b-47d2-9202-8bee3ac7bfa8` |
| Historical / ineligible (UI09) | `e760e1f0-d1de-4892-8567-8f72f75def73` (`businessDate` `2026-11-28`) |
| Insufficient balance (UI08) | `f664e8b4-4b82-484a-9588-5de4888da3a7` |
| Inactive destination (allow reverse control) | `edd9d26d-fb30-4937-aa54-f615d6dc591d` |
| Source cash account | `ra_1063acd8-b3ab-4f33-ad3b-268454e31747` |
| Bank account | `ra_2c614f5d-2edb-41e0-829c-50c570301e43` |
| Staff phone (emulator-only) | `9888877766` |

Initial seed also created `3beec202-…` (insuff orig) and `ffa1f480-…` (inactive1). UI08 required a corrected drain fixture (`f664e8b4-…`) because later activity left enough destination balance on the first insuff transfer. UI09 required correcting `transactions/{id}.businessDate` after the seed wrote the wrong collection name.

---

## Exact UI01–UI14 results

### UI01 — Admin sees Reverse on eligible posted transfer
- **Preconditions:** Admin authenticated; transfer `5338bfc3-…` posted same-day.
- **Actions:** Opened transfer detail.
- **Expected:** Reverse action visible.
- **Actual:** **Reverse transfer** button visible; amount ₹25.00; From Anchal - Cash; To Bank.
- **Result:** **PASS**
- **Evidence:** `docs/evidence/phase5f3_ui_ver_desktop_reverse_form.png`

### UI02 — Staff never sees Reverse
- **Preconditions:** Signed out Admin; signed in real staff (`UI Staff`, claim `staff`) with `finance.transfer`.
- **Actions:** Opened posted transfer `9487ee0f-…`.
- **Expected:** No Reverse control; gated messaging.
- **Actual:** No Reverse button; message **Only an administrator can reverse a fund transfer.**
- **Result:** **PASS**
- **Evidence:** `docs/evidence/phase5f3_ui_ver_staff_no_reverse.png`

### UI03 — Reason mandatory before submit enabled
- **Actions:** Opened reverse form; empty reason / 2-char reason with checkbox + `REVERSE`.
- **Expected:** Confirm reverse disabled until reason length ≥ 3.
- **Actual:** Disabled for empty and 2-char; enabled at valid reason. `maxLength=500`; 500-char reason enables.
- **Result:** **PASS**

### UI04 — Explicit confirmation step required
- **Actions:** Valid reason + `REVERSE`, checkbox unchecked.
- **Expected:** Submit disabled.
- **Actual:** Disabled until checkbox checked.
- **Result:** **PASS**

### UI05 — Typed phrase must be exactly `REVERSE`
- **Actions:** Tried `reverse`, `REVERSE ` (trailing space), `REVERS`, then exact `REVERSE`.
- **Expected:** Only exact `REVERSE` enables submit.
- **Actual:** Wrong phrases keep submit disabled; exact enables.
- **Result:** **PASS**

### UI06 — Pending/disabled while in flight
- **Actions:** Submitted valid reverse; polled button during request.
- **Expected:** Submit disabled / loading while pending.
- **Actual:** Button became **Loading** and **disabled** during flight.
- **Result:** **PASS**

### UI07 — Success shows reversed state
- **Actions:** Completed reverse of `5338bfc3-…`.
- **Expected:** Status reversed + reversal id.
- **Actual:** Status **Reversed**; Reversal id `…_reversal`; reason shown; toast “Transfer reversed.”
- **Result:** **PASS**
- **Evidence:** `docs/evidence/phase5f3_ui_ver_desktop_reversed.png`

### UI08 — Insufficient balance error surfaced
- **Actions:** On `f664e8b4-…` (destination drained below amount), completed reverse form submit.
- **Expected:** Error toast/message; transfer remains posted.
- **Actual:** Toast **Insufficient balance in the destination to reverse this transfer. [400]**; status remained **Posted**; Reverse still available.
- **Result:** **PASS**
- **Evidence:** `docs/evidence/phase5f3_ui_ver_insuff_balance_toast.png` (form state; toast text captured live in browser)

### UI09 — Historical / ineligible messaging
- **Actions:** Opened `e760e1f0-…` with `businessDate` 2026-11-28.
- **Expected:** No Reverse; clear ineligible copy (no Historical Correction workflow offered).
- **Actual:** No Reverse button; **Only today’s transfers can be reversed here.**
- **Result:** **PASS**

### UI10 — Mobile layout usable (~390×844)
- **Actions:** Set mobile metrics 390×844; opened reverse form with preview/fields/actions.
- **Expected:** Confirm UI usable, not clipped into unusable state.
- **Actual:** Preview, reason, checkbox, phrase, Confirm reverse visible and usable.
- **Result:** **PASS**
- **Evidence:** `docs/evidence/phase5f3_ui_ver_mobile_reverse_form.png`

### UI11 — Already reversed: Reverse disabled
- **Actions:** Revisited successfully reversed transfer.
- **Expected:** Reverse not offered.
- **Actual:** Reverse button absent; **This transfer is already reversed.**
- **Result:** **PASS**
- **Evidence:** `docs/evidence/phase5f3_ui_ver_desktop_reversed.png`

### UI12 — New entry-class labels EN/HI
- **Actions:** Cashbook + Main Hisab in EN then HI.
- **Expected:** Distinct labels for reverse classes.
- **Actual:** EN: **Transfer reversal debit/credit**; HI: **स्थानांतरण उलट डेबिट/क्रेडिट** (distinct from forward transfer labels).
- **Result:** **PASS**
- **Evidence:** `docs/evidence/phase5f3_ui_ver_cashbook_en.png`, `docs/evidence/phase5f3_ui_ver_cashbook_hi.png`

### UI13 — Original remains visible as reversed; reversal separate
- **Actions:** Detail + cashbooks after reverse.
- **Expected:** Original remains with reversed status; compensating entries separate.
- **Actual:** Detail shows Reversed + reversal id; cash source shows Transfer out + Transfer reversal credit; bank shows Transfer in + Transfer reversal debit.
- **Result:** **PASS**

### UI14 — Reversal entries link to original/reversal detail
- **Actions:** Clicked bank cashbook **Transfer reversal debit** for `5338bfc3-…`.
- **Expected:** Opens original/reversal detail (not ordinary-only behavior).
- **Actual:** Navigated to `/hisab/transfers/5338bfc3-…` showing Reversed + reversal id.
- **Result:** **PASS**

### Additional approved-rule check (inactive destination)
Architecture D5 / user coverage: Reverse remained available for posted same-day transfer `edd9d26d-…` while Bank was inactive. Observed: Reverse visible. (Not a separate UI0x ID; recorded as supporting observation.)

---

## Screenshot evidence paths

| Path | Use |
|------|-----|
| `docs/evidence/phase5f3_ui_admin_access_ok.png` | Prior Admin access confirmation |
| `docs/evidence/phase5f3_ui_ver_desktop_reverse_form.png` | UI01 / preview / form (desktop) |
| `docs/evidence/phase5f3_ui_ver_mobile_reverse_form.png` | UI10 mobile form |
| `docs/evidence/phase5f3_ui_ver_desktop_reversed.png` | UI07 / UI11 |
| `docs/evidence/phase5f3_ui_ver_insuff_balance_toast.png` | UI08 context |
| `docs/evidence/phase5f3_ui_ver_cashbook_en.png` | UI12 EN / UI13 |
| `docs/evidence/phase5f3_ui_ver_cashbook_hi.png` | UI12 HI |
| `docs/evidence/phase5f3_ui_ver_staff_no_reverse.png` | UI02 |

---

## Defects

None that failed the UI01–UI14 matrix.

### Fixture notes (not product defects)
1. Initial UI seed wrote historical date to `financialTransactions` instead of `transactions`; corrected in isolated emulator before UI09.
2. First insuff transfer later gained enough destination balance due to subsequent activity; replaced with drained fixture `f664e8b4-…` for UI08.

---

## Limitations

- Mobile verification used CDP device metrics emulation (390×844), not a physical device.
- UI03–UI05 combinations were exercised through browser DOM input/change/click events on the live React form (not source-only).
- Emulator and Vite were left running after this report; no deploy performed.

---

## Isolation confirmation

- Default ports `8081` / `9099` / `5001` not used.
- Production Firebase not targeted.
- No application authorization or accounting logic changes.
- No published evidence files modified.

---

## Stop

UI01–UI14 verification complete. No fixes implemented. No further Phase 5 stage started.

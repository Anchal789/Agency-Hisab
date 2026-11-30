# Stage 5F.3 — Fund Transfer Reversal Architecture

**Document:** `docs/PHASE_5F_3_ARCHITECTURE.md`  
**Project:** Hisab — Miragpur Indane Gas Agency  
**Status:** Architecture decisions **approved** by product owner (2026-11-25). Master architecture amendment prepared but **not yet applied**. Implementation **not authorized**.  
**Created:** 2026-11-25  
**Updated:** 2026-11-25 (locked D1–D8 + mandatory clarifications; final review hardenings)  
**Scope:** Reverse previously posted ordinary fund transfers only  
**Authority:** `docs/PHASE_5_MASTER_ARCHITECTURE.md` remains authoritative until the owner explicitly applies the amendment in §14.3. This document does **not** silently override the master architecture.

**Do not implement until the product owner explicitly approves applying the master amendment and beginning Stage 5F.3 coding.**

---

## 0. Scope confirmation

### In scope

- Reverse an eligible posted ordinary fund transfer (`type: fund_transfer`).
- Atomic compensating debit + credit ledger lines.
- Preserve original transfer + original ledger entries.
- Permissions, audit, idempotency, duplicate-reversal protection.
- Balance and cashbook / Main Hisab consistency.
- Desktop and mobile reversal UI.
- Tests and verification plan.

### Strictly out of scope

- Owner contribution / loan / withdrawal / repayment.
- Portal funding or portal settlement.
- Financial approvals / rejection workflows.
- Customer payments, expenses, salary, accessories, New Connection, or other Phase 5 modules.
- Transfer charges / fees (not supported by Stage 5F.2).
- Changes to Phase 5.0 opening publish behavior or Stage 5F.1/5F.2 forward-transfer posting rules.
- **Historical Correction** (any phase) — past-dated transfers are **rejected** by this workflow; Historical Correction is **not** implemented in 5F.3.
- Production deploy, production data, emulator wipe of published opening evidence.

---

## 0.1 Locked owner decisions (D1–D8 + mandatory clarifications)

| ID | Decision | Locked value |
|----|----------|--------------|
| D1 | Who may reverse | **Admin only**. Staff with `finance.transfer` cannot reverse. |
| D2 | Date eligibility | **Same business day** in `Asia/Kolkata` only. Historical transfers **rejected**. (See §5.1 / §5.5 for businessDate **and** trusted `createdAt` same-day checks; D2 policy itself unchanged.) |
| D3 | Insufficient destination balance | **Block**. Never allow negative balances for transfer reversal. |
| D4 | Reconciliation | **Block** if either original source or destination `needsReconciliation`. |
| D5 | Inactive destinations | **Allow** reversal if all other checks pass. |
| D6 | Reversal business date | **Original** transfer `businessDate`. |
| D7 | Ledger classes | `fund_transfer_reversal_debit`, `fund_transfer_reversal_credit` |
| D8 | Confirmation phrase | Exact text **`REVERSE`** |

**Additional mandatory rules (locked):**

1. Reversal **reason is mandatory**.
2. Require an **explicit confirmation step** (UI) plus server `confirmPhrase: 'REVERSE'`.
3. Only Admin can reverse (reaffirms D1).
4. One original transfer → **at most one** successful reversal.
5. Server loads amount, source, and destination **only** from the original transaction. Never trust client-supplied financial values, business dates, or timestamps.
6. One **atomic** Firestore transaction for all reversal effects.
7. Preserve original transfer document financial fields and **all original ledger entries** unchanged (metadata-only update on original tx: status / reverse refs / reason / actor).
8. Check the **current** available balance of the original destination before reversing.
9. If later activity reduced that destination below the original amount, **reject**.
10. Reversal must **never** create revenue, expense, customer dues, inventory changes, or Godown transactions.
11. Historical transfers rejected here; Historical Correction is **outside** Stage 5F.3 and must not be implemented now.
12. Same-day eligibility (D2) requires **both** `original.businessDate === today` in `Asia/Kolkata` **and** the original’s trusted server `createdAt` falling within the current Asia/Kolkata business day (server-derived “now”; never client clocks).
13. Admin authorization and request-schema validation occur **before** any idempotent replay result is returned. Idempotency never bypasses authz.
14. Inactive destinations remain allowed (D5); lookup original accounts by **stored IDs including inactive**. Never use an active-only account query; never substitute another account.

---

## 1. Existing implementation findings

### 1.1 Forward fund transfer (Stage 5F.2) — verified facts

| Concern | Existing fact |
|---------|---------------|
| Callable | `createFundTransfer`, `getFundTransfer` in `functions/src/finance/create-fund-transfer.ts` |
| Export | Both exported from `functions/src/index.ts`. **No** `reverseFundTransfer`. |
| Permission create | `finance.transfer` via `requirePermission` (Admin always passes) |
| Permission read | `finance.viewBalances` for `getFundTransfer` |
| Shared rules | `shared/rules/fund-transfer.ts` — non-portal, active, ownership present, source ≠ destination |
| Schema | `createFundTransferSchema` / `getFundTransferSchema` in `shared/schemas/finance-hisab.ts` |
| Ledger IDs | `fundTransferOutLedgerId(txId)` → `{txId}_fund_transfer_out`; `fundTransferInLedgerId(txId)` → `{txId}_fund_transfer_in` |
| Entry classes used | `fund_transfer_out` (source **debit**), `fund_transfer_in` (destination **credit**) |
| Transaction doc | `transactions/{transactionId}` with fields below |
| Atomic boundary | Single `runTransaction`: idempotency, balances, both ledger lines, tx doc, audit, idempotency write |
| Overspend | Source balance must be ≥ amount; **no** negative allowed for ordinary transfer |
| Reconciliation | Blocks if either destination `needsReconciliation === true` |
| Publication | Both balances must match published session/generation |
| UI | `/hisab/transfer`, `/hisab/transfers/:transactionId` — detail page is **read-only** today |
| Main Hisab | Day activity links `fund_transfer_out` / `fund_transfer_in` to transfer detail |

### 1.2 Exact posted transfer document structure (as written today)

`transactions/{transactionId}` after successful `createFundTransfer`:

```text
type: 'fund_transfer'
status: 'posted'
approval: 'not_required'
businessDate: YYYY-MM-DD
timezone: 'Asia/Kolkata'
amountsPaise: { amountPaise: number }
financePayload: {
  sourceAccountId,
  destinationAccountId,
  sourceName,
  destinationName,
  note: string | null,
  outEntryId,   // {transactionId}_fund_transfer_out
  inEntryId,    // {transactionId}_fund_transfer_in
}
idempotencyKey: string
createdBy: uid
createdAt / updatedAt: server timestamps
reversedByTransactionId: null
reversalOf: null
```

### 1.3 Exact ledger lines (as written today)

| Entry ID | Account | Direction | Entry class | Amount |
|----------|---------|-----------|-------------|--------|
| `{txId}_fund_transfer_out` | source A | debit | `fund_transfer_out` | X |
| `{txId}_fund_transfer_in` | destination B | credit | `fund_transfer_in` | X |

Ledger docs already support `reversalOfEntryId`, `relatedTransactionId`, `idempotencyKey`, immutable `contentHash` (via `ledger-write.ts`).

Balance helper `commitBalanceDeltasInTx` currently auto-sets `needsReconciliation` when next balance &lt; 0 (reason default `godown_reversal_overdraw`). Stage 5F.3 **must not** reach that path: D3 blocks reverse when B would go negative.

### 1.4 Godown reverse pattern (reference only)

`reverseGodownSale`: Admin-only, same-day, mandatory reason + confirm phrase, compensating effects, original status → `reversed`. Transfer reverse reuses patterns only where locked above — not godown cutover/obligation rules.

### 1.5 Permissions inventory

Existing staff keys: `finance.viewBalances`, `finance.transfer`.  
**No** staff reverse key. Stage 5F.3 adds client helper `canReverseFundTransfer(role) => role === 'admin'` only. No new staff permission key.

### 1.6 Cashbook / Main Hisab reads (current vs required presentation)

Read paths serialize `entryClass` as strings and translate via i18n. Forward deep-links currently fire only for `fund_transfer_out` / `fund_transfer_in`.

**Required Stage 5F.3 presentation behavior (see §9.3):**

- Original transfer remains visible with **reversed** status.
- Reversal appears as a **separate compensating** transaction / ledger pair (not a mutation of the original lines).
- Reversal **debit** visible in the original destination cashbook; **credit** visible in the original source cashbook.
- Both reversal entries link to the original transfer / reversal detail.
- Main Hisab must **not** display the reversal as an unrelated new ordinary fund transfer.
- Distinct EN/HI labels for `fund_transfer_reversal_debit` and `fund_transfer_reversal_credit`.

### 1.7 Master architecture gap

§46 / T48 define forward transfer only. Compensating classes require explicit documentation. See §14.3 for the **prepared** amendment (not applied until owner orders it).

---

## 2. Exact reversal data model

### 2.1 Entry classes (locked D7)

| Entry class | Account | Direction | Meaning |
|-------------|---------|-----------|---------|
| `fund_transfer_reversal_debit` | Original destination **B** | **debit** | Unwind original `fund_transfer_in` |
| `fund_transfer_reversal_credit` | Original source **A** | **credit** | Unwind original `fund_transfer_out` |

Do not reuse forward classes for reverse lines.

### 2.2 Deterministic IDs

Given original transfer id `T`:

| Artifact | ID |
|----------|----|
| Reversal transaction | `{T}_reversal` |
| Compensating debit on B | `{T}_reversal_fund_transfer_reversal_debit` |
| Compensating credit on A | `{T}_reversal_fund_transfer_reversal_credit` |

Helpers (implementation phase) in `shared/models/finance.ts`:

- `fundTransferReversalTransactionId(originalTransactionId)`
- `fundTransferReversalDebitLedgerId(originalTransactionId)`
- `fundTransferReversalCreditLedgerId(originalTransactionId)`

### 2.3 Reversal transaction document

`transactions/{T}_reversal`:

```text
type: 'fund_transfer_reversal'
status: 'posted'
approval: 'not_required'
businessDate: <original.businessDate>   // locked D6
timezone: 'Asia/Kolkata'
amountsPaise: { amountPaise: X }        // X from original only
financePayload: {
  originalTransactionId: T,
  sourceAccountId: A,                   // from original
  destinationAccountId: B,              // from original
  sourceName, destinationName,          // display snapshot at reverse time
  reason: string,                       // mandatory
  debitEntryId,
  creditEntryId,
  originalOutEntryId,
  originalInEntryId,
}
idempotencyKey: string
createdBy: actorUid                     // Admin
createdAt / updatedAt: server timestamps
reversalOf: T
reversedByTransactionId: null
```

### 2.4 Original transfer metadata update

Update `transactions/{T}` **metadata only**:

```text
status: 'reversed'
reversedByTransactionId: '{T}_reversal'
reverseReason: string
reversedAt: serverTimestamp
reversedBy: actorUid
updatedAt: serverTimestamp
```

**Never mutate** original `financialLedger` docs. Compensating lines set `reversalOfEntryId` to the original out/in entry ids.

Follow live field name `reversedByTransactionId` (already written null by 5F.2), not the alternate `reversedBy` wording in older schema docs.

### 2.5 Balance effects

| Account | Delta |
|---------|-------|
| B (original destination) | −X |
| A (original source) | +X |

Total configured destination money unchanged. No revenue/expense/sale_collection/inventory/dues/Godown effects.

---

## 3. Exact callable Function contract

### 3.1 `reverseFundTransfer` (new)

**Region:** `asia-south1`  
**Auth:** `requireAdmin(context)`  
**Proposed file:** `functions/src/finance/reverse-fund-transfer.ts`

**Request:**

```text
{
  idempotencyKey: uuidLike,
  originalTransactionId: uuidLike,
  reason: string trim min 3 max 500,   // mandatory
  confirmPhrase: literal 'REVERSE',    // locked D8
}
```

Client must **not** send amount, sourceAccountId, destinationAccountId, businessDate, or timestamps as authorities. Server loads A, B, X, businessDate, and trusted `createdAt` from the original posted transfer / server clock.

**Pre-transaction gate (mandatory order):**

1. Authenticate and authorize Admin (`requireAdmin`). Unauthorized callers are rejected **even if** they present a previously successful idempotency key.
2. Validate request schema (including mandatory reason and `confirmPhrase: 'REVERSE'`).
3. Only then enter idempotency / Firestore transaction logic that may return a replay.

**Success response:**

```text
{
  ok: true,
  reused: boolean,
  originalTransactionId: T,
  reversalTransactionId: '{T}_reversal',
  amountPaise: X,
  businessDate: string,                // original businessDate
  sourceAccountId: A,
  destinationAccountId: B,
}
```

**Representative errors:**

| Condition | Code |
|-----------|------|
| Not Admin (including unauthorized idempotency replay attempt) | `permission-denied` |
| Bad schema / missing reason / wrong phrase | `invalid-argument` |
| Opening not published | `failed-precondition` |
| Original missing | `not-found` |
| Not `fund_transfer` / not `posted` | `failed-precondition` |
| Already reversed / second reverse | `failed-precondition` |
| businessDate ≠ today Asia/Kolkata | `failed-precondition` |
| Trusted `createdAt` not within today’s Asia/Kolkata business day | `failed-precondition` |
| B balance &lt; X | `failed-precondition` |
| A or B needsReconciliation | `failed-precondition` |
| Missing account by stored id / ownership mismatch / portal ownership | `failed-precondition` |
| Missing or incorrect original ledger entry (amount/account/class/direction) | `failed-precondition` |
| Publication mismatch / missing balances | `failed-precondition` |
| Same idempotency key + different reason or different originalTransactionId | abort / conflict (`already-exists` / `failed-precondition` per existing helper pattern) |
| Ledger hash conflict | `failed-precondition` |

### 3.2 `getFundTransfer` (additive only)

Extend response with `reversedByTransactionId`, `reverseReason` (and related reverse metadata) so the detail UI can show reversed state. Do not change create-transfer posting behavior.

### 3.3 No other new financial callables in 5F.3

---

## 4. Permission policy (locked D1)

| Actor | Create transfer | Reverse transfer |
|-------|-----------------|------------------|
| Admin | Yes | **Yes** |
| Staff with `finance.transfer` | Yes | **No** |
| Staff without `finance.transfer` | No | No |
| Unauthenticated | No | No |

- Server: `requireAdmin` for `reverseFundTransfer`.
- Client: `canReverseFundTransfer(role) => role === 'admin'`.
- No new staff permission key in 5F.3.
- Creator-only reverse is **not** used; Admin may reverse any eligible transfer.

---

## 5. Reversal eligibility rules (locked)

All financial checks are server-side; balance/state checks run inside the Firestore transaction (after Admin auth + schema validation).

### 5.1 Must pass

1. Actor is Admin (before any replay).
2. Request schema valid; reason mandatory; `confirmPhrase === 'REVERSE'`.
3. Gate `published`; publication pointer present.
4. Original exists; `type === 'fund_transfer'`; `status === 'posted'`.
5. Not already reversed (`reversedByTransactionId` empty; deterministic `{T}_reversal` absent or same successful content).
6. Load **X, A, B, businessDate** and trusted server **`createdAt`** from the original only. Never trust client dates/timestamps.
7. **D2 same-day (unchanged policy; dual check):**  
   - `original.businessDate === today` in `Asia/Kolkata`, **and**  
   - original trusted `createdAt` falls within the **current** Asia/Kolkata business day, using server-derived current time.  
   If either check fails → reject. Do not open Historical Correction UI/API.
8. Retrieve original source and destination **account documents by their stored IDs**, **including inactive** accounts. Do **not** use an active-only account query. Validate existence and ownership; reject portal / missing ownership; **never substitute** another account. Inactive status alone does not block (D5).
9. Original ledger lines exist and match expected ids, classes, directions, amount, and accounts.
10. Both balance docs exist; publication session/generation match.
11. **D3:** B.`balancePaise` ≥ X. Never post a negative balance.
12. **D4:** Reject if A or B `needsReconciliation === true`.

### 5.2 Later activity

If subsequent transfers/collections reduced B below X, reverse is rejected. No multi-hop unwind. No overdraw.

### 5.3 At most one successful reversal

Deterministic `{T}_reversal` + original status/metadata + idempotency. Concurrent requests with **different** idempotency keys must still produce **exactly one** successful reversal. Second successful compensating pair is impossible. Retries must never duplicate ledger entries or audit events.

### 5.4 Business date on compensating entries (D6)

Both compensating ledger lines and the reversal transaction use **original.businessDate**.

### 5.5 Same-day timestamp eligibility (clarifies D2; does not change D2)

| Check | Source of truth | Rule |
|-------|-----------------|------|
| Business date | Stored `original.businessDate` | Must equal server-computed today in `Asia/Kolkata` |
| Creation instant | Trusted stored server `createdAt` on original transfer | Must fall within the current Asia/Kolkata business day relative to server “now” |
| Client clocks / client dates | Not trusted | Ignored |

Reject when business date and creation timestamp do **not both** satisfy same-day eligibility (e.g. today’s `businessDate` with previous-day `createdAt`, or post–Asia/Kolkata-midnight attempts against yesterday’s transfer).

---

## 6. Accounting examples

### Example 1 — Successful reverse

A = 100_000, B = 50_000 → transfer T A→B 10_000 → A = 90_000, B = 60_000.  
Reverse: B debit `fund_transfer_reversal_debit` 10_000; A credit `fund_transfer_reversal_credit` 10_000 → A = 100_000, B = 50_000. Total conserved. Original lines unchanged.

### Example 2 — Insufficient B

Later activity leaves B = 5_000; reverse of 10_000 → **reject**. No writes.

### Example 3 — Already reversed

Second reverse → reject (or same-key idempotent replay). Never a second compensating pair.

### Example 4 — Historical date

Original `businessDate` &lt; today → **reject**. No Historical Correction implementation.

### Example 5 — Same-day businessDate, previous-day createdAt

`businessDate === today` but trusted `createdAt` is on the previous Asia/Kolkata business day → **reject**.

### Example 6 — Non-effects

`sale_collection` count, inventory, customer dues, portal, owner loan, Godown txs — unchanged.

---

## 7. Atomic transaction sequence

**Outside** the Firestore transaction (mandatory first):

1. `requireAdmin` — reject unauthorized before any replay.
2. Schema validation — reject invalid reason / confirmPhrase before any replay.
3. Optional non-authoritative reads for gate/publication/agency settings (names); eligibility money checks still re-validated inside the transaction.

**Inside** a single `db.runTransaction` — **all reads before any writes**:

**Reads / validates:**

1. Idempotency record for `idempotencyKey` + request content hash (`originalTransactionId` + `reason` + `confirmPhrase`).  
   - Same key + identical request after prior success → return original successful result **without additional writes** (no second ledger lines, no second audit).  
   - Same key + different reason → **reject**.  
   - Same key + different `originalTransactionId` → **reject**.
2. Read and validate the **original transaction** (type, status, payload, amounts, businessDate, trusted `createdAt`, reversal pointer/status).
3. Enforce dual same-day checks (§5.5).
4. Read the **deterministic reversal transaction** doc `{T}_reversal` (absent / same success / conflict).
5. Validate original reversal pointer/status inside the transaction (`status === 'posted'`, `reversedByTransactionId` empty unless this is a same-content replay path).
6. Read **both original ledger entries**; verify ids/class/direction/amount/account.
7. Read **both original balance documents**; publication match; D3/D4.
8. Resolve account records by **stored A/B ids including inactive**; existence/ownership; never substitute; never active-only filter.
9. Prepare compensating ledger lines with `reversalOfEntryId` (still read-phase preparation).

**Writes (atomic commit only after all reads succeed):**

10. Commit both compensating ledger entries.
11. Apply both balance changes (B −X, A +X; never negative).
12. Create/set reversal transaction document.
13. Update original transfer **metadata only** (status, reverse refs, reason, actor, timestamps).
14. Write **one** audit event `finance.fund_transfer_reversed` (retries/replays must not create a second audit).
15. Write idempotency record.

Failed transaction ⇒ no partial effects. Concurrent different keys ⇒ still exactly one successful reversal.

---

## 8. Idempotency strategy

Admin authorization and request-schema validation are required **before** returning any idempotent replay result. No idempotency replay may bypass authentication or authorization.

| Mechanism | Role |
|-----------|------|
| Admin auth + schema **before** replay | No unauthorized or invalid replay |
| Client `idempotencyKey` | Network retry safety |
| Request content hash | Detect same key with altered reason or originalTransactionId |
| Deterministic `{T}_reversal` | At most one reversal doc |
| Deterministic ledger ids | At most one compensating pair |
| Original `status` + `reversedByTransactionId` | Duplicate guard across different keys |
| Ledger `contentHash` | Integrity / same-hash no-op |
| Single audit on first success | Retries must not duplicate audit events |

| Case | Result |
|------|--------|
| Same key + identical request after success | Return original successful result; **no additional writes** (`reused: true`) |
| Same key + different reason | **Reject** |
| Same key + different originalTransactionId | **Reject** |
| Unauthorized caller with a previously successful key | **Reject** (`permission-denied`) |
| Different key after success on same T | **Reject** already reversed (exactly one success) |

---

## 9. UI workflow

### 9.1 Entry

`FundTransferDetailPage` for posted eligible transfers: **Reverse transfer** visible to Admin only. Server remains authoritative for eligibility (including dual same-day checks).

### 9.2 Confirmation (mandatory)

1. Impact preview (estimated; server authoritative).
2. Mandatory reason field.
3. Explicit confirmation step (checkbox / second screen) **and** typed phrase `REVERSE`.
4. Submit disabled until reason + confirmation satisfied; pending disable in flight.
5. Success: toast + detail shows `reversed` + reversal id; Reverse disabled.
6. Desktop and mobile (~390×844) both supported.

### 9.3 Cashbook and Main Hisab presentation (required)

| Surface | Required behavior |
|---------|-------------------|
| Original transfer detail / history | Remains visible with **reversed** status, reason, and reversal reference |
| Reversal | Appears as a **separate compensating** transaction (distinct type/classes), not an edit of the original lines |
| Destination cashbook (B) | Shows original `fund_transfer_in` **and** compensating `fund_transfer_reversal_debit` |
| Source cashbook (A) | Shows original `fund_transfer_out` **and** compensating `fund_transfer_reversal_credit` |
| Links | Both reversal ledger entries link to the original transfer / reversal detail |
| Main Hisab day activity | Must **not** present the reversal as an unrelated new ordinary fund transfer; use distinct reverse labels/classes and link to the original/reversal detail |
| i18n | Distinct English and Hindi labels for both reverse entry classes and reverse UI copy |

### 9.4 Routes

Prefer reverse section/modal on existing detail page. No owner/portal routes.

---

## 10. Audit requirements

```text
action: 'finance.fund_transfer_reversed'
actorUid
originalTransactionId
reversalTransactionId
sourceAccountId          // A
destinationAccountId     // B
amountPaise
businessDate
reason
createdAt
```

Exactly **one** audit event for a successful reversal. Idempotent retries with the same key and identical request must **not** create additional audit events.

Do not alter existing `finance.fund_transfer_created` audits.

---

## 11. Failure and concurrency handling

| Scenario | Handling |
|----------|----------|
| Two Admins reverse same T, different idempotency keys | Exactly **one** successful reversal; loser rejects already-reversed / conflict |
| Network retry same key + identical body | `reused: true`; no duplicate ledger or audit |
| Same key + changed reason / originalTransactionId | Reject |
| Unauthorized replay of a successful key | `permission-denied` |
| B insufficient | Abort; no writes |
| businessDate not today **or** `createdAt` not in today’s Asia/Kolkata day | Reject; no Historical Correction path |
| After Asia/Kolkata midnight vs yesterday’s transfer | Reject (same-day fails) |
| Staff / non-Admin | `permission-denied` before replay |
| needsReconciliation | Reject |
| Inactive A and/or B | Allowed if other checks pass; lookup by stored ids including inactive |
| Missing / incorrect original ledger | Reject |
| Ownership mismatch / missing account | Reject; never substitute |
| Emulator crash mid-tx | No partial commit; safe retry |

G08-style mid-write kill injection remains out of scope / unsafe against published opening (same stance as 5F.2).

---

## 12. Detailed test matrix (updated)

### 12.1 Unit

| ID | Case | Expect |
|----|------|--------|
| U01 | Deterministic reversal ids | Stable helpers |
| U02 | Schema rejects short/missing reason | Fail |
| U03 | Schema rejects confirmPhrase ≠ `REVERSE` | Fail |
| U04 | `canReverseFundTransfer` Admin yes / staff no | Locked D1 |
| U05 | Entry class constants include both reverse classes | Present |
| U06 | Same-day helper: businessDate + trusted createdAt vs Asia/Kolkata today | Accept only when both match; reject previous-day createdAt |

### 12.2 Emulator integration

| ID | Case | Expect |
|----|------|--------|
| E01 | Successful full reverse | Debit B, credit A; balances restored |
| E02 | Correct directions and entry classes | D7 classes |
| E03 | Correct balance deltas | B −X, A +X |
| E04 | Configured destination total conserved | Pre/post sum equal |
| E05 | Original ledger entries unchanged | contentHash/fields identical |
| E06 | Reversal in both cashbooks | A and B |
| E07 | Reversal in Main Hisab day activity | On original businessDate |
| E08 | Second reverse rejected | At most one success |
| E09 | Concurrent duplicate reversals | One success; other fail/replay |
| E10 | Insufficient destination (B) balance | Reject; no writes |
| E11 | Inactive destination(s) | **Allow** when other checks pass |
| E12 | needsReconciliation on A | Reject |
| E13 | needsReconciliation on B | Reject |
| E14 | Unauthenticated | Deny |
| E15 | Staff with `finance.transfer` | Deny reverse |
| E16 | Staff without `finance.transfer` | Deny |
| E17 | Missing / short reason | `invalid-argument` |
| E18 | Wrong confirmPhrase | `invalid-argument` |
| E19 | Invalid / non-transfer / altered id | not-found / failed-precondition |
| E20 | Client-supplied amount/accounts ignored | Server uses original only (call with mismatched extras if schema strips; assert server amounts) |
| E21 | Idempotent retry same key | `reused: true`; still one pair |
| E22 | Different key after success | Reject already reversed |
| E23 | Failed tx leaves no partial effects | Abort mid-check path / constraint |
| E24 | Original transfer history still readable | getFundTransfer shows reversed metadata |
| E25 | Past businessDate | Reject; no Historical Correction side effects |
| E26 | sale_collection count unchanged | Snapshot |
| E27 | Inventory unchanged | Spot-check |
| E28 | No new Godown / revenue / expense / dues docs | Assert absence |
| E29 | Publication pointer preserved | Phase 5.0 session/gen |
| E30 | Same-day eligible with inactive accounts | Allow per D5 |
| E31 | Previous-day trusted `createdAt` with today’s `businessDate` | Reject (dual same-day fails) |
| E32 | Same idempotency key with changed reason | Reject; no second write |
| E33 | Same idempotency key with changed originalTransactionId | Reject |
| E34 | Inactive **source** account only | Allow when other checks pass; lookup by stored id |
| E35 | Inactive **destination** account only | Allow when other checks pass; lookup by stored id |
| E36 | Missing original ledger entry | Reject; no writes |
| E37 | Incorrect original ledger amount / account / class | Reject |
| E38 | Account ownership mismatch (or missing ownership) | Reject; never substitute account |
| E39 | Concurrent requests with **different** idempotency keys | Exactly one successful reversal |
| E40 | Unauthorized replay of a successful idempotency key | `permission-denied`; no data change |
| E41 | Reversal after Asia/Kolkata midnight against prior business day | Reject |
| E42 | Exactly one audit event after success and identical-key retry | One `finance.fund_transfer_reversed` only |
| E43 | Main Hisab does not show reversal as ordinary new transfer | Distinct reverse classes/labels; links to original/reversal detail |
| E44 | Destination cashbook shows reversal debit; source shows reversal credit | Both cashbooks |

### 12.3 UI (desktop + mobile ~390×844)

| ID | Case | Expect |
|----|------|--------|
| UI01 | Admin sees Reverse on eligible posted transfer | Visible |
| UI02 | Staff never sees Reverse | Hidden / gated |
| UI03 | Reason mandatory before submit enabled | Enforced |
| UI04 | Explicit confirmation step required | Enforced |
| UI05 | Typed phrase must be exactly `REVERSE` | Enforced |
| UI06 | Pending/disabled while in flight | No double submit |
| UI07 | Success shows reversed state | Badge + reversal id |
| UI08 | Insufficient balance error surfaced | Toast/error |
| UI09 | Historical / ineligible messaging | Clear reject copy (no HC workflow) |
| UI10 | Mobile layout usable | No clipped confirm |
| UI11 | Already reversed: Reverse disabled | |
| UI12 | New entry-class labels in cashbook/Hisab | Distinct EN/HI |
| UI13 | Original remains visible as reversed; reversal separate | Per §9.3 |
| UI14 | Reversal entries link to original/reversal detail | Not ordinary-transfer-only link behavior |

### 12.4 Environment rules

- Emulator only; isolated fixtures.
- Do not wipe published opening session `9b618b21-824a-4d16-934f-c93754447648` / gen `gen_mws7ampa_mnapjzo9`.
- Do not delete immutable ledger history.
- Preserve 5F.2 evidence files.

---

## 13. Files expected to change during implementation

*(Do not modify until implementation is explicitly approved. Master file changes only when amendment is explicitly approved.)*

### Create

- `functions/src/finance/reverse-fund-transfer.ts`
- `tests/unit/fund-transfer-reversal.test.ts`
- `tests/integration/phase5f3-fund-transfer-reversal.emulator.test.ts`
- Later: verification report under `docs/` after acceptance

### Modify (when approved)

- `docs/PHASE_5_MASTER_ARCHITECTURE.md` — apply §14.3 amendment only when owner orders it
- `shared/models/finance.ts` — classes + id helpers
- `shared/schemas/finance-hisab.ts` — reverse schema; get fields
- `shared/rules/permissions.ts` — `canReverseFundTransfer`
- `functions/src/index.ts` — export
- `functions/src/finance/create-fund-transfer.ts` — `getFundTransfer` response only
- `src/services/api/finance-hisab.ts`
- `src/modules/finance/FundTransferDetailPage.tsx`
- Possibly `MainHisabPage.tsx` / `HisabCashbookPage.tsx`
- `src/i18n/en.ts`, `src/i18n/hi.ts`
- Optional docs sync: `DATABASE_SCHEMA.md`, `BUSINESS_RULES.md`

### Not modified for 5F.3 product scope

- Opening publish behavior, owner/portal modules, godown reverse rules, Historical Correction, production deploy/data

---

## 14. Risks, conflicts, and prepared master amendment

### 14.1 Decision status

**D1–D8 and all mandatory clarifications in §0.1 are approved.** No alternate policies remain open for those items.

### 14.2 Conflicts with current master (until amendment applied)

| Topic | Master today | Approved 5F.3 design | Resolution |
|-------|--------------|----------------------|------------|
| Transfer reverse workflow | Absent | Full Admin same-day reverse | Apply §46.1 when owner orders |
| Entry classes | Forward only + “other documented” | Two new classes | Add to master list when owner orders |
| Negatives | Godown unwind only | Transfer reverse never negative | Consistent with D3 |
| Historical | Phase 7 concept elsewhere | Reject in 5F.3; do not implement HC | Consistent with scope |

### 14.3 Exact proposed master architecture amendment

**Do not apply until the product owner explicitly requests the master file update.**

#### Change A — Entry-class list (`PART` financial ledger / §29 list)

**Where:** After the existing bullet `` `fund_transfer_in` `` in the “Use explicit entry classes. At minimum:” list.

**Insert exactly:**

```text
- `fund_transfer_reversal_debit`
- `fund_transfer_reversal_credit`
```

**Explanation:** Master forbids undocumented entry classes. These two compensating classes are the locked D7 identifiers for transfer reverse. They sit next to the forward transfer classes so the catalog remains readable. They do not replace `godown_sale_reversal` or the trailing “Other explicitly documented compensating entries” line.

#### Change B — New section §46.1 after §46 (before §47)

**Insert exactly:**

```text
## 46.1 Fund transfer reversal

Only Admin may reverse a posted ordinary fund transfer.

The original transfer business date must be today in `Asia/Kolkata`.

In addition, the original transfer’s trusted server `createdAt` timestamp must fall within the current Asia/Kolkata business day. Eligibility uses server-derived current time and trusted stored timestamps. Client-supplied dates and timestamps must not be trusted.

Past-dated transfers must be rejected by this workflow. Historical Correction is a separate workflow and is not part of this section’s implementation path.

The server must load the original amount, source account, and destination account from the original posted transfer. Client-supplied financial values must not be trusted. Client-supplied financial values must not be trusted.
The idempotency record must be scoped to the authenticated actor and agency. The request fingerprint must include the authenticated actor UID, original transaction ID, reason, and confirmation phrase. A different actor must not reuse another actor's idempotency result.

Reversal creates compensating entries only:

- Debit the original destination for the original amount.
- Credit the original source for the original amount.

Use entry classes:

- `fund_transfer_reversal_debit`
- `fund_transfer_reversal_credit`

Both compensating entries, both balance updates, the reversal transaction document, the original transfer reversal metadata, the audit event, and the idempotency record must be written in one atomic Firestore transaction.

Reversal does not create revenue, expense, customer dues, inventory movements, or Godown transactions.

Original transfer financial ledger entries remain immutable. The original transfer document may receive reversal metadata only (status, reversal references, reason, actor, timestamps).

Reject reversal when:

- The actor is not Admin.
- The transfer is not a posted ordinary fund transfer.
- The transfer has already been reversed.
- The business date is not today in `Asia/Kolkata`.
- The trusted server `createdAt` is not within the current Asia/Kolkata business day.
- Either destination balance document is missing or does not match the publication pointer.
- Either destination requires reconciliation.
- The original destination’s current balance is less than the original transfer amount.
- An original ledger entry is missing or does not match the expected amount, account, class, or direction.
- An original account cannot be resolved by its stored id, or ownership is invalid. Never substitute another account.

Do not permit a negative destination balance for fund transfer reversal.

Inactive destinations may still be reversed if all other eligibility checks pass. Account lookup must use the stored source and destination ids and must include inactive accounts. Do not use an active-only account query.

Reversal requires a mandatory reason and explicit confirmation, including the confirmation phrase `REVERSE`.

Admin authorization and request validation must succeed before any idempotent replay result is returned. Same idempotency key with an identical request returns the original successful result without additional writes. Same key with a different reason or different original transaction id must be rejected. Unauthorized callers must be rejected even when presenting a previously successful idempotency key.

Use deterministic reversal transaction and ledger IDs. One original transfer may have at most one successful reversal, including under concurrent different idempotency keys. Repeated requests must return the original successful result or reject a conflicting retry, and must never double-post ledger entries or audit events.

The reversal transaction and compensating ledger entries use the original transfer’s business date.
```

**Explanation of every rule in §46.1:**

| Clause | Why |
|--------|-----|
| Admin only | Locked D1 / AGENTS.md privileged reverse pattern |
| Same-day Asia/Kolkata businessDate | Locked D2 |
| Trusted `createdAt` within current Asia/Kolkata day | Final review hardening of D2; does not change D2 policy |
| Reject past; HC separate | Mandatory: no HC implementation in 5F.3 |
| Server loads A/B/X | Mandatory: never trust client money fields |
| Debit B / credit A | Compensating unwind of forward A→B |
| Named entry classes | Locked D7; master catalog compliance |
| Single atomic transaction; reads before writes | Mandatory integrity |
| No revenue/expense/dues/inventory/Godown | Mandatory non-effects |
| Immutable original ledger; metadata-only on tx | AGENTS.md / §11.12 |
| Reject already reversed / concurrent one-success | At most one success |
| Reject publication / missing balance / bad ledger / ownership | Integrity |
| Reject needsReconciliation | Locked D4 |
| Reject insufficient B | Locked D3; no negatives |
| Allow inactive; lookup by stored ids including inactive | Locked D5 + final review |
| Auth before idempotent replay; key conflicts | Final review |
| Reason + `REVERSE` | Mandatory + D8 |
| Deterministic ids / no duplicate audit | Mandatory duplicate protection |
| Business date = original | Locked D6 |

§46 itself (forward transfer) is **unchanged**.

#### Change C — New test T48b after T48 (before T49)

**Insert exactly:**

```text
**T48b — Fund transfer reversal**

Admin reverses a same-day posted fund transfer once. Same-day eligibility requires both today’s business date and a trusted `createdAt` within the current Asia/Kolkata business day. Compensating debit and credit occur once. Original ledger entries remain unchanged. Profit is unchanged. Configured destination total is conserved. Insufficient destination balance is rejected. Duplicate reversal is rejected, including concurrent different idempotency keys. Non-Admin reversal is rejected. Past-dated reversal is rejected. Idempotent retry does not duplicate ledger lines or audit events.
```

**Explanation:** Extends the transfer test catalog without altering T48 forward-transfer expectations. Covers accounting conservation, immutability, D3, duplicate protection, D1, D2 (including `createdAt`), and audit/idempotency non-duplication.

### 14.4 Remaining product risks / technical notes (not open policy decisions)

- Precise helper for “`createdAt` within current Asia/Kolkata business day” should reuse existing agency timezone utilities at implementation time (no client clock).
- Receiving accounts live on `settings/agency.receivingAccounts` (not separate active-only collection queries in 5F.2); implementation must resolve by stored id **including inactive** rows in that array — never filter `active === true` before lookup.
- Main Hisab deep-link UX for reverse classes must follow §9.3.
- D3 can leave a same-day mistaken transfer temporarily un-reversible until B is refilled — accepted by owner.
- Stale `docs/DEVELOPMENT_PHASES.md` Phase 5 status remains out of date (docs hygiene, separate task).
Inside the Firestore transaction, read and validate the current financial opening gate and publication pointer. Verify that the publication pointer remains valid and matches both balance documents.

Read settings/agency within the same transaction. Resolve the original source and destination account records from receivingAccounts by their stored IDs, including inactive records. Validate ownership and portal restrictions. Never use an active-only filter or substitute another account.


Before the first write in the Firestore transaction, complete every read required by the reversal operation and all called helpers, including existing ledger and balance helpers. No helper may perform a Firestore read after the first write has started.

Use a deterministic audit event ID derived from the original transfer ID and reversal operation. The audit event must be created only as part of the successful atomic reversal transaction. Identical idempotent retries must not create another event.

---

## 15. Explicit out-of-scope confirmation

This architecture **does not** include:

- Owner contribution, loan, withdrawal, or repayment  
- Portal funding or portal settlement  
- Approvals / rejection queues for transfers  
- Customer payments, dues, expenses, salary, accessories, New Connection  
- Transfer fees  
- Phase 5A–5G / 5F.4+ implementation  
- Historical Correction implementation  
- Any change to Phase 5.0 publication semantics or 5F.2 create-transfer validation beyond additive get-response fields  
- Production deployment or production data access  

---

## 16. Implementation readiness gate

Stage 5F.3 coding may start **only when** the product owner explicitly:

1. Approves applying the master amendment text in §14.3 to `docs/PHASE_5_MASTER_ARCHITECTURE.md`, **and**
2. Approves beginning implementation.

Until both are ordered: **architecture and planning only.**

---

*End of Stage 5F.3 architecture plan (decisions locked).*

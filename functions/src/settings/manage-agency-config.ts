import { FieldValue, getFirestore } from 'firebase-admin/firestore'
import * as functions from 'firebase-functions/v1'
import type { NamedConfigItem } from '../../../shared/models/agency-config'
import { validateExpenseCategoryIdSet } from '../../../shared/rules/expenses'
import {
  locationUniquenessKey,
  normalizeConfigName,
  priceRuleUniquenessKey,
  productNameUniquenessKey,
} from '../../../shared/rules/settings-uniqueness'
import { manageAgencyConfigSchema } from '../shared/agency-schema'
import { requireAdmin } from '../auth/guards'

function normalizeNameKey(value: string): string {
  return normalizeConfigName(value)
}

/** Keep every stored id, including a row the display parser would otherwise skip. */
function readExpenseCategories(value: unknown): NamedConfigItem[] {
  if (!Array.isArray(value)) return []
  const items: NamedConfigItem[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object') continue
    const row = item as Record<string, unknown>
    const id = typeof row.id === 'string' ? row.id.trim() : ''
    if (!id) continue
    const name = typeof row.name === 'string' && row.name.trim() ? row.name.trim() : id
    items.push({ id, name, active: row.active !== false })
  }
  return items
}

function throwExpenseCategoryRule(code: string): never {
  if (code === 'duplicate_category_id' || code === 'duplicate_category_name') {
    throw new functions.https.HttpsError('already-exists', 'That expense category is already in the list.', { code })
  }
  if (code === 'removed_category_id') {
    throw new functions.https.HttpsError('failed-precondition', 'An expense category cannot be removed.', { code })
  }
  if (code === 'category_reactivation_blocked') {
    throw new functions.https.HttpsError('failed-precondition', 'An inactive expense category cannot be activated again.', {
      code,
    })
  }
  if (code === 'too_many_categories') {
    throw new functions.https.HttpsError('invalid-argument', 'Expense categories are limited to 40.', { code })
  }
  throw new functions.https.HttpsError('invalid-argument', 'Check the expense categories and try again.', { code })
}

async function assertUniqueLocationNameKind(
  name: string,
  kind: string,
  exceptId?: string,
): Promise<void> {
  const snap = await getFirestore()
    .collection('locations')
    .where('nameLower', '==', normalizeNameKey(name))
    .limit(20)
    .get()
  const key = locationUniquenessKey({ name, kind })
  if (
    snap.docs.some((doc) => {
      if (doc.id === exceptId) return false
      const data = doc.data()
      return locationUniquenessKey({ name: String(data.name ?? ''), kind: String(data.kind ?? '') }) === key
    })
  ) {
    throw new functions.https.HttpsError(
      'already-exists',
      'A location with this name already exists in the same category.',
    )
  }
}

async function assertUniqueProductCode(code: string, exceptId?: string): Promise<void> {
  const snap = await getFirestore().collection('products').where('codeLower', '==', normalizeNameKey(code)).limit(5).get()
  if (snap.docs.some((doc) => doc.id !== exceptId)) {
    throw new functions.https.HttpsError('already-exists', 'A product with this code already exists.')
  }
}

async function assertUniqueProductNameKind(
  name: string,
  kind: string,
  exceptId?: string,
): Promise<void> {
  const snap = await getFirestore().collection('products').limit(200).get()
  const key = productNameUniquenessKey({ name, kind })
  if (
    snap.docs.some((doc) => {
      if (doc.id === exceptId) return false
      const data = doc.data()
      return productNameUniquenessKey({ name: String(data.name ?? ''), kind: String(data.kind ?? '') }) === key
    })
  ) {
    throw new functions.https.HttpsError(
      'already-exists',
      'A cylinder type with this name already exists in the same category.',
    )
  }
}

async function assertUniquePriceLabelForProduct(
  productId: string,
  label: string,
  exceptId?: string,
): Promise<void> {
  const snap = await getFirestore().collection('priceRules').where('productId', '==', productId).limit(50).get()
  const key = priceRuleUniquenessKey({ label, productId })
  if (
    snap.docs.some((doc) => {
      if (doc.id === exceptId) return false
      const data = doc.data()
      return (
        priceRuleUniquenessKey({
          label: String(data.label ?? ''),
          productId: String(data.productId ?? ''),
        }) === key
      )
    })
  ) {
    throw new functions.https.HttpsError(
      'already-exists',
      'A price with this label already exists for the selected product.',
    )
  }
}

export const manageAgencyConfig = functions
  .region('asia-south1')
  .https.onCall(async (data, context) => {
    const actorUid = requireAdmin(context)
    const parsed = manageAgencyConfigSchema.safeParse(data)
    if (!parsed.success) {
      const detail = parsed.error.issues
        .slice(0, 3)
        .map((issue) => `${issue.path.join('.') || 'form'}: ${issue.message}`)
        .join('; ')
      const expenseCode = parsed.error.issues.find((issue) =>
        [
          'duplicate_category_id',
          'duplicate_category_name',
          'invalid_category',
          'too_many_categories',
          'removed_category_id',
        ].includes(issue.message),
      )?.message
      throw new functions.https.HttpsError(
        'invalid-argument',
        detail ? `Check the settings form and try again: ${detail}` : 'Check the settings form and try again.',
        expenseCode ? { code: expenseCode } : undefined,
      )
    }

    const db = getFirestore()
    const agencyRef = db.doc('settings/agency')
    const action = parsed.data.action

    if (action === 'updateProfile') {
      const { name, timezone, currency, inventoryCutoverDate } = parsed.data.payload
      await agencyRef.set(
        {
          name,
          timezone,
          currency,
          ...(inventoryCutoverDate !== undefined ? { inventoryCutoverDate } : {}),
          updatedAt: FieldValue.serverTimestamp(),
          updatedBy: actorUid,
        },
        { merge: true },
      )
      return { ok: true, action }
    }

    if (action === 'setPaymentMethods') {
      // Persist canonical kinds (schema already normalizes legacy "portal" → indane_portal).
      await agencyRef.set(
        {
          paymentMethods: parsed.data.payload.items.map((item) => ({
            id: item.id,
            name: item.name,
            kind: item.kind,
            active: item.active,
          })),
          updatedAt: FieldValue.serverTimestamp(),
          updatedBy: actorUid,
        },
        { merge: true },
      )
      return { ok: true, action }
    }

    if (action === 'setReceivingAccounts') {
      const nextItems = parsed.data.payload.items
      const agencySnap = await agencyRef.get()
      const previous = Array.isArray(agencySnap.data()?.receivingAccounts)
        ? (agencySnap.data()?.receivingAccounts as Array<{ id?: string }>)
        : []
      const nextIds = new Set(nextItems.map((item) => item.id))
      const removedIds = previous
        .map((row) => (typeof row.id === 'string' ? row.id : ''))
        .filter((id) => id && !nextIds.has(id))

      for (const removedId of removedIds) {
        const [ledgerHit, txHit] = await Promise.all([
          db.collection('financialLedger').where('accountId', '==', removedId).limit(1).get(),
          db.collection('transactions').where('receivingAccountId', '==', removedId).limit(1).get(),
        ])
        if (!ledgerHit.empty || !txHit.empty) {
          throw new functions.https.HttpsError(
            'failed-precondition',
            'This payment destination is already used in financial records. Deactivate it instead of removing it.',
          )
        }
        const balanceHit = await db.collection('financialBalances').doc(removedId).get()
        if (balanceHit.exists) {
          throw new functions.https.HttpsError(
            'failed-precondition',
            'This payment destination already has a financial balance. Deactivate it instead of removing it.',
          )
        }
      }

      await agencyRef.set(
        {
          receivingAccounts: nextItems.map((item) => ({
            id: item.id,
            name: item.name,
            kind: item.kind,
            active: item.active,
            ...(item.ownership ? { ownership: item.ownership } : {}),
            ...(item.compatiblePaymentMethodIds && item.compatiblePaymentMethodIds.length > 0
              ? { compatiblePaymentMethodIds: item.compatiblePaymentMethodIds }
              : {}),
          })),
          updatedAt: FieldValue.serverTimestamp(),
          updatedBy: actorUid,
        },
        { merge: true },
      )
      return { ok: true, action }
    }

    if (action === 'setExpenseCategories') {
      const proposed = parsed.data.payload.items.map((item) => ({
        id: item.id,
        name: item.name,
        active: item.active,
      }))
      const items = await db.runTransaction(async (tx) => {
        const snap = await tx.get(agencyRef)
        const current = readExpenseCategories(snap.get('expenseCategories'))
        const check = validateExpenseCategoryIdSet(current, proposed)
        if (!check.ok) throwExpenseCategoryRule(check.code)
        for (const previous of current) {
          const next = proposed.find((item) => item.id === previous.id)
          if (previous.active === false && next?.active === true) {
            throwExpenseCategoryRule('category_reactivation_blocked')
          }
        }
        tx.set(
          agencyRef,
          {
            expenseCategories: proposed,
            updatedAt: FieldValue.serverTimestamp(),
            updatedBy: actorUid,
          },
          { merge: true },
        )
        return proposed
      })
      return { ok: true as const, action, items }
    }

    if (action === 'upsertLocation') {
      const payload = parsed.data.payload
      const id = payload.id ?? db.collection('locations').doc().id
      await assertUniqueLocationNameKind(payload.name, payload.kind, id)
      await db
        .collection('locations')
        .doc(id)
        .set(
          {
            name: payload.name,
            nameLower: normalizeNameKey(payload.name),
            kind: payload.kind,
            active: payload.active,
            updatedAt: FieldValue.serverTimestamp(),
            updatedBy: actorUid,
            ...(payload.id ? {} : { createdAt: FieldValue.serverTimestamp(), createdBy: actorUid }),
          },
          { merge: true },
        )
      return { ok: true, action, id }
    }

    if (action === 'deleteLocation') {
      await db.collection('locations').doc(parsed.data.payload.id).delete()
      return { ok: true, action }
    }

    if (action === 'upsertProduct') {
      const payload = parsed.data.payload
      const id = payload.id ?? db.collection('products').doc().id
      await assertUniqueProductCode(payload.code, id)
      await assertUniqueProductNameKind(payload.name, payload.kind, id)
      await db
        .collection('products')
        .doc(id)
        .set(
          {
            name: payload.name,
            code: payload.code,
            codeLower: normalizeNameKey(payload.code),
            kind: payload.kind,
            unit: payload.unit,
            active: payload.active,
            updatedAt: FieldValue.serverTimestamp(),
            updatedBy: actorUid,
            ...(payload.id ? {} : { createdAt: FieldValue.serverTimestamp(), createdBy: actorUid }),
          },
          { merge: true },
        )
      return { ok: true, action, id }
    }

    if (action === 'deleteProduct') {
      const productId = parsed.data.payload.id
      const linked = await db.collection('priceRules').where('productId', '==', productId).limit(1).get()
      if (!linked.empty) {
        throw new functions.https.HttpsError(
          'failed-precondition',
          'Remove price rules for this cylinder type before deleting it.',
        )
      }
      await db.collection('products').doc(productId).delete()
      return { ok: true, action }
    }

    if (action === 'upsertPriceRule') {
      const payload = parsed.data.payload
      const product = await db.collection('products').doc(payload.productId).get()
      if (!product.exists) {
        throw new functions.https.HttpsError('not-found', 'Select an existing cylinder type for this price.')
      }
      const id = payload.id ?? db.collection('priceRules').doc().id
      await assertUniquePriceLabelForProduct(payload.productId, payload.label, id)
      await db
        .collection('priceRules')
        .doc(id)
        .set(
          {
            productId: payload.productId,
            label: payload.label,
            labelLower: normalizeNameKey(payload.label),
            amountPaise: payload.amountPaise,
            active: payload.active,
            updatedAt: FieldValue.serverTimestamp(),
            updatedBy: actorUid,
            ...(payload.id ? {} : { createdAt: FieldValue.serverTimestamp(), createdBy: actorUid }),
          },
          { merge: true },
        )
      return { ok: true, action, id }
    }

    if (action === 'deletePriceRule') {
      await db.collection('priceRules').doc(parsed.data.payload.id).delete()
      return { ok: true, action }
    }

    throw new functions.https.HttpsError('invalid-argument', 'Unsupported settings action.')
  })

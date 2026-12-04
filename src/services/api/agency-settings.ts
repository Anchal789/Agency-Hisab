import { httpsCallable } from 'firebase/functions'
import type { NamedConfigItem } from '@shared/models/agency-config'
import type { ManageAgencyConfigInput } from '@shared/schemas/agency-settings'
import { getFirebase } from '@/services/firebase/client'

export type ManageAgencyConfigResult = { ok: true; id?: string; items?: NamedConfigItem[] }

export async function manageAgencyConfig(input: ManageAgencyConfigInput): Promise<ManageAgencyConfigResult> {
  const callable = httpsCallable<ManageAgencyConfigInput, ManageAgencyConfigResult>(
    getFirebase().functions,
    'manageAgencyConfig',
  )
  const result = await callable(input)
  return result.data
}

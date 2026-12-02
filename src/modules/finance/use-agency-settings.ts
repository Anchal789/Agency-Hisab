import { useQuery } from '@tanstack/react-query'
import { doc, getDoc } from 'firebase/firestore'
import { parseAgencySettings } from '@shared/models/agency-config'
import { getFirebase } from '@/services/firebase/client'

export function useAgencySettings() {
  return useQuery({
    queryKey: ['agency-settings'],
    queryFn: async () => {
      const snap = await getDoc(doc(getFirebase().db, 'settings', 'agency'))
      return parseAgencySettings(snap.data() as Record<string, unknown> | undefined)
    },
  })
}

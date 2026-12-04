import { canOpenExpenseDetail } from '@shared/rules/permissions'
import { useAuth } from '@/app/providers/AuthProvider'
import { PermissionRoute } from '@/app/routes/PermissionRoute'

export function ExpenseDetailGate() {
  const { role, profile } = useAuth()
  const allow = Boolean(role && profile && canOpenExpenseDetail(role, profile.permissions))
  return <PermissionRoute allow={allow} />
}

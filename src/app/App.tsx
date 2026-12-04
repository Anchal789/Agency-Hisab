import { BrowserRouter, Navigate, Route, Routes } from 'react-router'
import {
  canAccessDashboard,
  canAccessFinancialApprovals,
  canAccessSettings,
  canCreateCustomers,
  canCreateGodown,
  canEditCustomers,
  canEditGodown,
  canViewCustomers,
  canViewGodown,
  canCreateFundTransfer,
  canViewCustomerDues,
  canViewHisabBalances,
  canViewWalkInPayment,
  canViewInventory,
  defaultAuthenticatedPath,
} from '@shared/rules/permissions'
import { AppShell } from '@/app/layouts/AppShell'
import { AppProviders } from '@/app/providers/AppProviders'
import { useAuth } from '@/app/providers/AuthProvider'
import { AdminRoute } from '@/app/routes/AdminRoute'
import { GuestRoute } from '@/app/routes/GuestRoute'
import { ExpenseDetailGate } from '@/app/routes/ExpenseDetailGate'
import { PermissionRoute } from '@/app/routes/PermissionRoute'
import { ProtectedRoute } from '@/app/routes/ProtectedRoute'
import { ErrorBoundary } from '@/components/common/ErrorBoundary'
import { AccountPage } from '@/modules/account/AccountPage'
import { AccessDeniedPage } from '@/modules/auth/AccessDeniedPage'
import { ChangePasswordPage } from '@/modules/auth/ChangePasswordPage'
import { ForgotPasswordPage } from '@/modules/auth/ForgotPasswordPage'
import { LoginPage } from '@/modules/auth/LoginPage'
import { MissingConfigPage } from '@/modules/auth/MissingConfigPage'
import { CustomerCreatePage } from '@/modules/customers/CustomerCreatePage'
import { CustomerDetailPage } from '@/modules/customers/CustomerDetailPage'
import { CustomerEditPage } from '@/modules/customers/CustomerEditPage'
import { CustomerImportPage } from '@/modules/customers/CustomerImportPage'
import { CustomersPage } from '@/modules/customers/CustomersPage'
import { DashboardPage } from '@/modules/dashboard/DashboardPage'
import { GodownCreatePage } from '@/modules/godown/GodownCreatePage'
import { GodownDetailPage } from '@/modules/godown/GodownDetailPage'
import { GodownEditPage } from '@/modules/godown/GodownEditPage'
import { GodownPage } from '@/modules/godown/GodownPage'
import { InventoryAgentsPage } from '@/modules/inventory/InventoryAgentsPage'
import { InventoryDashboardPage } from '@/modules/inventory/InventoryDashboardPage'
import { InventoryLayout } from '@/modules/inventory/InventoryLayout'
import { InventoryLedgerPage } from '@/modules/inventory/InventoryLedgerPage'
import { InventoryLocationsPage } from '@/modules/inventory/InventoryLocationsPage'
import { InventoryOpeningPage } from '@/modules/inventory/InventoryOpeningPage'
import { InventoryPendingPage } from '@/modules/inventory/InventoryPendingPage'
import { InventoryReceivePage } from '@/modules/inventory/InventoryReceivePage'
import { InventoryReconcilePage } from '@/modules/inventory/InventoryReconcilePage'
import { InventoryReportsPage } from '@/modules/inventory/InventoryReportsPage'
import { InventoryTransferPage } from '@/modules/inventory/InventoryTransferPage'
import { SettingsPage } from '@/modules/settings/SettingsPage'
import { ApprovalsPage } from '@/modules/approvals/ApprovalsPage'
import { ApprovalDetailPage } from '@/modules/approvals/ApprovalDetailPage'
import { FinancialOpeningPage } from '@/modules/finance/FinancialOpeningPage'
import { FundTransferDetailPage } from '@/modules/finance/FundTransferDetailPage'
import { FundTransferPage } from '@/modules/finance/FundTransferPage'
import { CustomerDueDetailPage } from '@/modules/finance/CustomerDueDetailPage'
import { CustomerDuesPage } from '@/modules/finance/CustomerDuesPage'
import { ApplyCustomerCreditPage } from '@/modules/finance/ApplyCustomerCreditPage'
import { CustomerPaymentDetailPage } from '@/modules/finance/CustomerPaymentDetailPage'
import { ReceiveCustomerPaymentPage } from '@/modules/finance/ReceiveCustomerPaymentPage'
import { CustomerPaymentReceiptPage } from '@/modules/finance/CustomerPaymentReceiptPage'
import { HisabCashbookPage } from '@/modules/finance/HisabCashbookPage'
import { MainHisabPage } from '@/modules/finance/MainHisabPage'
import { ExpenseDetailPage } from '@/modules/expenses/ExpenseDetailPage'
import { UsersPage } from '@/modules/users/UsersPage'
import { missingFirebaseEnv } from '@/services/firebase/client'

function HomeRedirect() {
  const { role, profile, status } = useAuth()
  if (status === 'anonymous') return <Navigate to="/login" replace />
  if (!role || !profile) return <Navigate to="/access-denied" replace />
  return <Navigate to={defaultAuthenticatedPath(role, profile.permissions)} replace />
}

function DashboardGate() {
  const { role, profile } = useAuth()
  const allow = Boolean(role && profile && canAccessDashboard(role, profile.permissions))
  return <PermissionRoute allow={allow} />
}

function SettingsGate() {
  const { role } = useAuth()
  return <PermissionRoute allow={canAccessSettings(role ?? 'staff')} />
}

function CustomersViewGate() {
  const { role, profile } = useAuth()
  const allow = Boolean(role && profile && canViewCustomers(role, profile.permissions))
  return <PermissionRoute allow={allow} />
}

function CustomersCreateGate() {
  const { role, profile } = useAuth()
  const allow = Boolean(role && profile && canCreateCustomers(role, profile.permissions))
  return <PermissionRoute allow={allow} />
}

function CustomersEditGate() {
  const { role, profile } = useAuth()
  const allow = Boolean(role && profile && canEditCustomers(role, profile.permissions))
  return <PermissionRoute allow={allow} />
}

function GodownViewGate() {
  const { role, profile } = useAuth()
  const allow = Boolean(role && profile && canViewGodown(role, profile.permissions))
  return <PermissionRoute allow={allow} />
}

function GodownCreateGate() {
  const { role, profile } = useAuth()
  const allow = Boolean(role && profile && canCreateGodown(role, profile.permissions))
  return <PermissionRoute allow={allow} />
}

function GodownEditGate() {
  const { role, profile } = useAuth()
  const allow = Boolean(role && profile && canEditGodown(role, profile.permissions))
  return <PermissionRoute allow={allow} />
}

function InventoryViewGate() {
  const { role, profile } = useAuth()
  const allow = Boolean(role && profile && canViewInventory(role, profile.permissions))
  return <PermissionRoute allow={allow} />
}

function HisabViewGate() {
  const { role, profile } = useAuth()
  const allow = Boolean(role && profile && canViewHisabBalances(role, profile.permissions))
  return <PermissionRoute allow={allow} />
}

function FundTransferGate() {
  const { role, profile } = useAuth()
  const allow = Boolean(role && profile && canCreateFundTransfer(role, profile.permissions))
  return <PermissionRoute allow={allow} />
}

function DuesGate() {
  const { role, profile } = useAuth()
  const allow = Boolean(role && profile && canViewCustomerDues(role, profile.permissions))
  return <PermissionRoute allow={allow} />
}

function CustomerPaymentGate() {
  const { role, profile } = useAuth()
  const allow = Boolean(
    role &&
      profile &&
      (canViewCustomerDues(role, profile.permissions) || canViewWalkInPayment(role, profile.permissions)),
  )
  return <PermissionRoute allow={allow} />
}

function ApprovalsGate() {
  const { role } = useAuth()
  return <PermissionRoute allow={canAccessFinancialApprovals(role)} />
}

export function App() {
  if (missingFirebaseEnv().length > 0) {
    return (
      <ErrorBoundary>
        <MissingConfigPage />
      </ErrorBoundary>
    )
  }

  return (
    <ErrorBoundary>
      <AppProviders>
        <BrowserRouter>
          <Routes>
            <Route element={<GuestRoute />}>
              <Route path="/login" element={<LoginPage />} />
              <Route path="/forgot-password" element={<ForgotPasswordPage />} />
            </Route>
            <Route path="/access-denied" element={<AccessDeniedPage />} />
            <Route element={<ProtectedRoute />}>
              <Route path="change-password" element={<ChangePasswordPage />} />
              <Route element={<AppShell />}>
                <Route path="account" element={<AccountPage />} />
                <Route element={<DashboardGate />}>
                  <Route index element={<DashboardPage />} />
                </Route>
                <Route element={<CustomersCreateGate />}>
                  <Route path="customers/new" element={<CustomerCreatePage />} />
                  <Route path="customers/import" element={<CustomerImportPage />} />
                </Route>
                <Route element={<CustomersEditGate />}>
                  <Route path="customers/:customerId/edit" element={<CustomerEditPage />} />
                </Route>
                <Route element={<CustomersViewGate />}>
                  <Route path="customers" element={<CustomersPage />} />
                  <Route path="customers/:customerId" element={<CustomerDetailPage />} />
                </Route>
                <Route element={<GodownCreateGate />}>
                  <Route path="godown/new" element={<GodownCreatePage />} />
                </Route>
                <Route element={<GodownEditGate />}>
                  <Route path="godown/:transactionId/edit" element={<GodownEditPage />} />
                </Route>
                <Route element={<GodownViewGate />}>
                  <Route path="godown" element={<GodownPage />} />
                  <Route path="godown/:transactionId" element={<GodownDetailPage />} />
                </Route>
                <Route element={<InventoryViewGate />}>
                  <Route path="inventory" element={<InventoryLayout />}>
                    <Route index element={<InventoryDashboardPage />} />
                    <Route path="locations" element={<InventoryLocationsPage />} />
                    <Route path="ledger" element={<InventoryLedgerPage />} />
                    <Route path="opening" element={<InventoryOpeningPage />} />
                    <Route path="receive" element={<InventoryReceivePage />} />
                    <Route path="transfer" element={<InventoryTransferPage />} />
                    <Route path="agents" element={<InventoryAgentsPage />} />
                    <Route path="reconcile" element={<InventoryReconcilePage />} />
                    <Route path="pending" element={<InventoryPendingPage />} />
                    <Route path="reports" element={<InventoryReportsPage />} />
                  </Route>
                </Route>
                <Route element={<SettingsGate />}>
                  <Route path="settings" element={<SettingsPage />} />
                </Route>
                <Route element={<ExpenseDetailGate />}>
                  <Route path="expenses/:transactionId" element={<ExpenseDetailPage />} />
                </Route>
                <Route element={<HisabViewGate />}>
                  <Route path="hisab" element={<MainHisabPage />} />
                  <Route path="hisab/cashbook/:accountId" element={<HisabCashbookPage />} />
                  <Route path="hisab/transfers/:transactionId" element={<FundTransferDetailPage />} />
                </Route>
                <Route element={<FundTransferGate />}>
                  <Route path="hisab/transfer" element={<FundTransferPage />} />
                </Route>
                <Route element={<DuesGate />}>
                  <Route path="dues" element={<CustomerDuesPage />} />
                  <Route path="dues/:customerId" element={<CustomerDueDetailPage />} />
                  <Route path="hisab/credit/apply" element={<ApplyCustomerCreditPage />} />
                </Route>
                <Route element={<CustomerPaymentGate />}>
                  <Route path="hisab/payments/new" element={<ReceiveCustomerPaymentPage />} />
                  <Route path="hisab/payments/:transactionId" element={<CustomerPaymentDetailPage />} />
                  <Route path="hisab/payments/:transactionId/receipt" element={<CustomerPaymentReceiptPage />} />
                </Route>
                <Route element={<ApprovalsGate />}>
                  <Route path="approvals" element={<ApprovalsPage />} />
                  <Route path="approvals/:transactionId" element={<ApprovalDetailPage />} />
                </Route>
                <Route element={<AdminRoute />}>
                  <Route path="users" element={<UsersPage />} />
                  <Route path="hisab/opening" element={<FinancialOpeningPage />} />
                </Route>
              </Route>
            </Route>
            <Route path="*" element={<HomeRedirect />} />
          </Routes>
        </BrowserRouter>
      </AppProviders>
    </ErrorBoundary>
  )
}

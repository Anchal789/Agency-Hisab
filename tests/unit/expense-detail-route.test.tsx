import { render, screen } from '@testing-library/react'
import i18n from 'i18next'
import { initReactI18next, I18nextProvider } from 'react-i18next'
import { MemoryRouter, Route, Routes } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { emptyPermissions, type PermissionMap } from '@shared/rules/permissions'
import { ExpenseDetailGate } from '@/app/routes/ExpenseDetailGate'
import { en } from '@/i18n/en'

let role: 'admin' | 'staff' = 'admin'
let permissions: PermissionMap = emptyPermissions()

vi.mock('@/app/providers/AuthProvider', () => ({
  useAuth: () => ({
    role,
    status: 'authenticated',
    profile: { permissions },
  }),
}))

async function setupI18n() {
  if (!i18n.isInitialized) {
    await i18n.use(initReactI18next).init({
      lng: 'en',
      fallbackLng: 'en',
      resources: { en: { translation: en } },
      interpolation: { escapeValue: false },
    })
  }
  i18n.addResourceBundle('en', 'translation', en, true, true)
  await i18n.changeLanguage('en')
}

function renderRoute() {
  return render(
    <I18nextProvider i18n={i18n}>
      <MemoryRouter initialEntries={['/expenses/exp_posted']}>
        <Routes>
          <Route element={<ExpenseDetailGate />}>
            <Route path="expenses/:transactionId" element={<h1>Expense detail</h1>} />
          </Route>
        </Routes>
      </MemoryRouter>
    </I18nextProvider>,
  )
}

describe('Expense detail route authorization', () => {
  beforeEach(async () => {
    await setupI18n()
    role = 'admin'
    permissions = emptyPermissions()
  })

  it('lets an admin open the expense detail route', () => {
    renderRoute()
    expect(screen.getByRole('heading', { name: 'Expense detail' })).toBeInTheDocument()
    expect(screen.queryByText(en.errors.forbiddenTitle)).toBeNull()
  })

  it('lets staff with expenses.create open the expense detail route', () => {
    role = 'staff'
    permissions = { ...emptyPermissions(), 'expenses.create': true }
    renderRoute()
    expect(screen.getByRole('heading', { name: 'Expense detail' })).toBeInTheDocument()
    expect(screen.queryByText(en.errors.forbiddenTitle)).toBeNull()
  })

  it('blocks staff who can view balances but cannot create expenses', () => {
    role = 'staff'
    permissions = { ...emptyPermissions(), 'finance.viewBalances': true }
    renderRoute()
    expect(screen.getByText(en.errors.forbiddenTitle)).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Expense detail' })).toBeNull()
  })
})

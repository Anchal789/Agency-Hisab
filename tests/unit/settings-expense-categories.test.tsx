import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { I18nextProvider } from 'react-i18next'
import i18n from '@/i18n'
import { SettingsPage } from '@/modules/settings/SettingsPage'
import { emptyPermissions } from '@shared/rules/permissions'

const auth = vi.hoisted(() => ({ role: 'admin' as 'admin' | 'staff' }))
const firestore = vi.hoisted(() => ({
  mode: 'ok' as 'ok' | 'error' | 'loading',
  agency: {
    name: 'Miragpur Indane Gas Agency',
    timezone: 'Asia/Kolkata',
    currency: 'INR',
    paymentMethods: [],
    receivingAccounts: [],
    expenseCategories: [
      { id: 'cat_tea', name: 'Tea', active: true },
      { id: 'cat_fuel', name: 'Fuel', active: false },
    ],
  },
}))
const manageAgencyConfig = vi.hoisted(() => vi.fn())

vi.mock('@/app/providers/AuthProvider', () => ({
  useAuth: () => ({
    status: 'authenticated',
    role: auth.role,
    profile: {
      uid: 'user_admin_1',
      phoneE164: '+919800000000',
      displayName: 'Admin',
      role: auth.role,
      status: 'active',
      permissions: { ...emptyPermissions(), 'expenses.create': true },
      language: 'en',
      mustChangePassword: false,
    },
    signIn: vi.fn(),
    signOutUser: vi.fn(),
    refreshProfile: vi.fn(),
  }),
}))

vi.mock('@/services/firebase/client', () => ({
  getFirebase: () => ({ db: {}, functions: {} }),
}))

vi.mock('@/services/api/agency-settings', () => ({
  manageAgencyConfig: (...args: unknown[]) => manageAgencyConfig(...args),
}))

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}))

vi.mock('firebase/firestore', () => ({
  collection: vi.fn(),
  doc: vi.fn(),
  orderBy: vi.fn(),
  query: vi.fn(),
  serverTimestamp: vi.fn(),
  updateDoc: vi.fn(),
  getDoc: vi.fn(async () => {
    if (firestore.mode === 'loading') return new Promise(() => undefined)
    if (firestore.mode === 'error') throw new Error('missing-agency')
    return { exists: () => true, data: () => firestore.agency }
  }),
  getDocs: vi.fn(async () => {
    if (firestore.mode === 'loading') return new Promise(() => undefined)
    if (firestore.mode === 'error') throw new Error('load-failed')
    return { docs: [] }
  }),
}))

function renderSettings() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <SettingsPage />
      </QueryClientProvider>
    </I18nextProvider>,
  )
}

describe('expense category settings', () => {
  beforeEach(async () => {
    auth.role = 'admin'
    firestore.mode = 'ok'
    manageAgencyConfig.mockReset()
    manageAgencyConfig.mockResolvedValue({ ok: true, items: firestore.agency.expenseCategories })
    await i18n.changeLanguage('en')
  })

  it('shows loading and error states', async () => {
    firestore.mode = 'loading'
    const pending = renderSettings()
    expect(screen.getByRole('status')).toHaveTextContent('Loading')
    expect(screen.queryByTestId('settings-expense-name')).not.toBeInTheDocument()
    pending.unmount()

    firestore.mode = 'error'
    renderSettings()
    expect(await screen.findByRole('alert')).toHaveTextContent('Agency settings could not be loaded.')
  })

  it('lets an admin add, rename, and deactivate, and blocks a second save while pending', async () => {
    const user = userEvent.setup({ delay: null })
    let release: (value: { ok: true; items: typeof firestore.agency.expenseCategories }) => void = () => undefined
    manageAgencyConfig.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = resolve
        }),
    )
    renderSettings()
    expect(await screen.findByRole('heading', { name: 'Expense categories' })).toBeInTheDocument()
    expect(screen.getByText('Active')).toBeInTheDocument()
    expect(screen.getByText('Inactive')).toBeInTheDocument()
    expect(screen.queryByTestId('settings-expense-deactivate-cat_fuel')).not.toBeInTheDocument()

    await user.type(screen.getByTestId('settings-expense-name'), 'Rent')
    await user.click(screen.getByTestId('settings-expense-save'))
    await waitFor(() => expect(manageAgencyConfig).toHaveBeenCalledTimes(1))
    const added = manageAgencyConfig.mock.calls[0][0] as {
      action: string
      payload: { items: Array<{ id: string; name: string; active: boolean }> }
    }
    expect(added.action).toBe('setExpenseCategories')
    expect(added.payload.items.map((item) => item.id)).toEqual(expect.arrayContaining(['cat_tea', 'cat_fuel']))
    expect(added.payload.items.find((item) => item.name === 'Rent')?.active).toBe(true)
    expect(added.payload.items.find((item) => item.id === 'cat_fuel')?.active).toBe(false)
    expect(screen.getByTestId('settings-expense-save')).toBeDisabled()
    release({ ok: true, items: added.payload.items })

    manageAgencyConfig.mockResolvedValue({ ok: true, items: firestore.agency.expenseCategories })
    await user.click(await screen.findByTestId('settings-expense-edit-cat_tea'))
    await user.clear(screen.getByTestId('settings-expense-name'))
    await user.type(screen.getByTestId('settings-expense-name'), 'Chai')
    await user.click(screen.getByTestId('settings-expense-save'))
    await waitFor(() => expect(manageAgencyConfig).toHaveBeenCalledTimes(2))
    const renamed = manageAgencyConfig.mock.calls[1][0] as {
      payload: { items: Array<{ id: string; name: string; active: boolean }> }
    }
    expect(renamed.payload.items.find((item) => item.id === 'cat_tea')).toMatchObject({ name: 'Chai', active: true })
    expect(renamed.payload.items.find((item) => item.id === 'cat_fuel')?.active).toBe(false)

    await user.click(screen.getByTestId('settings-expense-deactivate-cat_tea'))
    await waitFor(() => expect(manageAgencyConfig).toHaveBeenCalledTimes(3))
    const deactivated = manageAgencyConfig.mock.calls[2][0] as {
      payload: { items: Array<{ id: string; name: string; active: boolean }> }
    }
    expect(deactivated.payload.items.find((item) => item.id === 'cat_tea')?.active).toBe(false)
    expect(deactivated.payload.items.find((item) => item.id === 'cat_fuel')?.active).toBe(false)
    expect(deactivated.payload.items.map((item) => item.id)).toEqual(expect.arrayContaining(['cat_tea', 'cat_fuel']))
  }, 20000)

  it('hides category controls from staff, including staff who can create expenses', async () => {
    auth.role = 'staff'
    renderSettings()
    expect(await screen.findByText('Only an administrator can manage expense categories.')).toBeInTheDocument()
    expect(screen.queryByTestId('settings-expense-name')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Deactivate' })).not.toBeInTheDocument()
  })

  it('shows the Hindi category heading', async () => {
    await i18n.changeLanguage('hi')
    renderSettings()
    expect(await screen.findByRole('heading', { name: 'खर्च श्रेणियाँ' })).toBeInTheDocument()
  })
})

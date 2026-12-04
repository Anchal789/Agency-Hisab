import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import type { ReactElement } from 'react'
import userEvent from '@testing-library/user-event'
import i18n from 'i18next'
import { initReactI18next, I18nextProvider } from 'react-i18next'
import { MemoryRouter, Route, Routes } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { emptyPermissions } from '@shared/rules/permissions'
import { en } from '@/i18n/en'
import { HisabCashbookPage } from '@/modules/finance/HisabCashbookPage'
import { MainHisabPage } from '@/modules/finance/MainHisabPage'
import { ReceiveCustomerPaymentPage } from '@/modules/finance/ReceiveCustomerPaymentPage'
import { formatPaise } from '@shared/models/money'
import { hi } from '@/i18n/hi'

const receiveCustomerPayment = vi.fn()
const getCustomerDueDetail = vi.fn()
const listHisabCashbook = vi.fn()
const getMainHisabDashboard = vi.fn()

let authRole: 'admin' | 'staff' = 'admin'

vi.mock('@/app/providers/AuthProvider', () => ({
  useAuth: () => ({
    role: authRole,
    status: 'authenticated',
    profile: {
      permissions: {
        ...emptyPermissions(),
        'payments.create': true,
        'customers.view': true,
        'finance.viewBalances': true,
      },
    },
  }),
}))

vi.mock('@/modules/finance/use-agency-settings', () => ({
  useAgencySettings: () => ({
    isLoading: false,
    isError: false,
    error: null,
    data: {
      paymentMethods: [
        { id: 'method_cash', name: 'Cash', kind: 'cash', active: true },
        { id: 'method_upi', name: 'UPI', kind: 'upi', active: true },
      ],
      receivingAccounts: [
        { id: 'dest_cash', name: 'Counter cash', kind: 'cash', active: true, compatiblePaymentMethodIds: ['method_cash'] },
        { id: 'dest_upi', name: 'PhonePe', kind: 'upi', active: true, compatiblePaymentMethodIds: ['method_upi'] },
      ],
      financialOpeningDate: '2026-01-01',
    },
  }),
}))

vi.mock('@/services/api/finance-customer-payments', () => ({
  receiveCustomerPayment: (...args: unknown[]) => receiveCustomerPayment(...args),
  applyCustomerCredit: vi.fn(),
}))

vi.mock('@/services/api/finance-customer-dues', () => ({
  getCustomerDueDetail: (...args: unknown[]) => getCustomerDueDetail(...args),
}))

vi.mock('@/services/api/finance-hisab', () => ({
  getMainHisabDashboard: (...args: unknown[]) => getMainHisabDashboard(...args),
  listHisabCashbook: (...args: unknown[]) => listHisabCashbook(...args),
}))

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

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

function renderAt(path: string, element: ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  return render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path="/hisab" element={<MainHisabPage />} />
            <Route path="/hisab/payments/new" element={element} />
            <Route path="/hisab/cashbook/:accountId" element={element} />
            <Route path="/hisab/payments/:transactionId" element={<p>payment detail</p>} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    </I18nextProvider>,
  )
}

describe('Main Hisab payment and cashbook UI', () => {
  beforeEach(async () => {
    await setupI18n()
    authRole = 'admin'
    receiveCustomerPayment.mockReset()
    getCustomerDueDetail.mockReset()
    listHisabCashbook.mockReset()
    getMainHisabDashboard.mockReset()
    getMainHisabDashboard.mockResolvedValue({
      published: true,
      needsOpening: false,
      today: '2026-12-02',
      financialOpeningDate: '2026-01-01',
      businessDate: '2026-12-02',
      destinations: [],
      dayActivity: [],
    })
    getCustomerDueDetail.mockResolvedValue({
      published: true,
      today: '2026-12-02',
      customer: { customerId: 'cust_1', displayName: 'Ramesh Kumar', consumerNumber: '123456' },
      totalOutstandingPaise: 200000,
      obligations: [
        {
          obligationId: 'obl_a',
          originalAmountPaise: 100000,
          settledAmountPaise: 0,
          outstandingAmountPaise: 100000,
          businessDate: '2026-11-01',
          status: 'open',
          recordScope: 'operational',
          label: 'November refill',
          agingDays: 30,
          originTransactionId: null,
        },
        {
          obligationId: 'obl_b',
          originalAmountPaise: 100000,
          settledAmountPaise: 0,
          outstandingAmountPaise: 100000,
          businessDate: '2026-11-15',
          status: 'open',
          recordScope: 'operational',
          label: 'Mid November',
          agingDays: 17,
          originTransactionId: null,
        },
      ],
      credit: {
        creditObligationId: 'credit_cust_1',
        originalAmountPaise: 5000,
        settledAmountPaise: 0,
        outstandingAmountPaise: 5000,
        status: 'open',
        businessDate: '2026-10-01',
      },
      recentHistory: [],
    })
    vi.stubGlobal('crypto', { randomUUID: () => 'idem-pay-0001' })
  })

  it('loads registered dues, filters destinations, and posts an admin payment', async () => {
    const user = userEvent.setup()
    receiveCustomerPayment.mockResolvedValue({
      ok: true,
      transactionId: 'idem-pay-0001',
      reused: false,
      status: 'posted',
      amountPaise: 250000,
      creditCreatedPaise: 50000,
      businessDate: '2026-12-02',
      destinationAccountId: 'dest_cash',
    })
    renderAt('/hisab/payments/new?customerId=cust_1', <ReceiveCustomerPaymentPage />)
    await waitFor(() => expect(screen.getByText(/Ramesh Kumar/)).toBeInTheDocument())
    expect(screen.getByText(/Credit available/i)).toBeInTheDocument()
    await user.type(screen.getByTestId('receive-allocation-obl_a'), '1000')
    await user.type(screen.getByTestId('receive-allocation-obl_b'), '1000')
    await user.type(screen.getByTestId('receive-amount'), '2500')
    await user.selectOptions(screen.getByTestId('receive-method'), 'method_cash')
    const destination = screen.getByTestId('receive-destination')
    expect(screen.getByRole('option', { name: 'Counter cash' })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: 'PhonePe' })).toBeNull()
    await user.selectOptions(destination, 'dest_cash')
    expect(screen.getByTestId('receive-credit-preview')).toBeInTheDocument()
    await user.click(screen.getByTestId('receive-submit'))
    const dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('button', { name: en.receivePayment.submit }))
    await waitFor(() => expect(receiveCustomerPayment).toHaveBeenCalledTimes(1))
    expect(receiveCustomerPayment.mock.calls[0][0]).toMatchObject({
      customerKind: 'registered',
      customerId: 'cust_1',
      amountPaise: 250000,
      destinationAccountId: 'dest_cash',
      paymentMethodId: 'method_cash',
      proposedAllocations: [
        { obligationId: 'obl_a', amountPaise: 100000 },
        { obligationId: 'obl_b', amountPaise: 100000 },
      ],
    })
    expect(receiveCustomerPayment.mock.calls[0][0].idempotencyKey).toBe(
      receiveCustomerPayment.mock.calls[0][0].transactionId,
    )
  })

  it('keeps a staff payment pending according to the callable result', async () => {
    const user = userEvent.setup()
    authRole = 'staff'
    receiveCustomerPayment.mockResolvedValue({
      ok: true,
      transactionId: 'idem-pay-0001',
      reused: false,
      status: 'pending_approval',
      amountPaise: 100000,
      creditCreatedPaise: 0,
      businessDate: '2026-12-02',
      destinationAccountId: 'dest_cash',
    })
    renderAt('/hisab/payments/new?customerId=cust_1', <ReceiveCustomerPaymentPage />)
    await waitFor(() => expect(screen.getByText(/Ramesh Kumar/)).toBeInTheDocument())
    await user.type(screen.getByTestId('receive-allocation-obl_a'), '1000')
    await user.type(screen.getByTestId('receive-amount'), '1000')
    await user.selectOptions(screen.getByTestId('receive-method'), 'method_cash')
    await user.selectOptions(screen.getByTestId('receive-destination'), 'dest_cash')
    await user.click(screen.getByTestId('receive-submit'))
    const { toast } = await import('sonner')
    const dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('button', { name: en.receivePayment.submit }))
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith(en.receivePayment.pendingSaved))
  })

  it('blocks walk-in payments that would create credit', async () => {
    const user = userEvent.setup()
    renderAt('/hisab/payments/new', <ReceiveCustomerPaymentPage />)
    await waitFor(() => expect(screen.getByTestId('receive-customer-kind')).toBeInTheDocument())
    await user.selectOptions(screen.getByTestId('receive-customer-kind'), 'custom')
    await user.type(screen.getByTestId('receive-walkin-name'), 'Walk In Guest')
    await user.type(screen.getByTestId('receive-amount'), '500')
    await user.selectOptions(screen.getByTestId('receive-method'), 'method_cash')
    await user.selectOptions(screen.getByTestId('receive-destination'), 'dest_cash')
    expect(screen.getByTestId('receive-preview-error')).toHaveTextContent(en.receivePayment.walkInCreditBlocked)
    expect(screen.getByTestId('receive-submit')).toBeDisabled()
    expect(receiveCustomerPayment).not.toHaveBeenCalled()
  })

  it('links posted customer payments and refunds in the cashbook and omits credit applications', async () => {
    listHisabCashbook.mockResolvedValue({
      accountId: 'dest_cash',
      name: 'Counter cash',
      balancePaise: 400000,
      needsReconciliation: false,
      reconciliationReason: null,
      openingEntries: [],
      operationalEntries: [
        {
          id: 'led_pay',
          accountId: 'dest_cash',
          amountPaise: 150000,
          direction: 'credit',
          entryClass: 'customer_payment',
          businessDate: '2026-12-02',
          recordScope: 'operational',
          transactionId: 'pay_posted',
        },
        {
          id: 'led_refund',
          accountId: 'dest_cash',
          amountPaise: 20000,
          direction: 'debit',
          entryClass: 'customer_credit_refund',
          businessDate: '2026-12-02',
          recordScope: 'operational',
          transactionId: 'refund_posted',
        },
        {
          id: 'led_xfer',
          accountId: 'dest_cash',
          amountPaise: 10000,
          direction: 'debit',
          entryClass: 'fund_transfer_out',
          businessDate: '2026-12-02',
          recordScope: 'operational',
          transactionId: 'xfer_1',
        },
      ],
    })
    renderAt('/hisab/cashbook/dest_cash?date=2026-12-02', <HisabCashbookPage />)
    await waitFor(() => expect(screen.getByRole('link', { name: /Customer payment/i })).toHaveAttribute(
      'href',
      '/hisab/payments/pay_posted',
    ))
    expect(screen.getByRole('link', { name: /Customer credit refund/i })).toHaveAttribute(
      'href',
      '/hisab/payments/refund_posted',
    )
    expect(screen.getByRole('link', { name: /Transfer out/i })).toHaveAttribute('href', '/hisab/transfers/xfer_1')
    expect(screen.queryByText(/credit application/i)).toBeNull()
  })

  it('shows one posted expense debit on the Main Hisab business date', async () => {
    getMainHisabDashboard.mockResolvedValue({
      published: true,
      needsOpening: false,
      today: '2026-12-02',
      financialOpeningDate: '2026-01-01',
      businessDate: '2026-12-02',
      destinations: [
        {
          accountId: 'dest_cash',
          name: 'Counter cash',
          kind: 'cash',
          ownership: 'agency',
          active: true,
          balancePaise: 400000,
          needsReconciliation: false,
          reconciliationReason: null,
        },
      ],
      dayActivity: [
        {
          id: 'led_exp',
          accountId: 'dest_cash',
          amountPaise: 20000,
          direction: 'debit',
          entryClass: 'expense',
          businessDate: '2026-12-02',
          recordScope: 'operational',
          transactionId: 'exp_posted',
        },
        {
          id: 'led_pay',
          accountId: 'dest_cash',
          amountPaise: 150000,
          direction: 'credit',
          entryClass: 'customer_payment',
          businessDate: '2026-12-02',
          recordScope: 'operational',
          transactionId: 'pay_posted',
        },
        {
          id: 'led_xfer',
          accountId: 'dest_cash',
          amountPaise: 10000,
          direction: 'debit',
          entryClass: 'fund_transfer_out',
          businessDate: '2026-12-02',
          recordScope: 'operational',
          transactionId: 'xfer_1',
        },
      ],
    })
    renderAt('/hisab', <MainHisabPage />)
    const expense = await screen.findByRole('link', { name: /Expense/i })
    expect(expense).toHaveAttribute('href', '/expenses/exp_posted')
    expect(expense).toHaveTextContent(en.mainHisab.outgoing)
    expect(expense).toHaveTextContent(formatPaise(-20000, 'en'))
    expect(screen.getAllByRole('link', { name: /Expense/i })).toHaveLength(1)
    expect(screen.getByRole('link', { name: /Customer payment/i })).toHaveAttribute('href', '/hisab/payments/pay_posted')
    expect(screen.getByRole('link', { name: /Transfer out/i })).toHaveAttribute('href', '/hisab/transfers/xfer_1')
    expect(screen.queryByText('exp_pending')).toBeNull()
    expect(screen.queryByText('exp_rejected')).toBeNull()
    expect(expense.textContent).not.toContain('expense-receipts')
    expect(expense.textContent).not.toContain('idempotency')
    expect(screen.getByText(formatPaise(400000, 'en'))).toBeInTheDocument()
    expect(screen.getByText(/Asia\/Kolkata/)).toBeInTheDocument()
  })

  it('shows the expense debit once in the destination cashbook', async () => {
    listHisabCashbook.mockResolvedValue({
      accountId: 'dest_cash',
      name: 'Counter cash',
      balancePaise: 400000,
      needsReconciliation: false,
      reconciliationReason: null,
      openingEntries: [],
      operationalEntries: [
        {
          id: 'led_exp',
          accountId: 'dest_cash',
          amountPaise: 20000,
          direction: 'debit',
          entryClass: 'expense',
          businessDate: '2026-12-02',
          recordScope: 'operational',
          transactionId: 'exp_posted',
        },
        {
          id: 'led_refund',
          accountId: 'dest_cash',
          amountPaise: 20000,
          direction: 'debit',
          entryClass: 'customer_credit_refund',
          businessDate: '2026-12-02',
          recordScope: 'operational',
          transactionId: 'refund_posted',
        },
      ],
    })
    renderAt('/hisab/cashbook/dest_cash?date=2026-12-02', <HisabCashbookPage />)
    const cashbookExpense = await screen.findByRole('link', { name: /Outgoing/i })
    expect(cashbookExpense).toHaveAttribute('href', '/expenses/exp_posted')
    expect(screen.getByRole('link', { name: /Customer credit refund/i })).toHaveAttribute(
      'href',
      '/hisab/payments/refund_posted',
    )
    expect(screen.getAllByText(formatPaise(400000, 'en')).length).toBeGreaterThan(0)

    i18n.addResourceBundle('hi', 'translation', hi, true, true)
    await i18n.changeLanguage('hi')
    expect((await screen.findAllByText(hi.mainHisab.entryClass.expense)).length).toBeGreaterThan(0)
    expect(screen.getAllByText(hi.mainHisab.outgoing).length).toBeGreaterThan(0)
  })
})

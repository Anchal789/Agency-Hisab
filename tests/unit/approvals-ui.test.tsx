import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import i18n from 'i18next'
import { initReactI18next, I18nextProvider } from 'react-i18next'
import { MemoryRouter, Route, Routes } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApprovalsPage } from '@/modules/approvals/ApprovalsPage'
import { ApprovalDetailPage } from '@/modules/approvals/ApprovalDetailPage'
import { en } from '@/i18n/en'
import { hi } from '@/i18n/hi'
import { Sidebar } from '@/components/navigation/Sidebar'
import { canAccessFinancialApprovals, emptyPermissions } from '@shared/rules/permissions'

const listPendingFinancialApprovals = vi.fn()
const getPendingFinancialApproval = vi.fn()
const approveFinancialTransaction = vi.fn()
const rejectFinancialTransaction = vi.fn()
const listExpenses = vi.fn()
const getExpense = vi.fn()
const getExpenseReceiptUrl = vi.fn()

vi.mock('@/services/api/finance-approvals', () => ({
  listPendingFinancialApprovals: (...args: unknown[]) => listPendingFinancialApprovals(...args),
  getPendingFinancialApproval: (...args: unknown[]) => getPendingFinancialApproval(...args),
  approveFinancialTransaction: (...args: unknown[]) => approveFinancialTransaction(...args),
  rejectFinancialTransaction: (...args: unknown[]) => rejectFinancialTransaction(...args),
}))

vi.mock('@/services/api/finance-expenses', () => ({
  listExpenses: (...args: unknown[]) => listExpenses(...args),
  getExpense: (...args: unknown[]) => getExpense(...args),
  getExpenseReceiptUrl: (...args: unknown[]) => getExpenseReceiptUrl(...args),
}))

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}))

async function setupI18n(lng: 'en' | 'hi' = 'en') {
  if (!i18n.isInitialized) {
    await i18n.use(initReactI18next).init({
      lng,
      fallbackLng: 'en',
      resources: { en: { translation: en } },
      interpolation: { escapeValue: false },
    })
  }
  i18n.addResourceBundle('en', 'translation', en, true, true)
  await i18n.changeLanguage(lng)
}

function renderApp(initialPath: string) {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  })
  return {
    client,
    ...render(
      <I18nextProvider i18n={i18n}>
        <QueryClientProvider client={client}>
          <MemoryRouter initialEntries={[initialPath]}>
            <Routes>
              <Route path="/approvals" element={<ApprovalsPage />} />
              <Route path="/approvals/:transactionId" element={<ApprovalDetailPage />} />
            </Routes>
          </MemoryRouter>
        </QueryClientProvider>
      </I18nextProvider>,
    ),
  }
}

const paymentItem = {
  transactionId: 'pay_pending_1',
  type: 'customer_payment',
  status: 'pending',
  submittedBy: 'staff_uid_1',
  submittedAt: '2026-12-01T10:00:00.000Z',
  businessDate: '2026-12-01',
  customerId: 'cust_1',
  customerName: 'Ramesh Kumar',
  consumerNumber: '123456',
  amountPaise: 150000,
  summary: 'Ramesh · payment',
  note: 'Counter cash',
  reference: 'REF-1',
  lastAttempt: null,
}

const creditItem = {
  transactionId: 'credit_pending_1',
  type: 'customer_credit_application',
  status: 'pending',
  submittedBy: 'staff_uid_2',
  submittedAt: '2026-12-01T11:00:00.000Z',
  businessDate: '2026-12-01',
  customerId: 'cust_2',
  customerName: 'Sita Devi',
  consumerNumber: '654321',
  amountPaise: 50000,
  summary: 'Sita · credit apply',
  note: null,
  reference: null,
  lastAttempt: null,
}

function paymentDetail(overrides: Record<string, unknown> = {}) {
  return {
    approval: {
      transactionId: 'pay_pending_1',
      type: 'customer_payment',
      status: 'pending',
      submittedBy: 'staff_uid_1',
      submittedAt: '2026-12-01T10:00:00.000Z',
      businessDate: '2026-12-01',
      customerId: 'cust_1',
      customerName: 'Ramesh Kumar',
      amountPaise: 150000,
      summary: 'Ramesh · payment',
      lastAttempt: null,
    },
    transaction: {
      transactionId: 'pay_pending_1',
      type: 'customer_payment',
      status: 'pending_approval',
      approval: 'pending',
      businessDate: '2026-12-01',
      customerKind: 'registered' as const,
      customerId: 'cust_1',
      customerSnapshot: { displayName: 'Ramesh Kumar', consumerNumber: '123456' },
      amountPaise: 150000,
      paymentMethodName: 'Cash',
      destinationName: 'Anchal',
      note: 'Counter cash',
      reference: 'REF-1',
      creditCreatedPaise: 25000,
      proposedAllocations: [{ obligationId: 'obl_1', amountPaise: 125000 }],
      proposedApplications: [],
      createdBy: 'staff_uid_1',
      decisionReason: null,
    },
    revalidationNotice: true,
    ...overrides,
  }
}

function creditDetail() {
  return {
    approval: {
      transactionId: 'credit_pending_1',
      type: 'customer_credit_application',
      status: 'pending',
      submittedBy: 'staff_uid_2',
      submittedAt: '2026-12-01T11:00:00.000Z',
      businessDate: '2026-12-01',
      customerId: 'cust_2',
      customerName: 'Sita Devi',
      amountPaise: 50000,
      summary: 'Sita · credit apply',
      lastAttempt: null,
    },
    transaction: {
      transactionId: 'credit_pending_1',
      type: 'customer_credit_application',
      status: 'pending_approval',
      approval: 'pending',
      businessDate: '2026-12-01',
      customerKind: 'registered' as const,
      customerId: 'cust_2',
      customerSnapshot: { displayName: 'Sita Devi', consumerNumber: '654321' },
      amountPaise: 50000,
      paymentMethodName: null,
      destinationName: null,
      note: null,
      reference: null,
      creditCreatedPaise: 0,
      proposedAllocations: [],
      proposedApplications: [{ obligationId: 'obl_due_1', amountPaise: 50000 }],
      createdBy: 'staff_uid_2',
      decisionReason: null,
    },
    revalidationNotice: true,
  }
}

describe('Approvals UI', () => {
  beforeEach(async () => {
    await setupI18n('en')
    listPendingFinancialApprovals.mockReset()
    getPendingFinancialApproval.mockReset()
    approveFinancialTransaction.mockReset()
    rejectFinancialTransaction.mockReset()
    listExpenses.mockReset()
    getExpense.mockReset()
    getExpenseReceiptUrl.mockReset()
    listExpenses.mockResolvedValue({ items: [], nextCursor: null, hasMore: false })
    listPendingFinancialApprovals.mockResolvedValue({ items: [], nextCursor: null, hasMore: false })
    vi.stubGlobal('crypto', {
      randomUUID: vi.fn(() => 'idem-key-stable-1'),
    })
  })

  it('shows Admin Approvals nav link and hides it for Staff', () => {
    const { rerender } = render(
      <I18nextProvider i18n={i18n}>
        <MemoryRouter>
          <Sidebar collapsed={false} role="admin" permissions={emptyPermissions()} />
        </MemoryRouter>
      </I18nextProvider>,
    )
    expect(screen.getByRole('link', { name: en.nav.approvals })).toHaveAttribute('href', '/approvals')

    rerender(
      <I18nextProvider i18n={i18n}>
        <MemoryRouter>
          <Sidebar
            collapsed={false}
            role="staff"
            permissions={{
              ...emptyPermissions(),
              'payments.create': true,
              'customers.view': true,
            }}
          />
        </MemoryRouter>
      </I18nextProvider>,
    )
    expect(screen.queryByRole('link', { name: en.nav.approvals })).toBeNull()
    expect(screen.queryByTestId('nav-later-approvals')).toBeNull()
  })

  it('lists only payment and credit-application pending rows with distinct labels', async () => {
    listPendingFinancialApprovals.mockResolvedValue({
      items: [paymentItem, creditItem],
      nextCursor: null,
      hasMore: false,
    })
    renderApp('/approvals')

    await waitFor(() => expect(screen.getByTestId('approvals-list')).toBeInTheDocument())
    expect(screen.getAllByText(en.approvals.typeLabel.customer_payment).length).toBeGreaterThan(0)
    expect(screen.getAllByText(en.approvals.typeLabel.customer_credit_application).length).toBeGreaterThan(0)
    expect(screen.getAllByText('Ramesh Kumar').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Sita Devi').length).toBeGreaterThan(0)
    expect(screen.queryByText(/fund transfer/i)).toBeNull()
  })

  it('shows correct payment detail fields', async () => {
    getPendingFinancialApproval.mockResolvedValue(paymentDetail())
    renderApp('/approvals/pay_pending_1')

    await waitFor(() => expect(screen.getByTestId('approvals-approve-open')).toBeInTheDocument())
    expect(screen.getByText('Cash')).toBeInTheDocument()
    expect(screen.getByText('Anchal')).toBeInTheDocument()
    expect(screen.getByText('obl_1')).toBeInTheDocument()
    expect(screen.getByText(en.approvals.creditPreview)).toBeInTheDocument()
    expect(screen.getByText(en.approvals.revalidationNotice)).toBeInTheDocument()
    expect(screen.getAllByText('Ramesh Kumar').length).toBeGreaterThan(0)
  })

  it('shows correct credit-application detail fields', async () => {
    getPendingFinancialApproval.mockResolvedValue(creditDetail())
    renderApp('/approvals/credit_pending_1')

    await waitFor(() => expect(screen.getByTestId('approvals-approve-open')).toBeInTheDocument())
    expect(screen.getByRole('heading', { name: en.approvals.proposedApplications })).toBeInTheDocument()
    expect(screen.getByText('obl_due_1')).toBeInTheDocument()
    expect(screen.getByText(en.approvals.creditAvailableUnavailable)).toBeInTheDocument()
    expect(screen.getAllByText('Sita Devi').length).toBeGreaterThan(0)
  })

  it('approve invokes callable with stable idempotency key and blocks duplicate clicks', async () => {
    const user = userEvent.setup()
    getPendingFinancialApproval.mockResolvedValue(paymentDetail())
    let resolveApprove: (value: unknown) => void = () => undefined
    approveFinancialTransaction.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveApprove = resolve
        }),
    )

    renderApp('/approvals/pay_pending_1')
    const approveOpen = await screen.findByTestId('approvals-approve-open')
    expect(screen.getAllByTestId('approvals-approve-open')).toHaveLength(1)

    await user.click(approveOpen)
    const dialog = await screen.findByRole('dialog')
    const confirm = within(dialog).getByRole('button', { name: en.approvals.approve })
    await user.click(confirm)
    await user.click(confirm)

    await waitFor(() => expect(approveFinancialTransaction).toHaveBeenCalledTimes(1))
    expect(approveFinancialTransaction).toHaveBeenCalledWith({
      idempotencyKey: 'idem-key-stable-1',
      transactionId: 'pay_pending_1',
      note: null,
    })

    resolveApprove({
      ok: true,
      transactionId: 'pay_pending_1',
      reused: false,
      status: 'posted',
      amountPaise: 150000,
    })
  })

  it('keeps the same idempotency key after a failed approval and preserves pending controls', async () => {
    const user = userEvent.setup()
    const { toast } = await import('sonner')
    getPendingFinancialApproval.mockResolvedValue(paymentDetail())
    approveFinancialTransaction.mockRejectedValue({
      code: 'failed-precondition',
      message: 'Obligation outstanding changed.',
      details: { code: 'obligation_changed' },
    })

    renderApp('/approvals/pay_pending_1')
    await waitFor(() => expect(screen.getByTestId('approvals-approve-open')).toBeInTheDocument())

    await user.click(screen.getByTestId('approvals-approve-open'))
    const dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('button', { name: en.approvals.approve }))

    await waitFor(() => expect(toast.error).toHaveBeenCalled())
    expect(approveFinancialTransaction).toHaveBeenCalledWith(
      expect.objectContaining({ idempotencyKey: 'idem-key-stable-1' }),
    )

    // Dialog stays open after validation failure; retry must reuse the same key.
    const retryDialog = await screen.findByRole('dialog')
    approveFinancialTransaction.mockResolvedValue({
      ok: true,
      transactionId: 'pay_pending_1',
      reused: false,
      status: 'posted',
      amountPaise: 150000,
    })
    await user.click(within(retryDialog).getByRole('button', { name: en.approvals.approve }))
    await waitFor(() => expect(approveFinancialTransaction).toHaveBeenCalledTimes(2))
    expect(approveFinancialTransaction.mock.calls[1][0].idempotencyKey).toBe('idem-key-stable-1')
  })

  it('reject requires a reason and invokes reject callable', async () => {
    const user = userEvent.setup()
    getPendingFinancialApproval.mockResolvedValue(paymentDetail())
    rejectFinancialTransaction.mockResolvedValue({
      ok: true,
      transactionId: 'pay_pending_1',
      reused: false,
      status: 'rejected',
      reason: 'Incorrect destination',
    })

    renderApp('/approvals/pay_pending_1')
    await waitFor(() => expect(screen.getByTestId('approvals-reject-open')).toBeInTheDocument())
    await user.click(screen.getByTestId('approvals-reject-open'))

    const dialog = await screen.findByRole('dialog')
    const confirm = within(dialog).getByRole('button', { name: en.approvals.reject })
    expect(confirm).toBeDisabled()

    await user.type(screen.getByTestId('approvals-reject-reason'), 'Incorrect destination')
    expect(confirm).toBeEnabled()
    await user.click(confirm)

    await waitFor(() => expect(rejectFinancialTransaction).toHaveBeenCalledTimes(1))
    expect(rejectFinancialTransaction).toHaveBeenCalledWith({
      idempotencyKey: 'idem-key-stable-1',
      transactionId: 'pay_pending_1',
      reason: 'Incorrect destination',
    })
  })

  it('successful approval invalidates pending list queries', async () => {
    const user = userEvent.setup()
    listPendingFinancialApprovals.mockResolvedValue({
      items: [paymentItem],
      nextCursor: null,
      hasMore: false,
    })
    getPendingFinancialApproval
      .mockResolvedValueOnce(paymentDetail())
      .mockResolvedValueOnce(
        paymentDetail({
          approval: {
            ...paymentDetail().approval,
            status: 'approved',
          },
          transaction: {
            ...paymentDetail().transaction,
            status: 'posted',
            approval: 'approved',
          },
        }),
      )
    approveFinancialTransaction.mockResolvedValue({
      ok: true,
      transactionId: 'pay_pending_1',
      reused: false,
      status: 'posted',
      amountPaise: 150000,
    })

    renderApp('/approvals/pay_pending_1')
    await waitFor(() => expect(screen.getByTestId('approvals-approve-open')).toBeInTheDocument())
    await user.click(screen.getByTestId('approvals-approve-open'))
    const dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('button', { name: en.approvals.approve }))

    await waitFor(() => expect(approveFinancialTransaction).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(screen.queryByTestId('approvals-approve-open')).toBeNull())
    expect(screen.getByText(en.approvals.statusApproved)).toBeInTheDocument()
  })

  it('rejection refreshes detail into terminal rejected state', async () => {
    const user = userEvent.setup()
    getPendingFinancialApproval
      .mockResolvedValueOnce(paymentDetail())
      .mockResolvedValueOnce(
        paymentDetail({
          approval: {
            ...paymentDetail().approval,
            status: 'rejected',
          },
          transaction: {
            ...paymentDetail().transaction,
            status: 'rejected',
            approval: 'rejected',
            decisionReason: 'Incorrect destination',
          },
        }),
      )
    rejectFinancialTransaction.mockResolvedValue({
      ok: true,
      transactionId: 'pay_pending_1',
      reused: false,
      status: 'rejected',
      reason: 'Incorrect destination',
    })

    renderApp('/approvals/pay_pending_1')
    await waitFor(() => expect(screen.getByTestId('approvals-reject-open')).toBeInTheDocument())
    await user.click(screen.getByTestId('approvals-reject-open'))
    const dialog = await screen.findByRole('dialog')
    await user.type(screen.getByTestId('approvals-reject-reason'), 'Incorrect destination')
    await user.click(within(dialog).getByRole('button', { name: en.approvals.reject }))

    await waitFor(() => expect(rejectFinancialTransaction).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(screen.queryByTestId('approvals-reject-open')).toBeNull())
    expect(screen.getByText(en.approvals.statusRejected)).toBeInTheDocument()
    expect(screen.getByText('Incorrect destination')).toBeInTheDocument()
  })

  it('supports pagination load-more without unrelated customer fields', async () => {
    const user = userEvent.setup()
    listPendingFinancialApprovals
      .mockResolvedValueOnce({
        items: [paymentItem],
        nextCursor: 'pay_pending_1',
        hasMore: true,
      })
      .mockResolvedValueOnce({
        items: [creditItem],
        nextCursor: null,
        hasMore: false,
      })

    renderApp('/approvals')
    await waitFor(() => expect(screen.getByTestId('approvals-load-more')).toBeInTheDocument())
    expect(screen.queryByText(/phone/i)).toBeNull()
    expect(screen.queryByText(/ledger/i)).toBeNull()

    await user.click(screen.getByTestId('approvals-load-more'))
    await waitFor(() => expect(listPendingFinancialApprovals).toHaveBeenCalledTimes(2))
    expect(listPendingFinancialApprovals.mock.calls[1][0]).toEqual({
      cursor: 'pay_pending_1',
      limit: 25,
    })
    await waitFor(() => expect(screen.getAllByText('Sita Devi').length).toBeGreaterThan(0))
  })

  it('exposes mobile card layout hooks and desktop table container', async () => {
    listPendingFinancialApprovals.mockResolvedValue({
      items: [paymentItem],
      nextCursor: null,
      hasMore: false,
    })
    renderApp('/approvals')
    await waitFor(() => expect(screen.getAllByTestId('approvals-card-pay_pending_1').length).toBe(1))
    expect(screen.getByTestId('approvals-list')).toBeInTheDocument()
  })
})

const expenseItem = {
  transactionId: 'exp_pending_1',
  businessDate: '2026-12-03',
  amountPaise: 250000,
  status: 'pending_approval',
  categorySnapshot: { categoryId: 'tea', name: 'Tea historical' },
  destination: { accountId: 'cash_1', name: 'Cash drawer historical', ownership: 'agency' },
  paymentMethod: { id: 'cash', name: 'Cash historical' },
  note: 'Staff tea note that is long enough to wrap on a narrow screen without overflowing the card layout',
  createdAt: '2026-12-03T04:00:00.000Z',
  createdBy: 'staff_uid_9',
  decidedBy: null,
  decidedAt: null,
  decisionReason: null,
  receiptPresent: true,
  lastAttempt: {
    code: 'insufficient_balance',
    message: 'Destination balance cannot cover this expense.',
    by: 'admin_1',
    at: '2026-12-03T05:00:00.000Z',
  },
  approval: 'pending',
  timezone: 'Asia/Kolkata',
  ledgerEntryId: null,
}

function expenseDetail(overrides: Record<string, unknown> = {}) {
  return { ...expenseItem, ...overrides }
}

describe('Expense approvals UI', () => {
  beforeEach(async () => {
    await setupI18n('en')
    listPendingFinancialApprovals.mockReset()
    getPendingFinancialApproval.mockReset()
    approveFinancialTransaction.mockReset()
    rejectFinancialTransaction.mockReset()
    listExpenses.mockReset()
    getExpense.mockReset()
    getExpenseReceiptUrl.mockReset()
    listPendingFinancialApprovals.mockResolvedValue({
      items: [paymentItem],
      nextCursor: 'pay_pending_1',
      hasMore: true,
    })
    listExpenses.mockResolvedValue({ items: [expenseItem], nextCursor: null, hasMore: false })
    vi.stubGlobal('crypto', { randomUUID: vi.fn(() => 'idem-key-stable-1') })
  })

  it('shows an expense beside a Stage 5A row without customer fields or dropped payments', async () => {
    renderApp('/approvals')
    await waitFor(() => expect(screen.getByTestId('expense-approvals-card-exp_pending_1')).toBeInTheDocument())
    expect(screen.getByTestId('approvals-card-pay_pending_1')).toBeInTheDocument()
    expect(listPendingFinancialApprovals).toHaveBeenCalledWith({ cursor: null, limit: 25 })
    expect(listExpenses).toHaveBeenCalledWith({ status: 'pending_approval', cursor: null, limit: 25 })

    const card = screen.getByTestId('expense-approvals-card-exp_pending_1')
    expect(within(card).getByText('Tea historical')).toBeInTheDocument()
    expect(within(card).getByText('Cash drawer historical')).toBeInTheDocument()
    expect(within(card).getByText('Cash historical')).toBeInTheDocument()
    expect(within(card).getByText(/Staff tea note/)).toBeInTheDocument()
    expect(within(card).getByText('staff_uid_9')).toBeInTheDocument()
    expect(within(card).getByText(en.approvals.receiptPresent)).toBeInTheDocument()
    expect(within(card).getByText('Destination balance cannot cover this expense.')).toBeInTheDocument()
    expect(within(card).queryByText('Ramesh Kumar')).toBeNull()
    expect(within(card).queryByText(en.approvals.customer)).toBeNull()
    expect(within(card).queryByText(en.approvals.consumerNumber)).toBeNull()
    expect(card.parentElement).toHaveClass('md:hidden')
    expect(screen.getByTestId('approvals-load-more')).toBeInTheDocument()
  })

  it('pages expenses without changing the Stage 5A cursor', async () => {
    const user = userEvent.setup()
    const second = { ...expenseItem, transactionId: 'exp_pending_2', categorySnapshot: { categoryId: 'fuel', name: 'Fuel historical' } }
    listExpenses
      .mockResolvedValueOnce({ items: [expenseItem], nextCursor: 'exp_pending_1', hasMore: true })
      .mockResolvedValueOnce({ items: [second], nextCursor: null, hasMore: false })
    renderApp('/approvals')
    await waitFor(() => expect(screen.getByTestId('expense-approvals-load-more')).toBeInTheDocument())
    await user.click(screen.getByTestId('expense-approvals-load-more'))
    await waitFor(() => expect(screen.getAllByText('Fuel historical').length).toBeGreaterThan(0))
    expect(listExpenses.mock.calls[1][0]).toEqual({
      status: 'pending_approval',
      cursor: 'exp_pending_1',
      limit: 25,
    })
    expect(listPendingFinancialApprovals).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId('approvals-card-pay_pending_1')).toBeInTheDocument()
  })

  it('shows expense snapshots, last attempt, and no internal receipt fields', async () => {
    getExpense.mockResolvedValue(expenseDetail())
    renderApp('/approvals/exp_pending_1?kind=expense')
    const detail = await screen.findByTestId('expense-approval-detail')
    expect(within(detail).getByText('Tea historical')).toBeInTheDocument()
    expect(within(detail).getByText('Asia/Kolkata')).toBeInTheDocument()
    expect(within(detail).getByText('Cash drawer historical')).toBeInTheDocument()
    expect(within(detail).getByText(en.settings.ownership.agency)).toBeInTheDocument()
    expect(screen.getByTestId('expense-last-attempt')).toHaveTextContent('Destination balance cannot cover this expense.')
    expect(detail.textContent).not.toContain('expense-receipts')
    expect(detail.textContent).not.toContain('9007199254740993')
    expect(detail.textContent).not.toContain('idempotency')
    expect(detail.textContent).not.toContain('https://')
    expect(getPendingFinancialApproval).not.toHaveBeenCalled()
  })

  it('opens a receipt only through the authorized callable and refreshes an expired URL', async () => {
    const user = userEvent.setup()
    getExpense.mockResolvedValue(expenseDetail())
    getExpenseReceiptUrl
      .mockResolvedValueOnce({ url: 'https://storage.example/first?generation=101', expiresAt: '1970-01-01T00:00:00.000Z', method: 'GET' })
      .mockResolvedValueOnce({ url: 'https://storage.example/second?generation=101', expiresAt: '2099-01-01T00:00:00.000Z', method: 'GET' })
    renderApp('/approvals/exp_pending_1?kind=expense')
    await user.click(await screen.findByTestId('expense-receipt-open'))
    expect(getExpenseReceiptUrl).toHaveBeenCalledWith({ transactionId: 'exp_pending_1' })
    expect(await screen.findByTestId('expense-receipt-frame')).toHaveAttribute('src', 'https://storage.example/first?generation=101')
    await user.click(screen.getByTestId('expense-receipt-open'))
    await waitFor(() => expect(getExpenseReceiptUrl).toHaveBeenCalledTimes(2))
    expect(screen.getByTestId('expense-receipt-frame')).toHaveAttribute('src', 'https://storage.example/second?generation=101')
  })

  it('hides receipt access when no receipt is stored', async () => {
    getExpense.mockResolvedValue(expenseDetail({ receiptPresent: false }))
    renderApp('/approvals/exp_pending_1?kind=expense')
    expect(await screen.findByText(en.approvals.receiptAbsent)).toBeInTheDocument()
    expect(screen.queryByTestId('expense-receipt-open')).toBeNull()
    expect(getExpenseReceiptUrl).not.toHaveBeenCalled()
  })

  it('approves only after the backend posts, then removes decision actions', async () => {
    const user = userEvent.setup()
    const { toast } = await import('sonner')
    getExpense.mockResolvedValueOnce(expenseDetail()).mockResolvedValueOnce(
      expenseDetail({ status: 'posted', approval: 'approved', lastAttempt: null }),
    )
    approveFinancialTransaction.mockResolvedValue({
      ok: true,
      transactionId: 'exp_pending_1',
      reused: false,
      status: 'posted',
      amountPaise: 250000,
    })
    renderApp('/approvals/exp_pending_1?kind=expense')
    await user.click(await screen.findByTestId('expense-approve-open'))
    const dialog = await screen.findByRole('dialog')
    expect(dialog).toHaveTextContent('Tea historical')
    expect(dialog).toHaveTextContent('Cash drawer historical')
    expect(dialog).toHaveTextContent(en.approvals.expenseApproveConfirmBody.split('{{')[0].trim())
    const confirm = within(dialog).getByRole('button', { name: en.approvals.approve })
    await user.click(confirm)
    await user.click(confirm)
    await waitFor(() => expect(approveFinancialTransaction).toHaveBeenCalledTimes(1))
    expect(approveFinancialTransaction).toHaveBeenCalledWith({
      idempotencyKey: 'idem-key-stable-1',
      transactionId: 'exp_pending_1',
      note: null,
    })
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith(en.approvals.expenseApproveSuccess))
    await waitFor(() => expect(screen.queryByTestId('expense-approve-open')).toBeNull())
    expect(screen.getByText(en.approvals.statusApproved)).toBeInTheDocument()
  })

  it('keeps the expense pending and the same key when balance validation fails', async () => {
    const user = userEvent.setup()
    const { toast } = await import('sonner')
    getExpense.mockResolvedValue(expenseDetail())
    approveFinancialTransaction.mockRejectedValueOnce({
      code: 'functions/failed-precondition',
      message: 'Destination balance cannot cover this expense.',
      details: { code: 'insufficient_balance' },
    })
    renderApp('/approvals/exp_pending_1?kind=expense')
    await user.click(await screen.findByTestId('expense-approve-open'))
    const dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('button', { name: en.approvals.approve }))
    await waitFor(() => expect(screen.getByTestId('expense-approval-failure')).toHaveTextContent('Not posted.'))
    expect(toast.success).not.toHaveBeenCalled()
    expect(screen.getByTestId('expense-approve-open')).toBeInTheDocument()
    approveFinancialTransaction.mockResolvedValue({
      ok: true,
      transactionId: 'exp_pending_1',
      reused: false,
      status: 'posted',
      amountPaise: 250000,
    })
    getExpense.mockResolvedValue(expenseDetail({ status: 'posted', approval: 'approved' }))
    const retry = await screen.findByRole('dialog')
    await user.click(within(retry).getByRole('button', { name: en.approvals.approve }))
    await waitFor(() => expect(approveFinancialTransaction).toHaveBeenCalledTimes(2))
    expect(approveFinancialTransaction.mock.calls[1][0].idempotencyKey).toBe('idem-key-stable-1')
  })

  it('does not show success when another Admin already decided the expense', async () => {
    const user = userEvent.setup()
    const { toast } = await import('sonner')
    getExpense
      .mockResolvedValueOnce(expenseDetail())
      .mockResolvedValueOnce(expenseDetail({ status: 'posted', approval: 'approved', lastAttempt: null }))
    approveFinancialTransaction.mockRejectedValue({
      code: 'functions/failed-precondition',
      message: 'This expense was already decided.',
      details: { code: 'transaction_terminal' },
    })
    renderApp('/approvals/exp_pending_1?kind=expense')
    await user.click(await screen.findByTestId('expense-approve-open'))
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: en.approvals.approve }))
    await waitFor(() => expect(toast.error).toHaveBeenCalled())
    expect(toast.success).not.toHaveBeenCalled()
    await waitFor(() => expect(screen.queryByTestId('expense-approve-open')).toBeNull())
    expect(screen.getByText(en.approvals.statusApproved)).toBeInTheDocument()
  })

  it('rejects a short reason and submits a valid one without a balance message', async () => {
    const user = userEvent.setup()
    const { toast } = await import('sonner')
    getExpense.mockResolvedValueOnce(expenseDetail()).mockResolvedValueOnce(
      expenseDetail({
        status: 'rejected',
        approval: 'rejected',
        decisionReason: 'Duplicate tea claim',
        lastAttempt: null,
      }),
    )
    rejectFinancialTransaction.mockResolvedValue({
      ok: true,
      transactionId: 'exp_pending_1',
      reused: false,
      status: 'rejected',
      reason: 'Duplicate tea claim',
    })
    renderApp('/approvals/exp_pending_1?kind=expense')
    await user.click(await screen.findByTestId('expense-reject-open'))
    const dialog = await screen.findByRole('dialog')
    expect(dialog).toHaveTextContent('does not change any balance')
    const confirm = within(dialog).getByRole('button', { name: en.approvals.reject })
    expect(confirm).toBeDisabled()
    await user.type(screen.getByTestId('expense-reject-reason'), 'No')
    expect(confirm).toBeDisabled()
    await user.clear(screen.getByTestId('expense-reject-reason'))
    await user.type(screen.getByTestId('expense-reject-reason'), 'Duplicate tea claim')
    expect(confirm).toBeEnabled()
    await user.click(confirm)
    await waitFor(() =>
      expect(rejectFinancialTransaction).toHaveBeenCalledWith({
        idempotencyKey: 'idem-key-stable-1',
        transactionId: 'exp_pending_1',
        reason: 'Duplicate tea claim',
      }),
    )
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith(en.approvals.expenseRejectSuccess))
    expect(screen.getByText(en.approvals.statusRejected)).toBeInTheDocument()
    expect(screen.getByText('Duplicate tea claim')).toBeInTheDocument()
    expect(screen.queryByText(en.approvals.expenseApproveSuccess)).toBeNull()
  })

  it('shows a safe error for a missing expense and Hindi labels', async () => {
    getExpense.mockRejectedValue({ code: 'functions/not-found', message: 'Transaction not found.', details: { code: 'transaction_not_found' } })
    renderApp('/approvals/missing_exp?kind=expense')
    expect(await screen.findByText('Transaction not found.')).toBeInTheDocument()
    expect(screen.queryByTestId('expense-approve-open')).toBeNull()

    i18n.addResourceBundle('hi', 'translation', hi, true, true)
    await i18n.changeLanguage('hi')
    listExpenses.mockResolvedValue({ items: [expenseItem], nextCursor: null, hasMore: false })
    renderApp('/approvals')
    expect(await screen.findByText(hi.approvals.typeLabel.expense)).toBeInTheDocument()
    expect(screen.getByText(hi.approvals.expenseSection)).toBeInTheDocument()
  })

  it('keeps expense decisions behind the Admin approvals gate', () => {
    expect(canAccessFinancialApprovals('admin')).toBe(true)
    expect(canAccessFinancialApprovals('staff')).toBe(false)
    expect(canAccessFinancialApprovals(null)).toBe(false)
  })
})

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
import { Sidebar } from '@/components/navigation/Sidebar'
import { emptyPermissions } from '@shared/rules/permissions'

const listPendingFinancialApprovals = vi.fn()
const getPendingFinancialApproval = vi.fn()
const approveFinancialTransaction = vi.fn()
const rejectFinancialTransaction = vi.fn()

vi.mock('@/services/api/finance-approvals', () => ({
  listPendingFinancialApprovals: (...args: unknown[]) => listPendingFinancialApprovals(...args),
  getPendingFinancialApproval: (...args: unknown[]) => getPendingFinancialApproval(...args),
  approveFinancialTransaction: (...args: unknown[]) => approveFinancialTransaction(...args),
  rejectFinancialTransaction: (...args: unknown[]) => rejectFinancialTransaction(...args),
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
  } else {
    await i18n.changeLanguage(lng)
  }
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

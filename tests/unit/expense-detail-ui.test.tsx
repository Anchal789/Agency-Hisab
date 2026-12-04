import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import i18n from 'i18next'
import { initReactI18next, I18nextProvider } from 'react-i18next'
import { MemoryRouter, Route, Routes } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { en } from '@/i18n/en'
import { ExpenseDetailPage } from '@/modules/expenses/ExpenseDetailPage'

const getExpense = vi.fn()
const getExpenseReceiptUrl = vi.fn()

vi.mock('@/services/api/finance-expenses', () => ({
  getExpense: (...args: unknown[]) => getExpense(...args),
  getExpenseReceiptUrl: (...args: unknown[]) => getExpenseReceiptUrl(...args),
}))

const expense = {
  transactionId: 'exp_posted',
  businessDate: '2026-12-02',
  amountPaise: 20000,
  status: 'posted',
  categorySnapshot: { categoryId: 'tea', name: 'Tea historical' },
  destination: { accountId: 'dest_cash', name: 'Cash drawer historical', ownership: 'agency' },
  paymentMethod: { id: 'cash', name: 'Cash historical' },
  note: 'Staff tea',
  createdAt: '2026-12-02T04:00:00.000Z',
  createdBy: 'staff_1',
  decidedBy: null,
  decidedAt: null,
  decisionReason: null,
  receiptPresent: true,
  lastAttempt: null,
  approval: null,
  timezone: 'Asia/Kolkata',
  ledgerEntryId: 'expense_exp_posted',
}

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

function renderDetail(id = 'exp_posted') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[`/expenses/${id}`]}>
          <Routes>
            <Route path="/expenses/:transactionId" element={<ExpenseDetailPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    </I18nextProvider>,
  )
}

describe('Expense detail from Hisab', () => {
  beforeEach(async () => {
    await setupI18n()
    getExpense.mockReset()
    getExpenseReceiptUrl.mockReset()
  })

  it('shows the stored category snapshot and opens a receipt only through the callable', async () => {
    const user = userEvent.setup()
    getExpense.mockResolvedValue(expense)
    getExpenseReceiptUrl.mockResolvedValue({
      url: 'https://storage.example/receipt?generation=101',
      expiresAt: '2099-01-01T00:00:00.000Z',
      method: 'GET',
    })
    renderDetail()
    const detail = await screen.findByTestId('expense-detail')
    expect(detail).toHaveTextContent('Tea historical')
    expect(detail).toHaveTextContent('Cash drawer historical')
    expect(detail).toHaveTextContent('Cash historical')
    expect(detail).toHaveTextContent('Asia/Kolkata')
    expect(screen.getByText(en.expenseDetail.posted)).toBeInTheDocument()
    expect(detail).toHaveTextContent(en.mainHisab.outgoing)
    expect(detail.textContent).not.toContain('expense-receipts')
    expect(detail.textContent).not.toContain('expense_exp_posted')
    expect(detail.textContent).not.toContain('idempotency')
    await user.click(screen.getByRole('button', { name: en.approvals.openReceipt }))
    await waitFor(() => expect(getExpenseReceiptUrl).toHaveBeenCalledWith({ transactionId: 'exp_posted' }))
  })

  it('does not label a pending expense as posted', async () => {
    getExpense.mockResolvedValue({ ...expense, status: 'pending_approval', transactionId: 'exp_pending' })
    renderDetail('exp_pending')
    expect(await screen.findByText(en.expenseDetail.pending)).toBeInTheDocument()
    expect(screen.getByText(en.expenseDetail.notPosted)).toBeInTheDocument()
    expect(screen.queryByText(en.expenseDetail.posted)).toBeNull()
  })

  it('shows the same not-found message for a missing or unauthorized expense', async () => {
    getExpense.mockRejectedValue({
      code: 'functions/not-found',
      message: 'Transaction not found.',
      details: { code: 'transaction_not_found' },
    })
    renderDetail('exp_other')
    expect(await screen.findByText('Transaction not found.')).toBeInTheDocument()
    expect(screen.queryByText('Tea historical')).toBeNull()
  })
})

import { useInfiniteQuery } from '@tanstack/react-query'
import { useMemo, useState } from 'react'
import { Link } from 'react-router'
import { useTranslation } from 'react-i18next'
import { formatBusinessDate } from '@shared/calculations/business-date'
import { formatPaise } from '@shared/models/money'
import { EmptyState } from '@/components/common/EmptyState'
import { ErrorState } from '@/components/common/ErrorState'
import { LoadingState } from '@/components/common/LoadingState'
import { PageContainer } from '@/components/common/PageContainer'
import { PageHeader } from '@/components/common/PageHeader'
import { FilterPanel } from '@/components/forms/FilterPanel'
import { SearchInput } from '@/components/forms/SearchInput'
import { DataTable, type DataColumn } from '@/components/tables/DataTable'
import { Button } from '@/components/ui/button'
import { callableErrorMessage } from '@/services/errors'
import { listCustomerDues, type CustomerDuesListItem } from '@/services/api/finance-customer-dues'

export function CustomerDuesPage() {
  const { t, i18n } = useTranslation()
  const language = i18n.language === 'hi' ? 'hi' : 'en'
  const [searchInput, setSearchInput] = useState('')
  const [appliedSearch, setAppliedSearch] = useState('')

  const listQuery = useInfiniteQuery({
    queryKey: ['customer-dues', appliedSearch],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) =>
      listCustomerDues({
        search: appliedSearch || null,
        cursor: pageParam,
        limit: 25,
      }),
    getNextPageParam: (lastPage) => (lastPage.hasMore ? lastPage.nextCursor : undefined),
  })

  const items = useMemo(() => listQuery.data?.pages.flatMap((page) => page.items) ?? [], [listQuery.data])
  const published = listQuery.data?.pages[0]?.published ?? true

  const columns = useMemo<Array<DataColumn<CustomerDuesListItem>>>(
    () => [
      {
        id: 'name',
        header: t('dues.customer'),
        cell: (row) => (
          <Link className="font-medium text-accent underline-offset-2 hover:underline" to={`/dues/${row.customerId}`}>
            {row.displayName}
          </Link>
        ),
      },
      {
        id: 'consumer',
        header: t('dues.consumerNumber'),
        cell: (row) => <span className="font-mono text-xs sm:text-sm">{row.consumerNumber || '—'}</span>,
      },
      {
        id: 'outstanding',
        header: t('dues.outstanding'),
        cell: (row) => <span className="tabular-nums font-medium">{formatPaise(row.totalOutstandingPaise, language)}</span>,
      },
      {
        id: 'credit',
        header: t('dues.creditAvailable'),
        cell: (row) => (
          <span className="tabular-nums">{formatPaise(row.creditOutstandingPaise, language)}</span>
        ),
      },
      {
        id: 'oldest',
        header: t('dues.oldestDue'),
        cell: (row) =>
          row.oldestBusinessDate ? formatBusinessDate(row.oldestBusinessDate, i18n.language) : '—',
      },
      {
        id: 'aging',
        header: t('dues.aging'),
        cell: (row) =>
          row.agingDays == null ? '—' : t('dues.agingDays', { count: row.agingDays }),
      },
      {
        id: 'actions',
        header: t('table.actions'),
        cell: (row) => (
          <Button asChild variant="outline" size="sm">
            <Link to={`/dues/${row.customerId}`}>{t('dues.view')}</Link>
          </Button>
        ),
      },
    ],
    [i18n.language, language, t],
  )

  return (
    <PageContainer>
      <PageHeader title={t('dues.title')} description={t('dues.subtitle')} />

      <FilterPanel>
        <div className="flex w-full flex-col gap-3 sm:flex-row sm:items-end justify-between">
          <div className="min-w-0 flex-1">
            <SearchInput
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              placeholder={t('dues.searchPlaceholder')}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  setAppliedSearch(searchInput.trim())
                }
              }}
            />
          </div>
          <div className="flex gap-2">
            <Button type="button" onClick={() => setAppliedSearch(searchInput.trim())}>
              {t('common.search')}
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setSearchInput('')
                setAppliedSearch('')
              }}
            >
              {t('common.clear')}
            </Button>
          </div>
        </div>
      </FilterPanel>

      {listQuery.isLoading ? <LoadingState label={t('common.loading')} /> : null}

      {listQuery.isError ? (
        <ErrorState
          title={t('dues.loadErrorTitle')}
          description={callableErrorMessage(listQuery.error, t)}
        />
      ) : null}

      {!listQuery.isLoading && !listQuery.isError && !published ? (
        <EmptyState title={t('dues.notPublishedTitle')} description={t('dues.notPublishedBody')} />
      ) : null}

      {!listQuery.isLoading && !listQuery.isError && published && items.length === 0 ? (
        <EmptyState title={t('dues.emptyTitle')} description={t('dues.emptyBody')} />
      ) : null}

      {!listQuery.isLoading && !listQuery.isError && published && items.length > 0 ? (
        <div className="space-y-4">
          <DataTable columns={columns} data={items} rowKey={(row) => row.customerId} />
          {listQuery.hasNextPage ? (
            <Button
              variant="outline"
              disabled={listQuery.isFetchingNextPage}
              onClick={() => void listQuery.fetchNextPage()}
            >
              {listQuery.isFetchingNextPage ? t('common.loading') : t('common.loadMore')}
            </Button>
          ) : null}
        </div>
      ) : null}
    </PageContainer>
  )
}

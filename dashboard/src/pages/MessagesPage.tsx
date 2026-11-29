import { useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { formatDistanceToNow } from 'date-fns';
import { parseDate } from '../utils/date';
import { Send } from 'lucide-react';
import { usePaginatedEntries } from '../hooks/usePaginatedEntries';
import { useEntryFilters } from '../hooks/useEntryFilters';
import { useRangeFilters } from '../hooks/useRangeFilters';
import RangeFilters from '../components/RangeFilters';
import { NewEntriesButton, LoadMoreButton } from '../components/PaginationControls';
import PageHeader from '../components/PageHeader';
import DataTable, { Column, TextCell, DurationCell } from '../components/DataTable';
import ClickableBadge from '../components/ClickableBadge';
import { MessageEntry, isMessageEntry } from '../types';

export default function MessagesPage() {
  const navigate = useNavigate();

  const { addFilter, clearAll, serverFilters, headerFilters } = useEntryFilters('messages');

  const { rangeFilters, windowMinutes } = useRangeFilters();

  const {
    entries: allEntries,
    loading,
    refreshing,
    error,
    refresh,
    newEntriesCount,
    hasMore,
    loadMore,
    loadNew,
    autoRefreshEnabled,
    live,
    setAutoRefresh,
    meta,
    isHighlighted,
  } = usePaginatedEntries<MessageEntry>({
    type: 'message',
    limit: 50,
    filters: { ...serverFilters, ...rangeFilters },
    windowMinutes,
  });

  const entries = allEntries.filter((entry): entry is MessageEntry => isMessageEntry(entry));

  const tableColumns: Column<MessageEntry>[] = useMemo(
    () => [
      {
        key: 'pattern',
        header: 'Pattern',
        minWidth: '220px',
        render: (entry) => (
          <ClickableBadge
            onClick={(e) => {
              e.stopPropagation();
              addFilter('patterns', entry.payload.pattern);
            }}
            className="font-mono"
          >
            {entry.payload.pattern}
          </ClickableBadge>
        ),
      },
      {
        key: 'transport',
        header: 'Transport',
        width: '110px',
        render: (entry) => (
          <ClickableBadge
            onClick={(e) => {
              e.stopPropagation();
              addFilter('transports', entry.payload.transport);
            }}
          >
            {entry.payload.transport.toUpperCase()}
          </ClickableBadge>
        ),
      },
      {
        key: 'kind',
        header: 'Kind',
        width: '100px',
        render: (entry) => (
          <TextCell secondary>{entry.payload.kind === 'event' ? 'Event' : 'Request'}</TextCell>
        ),
      },
      {
        key: 'handler',
        header: 'Handler',
        render: (entry) => (
          <TextCell mono secondary truncate>
            {entry.payload.handler ?? '-'}
          </TextCell>
        ),
      },
      {
        key: 'status',
        header: 'Status',
        width: '110px',
        render: (entry) => (
          <ClickableBadge
            onClick={(e) => {
              e.stopPropagation();
              addFilter('statuses', entry.payload.status);
            }}
          >
            {entry.payload.status.toUpperCase()}
          </ClickableBadge>
        ),
      },
      {
        key: 'duration',
        header: 'Duration',
        width: '100px',
        align: 'right',
        render: (entry) => <DurationCell ms={entry.payload.duration || 0} />,
      },
      {
        key: 'time',
        header: 'Time',
        width: '170px',
        align: 'right',
        render: (entry) => (
          <TextCell secondary className="text-xs">
            {formatDistanceToNow(parseDate(entry.createdAt), { addSuffix: true })}
          </TextCell>
        ),
      },
    ],
    [addFilter],
  );

  if (loading && entries.length === 0) {
    return (
      <div className="flex items-center justify-center h-64" role="status" aria-label="Loading...">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary-600"></div>
      </div>
    );
  }

  return (
    <div>
      <PageHeader
        title="Messages"
        icon={Send}
        iconColor="text-sky-600 dark:text-sky-400"
        count={entries.length}
        totalCount={meta?.total}
        clearable={{ type: 'message', label: 'messages', onCleared: refresh }}
        refreshing={refreshing}
        autoRefreshEnabled={autoRefreshEnabled}
        live={live}
        onAutoRefreshToggle={setAutoRefresh}
        filters={headerFilters}
        filterControls={<RangeFilters route="messages" />}
        onClearAllFilters={clearAll}
      />

      <div className="space-y-4">
        <NewEntriesButton count={newEntriesCount} onClick={loadNew} loading={refreshing} />

        <DataTable
          columns={tableColumns}
          data={entries}
          keyExtractor={(entry) => entry.id}
          onRowClick={(entry) => navigate(`/messages/${entry.id}`)}
          rowClassName={(entry) => (isHighlighted(entry.id) ? 'highlight-new' : '')}
          emptyMessage="No microservice messages recorded yet"
          watcher="message"
          error={error}
          onRetry={refresh}
          emptyIcon={<Send className="h-8 w-8 text-gray-400 dark:text-gray-500" />}
        />

        <LoadMoreButton hasMore={hasMore} onClick={loadMore} loading={refreshing} />
      </div>
    </div>
  );
}

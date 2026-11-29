import { useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { formatDistanceToNow } from 'date-fns';
import { parseDate } from '../utils/date';
import { Plug } from 'lucide-react';
import { usePaginatedEntries } from '../hooks/usePaginatedEntries';
import { useEntryFilters } from '../hooks/useEntryFilters';
import { useRangeFilters } from '../hooks/useRangeFilters';
import RangeFilters from '../components/RangeFilters';
import { NewEntriesButton, LoadMoreButton } from '../components/PaginationControls';
import PageHeader from '../components/PageHeader';
import DataTable, { Column, TextCell, DurationCell } from '../components/DataTable';
import ClickableBadge from '../components/ClickableBadge';
import { WebSocketEntry, isWebSocketEntry } from '../types';

export default function WebSocketsPage() {
  const navigate = useNavigate();

  const { addFilter, clearAll, serverFilters, headerFilters } = useEntryFilters('websockets');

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
  } = usePaginatedEntries<WebSocketEntry>({
    type: 'websocket',
    limit: 50,
    filters: { ...serverFilters, ...rangeFilters },
    windowMinutes,
  });

  const entries = allEntries.filter((entry): entry is WebSocketEntry => isWebSocketEntry(entry));

  const tableColumns: Column<WebSocketEntry>[] = useMemo(
    () => [
      {
        key: 'event',
        header: 'Event',
        minWidth: '200px',
        render: (entry) => (
          <ClickableBadge
            onClick={(e) => {
              e.stopPropagation();
              addFilter('events', entry.payload.event);
            }}
            className="font-mono"
          >
            {entry.payload.event}
          </ClickableBadge>
        ),
      },
      {
        key: 'gateway',
        header: 'Gateway',
        render: (entry) => (
          <ClickableBadge
            onClick={(e) => {
              e.stopPropagation();
              addFilter('gateways', entry.payload.gateway);
            }}
            className="font-mono"
          >
            {entry.payload.gateway}
          </ClickableBadge>
        ),
      },
      {
        key: 'adapter',
        header: 'Adapter',
        width: '110px',
        render: (entry) => <TextCell secondary>{entry.payload.adapter ?? '-'}</TextCell>,
      },
      {
        key: 'client',
        header: 'Client',
        width: '160px',
        render: (entry) => (
          <TextCell mono secondary truncate>
            {entry.payload.clientId ?? '-'}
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
        title="WebSockets"
        icon={Plug}
        iconColor="text-zinc-600 dark:text-zinc-400"
        count={entries.length}
        totalCount={meta?.total}
        clearable={{ type: 'websocket', label: 'WebSocket messages', onCleared: refresh }}
        refreshing={refreshing}
        autoRefreshEnabled={autoRefreshEnabled}
        live={live}
        onAutoRefreshToggle={setAutoRefresh}
        filters={headerFilters}
        filterControls={<RangeFilters route="websockets" />}
        onClearAllFilters={clearAll}
      />

      <div className="space-y-4">
        <NewEntriesButton count={newEntriesCount} onClick={loadNew} loading={refreshing} />

        <DataTable
          columns={tableColumns}
          data={entries}
          keyExtractor={(entry) => entry.id}
          onRowClick={(entry) => navigate(`/websockets/${entry.id}`)}
          rowClassName={(entry) => (isHighlighted(entry.id) ? 'highlight-new' : '')}
          emptyMessage="No WebSocket messages recorded yet"
          watcher="websocket"
          error={error}
          onRetry={refresh}
          emptyIcon={<Plug className="h-8 w-8 text-gray-400 dark:text-gray-500" />}
        />

        <LoadMoreButton hasMore={hasMore} onClick={loadMore} loading={refreshing} />
      </div>
    </div>
  );
}

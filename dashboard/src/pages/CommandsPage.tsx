import { useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { formatDistanceToNow } from 'date-fns';
import { parseDate } from '../utils/date';
import { Terminal } from 'lucide-react';
import { usePaginatedEntries } from '../hooks/usePaginatedEntries';
import { useEntryFilters } from '../hooks/useEntryFilters';
import { useRangeFilters } from '../hooks/useRangeFilters';
import RangeFilters from '../components/RangeFilters';
import {
  NewEntriesButton,
  LoadMoreButton,
} from '../components/PaginationControls';
import PageHeader from '../components/PageHeader';
import DataTable, {
  Column,
  TextCell,
  DurationCell,
} from '../components/DataTable';
import ClickableBadge from '../components/ClickableBadge';
import { CommandEntry, isCommandEntry } from '../types';

export default function CommandsPage() {
  const navigate = useNavigate();

  // Use centralized filter hook - all config comes from entryTypes.ts
  const {
    addFilter,
    clearAll,
    serverFilters,
    headerFilters,
  } = useEntryFilters('commands');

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
  } = usePaginatedEntries<CommandEntry>({
    type: 'command',
    limit: 50,
    filters: { ...serverFilters, ...rangeFilters },
    windowMinutes,
  });

  // Type guard filter only (server handles the actual filtering)
  const entries = allEntries.filter((entry): entry is CommandEntry => isCommandEntry(entry));

  // Table columns definition
  const tableColumns: Column<CommandEntry>[] = useMemo(() => [
    {
      key: 'kind',
      header: 'Kind',
      width: '100px',
      render: (entry) => {
        // Recorded before there were kinds, by the one bus there was.
        const kind = entry.payload.kind ?? 'command';
        return (
          <ClickableBadge
            onClick={(e) => { e.stopPropagation(); addFilter('kinds', kind); }}
          >
            {kind.toUpperCase()}
          </ClickableBadge>
        );
      },
    },
    {
      key: 'name',
      header: 'Name',
      minWidth: '250px',
      render: (entry) => (
        <ClickableBadge
          onClick={(e) => { e.stopPropagation(); addFilter('names', entry.payload.name); }}
          className="font-mono"
        >
          {entry.payload.name}
        </ClickableBadge>
      ),
    },
    {
      key: 'handler',
      header: 'Handler',
      minWidth: '200px',
      render: (entry) => entry.payload.handler ? (
        <TextCell mono truncate maxWidth="250px">
          {entry.payload.handler}
        </TextCell>
      ) : (
        <TextCell secondary>-</TextCell>
      ),
    },
    {
      key: 'status',
      header: 'Status',
      width: '100px',
      render: (entry) => (
        <ClickableBadge
          onClick={(e) => { e.stopPropagation(); addFilter('statuses', entry.payload.status); }}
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
      render: (entry) => (
        <DurationCell ms={entry.payload.duration ?? 0} />
      ),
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
  ], [addFilter]);

  // Only show full-page spinner on initial load when no data exists
  if (loading && entries.length === 0) {
    return (
      <div className="flex items-center justify-center h-64" role="status" aria-label="Loading...">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary-600"></div>
      </div>
    );
  }

  // Calculate dynamic padding based on header height

  return (
    <div>
      {/* Page Header */}
      <PageHeader
        title="Commands"
        icon={Terminal}
        iconColor="text-green-600 dark:text-green-400"
        count={entries.length}
        totalCount={meta?.total}
        clearable={{ type: 'command', label: 'commands', onCleared: refresh }}
        refreshing={refreshing}
        autoRefreshEnabled={autoRefreshEnabled}
        live={live}
        onAutoRefreshToggle={setAutoRefresh}
        filters={headerFilters}
        filterControls={<RangeFilters route="commands" />}
        onClearAllFilters={clearAll}
      />

      {/* Content */}
      <div className="space-y-4">
        {/* New entries button */}
        <NewEntriesButton
          count={newEntriesCount}
          onClick={loadNew}
          loading={refreshing}
        />

        <DataTable
          columns={tableColumns}
          data={entries}
          keyExtractor={(entry) => entry.id}
          onRowClick={(entry) => navigate(`/commands/${entry.id}`)}
          rowClassName={(entry) => isHighlighted(entry.id) ? 'highlight-new' : ''}
          emptyMessage="No commands, queries or events recorded yet"
          watcher="command"
          error={error}
          onRetry={refresh}
          emptyIcon={<Terminal className="h-8 w-8 text-gray-400 dark:text-gray-500" />}
        />

        {/* Load more button */}
        <LoadMoreButton
          hasMore={hasMore}
          onClick={loadMore}
          loading={refreshing}
        />
      </div>
    </div>
  );
}

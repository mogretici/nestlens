import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { format, formatDistanceToNow } from 'date-fns';
import { GraphQLEntry, JsonValue } from '../types';
import { parseDate } from '../utils/date';
import DetailRow from './DetailRow';
import ClickableBadge, { BadgeList } from './ClickableBadge';
import { GraphQLErrorBadge, N1WarningBadge } from './DataTable';
import Tabs from './Tabs';
import UserCard from './UserCard';
import { ControlledInlineJson } from './JsonViewerWithToolbar';
import { useJsonToolbar } from './useJsonToolbar';
import { InlineGraphQLViewer } from './GraphQLViewer';
import { useGraphQLToolbar } from './useGraphQLToolbar';
import { RecordedJson, UnrecordedField } from './NotCaptured';
import { recordedField, recordedValue } from '../utils/recordedField';
import { AlertTriangle, Clock, Layers, Zap, Send, ServerIcon } from 'lucide-react';

interface GraphQLDetailViewProps {
  entry: GraphQLEntry;
}

function formatDuration(ms: number): string {
  if (ms < 1) return `${(ms * 1000).toFixed(0)} us`;
  if (ms < 1000) return `${ms.toFixed(2)} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

/**
 * Field traces are recorded in nanoseconds; everything else here is in
 * milliseconds.
 *
 * `GraphQLFieldTrace` says so on both of its numbers and `GraphQLPayload.duration`
 * says milliseconds on its own, and the waterfall divided one by the other.
 * Measured against the example application on an operation that took 3.44ms:
 *
 *     orders   1213.04 s      (1,213,042 ns)
 *     product   164.92 s
 *     id          7.00 s
 *
 * — every number a million times too large, and every bar positioned at some
 * tens of millions of percent, which is to say off the right-hand edge.
 */
const NS_PER_MS = 1_000_000;


// Timing breakdown visualization
function TimingBreakdown({
  parsing,
  validation,
  execution,
  total,
}: {
  parsing?: number;
  validation?: number;
  execution?: number;
  total: number;
}) {
  if (!parsing && !validation && !execution) return null;

  const segments = [
    { label: 'Parsing', value: parsing, color: 'bg-blue-400' },
    { label: 'Validation', value: validation, color: 'bg-purple-400' },
    { label: 'Execution', value: execution, color: 'bg-green-400' },
  ].filter((s) => s.value !== undefined && s.value > 0);

  const measured = segments.reduce((sum, s) => sum + (s.value ?? 0), 0);
  const unmeasured = total - measured;

  return (
    <div className="space-y-2">
      {/* Bar visualization */}
      <div className="h-3 rounded-full overflow-hidden bg-gray-100 dark:bg-gray-700 flex">
        {segments.map((segment, i) => (
          <div
            key={i}
            className={`${segment.color} transition-all`}
            style={{ width: `${((segment.value ?? 0) / total) * 100}%` }}
            title={`${segment.label}: ${formatDuration(segment.value ?? 0)}`}
          />
        ))}
        {unmeasured > 0 && (
          <div
            className="bg-gray-300 dark:bg-gray-600"
            style={{ width: `${(unmeasured / total) * 100}%` }}
            title={`Other: ${formatDuration(unmeasured)}`}
          />
        )}
      </div>

      {/* Legend */}
      <div className="flex flex-wrap gap-3 text-xs text-gray-600 dark:text-gray-400">
        {segments.map((segment, i) => (
          <div key={i} className="flex items-center gap-1.5">
            <div className={`w-2.5 h-2.5 rounded-sm ${segment.color}`} />
            <span>{segment.label}: {formatDuration(segment.value ?? 0)}</span>
          </div>
        ))}
        {unmeasured > 0 && (
          <div className="flex items-center gap-1.5">
            <div className="w-2.5 h-2.5 rounded-sm bg-gray-300 dark:bg-gray-600" />
            <span>Other: {formatDuration(unmeasured)}</span>
          </div>
        )}
      </div>
    </div>
  );
}

// N+1 Warnings section
function N1WarningsSection({ warnings }: { warnings: GraphQLEntry['payload']['potentialN1'] }) {
  if (!warnings || warnings.length === 0) return null;

  return (
    <div className="card border-amber-200 dark:border-amber-800">
      <div className="px-4 py-3 border-b border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-900/20">
        <h2 className="text-lg font-semibold text-amber-800 dark:text-amber-200 flex items-center gap-2">
          <AlertTriangle className="h-5 w-5" />
          Potential N+1 Queries ({warnings.length})
        </h2>
      </div>
      <div className="divide-y divide-amber-100 dark:divide-amber-900/30">
        {warnings.map((warning, i) => (
          <div key={i} className="p-4">
            <div className="flex items-start justify-between">
              <div>
                <code className="text-sm font-mono text-amber-700 dark:text-amber-300">
                  {warning.parentType}.{warning.field}
                </code>
                <p className="text-sm text-gray-600 dark:text-gray-400 mt-1">
                  Called <span className="font-semibold text-amber-600 dark:text-amber-400">{warning.count} times</span>
                </p>
              </div>
            </div>
            <p className="text-sm text-gray-500 dark:text-gray-500 mt-2">
              {warning.suggestion}
            </p>
          </div>
        ))}
      </div>
    </div>
  );
}

// GraphQL Errors section
/**
 * How many errors there were, and how many of them are here.
 *
 * An operation can fail a hundred ways at once — graphql-js stops validating
 * there — and only the first few are recorded. Printing the recorded count on
 * its own would report ten errors for an operation that had a hundred and one.
 */
const errorHeading = (recorded: number, total?: number): string =>
  total && total > recorded ? `${recorded} of ${total}` : String(recorded);

function GraphQLErrorsSection({
  errors,
  errorCount,
}: {
  errors: GraphQLEntry['payload']['errors'];
  errorCount?: number;
}) {
  if (!errors || errors.length === 0) return null;

  return (
    <div className="card border-red-200 dark:border-red-800">
      <div className="px-4 py-3 border-b border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-900/20">
        <h2 className="text-lg font-semibold text-red-800 dark:text-red-200">
          GraphQL Errors ({errorHeading(errors.length, errorCount)})
        </h2>
      </div>
      <div className="divide-y divide-red-100 dark:divide-red-900/30">
        {errors.map((error, i) => (
          <div key={i} className="p-4">
            <p className="text-sm font-medium text-red-700 dark:text-red-300">
              {error.message}
            </p>
            {error.path && error.path.length > 0 && (
              <p className="text-xs text-gray-500 dark:text-gray-400 mt-1 font-mono">
                Path: {error.path.join(' > ')}
              </p>
            )}
            {error.locations && error.locations.length > 0 && (
              <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                Location: {error.locations.map(l => `Line ${l.line}, Col ${l.column}`).join('; ')}
              </p>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

// Field traces waterfall
function ResolverWaterfall({ traces, totalDuration }: { traces: GraphQLEntry['payload']['fieldTraces']; totalDuration: number }) {
  if (!traces || traces.length === 0) return null;

  // Sort by start offset
  const sortedTraces = [...traces].sort((a, b) => a.startOffset - b.startOffset);

  // The operation's own duration is what the bars are drawn against, and a
  // resolver can finish after it — a fire-and-forget write, a trailing log —
  // so the window is whichever is longer.
  const windowMs = Math.max(
    totalDuration,
    ...sortedTraces.map((trace) => (trace.startOffset + trace.duration) / NS_PER_MS),
  );

  return (
    <div className="space-y-1">
      {sortedTraces.map((trace, i) => {
        const startMs = trace.startOffset / NS_PER_MS;
        const durationMs = trace.duration / NS_PER_MS;
        const leftPercent = windowMs > 0 ? (startMs / windowMs) * 100 : 0;
        const widthPercent = Math.min(
          Math.max(windowMs > 0 ? (durationMs / windowMs) * 100 : 0, 0.5),
          100 - leftPercent,
        );

        return (
          <div key={i} className="flex items-center gap-2 text-xs">
            <div className="w-40 truncate text-gray-600 dark:text-gray-400 font-mono" title={trace.path}>
              {trace.fieldName}
            </div>
            <div className="flex-1 h-4 bg-gray-100 dark:bg-gray-700 rounded-sm relative">
              <div
                className="absolute h-full bg-primary-400 dark:bg-primary-500 rounded-sm"
                style={{ left: `${leftPercent}%`, width: `${widthPercent}%` }}
                title={`${trace.path}: ${formatDuration(durationMs)}`}
              />
            </div>
            <div className="w-16 text-right text-gray-500 dark:text-gray-400 tabular-nums">
              {formatDuration(durationMs)}
            </div>
          </div>
        );
      })}
    </div>
  );
}

export default function GraphQLDetailView({ entry }: GraphQLDetailViewProps) {
  const navigate = useNavigate();
  const { payload, createdAt } = entry;

  // Filter out operation type from tags
  const tags = (entry.tags ?? []).filter(
    (t) => !['query', 'mutation', 'subscription'].includes(t.toLowerCase())
  );

  // Navigate to filtered list
  const handleFilterByErrors = () => navigate('/graphql?hasErrors=true');
  const handleFilterByN1 = () => navigate('/graphql?hasN1=true');

  // Toolbar states
  const queryToolbar = useGraphQLToolbar();
  const variablesToolbar = useJsonToolbar();
  const headersToolbar = useJsonToolbar();
  const responseToolbar = useJsonToolbar();

  const [activeTab, setActiveTab] = useState('query');

  // Query tab content - uses GraphQLViewer with syntax highlighting and collapse
  const queryContent = (
    <InlineGraphQLViewer
      query={payload.query}
      toolbarState={queryToolbar.state}
      searchBar={queryToolbar.SearchBar}
      maxHeight={400}
    />
  );

  // What was recorded of each, or why nothing was: an option that kept it
  // out, or an entry from before entries said.
  const variables = recordedField(payload, 'variables');
  const headers = recordedField(payload, 'headers');
  const response = recordedField(payload, 'responseData');

  // Variables tab content
  const variablesContent = <RecordedJson field={variables} toolbar={variablesToolbar} />;

  // Headers tab content
  const headersCount = headers.state === 'recorded' ? Object.keys(headers.value).length : 0;
  const headersContent =
    headers.state === 'recorded' && headersCount > 0 ? (
      <ControlledInlineJson
        data={headers.value as JsonValue}
        toolbarState={headersToolbar.state}
        searchBar={headersToolbar.SearchBar}
        maxHeight={400}
      />
    ) : headers.state === 'not-captured' ? (
      <UnrecordedField field={headers} />
    ) : (
      <div className="p-8 text-center text-gray-500 dark:text-gray-400">
        <p>No headers recorded for this operation.</p>
      </div>
    );

  // Response tab content
  const responseContent = <RecordedJson field={response} toolbar={responseToolbar} />;

  // Errors tab content
  const errorsContent = payload.errors && payload.errors.length > 0 ? (
    <GraphQLErrorsSection errors={payload.errors} errorCount={payload.errorCount} />
  ) : (
    <div className="p-8 text-center text-gray-500 dark:text-gray-400">
      No errors
    </div>
  );

  // Resolvers tab content
  const resolversContent = payload.fieldTraces && payload.fieldTraces.length > 0 ? (
    <div className="p-4">
      <ResolverWaterfall traces={payload.fieldTraces} totalDuration={payload.duration} />
    </div>
  ) : payload.hasErrors ? (
    <div className="p-8 text-center text-gray-500 dark:text-gray-400">
      <p>No resolver traces available.</p>
      <p className="text-xs mt-1">Query failed before execution phase - resolvers were not called.</p>
    </div>
  ) : (
    <div className="p-8 text-center text-gray-500 dark:text-gray-400">
      <p>Resolver tracing not enabled for this operation.</p>
      <p className="text-xs mt-1">Enable <code className="px-1 py-0.5 bg-gray-100 dark:bg-gray-700 rounded-sm">traceFieldResolvers</code> in GraphQL watcher config.</p>
    </div>
  );

  // Client-side tabs (what the client sent)
  const clientTabs = [
    { id: 'query', label: 'Query', content: queryContent },
    { id: 'variables', label: 'Variables', content: variablesContent },
    { id: 'headers', label: `Headers${headersCount ? ` (${headersCount})` : ''}`, content: headersContent },
  ];

  // Server-side tabs (what the server returned/processed)
  const serverTabs = [
    { id: 'response', label: 'Response', content: responseContent },
    {
      id: 'errors',
      label: `Errors${payload.errors?.length ? ` (${errorHeading(payload.errors.length, payload.errorCount)})` : ''}`,
      content: errorsContent,
    },
    { id: 'resolvers', label: 'Resolvers', content: resolversContent },
  ];

  const [activeServerTab, setActiveServerTab] = useState('response');

  // Toolbar for active client tab
  const getClientToolbar = () => {
    switch (activeTab) {
      case 'query':
        return <queryToolbar.Toolbar code={payload.query} />;
      case 'variables':
        return variables.state === 'recorded' ? (
          <variablesToolbar.Toolbar data={recordedValue(variables)} />
        ) : null;
      case 'headers':
        return headers.state === 'recorded' && headersCount > 0 ? (
          <headersToolbar.Toolbar data={headers.value as JsonValue} />
        ) : null;
      default:
        return null;
    }
  };

  // Toolbar for active server tab
  const getServerToolbar = () => {
    switch (activeServerTab) {
      case 'response':
        return response.state === 'recorded' ? (
          <responseToolbar.Toolbar data={recordedValue(response)} />
        ) : null;
      default:
        return null;
    }
  };

  return (
    <div className="space-y-6">
      {/* Operation Details Card */}
      <div className="card">
        <div className="px-4 py-3 border-b border-gray-200 dark:border-gray-700">
          <h2 className="text-lg font-semibold text-gray-900 dark:text-white">
            Operation Details
          </h2>
        </div>
        <div className="p-4">
          <dl className="*:not-first:border-y-0">
            <DetailRow
              label="Time"
              value={
                <span>
                  {format(parseDate(createdAt), "MMMM do yyyy, h:mm:ss a")}{' '}
                  <span className="text-gray-500 dark:text-gray-400">
                    ({formatDistanceToNow(parseDate(createdAt), { addSuffix: true })})
                  </span>
                </span>
              }
            />
            <DetailRow
              label="Operation Type"
              value={
                <ClickableBadge listType="graphql" filterType="operationTypes" filterValue={payload.operationType}>
                  {payload.operationType.toUpperCase()}
                </ClickableBadge>
              }
            />
            <DetailRow
              label="Operation Name"
              value={
                payload.operationName ? (
                  <ClickableBadge listType="graphql" filterType="operationNames" filterValue={payload.operationName} className="font-mono">
                    {payload.operationName}
                  </ClickableBadge>
                ) : (
                  <span className="text-gray-400 dark:text-gray-500 italic">(anonymous)</span>
                )
              }
            />
            <DetailRow
              label="Query Hash"
              value={<code className="text-xs font-mono text-gray-500 dark:text-gray-400">{payload.queryHash}</code>}
            />
            <DetailRow
              label="Status"
              value={
                <div className="flex items-center gap-2">
                  <ClickableBadge listType="graphql" filterType="statuses" filterValue={String(payload.statusCode)}>
                    {String(payload.statusCode)}
                  </ClickableBadge>
                  {payload.hasErrors && (
                    <GraphQLErrorBadge onClick={handleFilterByErrors} />
                  )}
                  {payload.potentialN1 && payload.potentialN1.length > 0 && (
                    <N1WarningBadge count={payload.potentialN1.length} onClick={handleFilterByN1} />
                  )}
                </div>
              }
            />
            <DetailRow
              label="Duration"
              value={
                <span className={payload.duration > 1000 ? 'text-yellow-600 dark:text-yellow-400 font-medium' : ''}>
                  {formatDuration(payload.duration)}
                </span>
              }
            />
            {payload.resolverCount !== undefined && (
              <DetailRow
                label="Resolver Count"
                value={
                  <span className="flex items-center gap-1.5">
                    <Layers className="h-4 w-4 text-gray-400" />
                    {payload.resolverCount}
                  </span>
                }
              />
            )}
            {payload.depthReached !== undefined && (
              <DetailRow
                label="Query Depth"
                value={
                  <span className={payload.depthReached > 5 ? 'text-amber-600 dark:text-amber-400' : ''}>
                    {payload.depthReached}
                  </span>
                }
              />
            )}
            {payload.ip && (
              <DetailRow
                label="IP Address"
                value={
                  <ClickableBadge listType="graphql" filterType="ips" filterValue={payload.ip} className="font-mono">
                    {payload.ip}
                  </ClickableBadge>
                }
              />
            )}
            {payload.userAgent && (
              <DetailRow
                label="User Agent"
                value={<span className="text-sm text-gray-600 dark:text-gray-400">{payload.userAgent}</span>}
              />
            )}
            {payload.fieldCount !== undefined && (
              <DetailRow
                label="Field Count"
                value={payload.fieldCount}
              />
            )}
            {tags.length > 0 && (
              <DetailRow
                label="Tags"
                value={<BadgeList items={tags} listType="graphql" maxItems={99} />}
              />
            )}
          </dl>
        </div>
      </div>

      {/* Timing Breakdown */}
      {(payload.parsingDuration !== undefined ||
        payload.validationDuration !== undefined ||
        payload.executionDuration !== undefined) && (
        <div className="card">
          <div className="px-4 py-3 border-b border-gray-200 dark:border-gray-700">
            <h2 className="text-lg font-semibold text-gray-900 dark:text-white flex items-center gap-2">
              <Clock className="h-5 w-5 text-gray-400" />
              Timing Breakdown
            </h2>
          </div>
          <div className="p-4">
            <TimingBreakdown
              parsing={payload.parsingDuration}
              validation={payload.validationDuration}
              execution={payload.executionDuration}
              total={payload.duration}
            />
          </div>
        </div>
      )}

      {/* Batch Info */}
      {payload.batchId && (
        <div className="card">
          <div className="px-4 py-3 border-b border-gray-200 dark:border-gray-700">
            <h2 className="text-lg font-semibold text-gray-900 dark:text-white flex items-center gap-2">
              <Layers className="h-5 w-5 text-gray-400" />
              Batch Request
            </h2>
          </div>
          <div className="p-4">
            <dl className="*:not-first:border-y-0">
              <DetailRow label="Batch ID" value={<code className="font-mono text-sm">{payload.batchId}</code>} />
              {payload.batchSize !== undefined && (
                <DetailRow
                  label="Position"
                  value={
                    <span>
                      {(payload.batchIndex ?? 0) + 1} of {payload.batchSize}
                    </span>
                  }
                />
              )}
            </dl>
          </div>
        </div>
      )}

      {/* Subscription Info */}
      {payload.operationType === 'subscription' && payload.subscriptionId && (
        <div className="card">
          <div className="px-4 py-3 border-b border-gray-200 dark:border-gray-700">
            <h2 className="text-lg font-semibold text-gray-900 dark:text-white flex items-center gap-2">
              <Zap className="h-5 w-5 text-green-500" />
              Subscription Details
            </h2>
          </div>
          <div className="p-4">
            <dl className="*:not-first:border-y-0">
              <DetailRow label="Subscription ID" value={<code className="font-mono text-sm">{payload.subscriptionId}</code>} />
              {payload.subscriptionEvent && (
                <DetailRow label="Event" value={<span className="capitalize">{payload.subscriptionEvent}</span>} />
              )}
              {payload.messageCount !== undefined && (
                <DetailRow label="Messages Sent" value={payload.messageCount} />
              )}
              {payload.subscriptionDuration !== undefined && (
                <DetailRow label="Total Duration" value={formatDuration(payload.subscriptionDuration)} />
              )}
            </dl>
          </div>
        </div>
      )}

      {/* Authenticated User */}
      {payload.user && <UserCard user={payload.user} />}

      {/* N+1 Warnings */}
      <N1WarningsSection warnings={payload.potentialN1} />

      {/* Client Request Section */}
      <div className="space-y-2">
        <h2 className="text-lg font-semibold text-gray-900 dark:text-white flex items-center gap-2">
          <Send className="h-5 w-5 text-blue-500" />
          Client Request
        </h2>
        <Tabs
          tabs={clientTabs}
          defaultTab="query"
          headerRight={getClientToolbar()}
          onTabChange={setActiveTab}
        />
      </div>

      {/* Server Response Section */}
      <div className="space-y-2">
        <h2 className="text-lg font-semibold text-gray-900 dark:text-white flex items-center gap-2">
          <ServerIcon className="h-5 w-5 text-green-500" />
          Server Response
        </h2>
        <Tabs
          tabs={serverTabs}
          defaultTab="response"
          headerRight={getServerToolbar()}
          onTabChange={setActiveServerTab}
        />
      </div>
    </div>
  );
}

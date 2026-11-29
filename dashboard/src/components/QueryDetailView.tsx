import { useState } from 'react';
import { format, formatDistanceToNow } from 'date-fns';
import { QueryEntry } from '../types';
import { QueryPlan, explainQuery } from '../api';
import { parseDate } from '../utils/date';
import DetailRow from './DetailRow';
import ClickableBadge from './ClickableBadge';
import SqlViewer from './SqlViewer';

interface QueryDetailViewProps {
  entry: QueryEntry;
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

type PlanState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'done'; plan: QueryPlan }
  | { status: 'refused'; message: string };

/** A JSON plan indented as it came, or SQLite's tree, as text. */
function PlanText({ plan }: { plan: QueryPlan }) {
  return (
    <pre
      aria-label="Query plan"
      className="text-sm text-gray-800 dark:text-gray-200 font-mono whitespace-pre overflow-x-auto max-h-[32rem] p-4 bg-gray-50 dark:bg-gray-900 rounded"
    >
      {plan.plan}
    </pre>
  );
}

/**
 * The database's plan for this query, asked for when the reader clicks.
 * The API decides what may be planned; this shows its answer or its reason.
 */
function ExplainPanel({ entryId }: { entryId?: number }) {
  const [state, setState] = useState<PlanState>({ status: 'idle' });

  if (entryId === undefined) return null;

  const ask = async (): Promise<void> => {
    setState({ status: 'loading' });
    try {
      const answer = await explainQuery(entryId);
      setState(
        answer.ok
          ? { status: 'done', plan: answer.result }
          : { status: 'refused', message: answer.message },
      );
    } catch (error) {
      setState({
        status: 'refused',
        message: error instanceof Error ? error.message : 'The plan could not be fetched.',
      });
    }
  };

  return (
    <section aria-labelledby="query-plan-heading" className="card">
      <div className="px-4 py-3 border-b border-gray-200 dark:border-gray-700 flex items-center justify-between gap-4">
        <h2 id="query-plan-heading" className="text-lg font-semibold text-gray-900 dark:text-white">
          Query Plan
        </h2>
        <button
          type="button"
          onClick={() => void ask()}
          disabled={state.status === 'loading'}
          className="px-3 py-1.5 rounded-lg text-sm font-medium bg-primary-100 text-primary-700 dark:bg-primary-900/30 dark:text-primary-300 disabled:opacity-60"
        >
          {state.status === 'loading' ? 'Explaining…' : 'Explain'}
        </button>
      </div>
      <div className="p-4 space-y-3">
        {state.status === 'idle' && (
          <p className="text-sm text-gray-500 dark:text-gray-400">
            Asks the database that ran this query how it plans it — EXPLAIN, which plans the
            statement without running it, with the recorded parameters.
          </p>
        )}
        {state.status === 'refused' && (
          <p role="alert" className="text-sm text-red-600 dark:text-red-400">
            {state.message}
          </p>
        )}
        {state.status === 'done' && (
          <>
            <p className="text-sm text-gray-600 dark:text-gray-400">
              {state.plan.database}
              {state.plan.generic ? ' · generic plan' : ''}
              {state.plan.truncated ? ' · cut short' : ''}
            </p>
            {state.plan.note && (
              <p className="text-sm text-amber-700 dark:text-amber-300">{state.plan.note}</p>
            )}
            <PlanText plan={state.plan} />
          </>
        )}
      </div>
    </section>
  );
}

export default function QueryDetailView({ entry }: QueryDetailViewProps) {
  const { payload, createdAt } = entry;

  return (
    <div className="space-y-6">
      {/* Query Details Card */}
      <div className="card">
        <div className="px-4 py-3 border-b border-gray-200 dark:border-gray-700">
          <h2 className="text-lg font-semibold text-gray-900 dark:text-white">
            Query Details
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
              label="Source"
              value={
                <ClickableBadge listType="queries" filterType="sources" filterValue={payload.source} clickable={!!payload.source}>
                  {payload.source || 'unknown'}
                </ClickableBadge>
              }
            />
            <DetailRow
              label="Connection"
              value={payload.connection || 'default'}
            />
            <DetailRow
              label="Duration"
              value={
                <span className={payload.slow ? 'text-red-600 dark:text-red-400 font-medium' : ''}>
                  {formatDuration(payload.duration)}
                </span>
              }
            />
            <DetailRow
              label="Status"
              value={
                payload.error !== undefined || payload.slow ? (
                  <span className="flex flex-wrap gap-2">
                    {payload.error !== undefined && (
                      <ClickableBadge listType="queries">FAILED</ClickableBadge>
                    )}
                    {payload.slow && <ClickableBadge listType="queries">SLOW</ClickableBadge>}
                  </span>
                ) : (
                  <span className="text-gray-600 dark:text-gray-400">Normal</span>
                )
              }
            />
            {payload.error !== undefined && (
              <DetailRow
                label="Error"
                value={
                  <span className="font-mono text-sm text-red-600 dark:text-red-400 break-words">
                    {payload.error}
                  </span>
                }
              />
            )}
          </dl>
        </div>
      </div>

      {/* SQL Query with Parameters */}
      <SqlViewer
        query={payload.query}
        parameters={payload.parameters}
        duration={payload.duration}
        slow={payload.slow}
      />

      <ExplainPanel entryId={entry.id} />

      {/* Stack Trace (where the query was called from) */}
      {payload.stack && (
        <div className="card">
          <div className="px-4 py-3 border-b border-gray-200 dark:border-gray-700">
            <h2 className="text-lg font-semibold text-gray-900 dark:text-white">
              Call Stack
            </h2>
          </div>
          <div className="p-4 bg-gray-900 dark:bg-gray-950 overflow-x-auto">
            <pre className="text-sm text-gray-300 font-mono whitespace-pre-wrap">
              {payload.stack}
            </pre>
          </div>
        </div>
      )}
    </div>
  );
}

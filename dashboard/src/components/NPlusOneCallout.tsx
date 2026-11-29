import { Link } from 'react-router-dom';
import { AlertTriangle } from 'lucide-react';
import { NPlusOneFinding } from '../types';

function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

/**
 * The statements the query watcher found a request, a microservice message or
 * a WebSocket message running once per row of something it had already read,
 * each linked to its runs.
 */
export default function NPlusOneCallout({
  findings,
  requestId,
}: {
  findings?: NPlusOneFinding[];
  requestId?: string;
}) {
  if (!findings || findings.length === 0) return null;

  const runs = new URLSearchParams({ tags: 'N+1' });
  if (requestId) runs.set('requestId', requestId);

  return (
    <section
      aria-labelledby="n-plus-one-heading"
      className="card border-amber-200 dark:border-amber-800"
    >
      <div className="px-4 py-3 border-b border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-900/20 flex items-center justify-between gap-4">
        <h2
          id="n-plus-one-heading"
          className="text-lg font-semibold text-amber-800 dark:text-amber-200 flex items-center gap-2"
        >
          <AlertTriangle className="h-5 w-5" aria-hidden="true" />
          N+1 Queries ({findings.length})
        </h2>
        <Link
          to={`/queries?${runs.toString()}`}
          className="text-sm font-medium text-amber-700 dark:text-amber-300 hover:underline"
        >
          View the runs
        </Link>
      </div>
      <ul className="divide-y divide-amber-100 dark:divide-amber-900/30">
        {findings.map((finding) => (
          <li key={finding.query} className="p-4">
            <code className="block text-sm font-mono text-amber-700 dark:text-amber-300 break-all whitespace-pre-wrap">
              {finding.query}
            </code>
            <p className="text-sm text-gray-600 dark:text-gray-400 mt-1">
              Ran{' '}
              <span className="font-semibold text-amber-600 dark:text-amber-400">
                {finding.count} times
              </span>
              , {formatDuration(finding.duration)} in all
            </p>
          </li>
        ))}
      </ul>
      <p className="px-4 pb-4 text-sm text-gray-500 dark:text-gray-500">
        One statement run once per row of an earlier result. Reading the rows in one
        statement, with a join or an <code>IN</code> list, or batching them with a
        DataLoader, sends it once.
      </p>
    </section>
  );
}

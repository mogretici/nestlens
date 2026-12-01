import { useCallback, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, RotateCcw } from 'lucide-react';
import { getReplayStatus, replayRequest } from '../api';
import type { ReplayMethod, ReplayResult, ReplayStatus, RequestEntry } from '../types';
import { SECONDARY_BUTTON } from './buttonStyles';
import { NotCapturedText } from './NotCaptured';
import { notCapturedOption } from '../utils/recordedField';

const METHODS: readonly ReplayMethod[] = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'];

/** What the request watcher stored for a few headers before 0.21.0, when it masked them itself. */
const WATCHER_MASK = '***';

interface Draft {
  method: ReplayMethod;
  path: string;
  headers: string;
  body: string;
}

/** What NestLens stores in place of a body over the capture limit. */
const isOmittedBody = (body: unknown): boolean =>
  typeof body === 'object' &&
  body !== null &&
  !Array.isArray(body) &&
  (body as Record<string, unknown>)._truncated === true;

const bodyText = (body: unknown): string => {
  if (body === undefined || body === null || isOmittedBody(body)) return '';
  return typeof body === 'string' ? body : JSON.stringify(body, null, 2);
};

const asMethod = (method: string): ReplayMethod => {
  const upper = method.toUpperCase();
  return (METHODS as readonly string[]).includes(upper) ? (upper as ReplayMethod) : 'GET';
};

const draftOf = (entry: RequestEntry): Draft => ({
  method: asMethod(entry.payload.method),
  path: entry.payload.url || entry.payload.path,
  headers: Object.entries(entry.payload.headers ?? {})
    .map(([name, value]) => `${name}: ${value}`)
    .join('\n'),
  body: bodyText(entry.payload.body),
});

const headerLines = (headers: string): string[] =>
  headers
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

const valueOf = (line: string): string => line.slice(line.indexOf(':') + 1).trim();
const nameOf = (line: string): string => line.slice(0, line.indexOf(':')).trim().toLowerCase();

const holdsMask = (line: string, masks: readonly string[]): boolean => {
  const value = valueOf(line);
  return value === WATCHER_MASK || masks.some((mask) => value.includes(mask));
};

/**
 * Where the draft still holds a masked value, by the rule the API applies.
 *
 * The API refuses such a draft anyway; saying so here, by name, is what lets
 * the reader fix it before pressing anything.
 */
const unresolvedIn = (draft: Draft, placeholders: readonly string[]): string[] => {
  const masks = placeholders.filter((mask) => mask !== WATCHER_MASK);
  const found: string[] = [];

  if (masks.some((mask) => draft.path.includes(mask) || draft.path.includes(encodeURIComponent(mask)))) {
    found.push('path');
  }
  for (const line of headerLines(draft.headers)) {
    if (holdsMask(line, masks)) found.push(`header ${nameOf(line)}`);
  }
  if (masks.some((mask) => draft.body.includes(mask)) || draft.body.includes(`"${WATCHER_MASK}"`)) {
    found.push('body');
  }

  return found;
};

const pretty = (body: string): string => {
  try {
    return JSON.stringify(JSON.parse(body), null, 2);
  } catch {
    return body;
  }
};

const inputClass =
  'w-full rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 px-3 py-2 text-sm font-mono text-gray-900 dark:text-gray-100 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-primary-500';

function ReplayAnswer({ result }: { result: ReplayResult }) {
  const { response, request } = result;

  return (
    <section aria-labelledby="replay-result-heading" className="space-y-3">
      <h3 id="replay-result-heading" className="text-sm font-semibold text-gray-900 dark:text-white">
        Replay result
      </h3>
      <p className="text-sm text-gray-700 dark:text-gray-300">
        Answered <span className="font-mono font-semibold">{response.status}</span> in{' '}
        {result.duration} ms.{' '}
        <Link
          to="/requests?tags=REPLAY"
          className="text-primary-600 dark:text-primary-400 hover:underline"
        >
          Recorded replays
        </Link>
      </p>

      {request.stripped.length > 0 && (
        <div>
          <p className="text-sm font-medium text-gray-700 dark:text-gray-300">Not sent</p>
          <ul className="text-sm text-gray-600 dark:text-gray-400">
            {request.stripped.map((header) => (
              <li key={header.name}>
                <code className="font-mono">{header.name}</code> <span>{header.reason}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {Object.keys(response.headers).length > 0 && (
        <pre className="text-xs font-mono bg-gray-50 dark:bg-gray-900 rounded-lg p-3 overflow-auto max-h-48 text-gray-700 dark:text-gray-300">
          {Object.entries(response.headers)
            .map(([name, value]) => `${name}: ${value}`)
            .join('\n')}
        </pre>
      )}

      {response.truncated ? (
        <p className="text-sm text-gray-600 dark:text-gray-400">
          The body is not shown: it was over the limit, at least{' '}
          {response.size.toLocaleString('en-US')} bytes, and a body cut short cannot be masked.
        </p>
      ) : response.binary ? (
        <p className="text-sm text-gray-600 dark:text-gray-400">
          The body is binary, {response.size.toLocaleString('en-US')} bytes, and is not shown.
        </p>
      ) : (
        response.body !== undefined &&
        response.body.length > 0 && (
          <pre className="text-xs font-mono bg-gray-50 dark:bg-gray-900 rounded-lg p-3 overflow-auto max-h-96 text-gray-700 dark:text-gray-300 whitespace-pre-wrap break-all">
            {pretty(response.body)}
          </pre>
        )
      )}
    </section>
  );
}

/**
 * Sends a recorded request through the application again, edited.
 *
 * Never blind: the editor starts from the request as recorded, names every
 * value masking replaced, and sends only once each is typed in or removed and
 * the reader has confirmed a second time — a replay runs the application's
 * code again, with whatever that changes.
 */
export default function RequestReplay({ entry }: { entry: RequestEntry }) {
  const [status, setStatus] = useState<ReplayStatus | null>(null);
  const [loading, setLoading] = useState(false);
  const [draft, setDraft] = useState<Draft>(() => draftOf(entry));
  const [confirming, setConfirming] = useState(false);
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<ReplayResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const omittedBody = isOmittedBody(entry.payload.body);
  const bodyOption = notCapturedOption(entry.payload, 'body');
  const headersOption = notCapturedOption(entry.payload, 'headers');

  const open = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const { data } = await getReplayStatus();
      setStatus(data);
      setDraft(draftOf(entry));
      setResult(null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setLoading(false);
    }
  }, [entry]);

  const unresolved = useMemo(
    () => (status?.enabled ? unresolvedIn(draft, status.placeholders) : []),
    [draft, status],
  );

  const update = (change: Partial<Draft>): void => {
    setConfirming(false);
    setDraft((current) => ({ ...current, ...change }));
  };

  const removeMaskedHeaders = (): void => {
    const masks = (status?.placeholders ?? []).filter((mask) => mask !== WATCHER_MASK);
    update({
      headers: headerLines(draft.headers)
        .filter((line) => !holdsMask(line, masks))
        .join('\n'),
    });
  };

  const send = async (): Promise<void> => {
    setConfirming(false);
    setSending(true);
    setError(null);
    try {
      setResult(
        await replayRequest({
          entryId: entry.id,
          method: draft.method,
          path: draft.path,
          headers: headerLines(draft.headers),
          ...(draft.body.length > 0 ? { body: draft.body } : {}),
        }),
      );
    } catch (caught) {
      setResult(null);
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setSending(false);
    }
  };

  return (
    <section aria-labelledby="replay-heading" className="card">
      <div className="px-4 py-3 border-b border-gray-200 dark:border-gray-700 flex items-center justify-between gap-4">
        <h2 id="replay-heading" className="text-lg font-semibold text-gray-900 dark:text-white">
          Replay
        </h2>
        {!status && (
          <button
            type="button"
            onClick={open}
            disabled={loading}
            className={`${SECONDARY_BUTTON} flex items-center gap-1.5 disabled:opacity-50`}
          >
            <RotateCcw className="h-4 w-4" aria-hidden="true" />
            Replay
          </button>
        )}
      </div>

      {(status !== null || error !== null) && (
        <div className="p-4 space-y-4">
          {status && !status.enabled && (
            <p className="text-sm text-gray-700 dark:text-gray-300">
              {status.reason}{' '}
              <a
                href={status.docs}
                target="_blank"
                rel="noreferrer"
                className="text-primary-600 dark:text-primary-400 hover:underline"
              >
                How replay works
              </a>
            </p>
          )}

          {status?.enabled && (
            <form
              className="space-y-3"
              onSubmit={(event) => {
                event.preventDefault();
                if (unresolved.length === 0) setConfirming(true);
              }}
            >
              <div className="flex gap-3">
                <div>
                  <label
                    htmlFor="replay-method"
                    className="block text-xs font-medium text-gray-600 dark:text-gray-400 mb-1"
                  >
                    Method
                  </label>
                  <select
                    id="replay-method"
                    value={draft.method}
                    onChange={(event) => update({ method: event.target.value as ReplayMethod })}
                    className={inputClass}
                  >
                    {METHODS.map((method) => (
                      <option key={method} value={method}>
                        {method}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="flex-1">
                  <label
                    htmlFor="replay-path"
                    className="block text-xs font-medium text-gray-600 dark:text-gray-400 mb-1"
                  >
                    Path
                  </label>
                  <input
                    id="replay-path"
                    value={draft.path}
                    maxLength={status.limits.pathLength}
                    onChange={(event) => update({ path: event.target.value })}
                    className={inputClass}
                    spellCheck={false}
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="replay-headers"
                  className="block text-xs font-medium text-gray-600 dark:text-gray-400 mb-1"
                >
                  Headers
                </label>
                {headersOption && (
                  <p className="text-xs mb-1">
                    <NotCapturedText option={headersOption} />. Write the headers to send.
                  </p>
                )}
                <textarea
                  id="replay-headers"
                  value={draft.headers}
                  rows={Math.min(10, Math.max(3, headerLines(draft.headers).length + 1))}
                  onChange={(event) => update({ headers: event.target.value })}
                  className={inputClass}
                  spellCheck={false}
                />
              </div>

              <div>
                <label
                  htmlFor="replay-body"
                  className="block text-xs font-medium text-gray-600 dark:text-gray-400 mb-1"
                >
                  Body
                </label>
                {bodyOption && (
                  <p className="text-xs mb-1">
                    <NotCapturedText option={bodyOption} />. Write the body to send, or leave
                    it empty.
                  </p>
                )}
                {omittedBody && (
                  <p className="text-xs text-gray-500 dark:text-gray-400 mb-1">
                    The recorded body was too large to keep, so NestLens stored only its size.
                    Write the body to send, or leave it empty.
                  </p>
                )}
                <textarea
                  id="replay-body"
                  value={draft.body}
                  rows={8}
                  maxLength={status.limits.bodyLength}
                  onChange={(event) => update({ body: event.target.value })}
                  className={inputClass}
                  spellCheck={false}
                />
              </div>

              {unresolved.length > 0 && (
                <div
                  role="alert"
                  className="rounded-lg border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-900/20 p-3 text-sm text-amber-800 dark:text-amber-200"
                >
                  <p className="flex items-center gap-2 font-medium">
                    <AlertTriangle className="h-4 w-4" aria-hidden="true" />
                    Masked values are not the values they replaced. Type the real one or remove
                    it before sending:
                  </p>
                  <ul className="mt-1 ml-6 list-disc">
                    {unresolved.map((place) => (
                      <li key={place}>{place}</li>
                    ))}
                  </ul>
                  {unresolved.some((place) => place.startsWith('header ')) && (
                    <button
                      type="button"
                      onClick={removeMaskedHeaders}
                      className={`${SECONDARY_BUTTON} mt-2`}
                    >
                      Remove masked headers
                    </button>
                  )}
                </div>
              )}

              {confirming ? (
                <div className="rounded-lg border border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-900/20 p-3 space-y-2">
                  <p className="text-sm text-red-800 dark:text-red-200">
                    This runs the application's code again for{' '}
                    <code className="font-mono">
                      {draft.method} {draft.path}
                    </code>
                    , with everything it changes: rows, payments, emails.
                  </p>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={send}
                      className="px-3 py-1.5 rounded-lg text-sm font-medium bg-red-600 text-white hover:bg-red-700 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-red-500"
                    >
                      Send it
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirming(false)}
                      className={SECONDARY_BUTTON}
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  type="submit"
                  disabled={unresolved.length > 0 || sending}
                  className={`${SECONDARY_BUTTON} disabled:opacity-50 disabled:cursor-not-allowed`}
                >
                  {sending ? 'Sending…' : 'Send'}
                </button>
              )}
            </form>
          )}

          {error && (
            <p role="status" className="text-sm text-red-700 dark:text-red-300">
              {error}
            </p>
          )}

          {result && <ReplayAnswer result={result} />}
        </div>
      )}
    </section>
  );
}

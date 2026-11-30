import { useState } from 'react';
import { Link } from 'react-router-dom';
import NPlusOneCallout from './NPlusOneCallout';
import { format, formatDistanceToNow } from 'date-fns';
import { RequestEntry, Entry, JsonValue } from '../types';
import { parseDate } from '../utils/date';
import DetailRow from './DetailRow';
import ClickableBadge, { BadgeList } from './ClickableBadge';
import Tabs from './Tabs';
import UserCard from './UserCard';
import RelatedEntries from './RelatedEntries';
import RequestTimeline from './RequestTimeline';
import RequestReplay from './RequestReplay';
import { useJsonToolbar } from './useJsonToolbar';
import { NotCapturedNote, NotCapturedText, RecordedJson } from './NotCaptured';
import {
  notCapturedOption,
  RecordedField,
  recordedField,
  recordedValue,
} from '../utils/recordedField';

interface RequestDetailViewProps {
  entry: RequestEntry;
  related?: Entry[];
}

function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(1))} ${sizes[i]}`;
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

/** A host, with an optional port: what a Host header holds, and a mask does not. */
const HOST = /^[A-Za-z0-9.-]+(:\d{1,5})?$|^\[[0-9A-Fa-f:.]+\](:\d{1,5})?$/;

function extractHostname(
  url: string,
  hostname: string | undefined,
  headers: Record<string, string> | undefined,
): string {
  // The recorded hostname, kept whatever `captureHeaders` says, then the Host
  // header, which older entries have alone. A term can mask one and not the
  // other, so the first that is a host wins, as it does for replay; if
  // neither is, the mask is shown rather than nothing.
  const hostKey = headers && Object.keys(headers).find(k => k.toLowerCase() === 'host');
  const candidates = [hostname, hostKey ? headers[hostKey] : undefined].filter(
    (candidate): candidate is string => Boolean(candidate),
  );
  const found = candidates.find((candidate) => HOST.test(candidate)) ?? candidates[0];
  if (found) return found;
  // Try to parse from URL
  try {
    const urlObj = new URL(url);
    return urlObj.host;
  } catch {
    return '-';
  }
}

// Get display method - GRAPHQL for GraphQL endpoints, otherwise HTTP method
function getDisplayMethod(path: string, method: string): string {
  if (path?.toLowerCase().includes('/graphql')) {
    return 'GRAPHQL';
  }
  return method.toUpperCase();
}

export default function RequestDetailView({ entry, related = [] }: RequestDetailViewProps) {
  const { payload, createdAt } = entry;
  const hostname = extractHostname(payload.url, payload.hostname, payload.headers);
  const displayMethod = getDisplayMethod(payload.path, payload.method);

  // Filter out method from tags (already shown in header)
  const tags = (entry.tags ?? []).filter(t => t.toUpperCase() !== displayMethod);

  // Toolbar states for request and response tabs
  const requestToolbar = useJsonToolbar();
  const responseToolbar = useJsonToolbar();

  // Track active tabs for copy functionality
  const [activeRequestTab, setActiveRequestTab] = useState('payload');
  const [activeResponseTab, setActiveResponseTab] = useState('response');

  // Build payload content for request tab: the body, when one was recorded,
  // beside the query string and the route's parameters, which always are.
  const payloadContent: Record<string, unknown> = {};
  if (payload.body !== undefined) {
    payloadContent.body = payload.body;
  }
  if (payload.query && Object.keys(payload.query).length > 0) {
    payloadContent.query = payload.query;
  }
  if (payload.params && Object.keys(payload.params).length > 0) {
    payloadContent.params = payload.params;
  }
  const bodyOption = notCapturedOption(payload, 'body');
  const requestPayload: RecordedField<JsonValue> =
    Object.keys(payloadContent).length > 0
      ? { state: 'recorded', value: payloadContent as JsonValue }
      : bodyOption
        ? { state: 'not-captured', option: bodyOption }
        : { state: 'not-recorded' };

  // What was recorded of each, or why nothing was: an option that kept it
  // out, or an entry from before entries said.
  const requestData: Record<string, RecordedField<JsonValue>> = {
    payload: requestPayload,
    headers: recordedField(payload, 'headers') as RecordedField<JsonValue>,
  };

  const responseData: Record<string, RecordedField<JsonValue>> = {
    response: recordedField(payload, 'responseBody'),
    'response-headers': recordedField(payload, 'responseHeaders') as RecordedField<JsonValue>,
    session: recordedField(payload, 'session'),
  };

  // Request tabs - always show both Payload and Headers
  const requestTabs = [
    {
      id: 'payload',
      label: 'Payload',
      content: (
        <>
          <RecordedJson field={requestData.payload} toolbar={requestToolbar} />
          {/* The query string and the parameters are there; the body is not. */}
          {requestPayload.state === 'recorded' && bodyOption && (
            <div className="border-t border-gray-100 dark:border-gray-700">
              <NotCapturedNote option={bodyOption} />
            </div>
          )}
        </>
      ),
    },
    {
      id: 'headers',
      label: 'Headers',
      content: <RecordedJson field={requestData.headers} toolbar={requestToolbar} />,
    },
  ];

  // Response tabs - always show Response, Headers, and Session
  const responseTabs = [
    {
      id: 'response',
      label: 'Response',
      content: <RecordedJson field={responseData.response} toolbar={responseToolbar} />,
    },
    {
      id: 'response-headers',
      label: 'Headers',
      content: <RecordedJson field={responseData['response-headers']} toolbar={responseToolbar} />,
    },
    {
      id: 'session',
      label: 'Session',
      content: <RecordedJson field={responseData.session} toolbar={responseToolbar} />,
    },
  ];

  const userOption = notCapturedOption(payload, 'user');

  return (
    <div className="space-y-6">
      <NPlusOneCallout findings={payload.nPlusOne} requestId={entry.requestId} />

      {/* Request Details Card */}
      <div className="card">
        <div className="px-4 py-3 border-b border-gray-200 dark:border-gray-700">
          <h2 className="text-lg font-semibold text-gray-900 dark:text-white">
            Request Details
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
              label="Hostname"
              value={
                hostname !== '-' ? (
                  <ClickableBadge listType="requests" filterType="hostnames" filterValue={hostname} className="font-mono">
                    {hostname}
                  </ClickableBadge>
                ) : '-'
              }
            />
            {payload.replayOf !== undefined && (
              <DetailRow
                label="Replay of"
                value={
                  <Link
                    to={`/requests/${payload.replayOf}`}
                    aria-label={`Replay of #${payload.replayOf}`}
                    className="font-mono text-primary-600 dark:text-primary-400 hover:underline"
                  >
                    #{payload.replayOf}
                  </Link>
                }
              />
            )}
            {payload.controllerAction && (
              <DetailRow
                label="Controller Action"
                value={
                  <ClickableBadge listType="requests" filterType="controllers" filterValue={payload.controllerAction} className="font-mono">
                    {payload.controllerAction}
                  </ClickableBadge>
                }
              />
            )}
            <DetailRow
              label="Path"
              value={
                <ClickableBadge listType="requests" filterType="paths" filterValue={payload.path} className="font-mono">
                  {payload.path}
                </ClickableBadge>
              }
            />
            <DetailRow
              label="Status"
              value={
                payload.statusCode ? (
                  <ClickableBadge listType="requests" filterType="statuses" filterValue={String(payload.statusCode)}>
                    {String(payload.statusCode)}
                  </ClickableBadge>
                ) : (
                  '-'
                )
              }
            />
            <DetailRow
              label="Duration"
              value={
                payload.duration !== undefined ? (
                  <span className={payload.duration > 1000 ? 'text-yellow-600 dark:text-yellow-400 font-medium' : ''}>
                    {formatDuration(payload.duration)}
                  </span>
                ) : (
                  '-'
                )
              }
            />
            <DetailRow
              label="IP Address"
              value={
                payload.ip ? (
                  <ClickableBadge listType="requests" filterType="ips" filterValue={payload.ip} className="font-mono">
                    {payload.ip}
                  </ClickableBadge>
                ) : '-'
              }
            />
            {payload.userAgent && (
              <DetailRow
                label="User Agent"
                value={<span className="text-sm text-gray-600 dark:text-gray-400">{payload.userAgent}</span>}
              />
            )}
            {payload.handler && payload.handler !== payload.controllerAction && (
              <DetailRow
                label="Handler"
                value={<code className="font-mono text-sm">{payload.handler}</code>}
              />
            )}
            {/* Absent unless `watchers.request.captureMemory` is on, which it is
                not by default — the figure is not meaningful under concurrency.
                A row reading "Memory Usage: -" says nothing; showing no row says
                the same thing without asking the reader to wonder. */}
            {payload.memory !== undefined && (
              <DetailRow label="Memory Usage" value={formatBytes(payload.memory)} />
            )}
            {tags.length > 0 && (
              <DetailRow
                label="Tags"
                value={
                  <BadgeList items={tags} listType="requests" maxItems={99} />
                }
              />
            )}
            {userOption && (
              <DetailRow label="User" value={<NotCapturedText option={userOption} />} />
            )}
          </dl>
        </div>
      </div>

      <RequestReplay entry={entry} />

      {/* Authenticated User Card */}
      {payload.user && (
        <UserCard user={payload.user} />
      )}

      {/* Request Tabs (Payload | Headers) */}
      <Tabs
        tabs={requestTabs}
        defaultTab="payload"
        hashKey="req"
        headerRight={<requestToolbar.Toolbar data={recordedValue(requestData[activeRequestTab])} />}
        onTabChange={setActiveRequestTab}
      />

      {/* Response Tabs (Response | Headers | Session) */}
      <Tabs
        tabs={responseTabs}
        defaultTab="response"
        hashKey="res"
        headerRight={<responseToolbar.Toolbar data={recordedValue(responseData[activeResponseTab])} />}
        onTabChange={setActiveResponseTab}
      />

      {/* Related Entries (Exceptions, Logs, Queries, Events, Jobs, Cache, Mails) */}
      {/* Above the grouped list: what happened, in the order it happened, is
          the first thing a reader of a slow request wants. */}
      <RequestTimeline request={entry} related={related} />

      <RelatedEntries entries={related} />
    </div>
  );
}

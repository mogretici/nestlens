import { format, formatDistanceToNow } from 'date-fns';
import { ExceptionEntry, JsonValue } from '../types';
import { parseDate } from '../utils/date';
import DetailRow from './DetailRow';
import ClickableBadge from './ClickableBadge';
import Tabs from './Tabs';
import { ControlledInlineJson } from './JsonViewerWithToolbar';
import { useJsonToolbar } from './useJsonToolbar';
import StackTraceViewer from './StackTraceViewer';
import { NotCapturedNote } from './NotCaptured';
import { notCapturedOption } from '../utils/recordedField';

interface ExceptionDetailViewProps {
  entry: ExceptionEntry;
}

export default function ExceptionDetailView({ entry }: ExceptionDetailViewProps) {
  const { payload, createdAt } = entry;
  const requestBodyToolbar = useJsonToolbar();

  const origin = payload.origin;
  // What the failing handler was given: a request's body, or a message's data.
  const handedData = payload.request?.body ?? origin?.data;

  // The body or the message's data, when an option of the watcher that owns
  // it kept it out.
  const handedDataOption = notCapturedOption(payload, payload.request ? 'request.body' : 'origin.data');

  const requestBodyTabs = handedData !== undefined || handedDataOption ? [
    {
      id: 'request-body',
      label: payload.request ? 'Request Body' : origin?.type === 'websocket' ? 'Event Data' : 'Message Data',
      content: handedData !== undefined ? (
        <ControlledInlineJson
          data={handedData as JsonValue}
          toolbarState={requestBodyToolbar.state}
          searchBar={requestBodyToolbar.SearchBar}
          maxHeight={400}
        />
      ) : handedDataOption ? (
        <NotCapturedNote option={handedDataOption} />
      ) : null,
    },
  ] : [];

  return (
    <div className="space-y-6">
      {/* Exception Details Card */}
      <div className="card">
        <div className="px-4 py-3 border-b border-gray-200 dark:border-gray-700">
          <h2 className="text-lg font-semibold text-gray-900 dark:text-white">
            Exception Details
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
            {payload.context && (
              <DetailRow
                label="Context"
                value={payload.context}
              />
            )}
            <DetailRow
              label="Exception"
              value={
                <ClickableBadge listType="exceptions" filterType="names" filterValue={payload.name}>
                  {payload.name}
                </ClickableBadge>
              }
            />
            <DetailRow
              label="Message"
              value={
                <span className="text-red-600 dark:text-red-400 font-medium">
                  {payload.message}
                </span>
              }
            />
            {payload.cause && (
              <DetailRow
                label="Caused By"
                value={
                  <span className="font-mono text-sm">
                    {`${payload.cause.name}: ${payload.cause.message}`}
                  </span>
                }
              />
            )}
            {payload.code !== undefined && (
              <DetailRow
                label="Error Code"
                value={
                  <code className="text-sm font-mono bg-gray-100 dark:bg-gray-800 px-2 py-0.5 rounded-sm">
                    {payload.code}
                  </code>
                }
              />
            )}
          </dl>
        </div>
      </div>

      {/* Request Info (if available) */}
      {payload.request && (
        <div className="card">
          <div className="px-4 py-3 border-b border-gray-200 dark:border-gray-700">
            <h2 className="text-lg font-semibold text-gray-900 dark:text-white">
              Request Context
            </h2>
          </div>
          <div className="p-4">
            <dl className="*:not-first:border-y-0">
              <DetailRow
                label="Method"
                value={
                  <ClickableBadge listType="exceptions" filterType="methods" filterValue={payload.request.method}>
                    {payload.request.method}
                  </ClickableBadge>
                }
              />
              <DetailRow
                label="URL"
                value={
                  <ClickableBadge listType="exceptions" filterType="paths" filterValue={payload.request.url} className="font-mono">
                    {payload.request.url}
                  </ClickableBadge>
                }
              />
            </dl>
          </div>
        </div>
      )}

      {/* The message or gateway event that threw (outside HTTP) */}
      {origin && (
        <div className="card" data-testid="exception-origin">
          <div className="px-4 py-3 border-b border-gray-200 dark:border-gray-700">
            <h2 className="text-lg font-semibold text-gray-900 dark:text-white">
              {origin.type === 'websocket' ? 'WebSocket Context' : 'Message Context'}
            </h2>
          </div>
          <div className="p-4">
            <dl className="*:not-first:border-y-0">
              <DetailRow
                label={origin.type === 'websocket' ? 'Event' : 'Pattern'}
                value={
                  origin.type === 'websocket' ? (
                    <ClickableBadge listType="websockets" filterType="events" filterValue={origin.pattern} className="font-mono">
                      {origin.pattern}
                    </ClickableBadge>
                  ) : (
                    <ClickableBadge listType="messages" filterType="patterns" filterValue={origin.pattern} className="font-mono">
                      {origin.pattern}
                    </ClickableBadge>
                  )
                }
              />
              {origin.transport && (
                <DetailRow
                  label="Transport"
                  value={
                    <ClickableBadge listType="messages" filterType="transports" filterValue={origin.transport}>
                      {origin.transport.toUpperCase()}
                    </ClickableBadge>
                  }
                />
              )}
            </dl>
          </div>
        </div>
      )}

      {/* Request Body, or the message's data */}
      {requestBodyTabs.length > 0 && (
        <Tabs
          tabs={requestBodyTabs}
          defaultTab="request-body"
          headerRight={<requestBodyToolbar.Toolbar data={handedData as JsonValue} />}
        />
      )}

      {/* Stack Trace */}
      {payload.stack && (
        <StackTraceViewer stack={payload.stack} initialFrames={5} />
      )}

      {/* The stack of the exception this one replaced, sanitised as the one above */}
      {payload.cause?.stack && (
        <StackTraceViewer stack={payload.cause.stack} initialFrames={5} title="Cause Stack Trace" />
      )}
    </div>
  );
}

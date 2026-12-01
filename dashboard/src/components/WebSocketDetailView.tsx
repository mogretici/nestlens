import { useState } from 'react';
import NPlusOneCallout from './NPlusOneCallout';
import { format, formatDistanceToNow } from 'date-fns';
import { Plug, CheckCircle, XCircle, Clock, Radio } from 'lucide-react';
import { JsonValue, WebSocketEntry } from '../types';
import { parseDate } from '../utils/date';
import DetailRow from './DetailRow';
import ClickableBadge from './ClickableBadge';
import CopyButton from './CopyButton';
import Tabs from './Tabs';
import { ControlledInlineJson } from './JsonViewerWithToolbar';
import { useJsonToolbar } from './useJsonToolbar';
import { NotCapturedNote } from './NotCaptured';
import { notCapturedOption } from '../utils/recordedField';

interface WebSocketDetailViewProps {
  entry: WebSocketEntry;
}

const Empty = ({ children }: { children: string }) => (
  <div className="p-4 text-center py-8 text-gray-500 dark:text-gray-400">{children}</div>
);

export default function WebSocketDetailView({ entry }: WebSocketDetailViewProps) {
  const { payload, createdAt } = entry;
  const dataToolbar = useJsonToolbar();
  const responseToolbar = useJsonToolbar();
  const [activeTab, setActiveTab] = useState('data');

  const failed = payload.status === 'failed';
  const StatusIcon = failed ? XCircle : CheckCircle;
  const statusColor = failed ? 'text-red-500' : 'text-green-500';
  const statusBg = failed ? 'bg-red-100 dark:bg-red-900/30' : 'bg-green-100 dark:bg-green-900/30';

  const dataOption = notCapturedOption(payload, 'data');
  const responseOption = notCapturedOption(payload, 'response');

  const tabs = [
    {
      id: 'data',
      label: 'Data',
      content:
        payload.data !== undefined ? (
          <ControlledInlineJson
            data={payload.data as JsonValue}
            toolbarState={dataToolbar.state}
            searchBar={dataToolbar.SearchBar}
            maxHeight={400}
          />
        ) : dataOption ? (
          <NotCapturedNote option={dataOption} />
        ) : (
          <Empty>No data recorded</Empty>
        ),
    },
    {
      id: 'response',
      label: 'Response',
      content:
        payload.response !== undefined ? (
          <ControlledInlineJson
            data={payload.response as JsonValue}
            toolbarState={responseToolbar.state}
            searchBar={responseToolbar.SearchBar}
            maxHeight={400}
          />
        ) : responseOption ? (
          <NotCapturedNote option={responseOption} />
        ) : (
          <Empty>The handler returned nothing</Empty>
        ),
    },
  ];

  const active =
    activeTab === 'response'
      ? { data: payload.response, toolbar: responseToolbar }
      : { data: payload.data, toolbar: dataToolbar };

  return (
    <div className="space-y-6">
      <NPlusOneCallout findings={entry.payload.nPlusOne} requestId={entry.requestId} />

      <div className="card">
        <div className="p-4 border-b border-gray-200 dark:border-gray-700">
          <div className="flex items-center justify-between">
            <div className="flex items-center space-x-3">
              <div className={`p-2 ${statusBg} rounded-lg`}>
                <Plug className={`h-5 w-5 ${statusColor}`} />
              </div>
              <div>
                <ClickableBadge
                  listType="websockets"
                  filterType="events"
                  filterValue={payload.event}
                  className="font-mono"
                >
                  {payload.event}
                </ClickableBadge>
                <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">
                  {payload.gateway}
                  {payload.adapter ? ` on ${payload.adapter}` : ''}
                </p>
              </div>
            </div>
            <CopyButton text={payload.event} label="Copy event name" />
          </div>
        </div>

        <div className="grid grid-cols-2 md:grid-cols-3 divide-x divide-gray-200 dark:divide-gray-700">
          <div className="p-4">
            <div className="flex items-center space-x-2 text-gray-500 dark:text-gray-400 mb-1">
              <StatusIcon className="h-4 w-4" />
              <span className="text-xs uppercase tracking-wider">Status</span>
            </div>
            <p className={`text-lg font-bold ${statusColor}`}>{payload.status.toUpperCase()}</p>
          </div>
          <div className="p-4">
            <div className="flex items-center space-x-2 text-gray-500 dark:text-gray-400 mb-1">
              <Radio className="h-4 w-4" />
              <span className="text-xs uppercase tracking-wider">Adapter</span>
            </div>
            <p className="text-lg font-bold text-gray-900 dark:text-white">
              {payload.adapter ?? '-'}
            </p>
          </div>
          <div className="p-4">
            <div className="flex items-center space-x-2 text-gray-500 dark:text-gray-400 mb-1">
              <Clock className="h-4 w-4" />
              <span className="text-xs uppercase tracking-wider">Duration</span>
            </div>
            <p className="text-lg font-bold text-gray-900 dark:text-white">
              {payload.duration}
              <span className="text-sm font-normal text-gray-500 dark:text-gray-400">ms</span>
            </p>
          </div>
        </div>
      </div>

      <div className="card">
        <div className="px-4 py-3 border-b border-gray-200 dark:border-gray-700">
          <h2 className="text-lg font-semibold text-gray-900 dark:text-white">Details</h2>
        </div>
        <div className="p-4">
          <dl className="*:not-first:border-y-0">
            <DetailRow
              label="Time"
              value={
                <span>
                  {format(parseDate(createdAt), 'MMMM do yyyy, h:mm:ss a')}{' '}
                  <span className="text-gray-500 dark:text-gray-400">
                    ({formatDistanceToNow(parseDate(createdAt), { addSuffix: true })})
                  </span>
                </span>
              }
            />
            <DetailRow
              label="Gateway"
              value={
                <ClickableBadge
                  listType="websockets"
                  filterType="gateways"
                  filterValue={payload.gateway}
                  className="font-mono"
                >
                  {payload.gateway}
                </ClickableBadge>
              }
            />
            <DetailRow
              label="Status"
              value={
                <ClickableBadge listType="websockets" filterType="statuses" filterValue={payload.status}>
                  {payload.status.toUpperCase()}
                </ClickableBadge>
              }
            />
            {payload.handler && (
              <DetailRow
                label="Handler"
                value={<code className="text-sm font-mono">{payload.handler}</code>}
              />
            )}
            {payload.namespace && (
              <DetailRow
                label="Namespace"
                value={<code className="text-sm font-mono">{payload.namespace}</code>}
              />
            )}
            {payload.clientId && (
              <DetailRow
                label="Client"
                value={<code className="text-sm font-mono">{payload.clientId}</code>}
              />
            )}
            {payload.ip && (
              <DetailRow label="IP" value={<code className="text-sm font-mono">{payload.ip}</code>} />
            )}
          </dl>
        </div>
      </div>

      {payload.error && (
        <div className="card border-red-200 dark:border-red-800">
          <div className="px-4 py-3 border-b border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-900/20">
            <div className="flex items-center space-x-2">
              <XCircle className="h-5 w-5 text-red-500" />
              <h2 className="text-lg font-semibold text-red-700 dark:text-red-400">Error</h2>
            </div>
          </div>
          <div className="p-4 bg-red-50/50 dark:bg-red-900/10">
            <pre className="text-sm text-red-600 dark:text-red-400 font-mono whitespace-pre-wrap overflow-x-auto">
              {payload.error}
            </pre>
          </div>
        </div>
      )}

      <Tabs
        tabs={tabs}
        defaultTab="data"
        hashKey="websocket"
        headerRight={
          active.data !== undefined ? (
            <active.toolbar.Toolbar data={active.data as JsonValue} />
          ) : undefined
        }
        onTabChange={setActiveTab}
      />
    </div>
  );
}

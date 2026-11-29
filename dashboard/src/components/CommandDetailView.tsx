import { useState } from 'react';
import { format, formatDistanceToNow } from 'date-fns';
import { Terminal, Clock, CheckCircle, XCircle } from 'lucide-react';
import { CommandEntry, CommandKind, JsonValue } from '../types';
import { parseDate } from '../utils/date';
import DetailRow from './DetailRow';
import ClickableBadge from './ClickableBadge';
import Tabs from './Tabs';
import { ControlledInlineJson } from './JsonViewerWithToolbar';
import { useJsonToolbar } from './useJsonToolbar';
import CopyButton from './CopyButton';

interface CommandDetailViewProps {
  entry: CommandEntry;
}

/** What each bus's entries are called on the page. */
const KIND_LABELS: Record<CommandKind, { name: string; subtitle: string }> = {
  command: { name: 'Command', subtitle: 'Command execution' },
  query: { name: 'Query', subtitle: 'Query execution' },
  event: { name: 'Event', subtitle: 'Event published' },
};

export default function CommandDetailView({ entry }: CommandDetailViewProps) {
  const { payload, createdAt } = entry;
  // No kind is an entry from before there were kinds, and anything else is
  // not one this page knows: both are shown as a command.
  const kind: CommandKind =
    payload.kind === 'query' || payload.kind === 'event' ? payload.kind : 'command';
  const payloadToolbar = useJsonToolbar();
  const resultToolbar = useJsonToolbar();
  const metadataToolbar = useJsonToolbar();
  const [activeTab, setActiveTab] = useState('payload');

  const statusConfig = payload.status === 'completed'
    ? { icon: CheckCircle, color: 'text-green-500', bg: 'bg-green-100 dark:bg-green-900/30' }
    : payload.status === 'executing'
    ? { icon: Clock, color: 'text-blue-500', bg: 'bg-blue-100 dark:bg-blue-900/30' }
    : { icon: XCircle, color: 'text-red-500', bg: 'bg-red-100 dark:bg-red-900/30' };
  const StatusIcon = statusConfig.icon;

  // Build tabs
  const tabs = [];

  if (payload.payload !== undefined) {
    tabs.push({
      id: 'payload',
      label: 'Payload',
      content: (
        <ControlledInlineJson
          data={payload.payload as JsonValue}
          toolbarState={payloadToolbar.state}
          searchBar={payloadToolbar.SearchBar}
          maxHeight={400}
        />
      ),
    });
  }

  if (payload.result !== undefined) {
    tabs.push({
      id: 'result',
      label: 'Result',
      content: (
        <ControlledInlineJson
          data={payload.result as JsonValue}
          toolbarState={resultToolbar.state}
          searchBar={resultToolbar.SearchBar}
          maxHeight={400}
        />
      ),
    });
  }

  if (payload.metadata !== undefined) {
    tabs.push({
      id: 'metadata',
      label: 'Metadata',
      content: (
        <ControlledInlineJson
          data={payload.metadata as JsonValue}
          toolbarState={metadataToolbar.state}
          searchBar={metadataToolbar.SearchBar}
          maxHeight={400}
        />
      ),
    });
  }

  // Get toolbar for current tab
  const getCurrentToolbar = () => {
    if (activeTab === 'payload' && payload.payload !== undefined) {
      return <payloadToolbar.Toolbar data={payload.payload as JsonValue} />;
    }
    if (activeTab === 'result' && payload.result !== undefined) {
      return <resultToolbar.Toolbar data={payload.result as JsonValue} />;
    }
    if (activeTab === 'metadata' && payload.metadata !== undefined) {
      return <metadataToolbar.Toolbar data={payload.metadata as JsonValue} />;
    }
    return undefined;
  };

  return (
    <div className="space-y-6">
      {/* Command Info Card */}
      <div className="card">
        <div className="p-4 border-b border-gray-200 dark:border-gray-700">
          <div className="flex items-center justify-between">
            <div className="flex items-center space-x-3">
              <div className={`p-2 ${statusConfig.bg} rounded-lg`}>
                <Terminal className={`h-5 w-5 ${statusConfig.color}`} />
              </div>
              <div>
                <h2 className="text-lg font-semibold text-gray-900 dark:text-white font-mono">
                  {payload.name}
                </h2>
                <p className="text-sm text-gray-500 dark:text-gray-400">
                  {KIND_LABELS[kind].subtitle}
                </p>
              </div>
            </div>
            <CopyButton text={payload.name} label="Copy command" />
          </div>
        </div>

        {/* Stats Row */}
        <div className="grid grid-cols-2 md:grid-cols-3 divide-x divide-gray-200 dark:divide-gray-700">
          <div className="p-4">
            <div className="flex items-center space-x-2 text-gray-500 dark:text-gray-400 mb-1">
              <Terminal className="h-4 w-4" />
              <span className="text-xs uppercase tracking-wider">{KIND_LABELS[kind].name}</span>
            </div>
            <p className="text-lg font-bold text-gray-900 dark:text-white font-mono truncate" title={payload.name}>
              {payload.name}
            </p>
          </div>
          <div className="p-4">
            <div className="flex items-center space-x-2 text-gray-500 dark:text-gray-400 mb-1">
              <StatusIcon className="h-4 w-4" />
              <span className="text-xs uppercase tracking-wider">Status</span>
            </div>
            <p className={`text-lg font-bold ${statusConfig.color}`}>
              {payload.status.toUpperCase()}
            </p>
          </div>
          <div className="p-4">
            <div className="flex items-center space-x-2 text-gray-500 dark:text-gray-400 mb-1">
              <Clock className="h-4 w-4" />
              <span className="text-xs uppercase tracking-wider">Duration</span>
            </div>
            {payload.duration !== undefined ? (
              <p className="text-lg font-bold text-gray-900 dark:text-white">
                {payload.duration}<span className="text-sm font-normal text-gray-500 dark:text-gray-400">ms</span>
              </p>
            ) : (
              <p className="text-lg font-bold text-gray-500 dark:text-gray-400">-</p>
            )}
          </div>
        </div>
      </div>

      {/* Command Details Card */}
      <div className="card">
        <div className="px-4 py-3 border-b border-gray-200 dark:border-gray-700">
          <h2 className="text-lg font-semibold text-gray-900 dark:text-white">
            Details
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
              label="Kind"
              value={
                <ClickableBadge listType="commands" filterType="kinds" filterValue={kind}>
                  {kind.toUpperCase()}
                </ClickableBadge>
              }
            />
            <DetailRow
              label={KIND_LABELS[kind].name}
              value={
                <ClickableBadge listType="commands" filterType="names" filterValue={payload.name}>
                  {payload.name}
                </ClickableBadge>
              }
            />
            {payload.handler && (
              <DetailRow
                label="Handler"
                value={
                  <code className="text-sm font-mono text-gray-900 dark:text-white">
                    {payload.handler}
                  </code>
                }
              />
            )}
            <DetailRow
              label="Status"
              value={
                <ClickableBadge listType="commands" filterType="statuses" filterValue={payload.status}>
                  {payload.status.toUpperCase()}
                </ClickableBadge>
              }
            />
            <DetailRow
              label="Duration"
              value={payload.duration !== undefined ? `${payload.duration}ms` : '-'}
            />
          </dl>
        </div>
      </div>

      {/* Error Card (if failed) */}
      {payload.error && (
        <div className="card border-red-200 dark:border-red-800">
          <div className="px-4 py-3 border-b border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-900/20">
            <div className="flex items-center space-x-2">
              <XCircle className="h-5 w-5 text-red-500" />
              <h2 className="text-lg font-semibold text-red-700 dark:text-red-400">
                Error
              </h2>
            </div>
          </div>
          <div className="p-4 bg-red-50/50 dark:bg-red-900/10">
            <pre className="text-sm text-red-600 dark:text-red-400 font-mono whitespace-pre-wrap overflow-x-auto">
              {payload.error}
            </pre>
          </div>
        </div>
      )}

      {/* Payload & Result Tabs */}
      {tabs.length > 0 && (
        <Tabs
          tabs={tabs}
          defaultTab="payload"
          hashKey="command"
          headerRight={getCurrentToolbar()}
          onTabChange={setActiveTab}
        />
      )}
    </div>
  );
}

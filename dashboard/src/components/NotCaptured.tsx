import { EyeOff } from 'lucide-react';
import type { JsonValue } from '../types';
import { describeOption, RecordedField } from '../utils/recordedField';
import { ControlledInlineJson } from './JsonViewerWithToolbar';
import type { useJsonToolbar } from './useJsonToolbar';

/** Says a field was left out by configuration, and which option to turn on. */
export function NotCapturedNote({ option }: { option: string }) {
  const { watcher, option: name } = describeOption(option);

  return (
    <div className="p-8 text-center text-gray-500 dark:text-gray-400" role="note">
      <p className="flex items-center justify-center gap-2 font-medium text-gray-700 dark:text-gray-300">
        <EyeOff className="h-4 w-4" aria-hidden="true" />
        <span>
          Not captured — <code className="font-mono">{name}</code> is off for the {watcher} watcher
        </span>
      </p>
      <p className="text-xs mt-2">
        Turn on{' '}
        <code className="px-1 py-0.5 bg-gray-100 dark:bg-gray-700 rounded-sm font-mono">
          {option}
        </code>{' '}
        to record it.
      </p>
    </div>
  );
}

/** The same, on one line, for a row in a list of details. */
export function NotCapturedText({ option }: { option: string }) {
  const { watcher, option: name } = describeOption(option);

  return (
    <span className="text-gray-500 dark:text-gray-400" title={`Turn on ${option} to record it.`}>
      Not captured — {name} is off for the {watcher} watcher
    </span>
  );
}

/** A field with nothing recorded and no option to blame: an older entry, or nothing to keep. */
export function NotRecordedNote() {
  return (
    <div className="p-8 text-center text-gray-500 dark:text-gray-400" role="note">
      Not recorded
    </div>
  );
}

/** The note for a field that holds no value. */
export function UnrecordedField({
  field,
}: {
  field: Exclude<RecordedField<unknown>, { state: 'recorded' }>;
}) {
  return field.state === 'not-captured' ? (
    <NotCapturedNote option={field.option} />
  ) : (
    <NotRecordedNote />
  );
}

/** A field's value in a viewer, or the note saying why there is none. */
export function RecordedJson({
  field,
  toolbar,
}: {
  field: RecordedField<unknown>;
  toolbar: ReturnType<typeof useJsonToolbar>;
}) {
  return field.state === 'recorded' ? (
    <ControlledInlineJson
      data={field.value as JsonValue}
      toolbarState={toolbar.state}
      searchBar={toolbar.SearchBar}
      maxHeight={400}
    />
  ) : (
    <UnrecordedField field={field} />
  );
}

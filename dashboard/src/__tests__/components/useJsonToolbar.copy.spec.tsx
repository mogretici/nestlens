/**
 * The toolbar copies any recorded value.
 *
 * It offered Copy only for a truthy value: a recorded `0`, `false`, `''` or
 * `null` had no button, and a `0` was rendered as the text "0" in its place,
 * since React prints a number a `&&` falls through to.
 */
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { useJsonToolbar } from '../../components/useJsonToolbar';
import type { JsonValue } from '../../types';

vi.mock('react-hot-toast', () => ({
  default: { success: vi.fn(), error: vi.fn() },
  Toaster: () => null,
}));

function Harness({ data }: { data?: JsonValue }) {
  const toolbar = useJsonToolbar();
  return (
    <div data-testid="toolbar">
      <toolbar.Toolbar data={data} />
    </div>
  );
}

describe('the JSON toolbar', () => {
  it.each([
    ['0', 0],
    ['null', null],
    ['false', false],
    ['an empty string', ''],
  ])('copies %s, and prints nothing of it', async (_name, value) => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });

    render(<Harness data={value as JsonValue} />);

    expect(screen.getByTestId('toolbar').textContent).toBe('');
    fireEvent.click(screen.getByTitle('Copy JSON'));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(JSON.stringify(value, null, 2)));
  });

  it('offers no copy when there is no value', () => {
    render(<Harness />);

    expect(screen.queryByTitle('Copy JSON')).toBeNull();
  });
});

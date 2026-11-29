/**
 * Commands, queries and events on one page, told apart by kind.
 *
 * The command watcher records all three buses of `@nestjs/cqrs` as `command`
 * entries with a `kind`. The list shows each entry's kind, and a kind is a
 * filter the API answers from `commandKinds`. An entry recorded before there
 * were kinds is a command.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import CommandsPage from '../../pages/CommandsPage';
import { getEntriesWithCursor } from '../../api';
import { StatsProvider } from '../../contexts/StatsContext';

const command = (id: number, name: string, kind?: string) => ({
  id,
  type: 'command',
  createdAt: '2026-01-01T00:00:00.000Z',
  payload: { name, status: 'completed', duration: 3, ...(kind ? { kind } : {}) },
});

vi.mock('../../api', async () => {
  const actual = await vi.importActual<typeof import('../../api')>('../../api');
  return {
    ...actual,
    getEntriesWithCursor: vi.fn(),
    checkNewEntries: vi.fn().mockResolvedValue({ data: { count: 0 } }),
    getLatestSequence: vi.fn().mockResolvedValue({ data: null }),
    getStats: vi.fn().mockResolvedValue({ data: { total: 0, byType: {} } }),
  };
});

const open = (url: string) =>
  render(
    <MemoryRouter initialEntries={[url]}>
      <StatsProvider>
        <CommandsPage />
      </StatsProvider>
    </MemoryRouter>,
  );

const lastFilters = () =>
  vi.mocked(getEntriesWithCursor).mock.calls.at(-1)?.[0].filters ?? {};

describe('the commands list, by kind', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getEntriesWithCursor).mockResolvedValue({
      data: [
        command(3, 'OrderShippedEvent', 'event'),
        command(2, 'FindOrderQuery', 'query'),
        command(1, 'ShipOrderCommand'),
      ],
      meta: { total: 3, hasMore: false, newestSequence: 3, oldestSequence: 1 },
    } as never);
  });

  it("shows each entry's kind, and an entry without one as a command", async () => {
    open('/commands');

    expect(await screen.findByText('EVENT')).toBeInTheDocument();
    expect(screen.getByText('QUERY')).toBeInTheDocument();
    expect(screen.getByText('COMMAND')).toBeInTheDocument();
  });

  it('asks for one kind when its badge is clicked', async () => {
    open('/commands');

    fireEvent.click(await screen.findByText('QUERY'));

    await waitFor(() =>
      expect(lastFilters()).toEqual(expect.objectContaining({ commandKinds: ['query'] })),
    );
  });

  it('sends the kind a link carries', async () => {
    open('/commands?commandKinds=event');

    await waitFor(() =>
      expect(lastFilters()).toEqual(expect.objectContaining({ commandKinds: ['event'] })),
    );
  });
});

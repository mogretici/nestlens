/**
 * The queries list, narrowed to the runs of an N+1.
 *
 * A request's N+1 callout links here with the request and the tag in the URL,
 * so the list has to send both; and the **N+1 Only** switch asks for every
 * run of every N+1, which the API answers from `nPlusOne`.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import QueriesPage from '../../pages/QueriesPage';
import RequestsPage from '../../pages/RequestsPage';
import { getEntriesWithCursor } from '../../api';
import { StatsProvider } from '../../contexts/StatsContext';

vi.mock('../../api', async () => {
  const actual = await vi.importActual<typeof import('../../api')>('../../api');
  return {
    ...actual,
    getEntriesWithCursor: vi.fn().mockResolvedValue({
      data: [],
      meta: { total: 0, hasMore: false, newestSequence: null, oldestSequence: null },
    }),
    checkNewEntries: vi.fn().mockResolvedValue({ data: { count: 0 } }),
    getLatestSequence: vi.fn().mockResolvedValue({ data: null }),
    getStats: vi.fn().mockResolvedValue({ data: { total: 0, byType: {} } }),
  };
});

const open = (page: JSX.Element, url: string) =>
  render(
    <MemoryRouter initialEntries={[url]}>
      <StatsProvider>{page}</StatsProvider>
    </MemoryRouter>,
  );

const lastFilters = () =>
  vi.mocked(getEntriesWithCursor).mock.calls.at(-1)?.[0].filters ?? {};

describe('the queries list, narrowed to N+1s', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('sends the request and the tag the callout links with, and shows the request as a filter', async () => {
    open(<QueriesPage />, '/queries?requestId=req-42&tags=N%2B1');

    await waitFor(() => expect(getEntriesWithCursor).toHaveBeenCalled());
    expect(lastFilters()).toEqual(expect.objectContaining({ requestId: 'req-42', tags: ['N+1'] }));
    expect(screen.getByText('REQ-42')).toBeInTheDocument();
  });

  it('asks for the runs of every N+1 when N+1 Only is on', async () => {
    open(<QueriesPage />, '/queries');

    fireEvent.click(await screen.findByRole('button', { name: /N\+1 Only/i, pressed: false }));

    await waitFor(() => expect(lastFilters()).toEqual(expect.objectContaining({ nPlusOne: true })));
  });

  it('asks for the requests that ran an N+1 when N+1 Only is on', async () => {
    open(<RequestsPage />, '/requests');

    fireEvent.click(await screen.findByRole('button', { name: /N\+1 Only/i, pressed: false }));

    await waitFor(() => expect(lastFilters()).toEqual(expect.objectContaining({ nPlusOne: true })));
  });
});

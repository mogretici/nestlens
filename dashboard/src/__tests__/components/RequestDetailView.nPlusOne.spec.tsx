/**
 * A request that ran one statement over and over says so at the top.
 *
 * The query watcher lists each N+1 it found under the request's `nPlusOne`:
 * the statement with its values taken out, how many times it ran and how long
 * those runs took. The page names each one and links to its runs — this
 * request's queries tagged N+1. A request without any shows nothing extra.
 */
import { describe, it, expect, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import RequestDetailView from '../../components/RequestDetailView';
import type { RequestEntry } from '../../types';

vi.mock('react-hot-toast', () => ({
  default: { success: vi.fn(), error: vi.fn() },
  Toaster: () => null,
}));

const request = (payload: Partial<RequestEntry['payload']>): RequestEntry => ({
  id: 7,
  type: 'request',
  requestId: 'req-42',
  createdAt: '2026-11-29T00:00:00.000Z',
  payload: {
    method: 'GET',
    url: '/orders/lines',
    path: '/orders/lines',
    query: {},
    params: {},
    headers: {},
    statusCode: 200,
    duration: 80,
    ...payload,
  },
});

const renderView = (entry: RequestEntry): void => {
  render(
    <MemoryRouter>
      <RequestDetailView entry={entry} />
    </MemoryRouter>,
  );
};

describe('RequestDetailView, N+1', () => {
  it('names each statement run over and over, how often and for how long, and links to its runs', () => {
    renderView(
      request({
        nPlusOne: [
          { query: 'select * from "products" where "id" = ? limit ?', count: 11, duration: 64 },
          { query: 'select * from "users" where "id" = ?', count: 5, duration: 51 },
        ],
      }),
    );

    const callout = screen.getByRole('region', { name: /N\+1 queries/i });
    expect(
      within(callout).getByText('select * from "products" where "id" = ? limit ?'),
    ).toBeInTheDocument();
    expect(within(callout).getByText(/11 times/)).toBeInTheDocument();
    expect(within(callout).getByText(/64 ms in all/)).toBeInTheDocument();
    expect(within(callout).getByText(/5 times/)).toBeInTheDocument();

    const link = within(callout).getByRole('link', { name: /view the runs/i });
    const target = new URL(link.getAttribute('href') ?? '', 'http://dashboard');
    expect(target.pathname).toBe('/queries');
    expect(target.searchParams.get('requestId')).toBe('req-42');
    expect(target.searchParams.get('tags')).toBe('N+1');
  });

  it('shows no callout for a request without one', () => {
    renderView(request({}));

    expect(screen.queryByRole('region', { name: /N\+1 queries/i })).not.toBeInTheDocument();
  });
});

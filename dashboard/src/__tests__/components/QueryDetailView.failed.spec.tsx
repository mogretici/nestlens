/**
 * A failed query reads as failed.
 *
 * The query watcher records the driver's message as `error` when a query
 * fails. Before it did, a duplicate-key INSERT appeared on the page as a
 * normal 0 ms query — twice. The detail view says the query failed and shows
 * why; a query without `error` still reads as normal.
 */
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import QueryDetailView from '../../components/QueryDetailView';
import type { QueryEntry } from '../../types';

vi.mock('react-hot-toast', () => ({
  default: { success: vi.fn(), error: vi.fn() },
  Toaster: () => null,
}));

const entry = (payload: Partial<QueryEntry['payload']>): QueryEntry => ({
  id: 1,
  type: 'query',
  createdAt: '2026-11-29T00:00:00.000Z',
  payload: {
    query: 'INSERT INTO "users"("email") VALUES (?)',
    parameters: ['alice@example.com'],
    duration: 0,
    slow: false,
    source: 'typeorm',
    ...payload,
  },
});

const renderView = (queryEntry: QueryEntry): void => {
  render(
    <MemoryRouter>
      <QueryDetailView entry={queryEntry} />
    </MemoryRouter>,
  );
};

describe('QueryDetailView', () => {
  it('says a failed query failed, and shows the error', () => {
    renderView(entry({ error: 'UNIQUE constraint failed: users.email' }));

    expect(screen.getByText('FAILED')).toBeInTheDocument();
    expect(screen.getByText('UNIQUE constraint failed: users.email')).toBeInTheDocument();
    expect(screen.queryByText('Normal')).not.toBeInTheDocument();
  });

  it('reads a query without an error as normal', () => {
    renderView(entry({}));

    expect(screen.getByText('Normal')).toBeInTheDocument();
    expect(screen.queryByText('FAILED')).not.toBeInTheDocument();
  });
});

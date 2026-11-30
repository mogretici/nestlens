/**
 * Asking for a recorded query's plan from its detail page.
 *
 * Nothing is sent until the reader asks. The plan arrives as SQLite's tree or
 * as Postgres's or MySQL's JSON; a refusal or a database error is shown as
 * the API worded it, because the reason — masked parameters, not a SELECT,
 * off in production — is what the reader needs.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import QueryDetailView from '../../components/QueryDetailView';
import { explainQuery } from '../../api';
import type { QueryEntry } from '../../types';

vi.mock('react-hot-toast', () => ({
  default: { success: vi.fn(), error: vi.fn() },
  Toaster: () => null,
}));

vi.mock('../../api', async () => {
  const actual = await vi.importActual<typeof import('../../api')>('../../api');
  return { ...actual, explainQuery: vi.fn() };
});

const entry: QueryEntry = {
  id: 42,
  type: 'query',
  createdAt: '2026-11-29T00:00:00.000Z',
  payload: {
    query: 'SELECT * FROM "user" WHERE "id" = $1',
    parameters: [1],
    duration: 230,
    slow: true,
    source: 'typeorm',
  },
};

const open = (shown: QueryEntry = entry) =>
  render(
    <MemoryRouter>
      <QueryDetailView entry={shown} />
    </MemoryRouter>,
  );

/**
 * What production records where parameters are not: the statement with its
 * literals as `?`, and none of the values.
 */
const sanitised: QueryEntry = {
  ...entry,
  payload: {
    query: "SELECT * FROM \"user\" WHERE \"email\" = ? LIMIT ?",
    duration: 4,
    slow: false,
    source: 'typeorm',
    literalsRemoved: true,
  },
};

describe('QueryDetailView, Explain', () => {
  beforeEach(() => vi.clearAllMocks());

  it('asks for nothing until the reader does', () => {
    open();

    expect(screen.getByRole('button', { name: 'Explain' })).toBeInTheDocument();
    expect(explainQuery).not.toHaveBeenCalled();
  });

  it('shows the plan the API returns for this entry', async () => {
    vi.mocked(explainQuery).mockResolvedValue({
      ok: true,
      result: {
        entryId: 42,
        database: 'sqlite',
        statement: 'SELECT * FROM "user" WHERE "id" = ?',
        format: 'text',
        plan: 'QUERY PLAN\n`--SEARCH user USING INTEGER PRIMARY KEY (rowid=?)',
        generic: false,
        truncated: false,
      },
    });
    open();

    fireEvent.click(screen.getByRole('button', { name: 'Explain' }));

    const plan = await screen.findByLabelText('Query plan');
    expect(plan.textContent).toContain('SEARCH user USING INTEGER PRIMARY KEY');
    expect(explainQuery).toHaveBeenCalledWith(42);
    expect(screen.getByText(/sqlite/i)).toBeInTheDocument();
  });

  it('says a generic plan was made without the recorded values', async () => {
    vi.mocked(explainQuery).mockResolvedValue({
      ok: true,
      result: {
        entryId: 42,
        database: 'postgres',
        statement: entry.payload.query,
        format: 'json',
        plan: JSON.stringify([{ Plan: { 'Node Type': 'Index Scan' } }], null, 2),
        generic: true,
        truncated: false,
        note: 'Planned without the recorded values — parameter 1 was masked when it was recorded.',
      },
    });
    open();

    fireEvent.click(screen.getByRole('button', { name: 'Explain' }));

    expect(await screen.findByText(/parameter 1 was masked/)).toBeInTheDocument();
    expect((await screen.findByLabelText('Query plan')).textContent).toContain('Index Scan');
  });

  it('shows why the API refused, as it said it', async () => {
    vi.mocked(explainQuery).mockResolvedValue({
      ok: false,
      message: 'Only a SELECT is planned: EXPLAIN is sent to your own database.',
    });
    open();

    fireEvent.click(screen.getByRole('button', { name: 'Explain' }));

    expect((await screen.findByRole('alert')).textContent).toContain('Only a SELECT is planned');
  });

  it('says it is asking while it waits', async () => {
    vi.mocked(explainQuery).mockReturnValue(new Promise(() => undefined));
    open();

    fireEvent.click(screen.getByRole('button', { name: 'Explain' }));

    expect(await screen.findByRole('button', { name: /Explaining/ })).toBeDisabled();
  });

  describe('a statement recorded without its values', () => {
    it('says the values were removed, and why', () => {
      open(sanitised);

      expect(
        screen.getByText('Values removed — parameters are not recorded in this environment'),
      ).toBeInTheDocument();
    });

    it('offers no plan, and says why, without asking the API', () => {
      open(sanitised);

      const button = screen.getByRole('button', { name: 'Explain' });
      expect(button).toBeDisabled();
      expect(button).toHaveAccessibleDescription(/text that ran is not here to plan/);
      fireEvent.click(button);
      expect(explainQuery).not.toHaveBeenCalled();
    });

    it('says nothing of the kind for a statement recorded as it ran', () => {
      open();

      expect(screen.queryByText(/Values removed/)).toBeNull();
      expect(screen.getByRole('button', { name: 'Explain' })).toBeEnabled();
    });
  });

  it('says what a plan without recorded parameters depends on', () => {
    open({ ...entry, payload: { ...entry.payload, parameters: undefined } });

    expect(screen.getByText(/no parameters were recorded/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Explain' })).toBeEnabled();
  });
});

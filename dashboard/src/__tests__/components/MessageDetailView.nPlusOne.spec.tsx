/**
 * A microservice or WebSocket message that ran one statement over and over
 * says so on its page, as a request does.
 */
import { describe, it, expect, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import MessageDetailView from '../../components/MessageDetailView';
import WebSocketDetailView from '../../components/WebSocketDetailView';
import type { MessageEntry, WebSocketEntry } from '../../types';

vi.mock('react-hot-toast', () => ({
  default: { success: vi.fn(), error: vi.fn() },
  Toaster: () => null,
}));

const finding = { query: 'select * from "part" where "id" = ?', count: 6, duration: 12 };

describe('the N+1 callout on message pages', () => {
  it('names the statement on a microservice message, linking to its runs', () => {
    const entry = {
      id: 3,
      type: 'message',
      requestId: 'msg-1',
      createdAt: '2026-11-29T00:00:00.000Z',
      payload: {
        transport: 'tcp',
        pattern: 'parts.lines',
        kind: 'request',
        status: 'completed',
        duration: 20,
        nPlusOne: [finding],
      },
    } as MessageEntry;
    render(
      <MemoryRouter>
        <MessageDetailView entry={entry} />
      </MemoryRouter>,
    );

    const callout = screen.getByRole('region', { name: /N\+1 Queries/i });
    expect(within(callout).getByText(finding.query)).toBeInTheDocument();
    expect(within(callout).getByRole('link', { name: 'View the runs' }).getAttribute('href')).toContain(
      'requestId=msg-1',
    );
  });

  it('names it on a WebSocket message', () => {
    const entry = {
      id: 4,
      type: 'websocket',
      requestId: 'ws-1',
      createdAt: '2026-11-29T00:00:00.000Z',
      payload: { event: 'parts', gateway: 'PartsGateway', status: 'completed', duration: 5, nPlusOne: [finding] },
    } as WebSocketEntry;
    render(
      <MemoryRouter>
        <WebSocketDetailView entry={entry} />
      </MemoryRouter>,
    );

    expect(screen.getByRole('region', { name: /N\+1 Queries/i })).toBeInTheDocument();
  });
});

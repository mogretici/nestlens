/**
 * The Messages and WebSockets pages: what a row shows, which filter a click on
 * it adds, and what the detail views show of an entry.
 *
 * Badges print their text in capitals, as every other page's do; the filter a
 * click adds carries the value as recorded.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import MessagesPage from '../../pages/MessagesPage';
import WebSocketsPage from '../../pages/WebSocketsPage';
import MessageDetailView from '../../components/MessageDetailView';
import WebSocketDetailView from '../../components/WebSocketDetailView';
import ExceptionDetailView from '../../components/ExceptionDetailView';
import { getEntriesWithCursor } from '../../api';
import { StatsProvider } from '../../contexts/StatsContext';
import { ExceptionEntry, MessageEntry, WebSocketEntry } from '../../types';

const message: MessageEntry = {
  id: 11,
  type: 'message',
  requestId: 'msg-1',
  createdAt: new Date().toISOString(),
  payload: {
    transport: 'kafka',
    pattern: 'orders.created',
    kind: 'event',
    handler: 'OrdersController.created',
    data: { id: 7 },
    status: 'failed',
    error: 'no such order',
    duration: 12,
    context: {
      topic: 'orders.created',
      partition: 2,
      offset: '42',
      headers: { authorization: '***REDACTED***', 'x-trace': 't-1' },
    },
  },
};

const websocket: WebSocketEntry = {
  id: 12,
  type: 'websocket',
  requestId: 'ws-1',
  createdAt: new Date().toISOString(),
  payload: {
    event: 'chat:send',
    gateway: 'ChatGateway',
    handler: 'ChatGateway.send',
    adapter: 'socket.io',
    namespace: '/chat',
    clientId: 'Zx81Ab',
    ip: '127.0.0.1',
    data: { text: 'hi' },
    response: { ok: true },
    status: 'completed',
    duration: 3,
  },
};

vi.mock('../../api', async () => {
  const actual = await vi.importActual<typeof import('../../api')>('../../api');

  return {
    ...actual,
    getEntriesWithCursor: vi.fn(),
    checkNewEntries: vi.fn().mockResolvedValue({ data: { count: 0 } }),
    getLatestSequence: vi.fn().mockResolvedValue({ data: 12 }),
    getStats: vi.fn().mockResolvedValue({ data: { total: 2, byType: {} } }),
    getWatcherStatuses: vi.fn().mockResolvedValue({ data: [] }),
  };
});

vi.mock('react-hot-toast', () => ({
  default: { success: vi.fn(), error: vi.fn() },
  Toaster: () => null,
}));

/** Shows the query string the page navigated to, for asserting on filters. */
function Location() {
  const location = useLocation();
  return <output data-testid="location">{location.search}</output>;
}

const openList = (path: string, page: JSX.Element) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <StatsProvider>
        <Routes>
          <Route
            path={path}
            element={
              <>
                {page}
                <Location />
              </>
            }
          />
        </Routes>
      </StatsProvider>
    </MemoryRouter>,
  );

const listed = (entry: MessageEntry | WebSocketEntry) =>
  vi.mocked(getEntriesWithCursor).mockResolvedValue({
    data: [entry],
    meta: { total: 1, hasMore: false, newestSequence: entry.id, oldestSequence: entry.id },
  } as never);

describe('the Messages page', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    listed(message);
  });

  it('asks for message entries and shows the pattern, transport, kind and status', async () => {
    openList('/messages', <MessagesPage />);

    await screen.findByText('ORDERS.CREATED');
    expect(vi.mocked(getEntriesWithCursor).mock.calls[0][0]).toMatchObject({ type: 'message' });
    expect(screen.getByText('KAFKA')).toBeInTheDocument();
    expect(screen.getByText('Event')).toBeInTheDocument();
    expect(screen.getByText('FAILED')).toBeInTheDocument();
    expect(screen.getByText('OrdersController.created')).toBeInTheDocument();
  });

  it.each([
    ['ORDERS.CREATED', 'messagePatterns=orders.created'],
    ['KAFKA', 'messageTransports=kafka'],
    ['FAILED', 'messageStatuses=failed'],
  ])('filters by %s when it is clicked', async (label, query) => {
    openList('/messages', <MessagesPage />);

    fireEvent.click(await screen.findByText(label));

    await waitFor(() => expect(screen.getByTestId('location').textContent).toContain(query));
  });
});

describe('the WebSockets page', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    listed(websocket);
  });

  it('asks for websocket entries and shows the event, gateway, adapter and client', async () => {
    openList('/websockets', <WebSocketsPage />);

    await screen.findByText('CHAT:SEND');
    expect(vi.mocked(getEntriesWithCursor).mock.calls[0][0]).toMatchObject({ type: 'websocket' });
    expect(screen.getByText('CHATGATEWAY')).toBeInTheDocument();
    expect(screen.getByText('socket.io')).toBeInTheDocument();
    expect(screen.getByText('Zx81Ab')).toBeInTheDocument();
  });

  it.each([
    ['CHAT:SEND', 'websocketEvents=chat'],
    ['CHATGATEWAY', 'gateways=ChatGateway'],
    ['COMPLETED', 'websocketStatuses=completed'],
  ])('filters by %s when it is clicked', async (label, query) => {
    openList('/websockets', <WebSocketsPage />);

    fireEvent.click(await screen.findByText(label));

    await waitFor(() => expect(screen.getByTestId('location').textContent).toContain(query));
  });
});

describe('the message detail view', () => {
  it("shows the transport's context, the error, and the headers as recorded", () => {
    render(
      <MemoryRouter>
        <MessageDetailView entry={message} />
      </MemoryRouter>,
    );

    expect(screen.getByText('Event on KAFKA')).toBeInTheDocument();
    expect(screen.getByText('no such order')).toBeInTheDocument();
    expect(screen.getByText('Topic')).toBeInTheDocument();
    expect(screen.getByText('42')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: /Headers/ }));
    expect(screen.getByText(/REDACTED/)).toBeInTheDocument();
  });

  it('says an event handler answers nothing', () => {
    render(
      <MemoryRouter>
        <MessageDetailView entry={message} />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole('tab', { name: 'Response' }));
    expect(screen.getByText('An event handler answers nothing')).toBeInTheDocument();
  });
});

describe('the WebSocket detail view', () => {
  it('shows the client and what the handler returned', () => {
    render(
      <MemoryRouter>
        <WebSocketDetailView entry={websocket} />
      </MemoryRouter>,
    );

    expect(screen.getByText('ChatGateway on socket.io')).toBeInTheDocument();
    expect(screen.getByText('/chat')).toBeInTheDocument();
    expect(screen.getByText('127.0.0.1')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: 'Response' }));
    expect(screen.getByText(/ok/)).toBeInTheDocument();
  });
});

describe('the exception detail view, for an exception outside HTTP', () => {
  it('shows the message it came from, and its data', () => {
    const exception: ExceptionEntry = {
      id: 13,
      type: 'exception',
      createdAt: new Date().toISOString(),
      payload: {
        name: 'RpcException',
        message: 'nope',
        context: 'RPC',
        origin: { type: 'message', pattern: 'sum', transport: 'tcp', data: { numbers: [1] } },
      },
    };

    render(
      <MemoryRouter>
        <ExceptionDetailView entry={exception} />
      </MemoryRouter>,
    );

    const origin = screen.getByTestId('exception-origin');
    expect(within(origin).getByText('Message Context')).toBeInTheDocument();
    expect(within(origin).getByText('SUM')).toBeInTheDocument();
    expect(within(origin).getByText('TCP')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Message Data' })).toBeInTheDocument();
  });
});

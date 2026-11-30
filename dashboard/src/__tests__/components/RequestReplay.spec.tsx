/**
 * Replaying a request from its page: edit, resolve every masked value,
 * confirm, then read the answer.
 *
 * What NestLens stored is masked — an `Authorization` of `***REDACTED***` is
 * not the header the application received — so the editor never sends one as
 * if it were real: it names each, and Send stays off until the reader has typed
 * the value or removed it. Sending runs the application's code again, so it
 * takes a second, explicit press.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import RequestReplay from '../../components/RequestReplay';
import RequestDetailView from '../../components/RequestDetailView';
import { getReplayStatus, replayRequest, ReplayRefusedError } from '../../api';
import type { ReplayResult, ReplayStatus, RequestEntry } from '../../types';

vi.mock('../../api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api')>();
  return {
    ...actual,
    getReplayStatus: vi.fn(),
    replayRequest: vi.fn(),
  };
});

vi.mock('react-hot-toast', () => ({
  default: { success: vi.fn(), error: vi.fn() },
  Toaster: () => null,
}));

const MASK = '***REDACTED***';

const status = (overrides: Partial<ReplayStatus> = {}): ReplayStatus => ({
  enabled: true,
  reason: "Request replay is on in the 'development' environment.",
  placeholders: [MASK, '***'],
  limits: {
    pathLength: 2048,
    headers: 100,
    headerValueLength: 8192,
    bodyLength: 65536,
    responseBytes: 65536,
    concurrent: 4,
    timeoutMs: 30000,
  },
  docs: 'https://nestlens-docs.vercel.app/docs/dashboard/request-replay',
  ...overrides,
});

const entry = (payload: Partial<RequestEntry['payload']> = {}): RequestEntry => ({
  id: 12,
  type: 'request',
  requestId: 'req-12',
  createdAt: '2026-11-29T00:00:00.000Z',
  payload: {
    method: 'POST',
    url: '/orders?source=web',
    path: '/orders',
    query: { source: 'web' },
    params: {},
    headers: {
      'content-type': 'application/json',
      authorization: MASK,
      'x-trace': 'abc',
    },
    body: { item: 'book', password: MASK },
    statusCode: 201,
    duration: 12,
    ...payload,
  },
});

const result: ReplayResult = {
  replayOf: 12,
  request: {
    method: 'POST',
    path: '/orders?source=web',
    headers: { 'content-type': 'application/json' },
    stripped: [{ name: 'host', reason: 'is set from the recorded request, never from the editor' }],
  },
  response: {
    status: 201,
    headers: { 'content-type': 'application/json' },
    body: '{"id":99}',
    size: 9,
    truncated: false,
    binary: false,
  },
  duration: 8,
  requestId: 'req-replayed',
};

const open = async (forEntry: RequestEntry = entry()) => {
  render(
    <MemoryRouter>
      <RequestReplay entry={forEntry} />
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByRole('button', { name: /^replay$/i }));
  await waitFor(() => expect(getReplayStatus).toHaveBeenCalled());
};

const field = (name: RegExp): HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement =>
  screen.getByLabelText(name) as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

describe('replaying a request', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getReplayStatus).mockResolvedValue({ data: status() });
    vi.mocked(replayRequest).mockResolvedValue(result);
  });

  it('says why it is unavailable, and opens no editor, while replay is off', async () => {
    vi.mocked(getReplayStatus).mockResolvedValue({
      data: status({
        enabled: false,
        reason: 'Request replay is off. Set replay: { enabled: true } in NestLensModule.forRoot().',
      }),
    });

    await open();

    expect(await screen.findByText(/replay: \{ enabled: true \}/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /how replay works/i })).toHaveAttribute(
      'href',
      'https://nestlens-docs.vercel.app/docs/dashboard/request-replay',
    );
    expect(screen.queryByLabelText(/^path$/i)).not.toBeInTheDocument();
  });

  it('starts from the request as it was recorded', async () => {
    await open();

    expect(await screen.findByLabelText(/^method$/i)).toHaveValue('POST');
    expect(field(/^path$/i)).toHaveValue('/orders?source=web');
    expect(field(/^headers$/i).value.split('\n')).toEqual([
      'content-type: application/json',
      `authorization: ${MASK}`,
      'x-trace: abc',
    ]);
    expect(JSON.parse(field(/^body$/i).value)).toEqual({ item: 'book', password: MASK });
  });

  it('names every masked value and will not send until each is resolved', async () => {
    await open();

    const unresolved = await screen.findByRole('alert');
    expect(within(unresolved).getByText('header authorization')).toBeInTheDocument();
    expect(within(unresolved).getByText('body')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^send$/i })).toBeDisabled();

    fireEvent.change(field(/^headers$/i), {
      target: { value: 'content-type: application/json\nauthorization: Bearer typed' },
    });
    fireEvent.change(field(/^body$/i), { target: { value: '{"item":"book","password":"typed"}' } });

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^send$/i })).toBeEnabled();
  });

  it("treats the request watcher's own *** as masked", async () => {
    await open(entry({ headers: { cookie: '***' }, body: undefined }));

    expect(
      within(await screen.findByRole('alert')).getByText('header cookie'),
    ).toBeInTheDocument();
  });

  it('removes the masked headers in one press', async () => {
    await open();
    await screen.findByRole('alert');

    fireEvent.click(screen.getByRole('button', { name: /remove masked headers/i }));

    expect(field(/^headers$/i).value.split('\n')).toEqual([
      'content-type: application/json',
      'x-trace: abc',
    ]);
  });

  it('starts with an empty body, and says why, when NestLens kept only its size', async () => {
    await open(entry({ body: { _truncated: true, _size: 120000 }, headers: {} }));

    expect(await screen.findByLabelText(/^body$/i)).toHaveValue('');
    expect(screen.getByText(/too large to keep/i)).toBeInTheDocument();
  });

  it('starts with an empty body, and names the option, when the body was not captured', async () => {
    await open(
      entry({
        body: undefined,
        headers: {},
        notCaptured: [{ field: 'body', option: 'watchers.request.captureBody' }],
      }),
    );

    expect(await screen.findByLabelText(/^body$/i)).toHaveValue('');
    expect(screen.getByText(/captureBody is off for the Request watcher/)).toBeInTheDocument();
  });

  it('starts with no headers, and names the option, when they were not captured', async () => {
    await open(
      entry({
        headers: undefined,
        notCaptured: [{ field: 'headers', option: 'watchers.request.captureHeaders' }],
      }),
    );

    expect(await screen.findByLabelText(/^headers$/i)).toHaveValue('');
    expect(screen.getByText(/captureHeaders is off for the Request watcher/)).toBeInTheDocument();
  });

  it('asks before sending, and sends nothing until confirmed', async () => {
    await open(entry({ headers: { 'x-trace': 'abc' }, body: { item: 'book' } }));

    fireEvent.click(await screen.findByRole('button', { name: /^send$/i }));

    expect(replayRequest).not.toHaveBeenCalled();
    expect(screen.getByText(/runs the application's code again/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /^cancel$/i }));
    expect(screen.queryByRole('button', { name: /send it/i })).not.toBeInTheDocument();
    expect(replayRequest).not.toHaveBeenCalled();
  });

  it('sends exactly what the editor holds once confirmed', async () => {
    await open(entry({ headers: { 'x-trace': 'abc' }, body: { item: 'book' } }));

    fireEvent.change(await screen.findByLabelText(/^path$/i), {
      target: { value: '/orders?source=replay' },
    });
    fireEvent.click(screen.getByRole('button', { name: /^send$/i }));
    fireEvent.click(screen.getByRole('button', { name: /send it/i }));

    await waitFor(() =>
      expect(replayRequest).toHaveBeenCalledWith({
        entryId: 12,
        method: 'POST',
        path: '/orders?source=replay',
        headers: ['x-trace: abc'],
        body: JSON.stringify({ item: 'book' }, null, 2),
      }),
    );
  });

  it('shows the answer, what was not sent and why, and where the replay is recorded', async () => {
    await open(entry({ headers: { 'x-trace': 'abc' }, body: undefined }));

    fireEvent.click(await screen.findByRole('button', { name: /^send$/i }));
    fireEvent.click(screen.getByRole('button', { name: /send it/i }));

    const shown = await screen.findByRole('region', { name: /replay result/i });
    expect(within(shown).getByText('201')).toBeInTheDocument();
    expect(within(shown).getByText(/"id": 99/)).toBeInTheDocument();
    expect(within(shown).getByText('host')).toBeInTheDocument();
    expect(within(shown).getByText(/set from the recorded request/)).toBeInTheDocument();
    const link = within(shown).getByRole('link', { name: /recorded replays/i });
    expect(new URL(link.getAttribute('href') ?? '', 'http://dashboard').searchParams.get('tags')).toBe(
      'REPLAY',
    );
  });

  it('says how large an answer it did not show was', async () => {
    vi.mocked(replayRequest).mockResolvedValue({
      ...result,
      response: { ...result.response, body: undefined, truncated: true, size: 70000 },
    });
    await open(entry({ headers: {}, body: undefined }));

    fireEvent.click(await screen.findByRole('button', { name: /^send$/i }));
    fireEvent.click(screen.getByRole('button', { name: /send it/i }));

    const shown = await screen.findByRole('region', { name: /replay result/i });
    expect(within(shown).getByText(/not shown/i)).toBeInTheDocument();
    expect(within(shown).getByText(/70,000 bytes/)).toBeInTheDocument();
  });

  it("shows the API's own sentence when it refuses", async () => {
    vi.mocked(replayRequest).mockRejectedValue(
      new ReplayRefusedError(400, 'ERR_VALIDATION', 'A replay cannot be sent to NestLens itself'),
    );
    await open(entry({ headers: {}, body: undefined }));

    fireEvent.click(await screen.findByRole('button', { name: /^send$/i }));
    fireEvent.click(screen.getByRole('button', { name: /send it/i }));

    expect(await screen.findByText('A replay cannot be sent to NestLens itself')).toBeInTheDocument();
  });
});

describe('a replayed request on its own page', () => {
  it('links to the request it replays', () => {
    render(
      <MemoryRouter>
        <RequestDetailView entry={entry({ replayOf: 7 })} />
      </MemoryRouter>,
    );

    expect(screen.getByRole('link', { name: /replay of #7/i })).toHaveAttribute(
      'href',
      '/requests/7',
    );
  });
});

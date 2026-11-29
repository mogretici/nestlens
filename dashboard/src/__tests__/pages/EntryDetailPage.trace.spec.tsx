/**
 * The OpenTelemetry trace an entry was recorded in, on its page.
 *
 * The ids, a link to the trace in the tracing backend when the server was
 * given a `traceUrl`, and the other entries NestLens recorded in that trace.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import EntryDetailPage from '../../pages/EntryDetailPage';
import * as api from '../../api';

vi.mock('../../api', () => ({
  getEntry: vi.fn(),
  getEntriesWithCursor: vi.fn(),
  addTagsToEntry: vi.fn(),
  removeTagsFromEntry: vi.fn(),
  resolveEntry: vi.fn(),
  unresolveEntry: vi.fn(),
}));

vi.mock('react-hot-toast', () => ({
  default: { success: vi.fn(), error: vi.fn() },
  Toaster: () => null,
}));

const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';
const SPAN = '00f067aa0ba902b7';
const LINK = `https://grafana.example.com/explore?traceId=${TRACE}`;

const log = (id: number, payload: Record<string, unknown>) => ({
  id,
  type: 'log',
  createdAt: '2026-01-01T00:00:00.000Z',
  payload: { level: 'info', message: `log ${id}`, ...payload },
});

const draw = () =>
  render(
    <MemoryRouter initialEntries={['/logs/7']}>
      <Routes>
        <Route path=":type/:id" element={<EntryDetailPage />} />
      </Routes>
    </MemoryRouter>,
  );

const sameTrace = (entries: unknown[]) =>
  vi.mocked(api.getEntriesWithCursor).mockResolvedValue({
    data: entries,
    meta: { hasMore: false, oldestSequence: null, newestSequence: null, total: entries.length },
  } as never);

describe('an entry recorded inside a trace', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sameTrace([]);
  });

  it('shows the trace and span ids, and links to the trace', async () => {
    vi.mocked(api.getEntry).mockResolvedValue({
      data: log(7, { traceId: TRACE, spanId: SPAN, traceSampled: true }),
      traceUrl: LINK,
    } as never);

    draw();

    const card = await screen.findByTestId('entry-trace');
    expect(within(card).getByText(TRACE)).toBeInTheDocument();
    expect(within(card).getByText(SPAN)).toBeInTheDocument();
    const link = within(card).getByRole('link', { name: /open trace/i });
    expect(link).toHaveAttribute('href', LINK);
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  });

  it('renders no link from a URL that is not http(s), whatever the server sent', async () => {
    vi.mocked(api.getEntry).mockResolvedValue({
      data: log(7, { traceId: TRACE, spanId: SPAN }),
      traceUrl: 'javascript:alert(document.cookie)',
    } as never);

    draw();

    const card = await screen.findByTestId('entry-trace');
    expect(within(card).getByText(TRACE)).toBeInTheDocument();
    expect(within(card).queryByRole('link', { name: /open trace/i })).toBeNull();
  });

  it('says when the trace was not sampled', async () => {
    vi.mocked(api.getEntry).mockResolvedValue({
      data: log(7, { traceId: TRACE, spanId: SPAN, traceSampled: false }),
    } as never);

    draw();

    const card = await screen.findByTestId('entry-trace');
    expect(within(card).getByText(/not sampled/i)).toBeInTheDocument();
  });

  it('lists the other entries recorded in the same trace', async () => {
    vi.mocked(api.getEntry).mockResolvedValue({
      data: log(7, { traceId: TRACE, spanId: SPAN }),
    } as never);
    sameTrace([log(7, { traceId: TRACE }), log(8, { traceId: TRACE, message: 'sibling' })]);

    draw();

    const card = await screen.findByTestId('entry-trace');
    await waitFor(() => expect(within(card).getByText('sibling')).toBeInTheDocument());
    expect(api.getEntriesWithCursor).toHaveBeenCalledWith(
      expect.objectContaining({ filters: { traceId: TRACE } }),
    );
    // The entry on the page is not listed as its own neighbour.
    expect(within(card).queryByText('log 7')).toBeNull();
  });

  it('shows nothing of a trace for an entry recorded outside one', async () => {
    vi.mocked(api.getEntry).mockResolvedValue({ data: log(7, {}) } as never);

    draw();

    await screen.findByTestId('entry-tags');
    expect(screen.queryByTestId('entry-trace')).toBeNull();
    expect(api.getEntriesWithCursor).not.toHaveBeenCalled();
  });
});

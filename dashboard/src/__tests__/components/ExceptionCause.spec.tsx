/**
 * An exception mapped to another shows what it replaced.
 *
 * NestLens records one exception per request: the one the client was
 * answered with. When an interceptor mapped the handler's error to another,
 * the original is the entry's `cause`, and the detail page names it and shows
 * its stack the way it shows the exception's — sanitised on the server by the
 * same `security.stackTraceSanitization`.
 */
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import ExceptionDetailView from '../../components/ExceptionDetailView';
import { Entry } from '../../types';

vi.mock('react-hot-toast', () => ({
  default: { success: vi.fn(), error: vi.fn() },
  Toaster: () => null,
}));

const entry = (payload: Record<string, unknown>): Entry =>
  ({
    id: 1,
    type: 'exception',
    createdAt: '2026-11-29T10:00:00.000Z',
    payload,
  }) as unknown as Entry;

describe('the exception an entry replaced', () => {
  it('is named under Caused By', () => {
    render(
      <MemoryRouter>
        <ExceptionDetailView
          entry={entry({
            name: 'BadGatewayException',
            message: 'Bad Gateway',
            code: 502,
            cause: { name: 'TypeError', message: 'the upstream answered garbage' },
          })}
        />
      </MemoryRouter>,
    );

    expect(screen.getByText('Caused By')).toBeInTheDocument();
    expect(screen.getByText('TypeError: the upstream answered garbage')).toBeInTheDocument();
  });

  it("shows the cause's stack as the exception's is shown", () => {
    render(
      <MemoryRouter>
        <ExceptionDetailView
          entry={entry({
            name: 'BadGatewayException',
            message: 'Bad Gateway',
            stack: 'BadGatewayException: Bad Gateway\n    at ErrorsInterceptor.intercept (errors.interceptor.ts:12:40)',
            cause: {
              name: 'TypeError',
              message: 'the upstream answered garbage',
              stack:
                'TypeError: the upstream answered garbage\n    at UpstreamController.fail (upstream.controller.ts:9:11)',
            },
          })}
        />
      </MemoryRouter>,
    );

    expect(screen.getByRole('heading', { name: 'Stack Trace' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Cause Stack Trace' })).toBeInTheDocument();
    expect(screen.getByText('UpstreamController.fail')).toBeInTheDocument();
    expect(screen.getByText('ErrorsInterceptor.intercept')).toBeInTheDocument();
  });

  it('shows no cause stack when the cause has none, as `full` sanitisation leaves it', () => {
    render(
      <MemoryRouter>
        <ExceptionDetailView
          entry={entry({
            name: 'BadGatewayException',
            message: 'Bad Gateway',
            cause: { name: 'TypeError', message: 'the upstream answered garbage' },
          })}
        />
      </MemoryRouter>,
    );

    expect(screen.queryByRole('heading', { name: 'Cause Stack Trace' })).toBeNull();
  });

  it('has no Caused By row when nothing was replaced', () => {
    render(
      <MemoryRouter>
        <ExceptionDetailView entry={entry({ name: 'TypeError', message: 'boom' })} />
      </MemoryRouter>,
    );

    expect(screen.queryByText('Caused By')).toBeNull();
  });
});

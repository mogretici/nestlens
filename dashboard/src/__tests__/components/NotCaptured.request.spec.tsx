/**
 * A request's fields that the request watcher was told not to keep.
 *
 * Each tab rendered `field || {}`, so a body, a response, headers or a session
 * switched off by configuration read as empty. The page names the option
 * instead; a value that was recorded is shown as it is, `{}` included, and an
 * entry from before entries said why shows that nothing was recorded.
 */
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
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
  createdAt: '2026-11-30T00:00:00.000Z',
  payload: {
    method: 'POST',
    url: '/orders',
    path: '/orders',
    query: {},
    params: {},
    statusCode: 201,
    duration: 8,
    ...payload,
  },
});

const draw = (entry: RequestEntry) =>
  render(
    <MemoryRouter>
      <RequestDetailView entry={entry} />
    </MemoryRouter>,
  );

/** Opens the `index`th tab named `tab` and returns the panel it controls. */
const panelOf = (tab: string, index = 0): HTMLElement => {
  const button = screen.getAllByRole('tab', { name: tab })[index];
  fireEvent.click(button);
  const panel = document.getElementById(button.getAttribute('aria-controls') ?? '');
  if (!panel) throw new Error(`no panel for ${tab}`);
  return panel;
};

const ALL_OFF: RequestEntry['payload']['notCaptured'] = [
  { field: 'headers', option: 'watchers.request.captureHeaders' },
  { field: 'body', option: 'watchers.request.captureBody' },
  { field: 'responseBody', option: 'watchers.request.captureResponse' },
  { field: 'responseHeaders', option: 'watchers.request.captureResponseHeaders' },
  { field: 'user', option: 'watchers.request.captureUser' },
  { field: 'session', option: 'watchers.request.captureSession' },
];

describe('a request whose fields were kept out by configuration', () => {
  it('names the option for the body, the headers, the response, its headers and the session', () => {
    draw(request({ notCaptured: ALL_OFF }));

    expect(panelOf('Payload')).toHaveTextContent(
      'Not captured — captureBody is off for the Request watcher',
    );
    expect(panelOf('Headers', 0)).toHaveTextContent(
      'Not captured — captureHeaders is off for the Request watcher',
    );
    expect(panelOf('Response')).toHaveTextContent(
      'Not captured — captureResponse is off for the Request watcher',
    );
    expect(panelOf('Headers', 1)).toHaveTextContent(
      'Not captured — captureResponseHeaders is off for the Request watcher',
    );
    expect(panelOf('Session')).toHaveTextContent(
      'Not captured — captureSession is off for the Request watcher',
    );
  });

  it('names captureUser where the user would be', () => {
    draw(request({ notCaptured: ALL_OFF }));

    expect(screen.getByText(/captureUser is off for the Request watcher/)).toBeInTheDocument();
  });

  it('still shows the query string when only the body was kept out', () => {
    draw(
      request({
        query: { page: '2' },
        notCaptured: [{ field: 'body', option: 'watchers.request.captureBody' }],
      }),
    );

    const panel = panelOf('Payload');
    expect(panel).toHaveTextContent('page');
    expect(panel).toHaveTextContent('Not captured — captureBody is off for the Request watcher');
  });
});

describe('a request whose fields were recorded, or are absent without a reason', () => {
  it('shows a response recorded as {} as {}', () => {
    draw(request({ responseBody: {} }));

    const panel = panelOf('Response');
    expect(panel).not.toHaveTextContent('Not recorded');
    expect(panel.textContent?.replace(/\s/g, '')).toContain('{}');
  });

  it('says nothing was recorded for a response an older entry does not have', () => {
    draw(request({}));

    const panel = panelOf('Response');
    expect(panel).toHaveTextContent('Not recorded');
    expect(panel).not.toHaveTextContent('Not captured');
  });

  it('says no option for an entry without a list', () => {
    draw(request({ headers: { host: 'shop.test' } }));

    expect(screen.queryByText(/Not captured/)).not.toBeInTheDocument();
    expect(panelOf('Headers', 0)).toHaveTextContent('shop.test');
  });
});

/** The Hostname row of the details card; its badge is upper-cased. */
const hostnameRow = (): HTMLElement => screen.getByText('Hostname').parentElement!;

describe('the hostname of a request recorded without its headers', () => {
  it('is read from the hostname the watcher records whatever captureHeaders says', () => {
    draw(
      request({
        hostname: 'shop.example:8080',
        notCaptured: [{ field: 'headers', option: 'watchers.request.captureHeaders' }],
      }),
    );

    expect(hostnameRow()).toHaveTextContent(/shop\.example:8080/i);
  });

  it('is read from the Host header when the recorded hostname is the mask', () => {
    draw(request({ hostname: '***REDACTED***', headers: { host: 'shop.example' } }));

    expect(hostnameRow()).toHaveTextContent(/shop\.example/i);
    expect(hostnameRow()).not.toHaveTextContent('REDACTED');
  });

  it('shows the mask when both were masked', () => {
    draw(request({ hostname: '***REDACTED***', headers: { host: '***REDACTED***' } }));

    expect(hostnameRow()).toHaveTextContent(/REDACTED/i);
  });

  it('is read from the Host header of an entry recorded before', () => {
    draw(request({ headers: { host: 'legacy.example' } }));

    expect(hostnameRow()).toHaveTextContent(/legacy\.example/i);
  });
});

describe('a request body that is falsy', () => {
  it('is shown as what was sent, not as nothing recorded', () => {
    draw(request({ body: 0 }));

    const panel = panelOf('Payload');
    expect(panel).toHaveTextContent('body');
    expect(panel).not.toHaveTextContent('Not recorded');
  });
});

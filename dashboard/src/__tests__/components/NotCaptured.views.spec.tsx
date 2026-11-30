/**
 * Every detail view names the option that kept one of its fields out.
 *
 * The watcher lists each field its configuration kept out under
 * `notCaptured`, with the option that did. A view that shows the field — as a
 * tab, a row or a viewer — says so in its place, rather than showing nothing
 * or an empty object. A view given the same entry without the list (one
 * recorded before entries said why) names no option.
 */
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import HttpClientDetailView from '../../components/HttpClientDetailView';
import ModelDetailView from '../../components/ModelDetailView';
import NotificationDetailView from '../../components/NotificationDetailView';
import ViewDetailView from '../../components/ViewDetailView';
import CommandDetailView from '../../components/CommandDetailView';
import GateDetailView from '../../components/GateDetailView';
import MessageDetailView from '../../components/MessageDetailView';
import WebSocketDetailView from '../../components/WebSocketDetailView';
import QueryDetailView from '../../components/QueryDetailView';
import ExceptionDetailView from '../../components/ExceptionDetailView';
import { Entry } from '../../types';

vi.mock('react-hot-toast', () => ({
  default: { success: vi.fn(), error: vi.fn() },
  Toaster: () => null,
}));

type View = (props: { entry: Entry }) => JSX.Element;

interface Case {
  type: string;
  View: View;
  payload: Record<string, unknown>;
  field: string;
  option: string;
  /** The sentence the page shows. */
  says: string;
  /** The tab the field is shown under, when it is one. */
  tab?: string;
}

const CASES: Case[] = [
  {
    type: 'http-client',
    View: HttpClientDetailView as View,
    payload: { method: 'POST', url: 'https://api.example.com/x', statusCode: 200, duration: 1 },
    field: 'requestBody',
    option: 'watchers.httpClient.captureRequestBody',
    says: 'Not captured — captureRequestBody is off for the HTTP Client watcher',
    tab: 'Request Body',
  },
  {
    type: 'http-client',
    View: HttpClientDetailView as View,
    payload: { method: 'GET', url: 'https://api.example.com/x', statusCode: 200, duration: 1 },
    field: 'responseBody',
    option: 'watchers.httpClient.captureResponseBody',
    says: 'Not captured — captureResponseBody is off for the HTTP Client watcher',
    tab: 'Response Body',
  },
  {
    type: 'model',
    View: ModelDetailView as View,
    payload: { action: 'create', entity: 'Order', source: 'typeorm', duration: 1 },
    field: 'data',
    option: 'watchers.model.captureData',
    says: 'Not captured — captureData is off for the Model watcher',
    tab: 'Data',
  },
  {
    type: 'notification',
    View: NotificationDetailView as View,
    payload: { type: 'email', recipient: 'a***@example.com', status: 'sent', duration: 1 },
    field: 'message',
    option: 'watchers.notification.captureMessage',
    says: 'Not captured — captureMessage is off for the Notification watcher',
  },
  {
    type: 'view',
    View: ViewDetailView as View,
    payload: { template: 'pages/home', format: 'html', duration: 1, status: 'rendered' },
    field: 'locals',
    option: 'watchers.view.captureData',
    says: 'Not captured — captureData is off for the View watcher',
    tab: 'Locals',
  },
  {
    type: 'command',
    View: CommandDetailView as View,
    payload: { name: 'CreateOrder', status: 'completed', duration: 1 },
    field: 'payload',
    option: 'watchers.command.capturePayload',
    says: 'Not captured — capturePayload is off for the Command watcher',
    tab: 'Payload',
  },
  {
    type: 'command',
    View: CommandDetailView as View,
    payload: { name: 'CreateOrder', status: 'completed', duration: 1 },
    field: 'result',
    option: 'watchers.command.captureResult',
    says: 'Not captured — captureResult is off for the Command watcher',
    tab: 'Result',
  },
  {
    type: 'gate',
    View: GateDetailView as View,
    payload: { gate: 'post.update', action: 'update', allowed: true, duration: 1 },
    field: 'context',
    option: 'watchers.gate.captureContext',
    says: 'Not captured — captureContext is off for the Gate watcher',
    tab: 'Context',
  },
  {
    type: 'message',
    View: MessageDetailView as View,
    payload: {
      transport: 'tcp',
      pattern: 'sum',
      kind: 'request',
      status: 'completed',
      duration: 1,
    },
    field: 'data',
    option: 'watchers.message.captureData',
    says: 'Not captured — captureData is off for the Message watcher',
    tab: 'Data',
  },
  {
    type: 'message',
    View: MessageDetailView as View,
    payload: {
      transport: 'tcp',
      pattern: 'sum',
      kind: 'request',
      status: 'completed',
      duration: 1,
    },
    field: 'response',
    option: 'watchers.message.captureResponse',
    says: 'Not captured — captureResponse is off for the Message watcher',
    tab: 'Response',
  },
  {
    type: 'websocket',
    View: WebSocketDetailView as View,
    payload: { event: 'chat', gateway: 'ChatGateway', status: 'completed', duration: 1 },
    field: 'data',
    option: 'watchers.websocket.captureData',
    says: 'Not captured — captureData is off for the WebSocket watcher',
    tab: 'Data',
  },
  {
    type: 'websocket',
    View: WebSocketDetailView as View,
    payload: { event: 'chat', gateway: 'ChatGateway', status: 'completed', duration: 1 },
    field: 'response',
    option: 'watchers.websocket.captureResponse',
    says: 'Not captured — captureResponse is off for the WebSocket watcher',
    tab: 'Response',
  },
  {
    type: 'exception',
    View: ExceptionDetailView as View,
    payload: {
      name: 'Error',
      message: 'boom',
      context: 'HTTP',
      request: { method: 'POST', url: '/orders' },
    },
    field: 'request.body',
    option: 'watchers.request.captureBody',
    says: 'Not captured — captureBody is off for the Request watcher',
    tab: 'Request Body',
  },
  {
    type: 'exception',
    View: ExceptionDetailView as View,
    payload: {
      name: 'RpcException',
      message: 'out of stock',
      context: 'RPC',
      origin: { type: 'message', pattern: 'orders.create', transport: 'tcp' },
    },
    field: 'origin.data',
    option: 'watchers.message.captureData',
    says: 'Not captured — captureData is off for the Message watcher',
    tab: 'Message Data',
  },
  {
    type: 'exception',
    View: ExceptionDetailView as View,
    payload: {
      name: 'WsException',
      message: 'the room is full',
      context: 'WebSocket',
      origin: { type: 'websocket', pattern: 'join' },
    },
    field: 'origin.data',
    option: 'watchers.websocket.captureData',
    says: 'Not captured — captureData is off for the WebSocket watcher',
    tab: 'Event Data',
  },
  {
    type: 'query',
    View: QueryDetailView as View,
    payload: { query: 'SELECT 1', duration: 2, slow: false, source: 'typeorm' },
    field: 'parameters',
    option: 'watchers.query.captureParameters',
    says: 'Not captured — captureParameters is off for the Query watcher',
  },
];

const draw = (View: View, type: string, payload: Record<string, unknown>) =>
  render(
    <MemoryRouter>
      <View
        entry={{ id: 1, type, createdAt: '2026-11-30T00:00:00.000Z', payload } as unknown as Entry}
      />
    </MemoryRouter>,
  );

describe.each(CASES)(
  'the $type view, for $field',
  ({ type, View, payload, field, option, says, tab }) => {
    it('names the option that kept it out', () => {
      draw(View, type, { ...payload, notCaptured: [{ field, option }] });

      if (tab) fireEvent.click(screen.getByRole('tab', { name: tab }));
      expect(document.body).toHaveTextContent(says);
    });

    it('names no option for an entry without the list', () => {
      draw(View, type, payload);

      if (tab && screen.queryByRole('tab', { name: tab })) {
        fireEvent.click(screen.getByRole('tab', { name: tab }));
      }
      expect(document.body).not.toHaveTextContent('Not captured');
    });
  },
);

describe('a tab whose field was recorded', () => {
  it('shows a command result recorded as {} as {}', () => {
    draw(CommandDetailView as View, 'command', {
      name: 'CreateOrder',
      status: 'completed',
      duration: 1,
      result: {},
    });

    fireEvent.click(screen.getByRole('tab', { name: 'Result' }));
    const panel = screen.getByRole('tabpanel');
    expect(panel).not.toHaveTextContent('Not captured');
    expect(panel.textContent?.replace(/\s/g, '')).toContain('{}');
  });

  it('shows an outgoing call with no recorded body as not recorded, not as {}', () => {
    draw(HttpClientDetailView as View, 'http-client', {
      method: 'GET',
      url: 'https://api.example.com/x',
      statusCode: 204,
      duration: 1,
    });

    fireEvent.click(screen.getByRole('tab', { name: 'Response Body' }));
    const panel = screen
      .getAllByRole('tabpanel')
      .find((candidate) => candidate.getAttribute('aria-labelledby')?.includes('response'));
    expect(panel).toHaveTextContent('Not recorded');
  });
});

describe('a falsy body, which is what was sent', () => {
  it.each([
    ['0', 0],
    ['false', false],
  ])("shows an exception's request body of %s", (shown, body) => {
    draw(ExceptionDetailView as View, 'exception', {
      name: 'Error',
      message: 'boom',
      context: 'HTTP',
      request: { method: 'POST', url: '/orders', body },
    });

    fireEvent.click(screen.getByRole('tab', { name: 'Request Body' }));
    expect(screen.getByRole('tabpanel')).toHaveTextContent(shown);
  });
});

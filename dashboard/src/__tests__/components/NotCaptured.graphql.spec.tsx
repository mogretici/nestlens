/**
 * A GraphQL operation's response, when the watcher was told not to keep it.
 *
 * `captureResponse` is off by default, and the production preset turns it off
 * too, so most operations carry no response. The page rendered
 * `payload.responseData || {}`: an empty object, which a reader took for an
 * empty response (CekuApp, 0.20.3). The entry now names the option that kept
 * the response out, and the page says so; an operation whose response really
 * was `{}` still shows `{}`, and one recorded before entries said why shows
 * that nothing was recorded rather than an object that never existed.
 */
import { describe, it, expect } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import GraphQLDetailView from '../../components/GraphQLDetailView';
import type { GraphQLEntry } from '../../types';

const operation = (payload: Partial<GraphQLEntry['payload']>): GraphQLEntry => ({
  id: 1,
  type: 'graphql',
  createdAt: '2026-11-30T00:00:00.000Z',
  payload: {
    operationType: 'query',
    operationName: 'Orders',
    query: '{ orders { id } }',
    queryHash: 'h',
    duration: 3,
    statusCode: 200,
    hasErrors: false,
    ...payload,
  },
});

const draw = (entry: GraphQLEntry) =>
  render(
    <MemoryRouter>
      <GraphQLDetailView entry={entry} />
    </MemoryRouter>,
  );

const responsePanel = (): HTMLElement => screen.getByRole('tabpanel', { name: 'Response' });

describe('the response of a GraphQL operation', () => {
  it('says captureResponse kept it out, and how to turn it on', () => {
    draw(
      operation({
        notCaptured: [{ field: 'responseData', option: 'watchers.graphql.captureResponse' }],
      }),
    );

    const panel = responsePanel();
    expect(panel).toHaveTextContent(
      'Not captured — captureResponse is off for the GraphQL watcher',
    );
    expect(panel).toHaveTextContent('Turn on watchers.graphql.captureResponse to record it.');
    expect(panel).not.toHaveTextContent('{}');
  });

  it("names a subscription message's own option", () => {
    draw(
      operation({
        operationType: 'subscription',
        subscriptionEvent: 'data',
        notCaptured: [
          { field: 'responseData', option: 'watchers.graphql.subscriptions.captureMessageData' },
        ],
      }),
    );

    expect(responsePanel()).toHaveTextContent(
      'Not captured — subscriptions.captureMessageData is off for the GraphQL watcher',
    );
  });

  it('shows a response that was recorded as {} as {}', () => {
    draw(operation({ responseData: {} }));

    const panel = responsePanel();
    expect(panel).not.toHaveTextContent('Not captured');
    expect(panel).not.toHaveTextContent('Not recorded');
    expect(panel.textContent?.replace(/\s/g, '')).toContain('{}');
  });

  it('shows a recorded falsy value as itself, not as an empty object', () => {
    draw(operation({ responseData: 0 }));

    const panel = responsePanel();
    expect(panel).toHaveTextContent('0');
    expect(panel).not.toHaveTextContent('Not recorded');
  });

  it('shows a response recorded as null as null', () => {
    draw(operation({ hasErrors: true, responseData: null }));

    const panel = responsePanel();
    expect(panel).toHaveTextContent('null');
    expect(panel).not.toHaveTextContent('Not recorded');
    expect(panel).not.toHaveTextContent('Not captured');
  });

  it('says nothing was recorded for an entry from before entries said why', () => {
    draw(operation({}));

    const panel = responsePanel();
    expect(panel).toHaveTextContent('Not recorded');
    expect(panel).not.toHaveTextContent('Not captured');
    expect(panel.textContent?.replace(/\s/g, '')).not.toContain('{}');
  });

  it('ignores a malformed list rather than failing to draw', () => {
    draw(
      operation({
        notCaptured: [null, 'responseData', { field: 'responseData' }] as never,
      }),
    );

    expect(responsePanel()).toHaveTextContent('Not recorded');
  });
});

describe("a GraphQL operation's variables and headers", () => {
  it('say which option kept them out', () => {
    draw(
      operation({
        notCaptured: [
          { field: 'variables', option: 'watchers.graphql.captureVariables' },
          { field: 'headers', option: 'watchers.graphql.captureHeaders' },
        ],
      }),
    );

    fireEvent.click(screen.getByRole('tab', { name: 'Variables' }));
    expect(screen.getByRole('tabpanel', { name: 'Variables' })).toHaveTextContent(
      'Not captured — captureVariables is off for the GraphQL watcher',
    );

    fireEvent.click(screen.getByRole('tab', { name: 'Headers' }));
    expect(screen.getByRole('tabpanel', { name: 'Headers' })).toHaveTextContent(
      'Not captured — captureHeaders is off for the GraphQL watcher',
    );
  });

  it('show recorded variables', () => {
    draw(operation({ variables: { id: '7' } }));

    fireEvent.click(screen.getByRole('tab', { name: 'Variables' }));
    expect(screen.getByRole('tabpanel', { name: 'Variables' })).toHaveTextContent('id');
  });
});

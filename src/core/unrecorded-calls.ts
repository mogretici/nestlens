import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Work NestLens does itself, kept out of what it records: the outgoing calls
 * it makes, kept out of the HTTP client tab, and the statements of a query
 * plan it asks for, kept out of the Queries tab.
 *
 * The HTTP client watcher records every `fetch` and `node:http` call in the
 * process through Node's diagnostics channels, and an alerting webhook is one
 * of those calls. Recorded, a delivery would sit in the tab among the
 * application's own calls — and an alert raised for a failing call would be
 * delivered by a call that is recorded in turn. The scope is carried in the
 * async context, as the request id is, so the channel message published inside
 * `fetch` sees it wherever undici publishes it from.
 */
const storage = new AsyncLocalStorage<true>();

/** Runs `work` with every outgoing call and query it makes left unrecorded. */
export const withoutRecording = <T>(work: () => T): T => storage.run(true, work);

/** Whether the code running now is inside `withoutRecording`. */
export const isUnrecorded = (): boolean => storage.getStore() === true;

/**
 * Agents whose requests are NestLens's own, kept out of the HTTP client tab.
 *
 * A replay is an `http.request` into the application, made through an agent of
 * its own. The async scope above cannot mark it: the application handles the
 * replayed request in the same async context the call was made in, so its own
 * outgoing calls would go unrecorded as well. The agent marks the one call and
 * nothing it causes.
 */
const unrecordedAgents = new WeakSet<object>();

/** Marks every request made through `agent` as NestLens's own. */
export const unrecordedAgent = <T extends object>(agent: T): T => {
  unrecordedAgents.add(agent);
  return agent;
};

/** Whether a `node:http` request was made through an agent `unrecordedAgent` marked. */
export const isUnrecordedRequest = (request: { agent?: unknown }): boolean =>
  typeof request.agent === 'object' &&
  request.agent !== null &&
  unrecordedAgents.has(request.agent);

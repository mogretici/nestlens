import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Outgoing calls NestLens makes itself, kept out of the HTTP client tab.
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

/** Runs `work` with every outgoing call it makes left unrecorded. */
export const withoutRecording = <T>(work: () => T): T => storage.run(true, work);

/** Whether the code running now is inside `withoutRecording`. */
export const isUnrecorded = (): boolean => storage.getStore() === true;

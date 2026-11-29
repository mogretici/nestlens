/** How long a failed request's answer is waited for before the thrown status is recorded. */
export const ANSWER_WAIT_MS = 5000;

interface Answerable {
  statusCode?: number;
  headersSent?: boolean;
  writableEnded?: boolean;
  destroyed?: boolean;
  raw?: Answerable;
  once?(event: 'finish' | 'close', listener: () => void): unknown;
}

/** A failed request's status, once its answer is out, and a way to stop waiting for it. */
export interface Answer {
  readonly status: Promise<number>;
  /** Settles `status` at once: the answered status if one went out, `fallback` if not. */
  readonly now: () => void;
}

/**
 * The status a response went out with, or `undefined` while none has. Express
 * hands the response itself, Fastify a reply over it (`raw`).
 *
 * Read only once the headers are sent: before that it is the 200 Node starts
 * every response with, not an answer.
 */
export const sentStatus = (response: unknown): number | undefined => {
  const reply = response as Answerable | undefined;
  const raw = reply?.raw ?? reply;
  const status = raw?.statusCode ?? reply?.statusCode;
  return raw?.headersSent && typeof status === 'number' && status > 0 ? status : undefined;
};

/**
 * The status a response went out with, once it has; `fallback` when no answer
 * went out — none within {@link ANSWER_WAIT_MS}, a connection closed first, or
 * {@link Answer.now} called before one did.
 *
 * A connection the caller has already closed settles at once. Its `close` has
 * fired before anyone could listen for it, and nothing can be answered on it
 * any more, so waiting held every request whose caller gave up for the whole
 * of {@link ANSWER_WAIT_MS}.
 */
export const answeredStatus = (response: unknown, fallback: number): Answer => {
  const reply = response as Answerable | undefined;
  const raw = reply?.raw ?? reply;
  const read = (): number => sentStatus(response) ?? fallback;
  if (!raw?.once) return { status: Promise.resolve(fallback), now: () => undefined };
  if (raw.writableEnded || raw.destroyed) {
    return { status: Promise.resolve(read()), now: () => undefined };
  }

  let settle!: () => void;
  const status = new Promise<number>((resolve) => {
    let settled = false;
    settle = (): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(read());
    };
    const timer = setTimeout(settle, ANSWER_WAIT_MS);
    timer.unref?.();
    raw.once?.('finish', settle);
    raw.once?.('close', settle);
  });

  return { status, now: settle };
};

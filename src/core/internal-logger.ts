import { Logger } from '@nestjs/common';

/** How many of NestLens's own logging calls are on this call stack. */
let speaking = 0;

const own = (call: () => void): void => {
  speaking += 1;
  try {
    call();
  } finally {
    speaking -= 1;
  }
};

/** Whether the line being logged now is one of NestLens's own. */
export const nestLensIsSpeaking = (): boolean => speaking > 0;

/**
 * The logger every part of NestLens logs through: Nest's `Logger`, printing
 * where the application's logger prints, whose lines the log watcher does not
 * record.
 *
 * Told apart by the call rather than by its context. NestLens wraps the
 * application's logger, so its own lines — the pruning service starting, a
 * storage write failing — reach the log watcher like any other, and
 * recording them would fill the Logs tab with NestLens talking about itself,
 * and record a storage failure into the storage that is failing. Their
 * contexts are class names an application can have as well (`TagService`),
 * so a list of contexts would also drop the application's own lines.
 *
 * Every logger hears the call inside it, synchronously, so a counter on the
 * stack says whose line it is.
 */
export class InternalLogger extends Logger {
  log(message: unknown, ...optionalParams: unknown[]): void {
    this.speak(() => super.log(message, ...optionalParams));
  }

  error(message: unknown, ...optionalParams: unknown[]): void {
    this.speak(() => super.error(message, ...optionalParams));
  }

  warn(message: unknown, ...optionalParams: unknown[]): void {
    this.speak(() => super.warn(message, ...optionalParams));
  }

  debug(message: unknown, ...optionalParams: unknown[]): void {
    this.speak(() => super.debug(message, ...optionalParams));
  }

  verbose(message: unknown, ...optionalParams: unknown[]): void {
    this.speak(() => super.verbose(message, ...optionalParams));
  }

  /**
   * NestJS 10 added `fatal`; on 9, where `Logger` has none, the line is an
   * error, which is how Nest 9 would have printed it.
   */
  fatal(message: unknown, ...optionalParams: unknown[]): void {
    const fatal = (Logger.prototype as Partial<Pick<Logger, 'fatal'>>).fatal;
    this.speak(() =>
      fatal
        ? fatal.call(this, message, ...optionalParams)
        : super.error(message, ...optionalParams),
    );
  }

  /**
   * With `bufferLogs`, Nest does not print the line during the call: it keeps
   * the call in `Logger.logBuffer` and makes it when the buffer is flushed,
   * after NestLens has wrapped the application logger. The record Nest kept
   * is made to speak as NestLens too, so the line is printed and still not
   * recorded. `logBuffer` is protected and has the same shape from NestJS 9
   * to 12, so a subclass reads it typed; the flag beside it is private, so
   * whether the call was kept is read from the buffer growing.
   */
  private speak(call: () => void): void {
    const buffer = InternalLogger.logBuffer;
    const before = buffer.length;

    own(call);

    if (buffer.length > before) {
      const kept = buffer[buffer.length - 1];
      const method = kept.methodRef;
      kept.methodRef = (...args: unknown[]) => own(() => method(...args));
    }
  }
}

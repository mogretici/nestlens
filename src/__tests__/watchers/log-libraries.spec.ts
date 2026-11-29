/**
 * pino's hooks and winston's transport, on the real libraries.
 *
 * `wrap()` records what reaches Nest's `Logger`. An application on pino or
 * winston also logs past it — `PinoLogger.info()`, `req.log`, a winston
 * logger used directly — and those lines reach the library alone. NestLens
 * hooks into each library the way it documents for this: pino's
 * `hooks.logMethod`, which sees every call to an enabled level, and a winston
 * transport, which sees every line the logger emits. What the library prints
 * must not change, and a line `wrap()` already recorded is not recorded again.
 *
 * Following AAA (Arrange-Act-Assert).
 */
import { describe, it, expect, vi } from 'vitest';
import { Writable } from 'node:stream';
import pino, { Logger as PinoLogger, LoggerOptions } from 'pino';
import { createLogger, format, Logger as WinstonLogger, transports } from 'winston';
import { LoggerService } from '@nestjs/common';
import { CollectorService } from '../../core/collector.service';
import { LogWatcherConfig, NestLensConfig } from '../../nestlens.config';
import { LogEntry } from '../../types';
import { NestLensLogger } from '../../watchers/log.watcher';

type Payload = LogEntry['payload'];

const lens = (
  log: boolean | LogWatcherConfig = { minLevel: 'verbose' },
): { lens: NestLensLogger; recorded: Payload[] } => {
  const recorded: Payload[] = [];
  const collector = {
    collect: async (_type: string, payload: Payload) => void recorded.push(payload),
  } as unknown as CollectorService;

  return {
    lens: new NestLensLogger(collector, { watchers: { log } } as NestLensConfig),
    recorded,
  };
};

/** A destination that keeps each line pino or winston wrote. */
const capture = (): { stream: Writable; lines: string[] } => {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _encoding, done) {
      lines.push(...String(chunk).split('\n').filter(Boolean));
      done();
    },
  });

  return { stream, lines };
};

describe('pinoHooks()', () => {
  const pinoWith = (hooks: LoggerOptions['hooks']): { logger: PinoLogger; lines: string[] } => {
    const { stream, lines } = capture();
    const logger = pino(
      { level: 'trace', timestamp: false, base: undefined, ...(hooks ? { hooks } : {}) },
      stream,
    );

    return { logger, lines };
  };

  const exercise = (logger: PinoLogger): void => {
    logger.info('Order %s placed for %d', 'A-7', 30);
    logger.warn({ context: 'Billing', orderId: 7 }, 'Card declined');
    logger.error(new Error('Ledger closed'), 'Close failed');
    logger.trace('Tick');
    logger.fatal({ err: new Error('Out of memory') }, 'Exiting');
    logger.child({ requestId: 'r-1' }).debug('From a child');
  };

  it('leaves what pino writes unchanged', () => {
    const without = pinoWith(undefined);
    const withHooks = pinoWith(lens().lens.pinoHooks());

    exercise(without.logger);
    exercise(withHooks.logger);

    // The stack differs by the line it was made on; everything else is equal.
    const comparable = (lines: string[]) =>
      lines.map((line) => line.replace(/"stack":"[^"]*"/g, '"stack":"…"'));
    expect(comparable(withHooks.lines)).toEqual(comparable(without.lines));
    expect(withHooks.lines).toHaveLength(6);
  });

  it('records each line once, with its level, message, context, stack and fields', () => {
    const { lens: nestLens, recorded } = lens();
    const { logger } = pinoWith(nestLens.pinoHooks());

    exercise(logger);

    expect(recorded.map(({ level, message }) => [level, message])).toEqual([
      ['log', 'Order A-7 placed for 30'],
      ['warn', 'Card declined'],
      ['error', 'Close failed'],
      ['verbose', 'Tick'],
      ['fatal', 'Exiting'],
      ['debug', 'From a child'],
    ]);
    expect(recorded[1]).toMatchObject({ context: 'Billing', metadata: { orderId: 7 } });
    expect(recorded[2].stack).toContain('Error: Ledger closed');
    expect(recorded[4].stack).toContain('Error: Out of memory');
    expect(recorded[4].metadata).toBeUndefined();
  });

  it('records nothing at a level pino has switched off', () => {
    const { lens: nestLens, recorded } = lens();
    const { logger, lines } = pinoWith(nestLens.pinoHooks());
    logger.level = 'warn';

    logger.info('Hidden');
    logger.warn('Shown');

    expect(lines).toHaveLength(1);
    expect(recorded.map(({ message }) => message)).toEqual(['Shown']);
  });

  it('records nothing below minLevel', () => {
    const { lens: nestLens, recorded } = lens({ minLevel: 'warn' });
    const { logger, lines } = pinoWith(nestLens.pinoHooks());

    logger.info('Printed only');

    expect(lines).toHaveLength(1);
    expect(recorded).toEqual([]);
  });

  it("runs the application's own logMethod, and records what it hands pino", () => {
    const { lens: nestLens, recorded } = lens();
    const { logger, lines } = pinoWith(
      nestLens.pinoHooks({
        logMethod(args, method) {
          return method.apply(this, [`[api] ${String(args[0])}`, ...args.slice(1)]);
        },
      }),
    );

    logger.info('Started');

    expect(JSON.parse(lines[0]).msg).toBe('[api] Started');
    expect(recorded.map(({ message }) => message)).toEqual(['[api] Started']);
  });

  it('records a line once when the logger wrap() returned is what called pino', () => {
    // nestjs-pino's Logger is a LoggerService over pino: wrapped, and pino
    // hooked as well, each line reaches both.
    const { lens: nestLens, recorded } = lens();
    const { logger, lines } = pinoWith(nestLens.pinoHooks());
    const overPino: LoggerService = {
      log: (message: unknown, context?: unknown) => logger.info({ context }, String(message)),
      error: (message: unknown) => logger.error(String(message)),
      warn: (message: unknown) => logger.warn(String(message)),
    };

    nestLens.wrap(overPino).log('Order placed', 'Orders');

    expect(lines).toHaveLength(1);
    expect(recorded).toEqual([
      {
        level: 'log',
        message: 'Order placed',
        context: 'Orders',
        stack: undefined,
        metadata: undefined,
      },
    ]);
  });

  describe('what pino redacts and serialises', () => {
    const pinoAs = (
      options: LoggerOptions,
      hooks: LoggerOptions['hooks'],
    ): { logger: PinoLogger; lines: string[] } => {
      const { stream, lines } = capture();
      return { logger: pino({ level: 'trace', ...options, hooks }, stream), lines };
    };

    it('records a redacted path as pino wrote it, never its value', () => {
      const { lens: nestLens, recorded } = lens();
      const { logger, lines } = pinoAs(
        { redact: ['secretField', 'user.ssn'] },
        nestLens.pinoHooks(),
      );

      logger.info({ secretField: 'hunter2', user: { id: 7, ssn: '078-05-1120' } }, 'Signed up');

      expect(lines[0]).not.toContain('hunter2');
      expect(JSON.stringify(recorded)).not.toContain('hunter2');
      expect(JSON.stringify(recorded)).not.toContain('078-05-1120');
      expect(recorded[0]).toMatchObject({
        message: 'Signed up',
        metadata: { secretField: '[Redacted]', user: { id: 7, ssn: '[Redacted]' } },
      });
    });

    it('leaves out a path pino removes', () => {
      const { lens: nestLens, recorded } = lens();
      const { logger } = pinoAs(
        { redact: { paths: ['token'], remove: true } },
        nestLens.pinoHooks(),
      );

      logger.warn({ token: 'tok-secret', orderId: 7 }, 'Retrying');

      expect(JSON.stringify(recorded)).not.toContain('tok-secret');
      expect(recorded[0].metadata).toEqual({ orderId: 7 });
    });

    it('records a field through its serializer', () => {
      const { lens: nestLens, recorded } = lens();
      const { logger } = pinoAs(
        { serializers: { user: (user: { id: number }) => ({ id: user.id }) } },
        nestLens.pinoHooks(),
      );

      logger.info({ user: { id: 7, password: 'pw-secret' } }, 'Logged in');

      expect(JSON.stringify(recorded)).not.toContain('pw-secret');
      expect(recorded[0].metadata).toEqual({ user: { id: 7 } });
    });

    it('keeps pino’s own fields and the child’s bindings out of the metadata', () => {
      const { lens: nestLens, recorded } = lens();
      const { logger } = pinoAs({}, nestLens.pinoHooks());

      logger.child({ requestId: 'r-1' }).info({ orderId: 7 }, 'Placed');

      expect(recorded[0].metadata).toEqual({ orderId: 7 });
    });

    it('parses no line that has no fields to read', () => {
      const { lens: nestLens, recorded } = lens();
      const { logger } = pinoAs({}, nestLens.pinoHooks());
      const parse = vi.spyOn(JSON, 'parse');

      let parsed: number;
      try {
        logger.info('Order %s placed', 'A-7');
        logger.info({ orderId: 7 }, 'Placed');
        parsed = parse.mock.calls.length;
      } finally {
        parse.mockRestore();
      }

      expect(parsed).toBe(1);
      expect(recorded.map(({ message }) => message)).toEqual(['Order A-7 placed', 'Placed']);
    });

    it("records what the application's own streamWrite leaves", () => {
      const { lens: nestLens, recorded } = lens();
      const { logger, lines } = pinoAs(
        {},
        nestLens.pinoHooks({ streamWrite: (line) => line.replaceAll('api-key-1', 'XXX') }),
      );

      logger.info({ header: 'api-key-1' }, 'Called out');

      expect(lines[0]).toContain('"header":"XXX"');
      expect(recorded[0].metadata).toEqual({ header: 'XXX' });
    });
  });

  it('records nothing, and pino still writes, when the log watcher is off', () => {
    const { lens: nestLens, recorded } = lens(false);
    const { logger, lines } = pinoWith(nestLens.pinoHooks());

    logger.error('Still written');

    expect(lines).toHaveLength(1);
    expect(recorded).toEqual([]);
  });
});

describe('winstonTransport()', () => {
  const winstonWith = (
    extra: ReturnType<NestLensLogger['winstonTransport']>[],
    level = 'silly',
  ): { logger: WinstonLogger; lines: string[] } => {
    const { stream, lines } = capture();
    const logger = createLogger({
      level,
      format: format.combine(format.splat(), format.json()),
      transports: [new transports.Stream({ stream }), ...extra],
    });

    return { logger, lines };
  };

  const exercise = (logger: WinstonLogger): void => {
    logger.info('Order %s placed', 'A-7');
    // What nest-winston's WinstonLogger hands winston for a Nest call.
    logger.warn('Card declined', { context: 'Billing', orderId: 7 });
    logger.error('Ledger closed', {
      context: 'Ledger',
      stack: ['Error: Ledger closed\n    at close'],
    });
    logger.debug('Cache miss');
    logger.silly('Tick');
  };

  it('leaves what the other transports write unchanged', () => {
    const without = winstonWith([]);
    const withTransport = winstonWith([lens().lens.winstonTransport()]);

    exercise(without.logger);
    exercise(withTransport.logger);

    expect(withTransport.lines).toEqual(without.lines);
    expect(withTransport.lines).toHaveLength(5);
  });

  it('records each line once, with its level, message, context, stack and fields', () => {
    const { lens: nestLens, recorded } = lens();
    const { logger } = winstonWith([nestLens.winstonTransport()]);

    exercise(logger);

    expect(recorded).toEqual([
      {
        level: 'log',
        message: 'Order A-7 placed',
        context: undefined,
        stack: undefined,
        metadata: undefined,
      },
      {
        level: 'warn',
        message: 'Card declined',
        context: 'Billing',
        stack: undefined,
        metadata: { orderId: 7 },
      },
      {
        level: 'error',
        message: 'Ledger closed',
        context: 'Ledger',
        stack: 'Error: Ledger closed\n    at close',
        metadata: undefined,
      },
      {
        level: 'debug',
        message: 'Cache miss',
        context: undefined,
        stack: undefined,
        metadata: undefined,
      },
      {
        level: 'verbose',
        message: 'Tick',
        context: undefined,
        stack: undefined,
        metadata: undefined,
      },
    ]);
  });

  it('records nothing at a level the logger does not emit', () => {
    const { lens: nestLens, recorded } = lens();
    const { logger, lines } = winstonWith([nestLens.winstonTransport()], 'warn');

    logger.info('Hidden');
    logger.warn('Shown');

    expect(lines).toHaveLength(1);
    expect(recorded.map(({ message }) => message)).toEqual(['Shown']);
  });

  it('records a line once when the logger wrap() returned is what called winston', () => {
    const { lens: nestLens, recorded } = lens();
    const { logger, lines } = winstonWith([nestLens.winstonTransport()]);
    const overWinston: LoggerService = {
      log: (message: unknown, context?: unknown) => logger.info(String(message), { context }),
      error: (message: unknown) => logger.error(String(message)),
      warn: (message: unknown) => logger.warn(String(message)),
    };

    nestLens.wrap(overWinston).log('Order placed', 'Orders');

    expect(lines).toHaveLength(1);
    expect(recorded).toHaveLength(1);
  });
});

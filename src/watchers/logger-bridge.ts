import { ConsoleLogger, LoggerService, LogLevel } from '@nestjs/common';
import { LOG_LEVEL_PRIORITY, LogLevelName, LogRecorder, forwardRecorded } from './log-recorder';

const LEVEL_METHODS: ReadonlySet<PropertyKey> = new Set<LogLevelName>([
  'verbose',
  'debug',
  'log',
  'warn',
  'error',
  'fatal',
]);

const isLevelMethod = (property: PropertyKey): property is LogLevelName =>
  LEVEL_METHODS.has(property);

export interface LoggerBridge {
  /** The application's own logger. */
  readonly target: LoggerService;
  /** The `NestLensLogger` that records through it. */
  readonly owner: object;
}

/** Every wrapper NestLens made, in this process, by what it hands out. */
const bridges = new WeakMap<object, LoggerBridge>();

export const bridgeOf = (logger: unknown): LoggerBridge | undefined =>
  typeof logger === 'object' && logger !== null ? bridges.get(logger) : undefined;

/**
 * Nest's rule for a list of levels: a level is on when it is listed, or when
 * it is at least as severe as the most severe level listed.
 */
const listedLevelEnabled = (level: LogLevelName, levels: readonly string[]): boolean => {
  if (levels.includes(level)) return true;

  const known = levels.filter((listed): listed is LogLevelName => listed in LOG_LEVEL_PRIORITY);
  if (known.length === 0) return false;

  return LOG_LEVEL_PRIORITY[level] >= Math.max(...known.map((l) => LOG_LEVEL_PRIORITY[l]));
};

type AnyFunction = (...args: unknown[]) => unknown;

/**
 * The application's logger, unchanged, with every logging call recorded.
 *
 * A proxy rather than a class of NestLens's own, so the wrapper is the
 * application's logger in every respect Nest or the application can ask
 * about: `instanceof` answers as it would, every other member — nest-winston's
 * `getWinstonLogger`, a `setContext` — is the logger's own, and Nest
 * 12's `Logger.isLevelEnabled`, which asks a ConsoleLogger itself, still
 * does. Each level method calls the application's with the same arguments and
 * receiver and returns what it returns; a level the logger does not have
 * stays missing, because Nest calls `debug?.()` and `verbose?.()`.
 *
 * What is recorded is what the logger prints, as far as it says: a
 * ConsoleLogger is asked whether the level is enabled, and a logger that
 * takes `setLogLevels` is held to the levels Nest last set through it. A
 * call the logger throws on throws unchanged and is not recorded.
 *
 * The proxy's target is an empty object rather than the logger, so a frozen
 * logger, whose methods a proxy over it could not replace, is wrapped too.
 */
export const createLoggerBridge = <T extends LoggerService>(
  target: T,
  owner: object,
  recorder: LogRecorder,
): T => {
  let levels: readonly LogLevel[] | undefined;

  const prints = (level: LogLevelName): boolean => {
    if (target instanceof ConsoleLogger) return target.isLevelEnabled(level);

    return levels === undefined || listedLevelEnabled(level, levels);
  };

  const wrappers = new Map<PropertyKey, { original: AnyFunction; wrapper: AnyFunction }>();
  const bound = new WeakMap<AnyFunction, AnyFunction>();

  const wrap = (property: PropertyKey, original: AnyFunction): AnyFunction => {
    const cached = wrappers.get(property);
    if (cached?.original === original) return cached.wrapper;

    let wrapper: AnyFunction;
    if (isLevelMethod(property)) {
      wrapper = (message: unknown, ...optionalParams: unknown[]) => {
        const result = forwardRecorded(() =>
          Reflect.apply(original, target, [message, ...optionalParams]),
        );
        if (prints(property)) recorder.recordNestCall(property, message, optionalParams);

        return result;
      };
    } else if (property === 'setLogLevels') {
      wrapper = (...args: unknown[]) => {
        const result = Reflect.apply(original, target, args);
        if (Array.isArray(args[0])) levels = [...(args[0] as LogLevel[])];

        return result;
      };
    } else {
      wrapper = bound.get(original) ?? original.bind(target);
      bound.set(original, wrapper);

      return wrapper;
    }

    wrappers.set(property, { original, wrapper });
    return wrapper;
  };

  const bridge = new Proxy(Object.create(null) as T, {
    get(_shell, property) {
      const value: unknown = Reflect.get(target, property, target);

      // The class itself, not a bound copy of it: `constructor.name` still names it.
      return typeof value === 'function' && property !== 'constructor'
        ? wrap(property, value as AnyFunction)
        : value;
    },
    set(_shell, property, value) {
      return Reflect.set(target, property, value);
    },
    has(_shell, property) {
      return Reflect.has(target, property);
    },
    getPrototypeOf() {
      return Reflect.getPrototypeOf(target);
    },
    ownKeys() {
      return Reflect.ownKeys(target);
    },
    getOwnPropertyDescriptor(_shell, property) {
      const descriptor = Reflect.getOwnPropertyDescriptor(target, property);

      // The shell has none of these, so none may be reported as fixed.
      return descriptor && { ...descriptor, configurable: true };
    },
  });

  bridges.set(bridge, { target, owner });
  return bridge;
};

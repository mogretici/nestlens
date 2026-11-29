import type { Logger } from '@nestjs/common';
import { currentRequestId, runOutsideRequestContext } from '../../core/request-context';
import { serializePayload } from '../../core/storage/serialize-payload';
import { markStructure, OMITTED_VALUE } from '../../core/payload-structure';
import type { QueryData } from './query.watcher';

/**
 * MongoDB commands, recorded from the driver's command monitoring.
 *
 * Mongoose and the native driver both run every operation through one
 * `MongoClient`, and a client created with `monitorCommands: true` emits
 * `commandStarted` (the command document), then `commandSucceeded` (its
 * `duration` and the reply) or `commandFailed` (its `duration` and the error),
 * the pair joined by `requestId`. Nothing is wrapped and nothing is required:
 * a client is recognised by its shape, as TypeORM's DataSources and Prisma's
 * clients are, so the package need not be resolvable from NestLens's own
 * directory.
 *
 * Measured on driver 4.17.2, 5.9.2, 6.22.0 and 7.9.1 against MongoDB 7.0:
 *
 * - Setting `monitorCommands` after `connect()` changes nothing — not for the
 *   pooled connections, and not for new ones the pool opens later, which copy
 *   the option when the client connects. It has to be passed where the client
 *   is created, so a client without it is reported, never silently skipped.
 * - The connection handshake, and the authentication inside it, is not
 *   monitored. A `saslStart` the application runs itself is, with its command
 *   document emptied by the driver; it is left out here by name all the same.
 * - On 6 and 7 the event runs in the async context of the operation that sent
 *   the command: 0 of 400 concurrent finds over a two-connection pool saw
 *   another request. On 4 and 5, 397 of 400 did — the pool hands a command to
 *   a connection from whichever operation's callback is running — so there a
 *   command is recorded with no request rather than with the wrong one.
 */

/** A provider under this token is reported if it is not a MongoClient or a Mongoose connection. */
export const NESTLENS_MONGO_CLIENT = Symbol('NESTLENS_MONGO_CLIENT');

interface CommandStartedEvent {
  commandName: string;
  databaseName: string;
  requestId: number;
  command: Record<string, unknown>;
}

interface CommandSucceededEvent {
  commandName: string;
  requestId: number;
  duration: number;
  reply?: unknown;
}

interface CommandFailedEvent {
  commandName: string;
  requestId: number;
  duration: number;
  failure?: unknown;
}

type Listener = (event: never) => void;

/** What NestLens reads from a `MongoClient`: its options, and its events. */
export interface MongoClientLike {
  options: {
    monitorCommands: boolean;
    metadata?: { driver?: { version?: unknown } };
  };
  on(event: string, listener: Listener): unknown;
  removeListener(event: string, listener: Listener): unknown;
}

const isMongoClient = (value: unknown): value is MongoClientLike => {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  const options = candidate.options as Record<string, unknown> | undefined;
  return (
    typeof candidate.on === 'function' &&
    typeof candidate.removeListener === 'function' &&
    typeof candidate.db === 'function' &&
    typeof candidate.startSession === 'function' &&
    typeof options === 'object' &&
    options !== null &&
    typeof options.monitorCommands === 'boolean'
  );
};

const isMongooseConnection = (value: unknown): value is { getClient(): unknown } => {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.getClient === 'function' &&
    typeof candidate.model === 'function' &&
    typeof candidate.collection === 'function'
  );
};

/** What a provider holds: a client, a Mongoose connection not opened yet, or neither. */
const clientOf = (value: unknown): MongoClientLike | 'unopened' | undefined => {
  if (isMongoClient(value)) return value;
  if (!isMongooseConnection(value)) return undefined;

  let client: unknown;
  try {
    client = value.getClient();
  } catch {
    return undefined;
  }
  if (client === undefined || client === null) return 'unopened';
  return isMongoClient(client) ? client : undefined;
};

/**
 * Commands never recorded.
 *
 * Authentication and user management carry credentials: the SASL payloads,
 * `pwd`, and the `speculativeAuthenticate` a handshake `hello` can hold. The
 * driver empties these documents before it emits them; they are left out
 * here by name all the same, so no driver version and no shape of event can
 * put one in storage. The rest are what the driver sends on its own —
 * heartbeats, session and cursor clean-up — and say nothing about the
 * application. `getMore` is recorded: it is a round trip a cursor makes.
 */
const EXCLUDED_COMMANDS = new Set([
  'authenticate',
  'saslstart',
  'saslcontinue',
  'getnonce',
  'logout',
  'createuser',
  'updateuser',
  'copydbgetnonce',
  'copydbsaslstart',
  'copydb',
  'hello',
  'ismaster',
  'ping',
  'endsessions',
  'killcursors',
]);

/**
 * Fields the driver adds to every command: the session, the cluster time and
 * its signature, the transaction, the database and the server API. None of it
 * is the application's, and the signature is a server-issued credential.
 */
const ENVELOPE = new Set([
  'lsid',
  '$clusterTime',
  'txnNumber',
  'autocommit',
  'startTransaction',
  '$db',
  '$readPreference',
  'apiVersion',
  'apiStrict',
  'apiDeprecationErrors',
]);

/** How many commands may wait for their reply before the oldest is forgotten. */
const MAX_IN_FLIGHT = 10_000;

/**
 * How much rendered command document may wait for replies before the oldest
 * is forgotten.
 *
 * Each waiting command holds up to `MAX_COMMAND_BYTES`, so the count alone let
 * ten thousand lost replies keep 0.6 GB. A connection carries one command at
 * a time, so what is really in flight is bounded by the pool — 100
 * connections by default, 6.4 MB at the largest — and a command still waiting
 * past this is one whose reply was lost.
 */
const MAX_IN_FLIGHT_BYTES = 16 * 1024 * 1024;

const MAX_QUERY_TEXT = 1_000;

/** How much of a command document is recorded in `parameters`. */
const MAX_COMMAND_BYTES = 64 * 1024;

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return (
    (prototype === Object.prototype || prototype === null) &&
    !('_bsontype' in (value as Record<string, unknown>))
  );
};

/**
 * A filter, update or pipeline with every value replaced by `?`.
 *
 * The operators and field names stay, so the text says what was asked for;
 * the values go, so the text — which is NestLens's own field, matched by no
 * masking term but its name — never holds the application's data. An ObjectId,
 * a Date or any other BSON value is a value. An array of values is one `[?]`,
 * so `$in` with three ids and with thirty is the same query.
 */
const shapeOf = (value: unknown, depth = 0): string => {
  if (depth > 6) return '…';
  if (Array.isArray(value)) {
    if (!value.some((item) => Array.isArray(item) || isPlainObject(item))) return '[?]';
    const items = value.slice(0, 10).map((item) => shapeOf(item, depth + 1));
    return `[${items.join(', ')}${value.length > 10 ? ', …' : ''}]`;
  }
  if (!isPlainObject(value)) return '?';

  const keys = Object.keys(value);
  if (keys.length === 0) return '{}';
  const fields = keys.slice(0, 20).map((key) => `${key}: ${shapeOf(value[key], depth + 1)}`);
  return `{ ${fields.join(', ')}${keys.length > 20 ? ', …' : ''} }`;
};

/** The first statement of a bulk `update` or `delete`, and how many there were. */
const statements = (value: unknown): { first?: Record<string, unknown>; count: number } => {
  if (!Array.isArray(value)) return { count: 0 };
  const first: unknown = value[0];
  return { first: isPlainObject(first) ? first : undefined, count: value.length };
};

const times = (count: number): string => (count > 1 ? ` ×${count}` : '');

/**
 * Commands whose first field names a collection. Others carry a string there
 * that is something else — `dropUser: 'ada'` names a user — so only these
 * are read as `collection.command`.
 */
const COLLECTION_COMMANDS = new Set([
  'find',
  'insert',
  'update',
  'delete',
  'aggregate',
  'count',
  'distinct',
  'findandmodify',
  'create',
  'drop',
  'collmod',
  'collstats',
  'validate',
  'createindexes',
  'dropindexes',
  'listindexes',
  'mapreduce',
]);

/** What the command was asked to do, in a line: `users.find({ email: ? })`. */
const describeCommand = (name: string, command: Record<string, unknown>): string => {
  const target = command[name];
  const collection =
    COLLECTION_COMMANDS.has(name.toLowerCase()) && typeof target === 'string'
      ? target
      : name.toLowerCase() === 'getmore' && typeof command.collection === 'string'
        ? command.collection
        : undefined;
  const on = (call: string): string => (collection ? `${collection}.${call}` : call);

  switch (name.toLowerCase()) {
    case 'find':
    case 'count':
      return on(`${name}(${shapeOf(command.filter ?? command.query ?? {})})`);
    case 'distinct':
      return on(`distinct(${String(command.key)}, ${shapeOf(command.query ?? {})})`);
    case 'aggregate':
      return on(`aggregate(${shapeOf(command.pipeline ?? [])})`);
    case 'findandmodify':
      return on(
        `${name}(${shapeOf(command.query ?? {})}${command.update === undefined ? '' : `, ${shapeOf(command.update)}`})`,
      );
    case 'insert': {
      const count = Array.isArray(command.documents) ? command.documents.length : 0;
      return on(`insert(${count} document${count === 1 ? '' : 's'})`);
    }
    case 'update': {
      const { first, count } = statements(command.updates);
      return on(`update(${shapeOf(first?.q ?? {})}, ${shapeOf(first?.u ?? {})})${times(count)}`);
    }
    case 'delete': {
      const { first, count } = statements(command.deletes);
      return on(`delete(${shapeOf(first?.q ?? {})})${times(count)}`);
    }
    default:
      return on(name);
  }
};

const cut = (text: string, limit: number): string => {
  const points = Array.from(text);
  return points.length > limit ? `${points.slice(0, limit).join('')}…` : text;
};

/** The command document, without what the driver added to it. */
const commandBody = (command: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(command).filter(([key]) => !ENVELOPE.has(key)));

const BINARY_UUID_SUBTYPE = 4;

/** A BSON value as the shell writes it — `new ObjectId("…")` — and binary data as its size. */
const bsonText = (value: Record<string, unknown>): string => {
  if (value._bsontype === 'Binary' && value.sub_type !== BINARY_UUID_SUBTYPE) {
    const size = typeof value.position === 'number' ? value.position : undefined;
    return size === undefined ? 'Binary' : `Binary(${size} bytes)`;
  }
  try {
    const inspect = value.inspect;
    const text: unknown = typeof inspect === 'function' ? inspect.call(value) : undefined;
    return typeof text === 'string' ? text : String(value._bsontype);
  } catch {
    return String(value._bsontype);
  }
};

/**
 * The command document with every BSON value made readable.
 *
 * Masking walks an object's own fields, so an ObjectId was stored as
 * `{ buffer: '[Buffer 12 bytes]' }` and a Long as `{ low, high, unsigned }`.
 * A document reaches here before the driver serialises it, so a cycle is not
 * yet refused: one is cut where it closes.
 */
const readable = (value: unknown, ancestors: Set<object> = new Set()): unknown => {
  if (!value || typeof value !== 'object') return value;
  if ('_bsontype' in value) return bsonText(value as Record<string, unknown>);
  if (!Array.isArray(value) && !isPlainObject(value)) return value;
  if (ancestors.has(value)) return '[Circular]';

  ancestors.add(value);
  try {
    return Array.isArray(value)
      ? value.map((item) => readable(item, ancestors))
      : Object.fromEntries(
          Object.entries(value).map(([key, item]) => [key, readable(item, ancestors)]),
        );
  } finally {
    ancestors.delete(value);
  }
};

/**
 * What `parameters` holds — the readable command document, or its size when
 * too large — and how many bytes it was measured at.
 */
const recordedCommand = (command: Record<string, unknown>): { value: unknown; bytes: number } => {
  const body = commandBody(command);
  const bytes = serializePayload(body).length;
  return bytes > MAX_COMMAND_BYTES
    ? { value: markStructure({ _truncated: true, _size: bytes }, OMITTED_VALUE), bytes: 0 }
    : { value: readable(body), bytes };
};

/** `CommandNotFound (59): no such command: 'nope'` — the code first, then one line. */
const describeError = (error: unknown): Error => {
  const record = (error && typeof error === 'object' ? error : {}) as Record<string, unknown>;
  const text =
    typeof record.errmsg === 'string'
      ? record.errmsg
      : typeof record.message === 'string'
        ? record.message
        : String(error ?? 'The command failed');
  const line =
    text
      .split('\n')
      .map((part) => part.trim())
      .find((part) => part !== '') ?? 'The command failed';
  const code =
    typeof record.code === 'number' || typeof record.code === 'string' ? record.code : '';
  const codeName = typeof record.codeName === 'string' ? record.codeName : '';
  const prefix =
    codeName && code !== '' ? `${codeName} (${code}): ` : code !== '' ? `${code}: ` : '';
  return new Error(`${prefix}${line}`);
};

/**
 * A write the server refused inside a command that succeeded.
 *
 * An insert that hits a unique index is `ok: 1` with `writeErrors`, and the
 * driver throws it to the application from there: measured, E11000 arrives on
 * `commandSucceeded`. A write concern that was not met is the same.
 */
const refusedWrite = (reply: unknown): Error | undefined => {
  if (!reply || typeof reply !== 'object') return undefined;
  const { writeErrors, writeConcernError } = reply as Record<string, unknown>;
  if (Array.isArray(writeErrors) && writeErrors.length > 0) {
    const first = describeError(writeErrors[0]);
    return writeErrors.length > 1
      ? new Error(`${first.message} (and ${writeErrors.length - 1} more)`)
      : first;
  }
  return writeConcernError ? describeError(writeConcernError) : undefined;
};

/**
 * Whether the driver runs its events in the context of the operation that
 * sent the command: 6 and later. 4.x to 6.x say their version in
 * `options.metadata`; 7 does not have it there, and is one of those that do.
 */
const keepsRequestContext = (client: MongoClientLike): boolean => {
  const version = client.options.metadata?.driver?.version;
  if (typeof version !== 'string') return true;
  const major = Number.parseInt(version, 10);
  return !(major < 6);
};

/** A command waiting for its reply. */
interface InFlight {
  query: string;
  parameters: unknown[];
  database: string;
  requestId?: string;
  /** What `parameters` was measured at, counted against `MAX_IN_FLIGHT_BYTES`. */
  bytes: number;
}

/** One client this application records, with what it put on it. */
interface Attachment {
  client: MongoClientLike;
  holding: Holding;
  listeners: [string, Listener][];
}

interface Waiter {
  monitor: MongoCommandMonitor;
  takeOver: () => void;
}

/** Which application records a client, and which wait to: kept on the client. */
interface Holding {
  owner?: MongoCommandMonitor;
  waiting: Waiter[];
}

const MONGODB_ATTACHED = Symbol.for('nestlens:mongodb-query-watcher-attached');

type MarkedClient = MongoClientLike & { [MONGODB_ATTACHED]?: Holding };

/** A provider as `DiscoveryService` lists it. */
interface ProviderLike {
  instance?: unknown;
  token?: unknown;
}

/** What the status says about MongoDB. */
export interface MongoCounts {
  clients: number;
  unmonitored: number;
  unopened: number;
  heldElsewhere: number;
  /** Clients found and not listened to. */
  failed: number;
}

/**
 * The query watcher's MongoDB half: finds the clients, listens to their
 * commands, and gives them back.
 */
export class MongoCommandMonitor {
  readonly counts: MongoCounts = {
    clients: 0,
    unmonitored: 0,
    unopened: 0,
    heldElsewhere: 0,
    failed: 0,
  };
  /** The last failure's message, never the client it was about. */
  lastError?: string;
  private readonly attachments: Attachment[] = [];
  private readonly waitingOn: Holding[] = [];

  constructor(
    private readonly record: (data: QueryData) => void,
    private readonly logger: Logger,
  ) {}

  /** Attaches to every client the providers hold, each once. */
  attachAll(providers: readonly ProviderLike[]): void {
    const seen = new Set<MongoClientLike>();
    let unmonitored = 0;
    let unopened = 0;

    for (const { instance, token } of providers) {
      const found = clientOf(instance);
      if (found === undefined) {
        if (token === NESTLENS_MONGO_CLIENT) {
          this.logger.warn(
            'The value provided under NESTLENS_MONGO_CLIENT is neither a MongoClient nor a ' +
              'Mongoose connection, so it is not recorded.',
          );
        }
        continue;
      }
      if (found === 'unopened') {
        unopened += 1;
        continue;
      }
      if (seen.has(found)) continue;
      seen.add(found);

      if (!found.options.monitorCommands) {
        unmonitored += 1;
        continue;
      }
      try {
        this.attach(found);
      } catch (error) {
        this.counts.failed += 1;
        this.lastError = error instanceof Error ? error.message : String(error);
        this.logger.warn(`Could not attach to a MongoDB client: ${this.lastError}`);
      }
    }

    this.counts.unmonitored += unmonitored;
    this.counts.unopened += unopened;

    if (this.counts.clients > 0) {
      this.logger.log(`MongoDB query watcher attached to ${this.counts.clients} client(s)`);
    }
    if (unmonitored > 0) this.logger.warn(MongoCommandMonitor.unmonitoredReason(unmonitored));
    if (unopened > 0) this.logger.warn(MongoCommandMonitor.unopenedReason(unopened));
  }

  static unmonitoredReason(count: number): string {
    return (
      `${count} MongoDB client(s) were created without monitorCommands, so the driver reports ` +
      'none of their commands. Pass it where the client is created — ' +
      'MongooseModule.forRoot(uri, { monitorCommands: true }) or ' +
      'new MongoClient(uri, { monitorCommands: true }); setting it after connect() has no effect.'
    );
  }

  static unopenedReason(count: number): string {
    return (
      `${count} Mongoose connection(s) had not been opened when the application bootstrapped, ` +
      'so there was no client to record. Open the connection before the application starts.'
    );
  }

  /** Gives back every client, and leaves every queue it waits in. */
  release(): void {
    for (const holding of this.waitingOn) {
      holding.waiting = holding.waiting.filter((waiter) => waiter.monitor !== this);
    }
    this.waitingOn.length = 0;

    for (const { client, holding, listeners } of this.attachments) {
      for (const [event, listener] of listeners) client.removeListener(event, listener);
      if (holding.owner !== this) continue;
      holding.owner = undefined;
      if (!this.handOver(holding)) delete (client as MarkedClient)[MONGODB_ATTACHED];
    }
    this.attachments.length = 0;
  }

  private handOver(holding: Holding): boolean {
    for (let next = holding.waiting.shift(); next; next = holding.waiting.shift()) {
      try {
        next.takeOver();
      } catch (error) {
        holding.owner = undefined;
        this.logger.warn(
          `An application waiting to record MongoDB commands could not take them over: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
        continue;
      }
      if (holding.owner) return true;
    }
    return false;
  }

  private attach(client: MongoClientLike): void {
    const marked = client as MarkedClient;
    const holding: Holding = marked[MONGODB_ATTACHED] ?? { waiting: [] };
    if (holding.owner === this) return;

    if (holding.owner) {
      if (this.waitingOn.includes(holding)) return;
      this.counts.heldElsewhere += 1;
      this.waitingOn.push(holding);
      holding.waiting.push({
        monitor: this,
        takeOver: () => {
          this.counts.heldElsewhere -= 1;
          this.waitingOn.splice(this.waitingOn.indexOf(holding), 1);
          this.attach(client);
        },
      });
      return;
    }

    const listeners = this.listen(client);
    const added: [string, Listener][] = [];
    try {
      for (const entry of listeners) {
        client.on(...entry);
        added.push(entry);
      }
    } catch (error) {
      for (const [event, listener] of added) client.removeListener(event, listener);
      throw error;
    }

    holding.owner = this;
    Object.defineProperty(marked, MONGODB_ATTACHED, {
      value: holding,
      configurable: true,
      writable: true,
    });
    this.attachments.push({ client, holding, listeners });
    this.counts.clients += 1;
  }

  private listen(client: MongoClientLike): [string, Listener][] {
    const inFlight = new Map<number, InFlight>();
    let inFlightBytes = 0;
    const correlate = keepsRequestContext(client);

    const forget = (requestId: number): InFlight | undefined => {
      const command = inFlight.get(requestId);
      if (!command) return undefined;
      inFlight.delete(requestId);
      inFlightBytes -= command.bytes;
      return command;
    };

    const started = (event: CommandStartedEvent): void => {
      if (!event || typeof event.commandName !== 'string') return;
      if (EXCLUDED_COMMANDS.has(event.commandName.toLowerCase())) return;
      const command = isPlainObject(event.command) ? event.command : {};

      const recorded = recordedCommand(command);
      forget(event.requestId);
      while (
        inFlight.size > 0 &&
        (inFlight.size >= MAX_IN_FLIGHT || inFlightBytes + recorded.bytes > MAX_IN_FLIGHT_BYTES)
      ) {
        forget(inFlight.keys().next().value as number);
      }
      inFlight.set(event.requestId, {
        query: cut(describeCommand(event.commandName, command), MAX_QUERY_TEXT),
        parameters: [recorded.value],
        database: event.databaseName,
        requestId: correlate ? currentRequestId() : undefined,
        bytes: recorded.bytes,
      });
      inFlightBytes += recorded.bytes;
    };

    const finish = (requestId: number, duration: number, failure: Error | undefined): void => {
      const command = forget(requestId);
      if (!command) return;

      const data: QueryData = {
        query: command.query,
        parameters: command.parameters,
        duration: Number(duration) || 0,
        source: 'mongodb',
        connection: command.database,
        requestId: command.requestId,
        success: failure === undefined,
        ...(failure ? { error: failure } : {}),
      };
      // Outside the context the reply arrived in: the request is the one the
      // command started in, or none.
      runOutsideRequestContext(() => this.record(data));
    };

    const succeeded = (event: CommandSucceededEvent): void => {
      if (!event) return;
      finish(event.requestId, event.duration, refusedWrite(event.reply));
    };

    const failed = (event: CommandFailedEvent): void => {
      if (!event) return;
      finish(event.requestId, event.duration, describeError(event.failure));
    };

    return [
      ['commandStarted', started as Listener],
      ['commandSucceeded', succeeded as Listener],
      ['commandFailed', failed as Listener],
    ];
  }
}

import { ArgumentsHost } from '@nestjs/common';
import { MessageTransportContext } from '../types';
import { assignKey } from '../core/safe-assign';

/**
 * What a transport's context object says about a message, read by duck typing.
 *
 * `@nestjs/microservices` is an optional peer, so its classes cannot be
 * imported to compare with `instanceof`; the class name says which transport
 * delivered the message, and the getters are called only where they exist.
 * Every getter named here is in `@nestjs/microservices` 9.4.3 and 12, with the
 * same meaning.
 */
interface RpcContextLike {
  constructor: { name: string };
  getPattern?(): unknown;
  getTopic?(): unknown;
  getSubject?(): unknown;
  getChannel?(): unknown;
  getPartition?(): unknown;
  getMessage?(): unknown;
  getPacket?(): unknown;
  getHeaders?(): unknown;
  getSocketRef?(): unknown;
  getMetadata?(): unknown;
}

/** The transport of each context class Nest ships. */
const TRANSPORTS: Record<string, string> = {
  TcpContext: 'tcp',
  RedisContext: 'redis',
  NatsContext: 'nats',
  MqttContext: 'mqtt',
  RmqContext: 'rmq',
  KafkaContext: 'kafka',
};

/** A header map has to be bounded: its size is the producer's choice. */
const MAX_HEADERS = 100;

export interface DescribedMessage {
  transport: string;
  /** The pattern the transport says it delivered on, when it says. */
  pattern?: string;
  context?: MessageTransportContext;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

const text = (value: unknown): string | undefined => {
  if (typeof value === 'string') return value;
  if (Buffer.isBuffer(value)) return value.toString('utf8');
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return undefined;
};

/** A pattern as text: Nest accepts a string, a number or an object. */
export const patternText = (pattern: unknown): string => {
  if (typeof pattern === 'string') return pattern;
  try {
    return JSON.stringify(pattern) ?? String(pattern);
  } catch {
    return String(pattern);
  }
};

/** Headers as `name: text`, whatever container they came in. */
const headerRecord = (headers: unknown): Record<string, string> | undefined => {
  if (!isObject(headers)) return undefined;

  // NATS hands over a MsgHdrs, gRPC a Metadata: both list their own names.
  const entries: [string, unknown][] =
    typeof headers.keys === 'function' && typeof headers.get === 'function'
      ? [...(headers.keys as () => Iterable<string>)()].map((name) => [
          name,
          (headers.get as (name: string) => unknown)(name),
        ])
      : typeof headers.getMap === 'function'
        ? Object.entries((headers.getMap as () => Record<string, unknown>)())
        : Object.entries(headers);

  const record: Record<string, string> = {};
  for (const [name, value] of entries.slice(0, MAX_HEADERS)) {
    const values = Array.isArray(value) ? value.map(text) : [text(value)];
    const written = values.filter((item): item is string => item !== undefined);
    // The names are the producer's, so `__proto__` is one they can send.
    if (written.length > 0) assignKey(record, name, written.join(', '));
  }

  return Object.keys(record).length > 0 ? record : undefined;
};

const call = (context: RpcContextLike, getter: keyof RpcContextLike): unknown => {
  const method = context[getter];
  return typeof method === 'function' ? (method as () => unknown).call(context) : undefined;
};

const withoutEmpty = (context: MessageTransportContext): MessageTransportContext | undefined => {
  const kept = Object.fromEntries(
    Object.entries(context).filter(([, value]) => value !== undefined),
  ) as MessageTransportContext;

  return Object.keys(kept).length > 0 ? kept : undefined;
};

/**
 * A gRPC call: Nest passes the request, the call's `Metadata` and the call
 * itself, with no context object of its own.
 */
const describeGrpc = (metadata: Record<string, unknown>): DescribedMessage => ({
  transport: 'grpc',
  context: withoutEmpty({ headers: headerRecord(metadata) }),
});

const describeKnown = (transport: string, context: RpcContextLike): DescribedMessage => {
  const fields: MessageTransportContext = {};
  let pattern: unknown;

  switch (transport) {
    case 'tcp': {
      pattern = call(context, 'getPattern');
      const socket = call(context, 'getSocketRef') as { netSocket?: { remoteAddress?: unknown } };
      fields.remoteAddress = text(socket?.netSocket?.remoteAddress);
      // The metadata a client attached to the packet, from Nest 12 on.
      fields.headers = headerRecord(call(context, 'getMetadata'));
      break;
    }
    case 'redis':
      pattern = call(context, 'getChannel');
      fields.channel = text(pattern);
      break;
    case 'nats':
      pattern = call(context, 'getSubject');
      fields.subject = text(pattern);
      fields.headers = headerRecord(call(context, 'getHeaders'));
      break;
    case 'mqtt': {
      pattern = call(context, 'getTopic');
      fields.topic = text(pattern);
      const packet = call(context, 'getPacket') as Record<string, unknown> | undefined;
      fields.qos = typeof packet?.qos === 'number' ? packet.qos : undefined;
      fields.retain = typeof packet?.retain === 'boolean' ? packet.retain : undefined;
      fields.headers = headerRecord(
        (packet?.properties as { userProperties?: unknown } | undefined)?.userProperties,
      );
      break;
    }
    case 'rmq': {
      pattern = call(context, 'getPattern');
      const message = call(context, 'getMessage') as
        { fields?: Record<string, unknown>; properties?: { headers?: unknown } } | undefined;
      fields.exchange = text(message?.fields?.exchange);
      fields.routingKey = text(message?.fields?.routingKey);
      fields.redelivered =
        typeof message?.fields?.redelivered === 'boolean' ? message.fields.redelivered : undefined;
      fields.headers = headerRecord(message?.properties?.headers);
      break;
    }
    case 'kafka': {
      pattern = call(context, 'getTopic');
      fields.topic = text(pattern);
      const partition = call(context, 'getPartition');
      fields.partition = typeof partition === 'number' ? partition : undefined;
      const message = call(context, 'getMessage') as
        { offset?: unknown; key?: unknown; headers?: unknown } | undefined;
      fields.offset = text(message?.offset);
      fields.key = text(message?.key);
      fields.headers = headerRecord(message?.headers);
      break;
    }
  }

  return {
    transport,
    pattern: pattern === undefined ? undefined : patternText(pattern),
    context: withoutEmpty(fields),
  };
};

/**
 * The transport a message arrived on and what it said about it.
 *
 * Never throws: a context of a shape nobody expected — a custom transport
 * strategy's, a getter that fails — is recorded with less, at worst as a
 * `custom` transport, and the handler runs as it would have.
 */
export const describeMessage = (host: ArgumentsHost): DescribedMessage => {
  try {
    const context = host.getArgByIndex(1) as unknown;

    if (isObject(context)) {
      const name = (context as unknown as RpcContextLike).constructor?.name ?? '';
      const transport = TRANSPORTS[name];
      if (transport) return describeKnown(transport, context as unknown as RpcContextLike);
      if (name === 'Metadata' || typeof context.getMap === 'function') return describeGrpc(context);
      if (name.endsWith('Context') && name.length > 'Context'.length) {
        return { transport: name.slice(0, -'Context'.length).toLowerCase() };
      }
    }
  } catch {
    // A getter that throws leaves the transport unnamed, not the message unrecorded.
  }

  return { transport: 'custom' };
};

/**
 * A gRPC handler's service and method, from the pattern `@GrpcMethod()` wrote:
 * `{ service: 'HeroesService', rpc: 'FindOne', streaming: … }`.
 */
export const grpcMethodOf = (
  pattern: unknown,
): Pick<MessageTransportContext, 'service' | 'method'> => {
  if (!isObject(pattern)) return {};

  return {
    service: typeof pattern.service === 'string' ? pattern.service : undefined,
    method: typeof pattern.rpc === 'string' ? pattern.rpc : undefined,
  };
};

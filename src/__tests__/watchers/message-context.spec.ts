/**
 * What each transport's context says about a message, read from Nest's own
 * context classes.
 *
 * Only TCP can be driven without a broker in the suite, so the other
 * transports are measured here against the classes their servers construct,
 * with the arguments in the order those servers pass them.
 */
import { describe, expect, it } from 'vitest';
import { ArgumentsHost } from '@nestjs/common';
import {
  KafkaContext,
  MqttContext,
  NatsContext,
  RedisContext,
  RmqContext,
  TcpContext,
} from '@nestjs/microservices';
import { describeMessage, patternText } from '../../watchers/message-context';

const host = (...args: unknown[]): ArgumentsHost =>
  ({ getArgByIndex: (index: number) => args[index] }) as unknown as ArgumentsHost;

/** The constructors' argument tuples differ by transport and by Nest version. */
const build = <T>(Context: new (args: never) => T, args: unknown[]): T =>
  new Context(args as never);

describe('describeMessage', () => {
  it('reads a TCP message: its pattern and the peer', () => {
    const socket = { netSocket: { remoteAddress: '10.0.0.7' } };

    expect(describeMessage(host({ a: 1 }, build(TcpContext, [socket, 'sum'])))).toEqual({
      transport: 'tcp',
      pattern: 'sum',
      context: { remoteAddress: '10.0.0.7' },
    });
  });

  it('reads a Kafka message: topic, partition, offset, key and headers', () => {
    const message = {
      offset: '42',
      key: Buffer.from('order-9'),
      headers: { 'x-trace': Buffer.from('abc'), list: [Buffer.from('a'), 'b'], empty: undefined },
      value: null,
    };

    expect(describeMessage(host({}, build(KafkaContext, [message, 3, 'orders'])))).toEqual({
      transport: 'kafka',
      pattern: 'orders',
      context: {
        topic: 'orders',
        partition: 3,
        offset: '42',
        key: 'order-9',
        headers: { 'x-trace': 'abc', list: 'a, b' },
      },
    });
  });

  it('reads a NATS message: subject and the headers it carries', () => {
    const headers = new Map([['authorization', 'Bearer x']]);

    expect(describeMessage(host({}, build(NatsContext, ['orders.created', headers])))).toEqual({
      transport: 'nats',
      pattern: 'orders.created',
      context: { subject: 'orders.created', headers: { authorization: 'Bearer x' } },
    });
  });

  it('reads a RabbitMQ message: exchange, routing key, redelivery and headers', () => {
    const message = {
      fields: { exchange: 'shop', routingKey: 'orders', redelivered: true, deliveryTag: 1 },
      properties: { headers: { 'x-retry': 2 } },
    };

    expect(describeMessage(host({}, build(RmqContext, [message, {}, 'orders'])))).toEqual({
      transport: 'rmq',
      pattern: 'orders',
      context: {
        exchange: 'shop',
        routingKey: 'orders',
        redelivered: true,
        headers: { 'x-retry': '2' },
      },
    });
  });

  it('reads an MQTT message: topic, quality of service, retain and user properties', () => {
    const packet = { qos: 1, retain: false, properties: { userProperties: { tenant: 'eu' } } };

    expect(describeMessage(host({}, build(MqttContext, ['sensors/1', packet])))).toEqual({
      transport: 'mqtt',
      pattern: 'sensors/1',
      context: { topic: 'sensors/1', qos: 1, retain: false, headers: { tenant: 'eu' } },
    });
  });

  it('reads a Redis message: its channel', () => {
    expect(describeMessage(host({}, build(RedisContext, ['orders'])))).toEqual({
      transport: 'redis',
      pattern: 'orders',
      context: { channel: 'orders' },
    });
  });

  it("reads a gRPC call's metadata, which Nest passes in place of a context", () => {
    class Metadata {
      getMap(): Record<string, unknown> {
        return { authorization: 'Bearer x', 'x-bin': Buffer.from('yz') };
      }
    }

    expect(describeMessage(host({}, new Metadata(), {}))).toEqual({
      transport: 'grpc',
      context: { headers: { authorization: 'Bearer x', 'x-bin': 'yz' } },
    });
  });

  it("names a custom strategy's transport after its context class", () => {
    class SqsContext {}

    expect(describeMessage(host({}, new SqsContext()))).toEqual({ transport: 'sqs' });
  });

  it('never throws, whatever the context does', () => {
    const hostile = {
      constructor: { name: 'KafkaContext' },
      getTopic: () => {
        throw new Error('gone');
      },
    };

    expect(describeMessage(host({}, hostile))).toEqual({ transport: 'custom' });
    expect(describeMessage(host({}, 'not an object'))).toEqual({ transport: 'custom' });
  });

  it('keeps a header named __proto__ as a header', () => {
    const headers = JSON.parse('{"__proto__": "x", "ok": "y"}') as Record<string, string>;
    const described = describeMessage(host({}, build(RmqContext, [{ properties: { headers } }])));

    expect(Object.getPrototypeOf(described.context?.headers)).toBe(Object.prototype);
    expect(Object.keys(described.context?.headers ?? {})).toEqual(['__proto__', 'ok']);
  });

  it('bounds the number of headers it keeps', () => {
    const headers = Object.fromEntries(Array.from({ length: 500 }, (_, i) => [`h${i}`, 'v']));
    const described = describeMessage(host({}, build(RmqContext, [{ properties: { headers } }])));

    expect(Object.keys(described.context?.headers ?? {})).toHaveLength(100);
  });
});

describe('patternText', () => {
  it('writes an object pattern as JSON and leaves a string as it is', () => {
    expect(patternText('sum')).toBe('sum');
    expect(patternText({ cmd: 'sum', v: 2 })).toBe('{"cmd":"sum","v":2}');
    expect(patternText(7)).toBe('7');
  });
});

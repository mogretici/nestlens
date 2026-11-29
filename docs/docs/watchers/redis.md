---
sidebar_position: 12
---

# Redis Watcher

The Redis Watcher tracks Redis operations in your NestJS application, monitoring commands, performance, and data access patterns.

## What Gets Captured

- Redis command (get, set, del, etc.)
- Command arguments
- Execution duration
- Key pattern
- Operation status (success/error)
- Result data (truncated if large)
- Error messages

## Configuration

```typescript
NestLensModule.forRoot({
  watchers: {
    redis: {
      enabled: true,
      ignoreCommands: ['ttl', 'exists'],
      maxResultSize: 1024, // 1KB
    },
  },
})
```

## Tracked Commands

The watcher wraps these 25 methods on the client, and records nothing else:

`get` `set` `del` `exists` `expire` `ttl` `incr` `decr` `lpush` `rpush` `lpop`
`rpop` `lrange` `hget` `hset` `hdel` `hgetall` `sadd` `srem` `smembers` `zadd`
`zrem` `zrange` `mget` `mset`

`ping`, `info`, `publish`, `subscribe`, `eval`, `multi` and pipelines go
untracked, so `ignoreCommands` only needs names from this list.

## Configuration Options

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `enabled` | boolean | `false` | Enable/disable Redis tracking |
| `ignoreCommands` | string[] | `[]` | Tracked commands not to record, by their lower-case name |
| `maxResultSize` | number | `1024` | Bytes of the arguments, and separately of the result, to capture; larger is recorded as its size. `0` records the size only, never the content |

## Payload Structure

```typescript
interface RedisEntry {
  type: 'redis';
  payload: {
    command: string;            // Redis command
    args: unknown[];            // Command arguments (masked if sensitive)
    duration: number;           // Execution time (ms)
    keyPattern?: string;        // Key pattern or name
    status: 'success' | 'error';
    result?: unknown;           // Command result (masked if sensitive)
    error?: string;             // Error message
  };
}
```

## Usage Example

### Setup Redis Client

```typescript
// Install: npm install redis
import { createClient } from 'redis';

@Module({
  providers: [
    {
      provide: 'REDIS_CLIENT',
      useFactory: async () => {
        const client = createClient({
          url: 'redis://localhost:6379',
        });
        await client.connect();
        return client;
      },
    },
  ],
})
export class AppModule {}
```

### Provide Redis Client to NestLens

```typescript
import { Module } from '@nestjs/common';
import { NESTLENS_REDIS_CLIENT } from 'nestlens';

@Module({
  providers: [
    {
      provide: NESTLENS_REDIS_CLIENT,
      useExisting: 'REDIS_CLIENT',
    },
  ],
})
export class AppModule {}
```

While the client's connection has failed, its commands wait, and the watcher
reports `waiting`. It follows the client's own events for that: both ioredis
and node-redis emit `reconnecting` when a connection fails and `ready` when
they have one again (ioredis also `close` and `end`). Its status alone does
not tell — ioredis sits in `connecting` for `connectTimeout` on every attempt
at a host that drops packets, and node-redis keeps `isOpen` true while it
retries. A first connection still being made is not a fault, and neither is a
`lazyConnect` client before its first command (`wait`): that command connects
it and is recorded. The watcher adds no `error` listener, so how your client
reports its errors is unchanged.

### Using Redis

```typescript
import { Injectable, Inject } from '@nestjs/common';

@Injectable()
export class CacheService {
  constructor(
    @Inject('REDIS_CLIENT') private redis: RedisClient,
  ) {}

  async get(key: string): Promise<string | null> {
    // Automatically tracked
    return await this.redis.get(key);
  }

  async set(key: string, value: string, ttl?: number): Promise<void> {
    if (ttl) {
      await this.redis.setEx(key, ttl, value);
    } else {
      await this.redis.set(key, value);
    }
  }

  async delete(key: string): Promise<void> {
    await this.redis.del(key);
  }

  async increment(key: string): Promise<number> {
    return await this.redis.incr(key);
  }
}
```

## Dashboard View

![Redis Detail View](/img/screenshots/redis_detail.png)

In the NestLens dashboard, Redis entries show:

- Command execution timeline
- Most used commands
- Slow commands
- Key access patterns
- Error rates
- Cache hit/miss analysis (for GET commands)

## Sensitive Key Masking

Keys containing sensitive patterns are automatically masked:

- `password`
- `token`
- `secret`
- `auth`
- `key`
- `credential`
- `session`

```typescript
// Values are masked in dashboard
await redis.set('user:123:token', 'secret-token'); // Masked
await redis.set('session:abc123', 'session-data'); // Masked
await redis.set('user:123:name', 'John'); // Not masked
```

## Common Redis Patterns

### Caching

```typescript
async getCachedData(key: string): Promise<any> {
  const cached = await this.redis.get(key);
  if (cached) return JSON.parse(cached);

  const data = await this.fetchData();
  await this.redis.setEx(key, 3600, JSON.stringify(data));
  return data;
}
```

### Rate Limiting

```typescript
async checkRateLimit(userId: string): Promise<boolean> {
  const key = `rate-limit:${userId}`;
  const count = await this.redis.incr(key);

  if (count === 1) {
    await this.redis.expire(key, 60); // 1 minute window
  }

  return count <= 100; // Max 100 requests per minute
}
```

## Related Watchers

- [Cache Watcher](./cache) - Track higher-level cache operations
- [Request Watcher](./request) - See Redis commands per request

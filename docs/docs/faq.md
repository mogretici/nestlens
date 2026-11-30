---
sidebar_position: 100
---

# Frequently Asked Questions

Common questions and answers about NestLens.

## General

### Does NestLens work in production?

**Short answer**: It can, but it's not recommended by default.

NestLens is primarily designed for development and staging environments. If you need it in production:

1. **Use strict security**: Enable IP whitelisting, authentication, and role-based access
2. **Minimize data capture**: Disable body/response capture
3. **Aggressive pruning**: Keep data for 1-2 hours maximum
4. **Consider alternatives**: Use APM tools (New Relic, Datadog) for production monitoring

See [Production Usage](/docs/security/production-usage.md) for detailed guidance.

### How much does NestLens impact performance?

Measured with `npm run benchmark` on Node 25 and Apple Silicon, with the request
and exception watchers and the default in-memory storage:

- **Request tracking**: 0.025 ms added at p50, 0.18 ms at p99
- **Memory**: 2.3 MB for 10,000 recorded entries
- **Writes**: ~1,500,000 entries/second in memory, ~23,000 with SQLite

The benchmark is in the repository, so you can run it on your own hardware
instead of taking the table's word for it. What dominates in a real application
is the storage driver and how much payload you record, not the per-request cost.
See [Performance Optimization](/docs/advanced/performance.md).

### Is my data secure?

NestLens includes multiple security features:

- **Environment restrictions**: Only runs in specific environments by default
- **IP whitelisting**: Restrict access to specific IPs
- **Authentication**: Custom auth functions
- **Data masking**: Automatic masking of sensitive headers and fields
- **Access control**: Role-based access control

See [Security](/docs/security/access-control.md) section for full details.

## Configuration

### How do I disable NestLens?

```typescript
// Disable completely
NestLensModule.forRoot({
  enabled: false,
})

// Disable in production only
NestLensModule.forRoot({
  enabled: process.env.NODE_ENV !== 'production',
})

// Remove the module entirely
@Module({
  imports: [
    // NestLensModule.forRoot(), // Comment out or remove
  ],
})
export class AppModule {}
```

### How do I disable specific watchers?

```typescript
NestLensModule.forRoot({
  watchers: {
    request: true,      // Keep
    query: true,        // Keep
    exception: true,    // Keep
    log: false,         // Disable
    cache: false,       // Disable
    // Set any watcher to false to disable
  },
})
```

### Can I change the dashboard path?

```typescript
NestLensModule.forRoot({
  path: '/my-custom-path', // Default is '/nestlens'
})
```

Access at: `http://localhost:3000/my-custom-path`

### Does NestLens work with `setGlobalPrefix`?

Yes, and no extra configuration is needed. Nest applies the global prefix to
NestLens as well, so the dashboard moves with it:

```typescript
app.setGlobalPrefix('api');
// Dashboard at http://localhost:3000/api/nestlens
```

The same goes for `app.enableVersioning()` — except there NestLens deliberately
stays *out* of the version segment, so the dashboard URL does not change every
time you bump your API version.

See [Basic Configuration](/docs/configuration/basic-config) for excluding
NestLens from the prefix.

### Can NestLens be loaded lazily?

No — import it in a module that Nest loads at startup.

NestLens contributes controllers (the dashboard and its API) and global
enhancers (the request interceptor and the exception filter). Nest registers
neither for a module loaded through `LazyModuleLoader`. On NestJS 11 and 12
the module instantiates without complaint and the dashboard then answers 404
while the watchers record nothing; on NestJS 9 the load is refused outright
with a dependency-resolution error. Either way there is no dashboard.

```typescript
// Does not work — no error, no dashboard.
const ref = await lazyModuleLoader.load(() => NestLensModule.forRoot({}));

// Works.
@Module({ imports: [NestLensModule.forRoot({})] })
export class AppModule {}
```

If the reason for loading it lazily is to keep it out of production, use
`enabled` or the environment gating in
[authorization](/docs/configuration/authorization.md) instead — both leave the
module in the graph and cost nothing when off.

### Does NestLens record its own requests?

No. The dashboard, its REST API and the event stream are all skipped, so
browsing NestLens never adds entries to it. This holds under a global prefix and
a custom `path` too.

If you do see NestLens requests in the dashboard, you are on a version older
than `0.6.2` — earlier releases missed them when a global prefix was set.

### How do I configure TypeORM integration?

TypeORM integration is automatic - just install TypeORM and enable the query watcher:

```typescript
NestLensModule.forRoot({
  watchers: {
    query: true,
  },
})
```

No additional configuration needed. See [TypeORM Integration](/docs/integrations/typeorm.md).

### How do I configure Prisma integration?

The query watcher (on by default) attaches to every provider that is a Prisma
client. On Prisma 6.13 and earlier that is all; on 6.14 and later the client also
has to be built with query logging — `log: [{ emit: 'event', level: 'query' }]`
— and NestLens warns at startup, naming that option, when one is not.

See [Prisma Integration](/docs/integrations/prisma.md).

## Data Management

### Can I use a different database?

Yes! Implement the `StorageInterface` to use any database:

{/* snippet: skip */}

```typescript
import { StorageInterface, STORAGE } from 'nestlens';

@Injectable()
export class MyCustomStorage implements StorageInterface {
  // Implement required methods
}

@Module({
  providers: [
    {
      provide: STORAGE,
      useClass: MyCustomStorage,
    },
  ],
})
```

See [Extending Storage](/docs/advanced/extending-storage.md).

### How do I export data?

Use the storage API:

```typescript
@Injectable()
export class ExportService {
  constructor(@Inject(STORAGE) private storage: StorageInterface) {}

  async exportAllEntries() {
    const entries = await this.storage.find({
      limit: 10000,
    });

    return entries;
  }
}
```

### How do I clear old entries?

NestLens automatically prunes old entries:

```typescript
NestLensModule.forRoot({
  pruning: {
    enabled: true,
    maxAge: 24,      // Hours (default: 24)
    interval: 60,    // Minutes (default: 60)
  },
})
```

Manual clearing:

```typescript
@Injectable()
export class CleanupService {
  constructor(@Inject(STORAGE) private storage: StorageInterface) {}

  async clearAll() {
    await this.storage.clear();
  }

  async clearOlderThan(hours: number) {
    const before = new Date(Date.now() - hours * 60 * 60 * 1000);
    await this.storage.prune(before);
  }
}
```

### Where is data stored?

NestLens supports three storage drivers:

| Driver | Location | Persistence |
|--------|----------|-------------|
| **Memory** (default) | RAM | Lost on restart |
| **SQLite** | `.cache/nestlens.db` | Persistent |
| **Redis** | Redis server | Persistent |

You can customize the storage:

```typescript
// In-memory (default)
NestLensModule.forRoot({})

// SQLite (requires: npm install better-sqlite3)
NestLensModule.forRoot({
  storage: {
    driver: 'sqlite',
    sqlite: { filename: '/var/data/nestlens.db' },
  },
})

// Redis (requires: npm install ioredis)
NestLensModule.forRoot({
  storage: {
    driver: 'redis',
    redis: { url: process.env.REDIS_URL },
  },
})
```

## Filtering

### How do I filter sensitive data?

Use the `filter` function:

```typescript
NestLensModule.forRoot({
  filter: (entry) => {
    // Don't track auth endpoints
    if (entry.type === 'request' &&
        entry.payload.path.startsWith('/auth/')) {
      return false;
    }

    // Mask a field of your own in request bodies (`password` is masked by default)
    if (entry.type === 'request') {
      const { body } = entry.payload;
      if (body && typeof body === 'object' && 'internalRef' in body) {
        entry.payload.body = { ...body, internalRef: '***MASKED***' };
      }
    }

    return true;
  },
})
```

See [Entry Filtering](/docs/advanced/filtering-entries.md) and [Data Masking](/docs/security/data-masking.md).

### How do I ignore specific routes?

```typescript
NestLensModule.forRoot({
  watchers: {
    request: {
      ignorePaths: [
        '/health',
        '/metrics',
        '/status',
      ],
    },
  },
})
```

Or use filtering:

```typescript
NestLensModule.forRoot({
  filter: (entry) => {
    if (entry.type === 'request') {
      const ignoredPaths = ['/health', '/metrics'];
      return !ignoredPaths.some(path =>
        entry.payload.path.startsWith(path)
      );
    }
    return true;
  },
})
```

### How do I track only errors?

```typescript
NestLensModule.forRoot({
  filter: (entry) => {
    // Only track exceptions
    if (entry.type === 'exception') {
      return true;
    }

    // Only track error requests
    if (entry.type === 'request') {
      return entry.payload.statusCode >= 400;
    }

    // Only track error logs
    if (entry.type === 'log') {
      return entry.payload.level === 'error';
    }

    // Skip everything else
    return false;
  },
})
```

## Dashboard

### Can I customize the dashboard?

The dashboard is served as a static React application. While you can't easily customize the UI, you can:

1. **Use custom path**: Change the dashboard URL
2. **Add custom authentication**: Control who can access
3. **Brand with reverse proxy**: Add your branding via nginx/Apache

Full customization requires forking the repository.

### How do I access the dashboard remotely?

1. **SSH Tunnel** (recommended):
   ```bash
   ssh -L 3000:localhost:3000 user@server
   ```
   Access at `http://localhost:3000/nestlens`

2. **VPN**: Connect to server's VPN
3. **IP Whitelist**: Add your IP to allowedIps
4. **Authentication**: Use custom auth with public access

Never expose the dashboard publicly without authentication!

### Can I embed the dashboard in my app?

Not directly, but you can:

1. **iframe**: Embed in an authenticated admin panel
   ```html
   <iframe src="/nestlens" width="100%" height="800px"></iframe>
   ```

2. **Reverse Proxy**: Serve under your domain
   ```nginx
   location /admin/monitoring {
     proxy_pass http://localhost:3000/nestlens;
   }
   ```

## Debugging

### Entries not appearing in dashboard

**First, ask NestLens.** A watcher that is switched on and has nothing to
observe — no Redis client handed over, no queue registered, Nest's own
console logger without `NestLensLogger` — records nothing, and its tab looks
like a quiet system.
Every such watcher is named in a warning at startup, and
`GET /nestlens/__nestlens__/api/watchers` reports each one as `off`,
`recording`, `waiting` or `manual`, with the reason and the page that shows the
fix. The page of a `waiting` watcher in the dashboard says the same. See
[Is a watcher recording?](./watchers/overview.md#is-a-watcher-recording)

**Then check these in order**:

1. **Is NestLens enabled?**
   ```typescript
   enabled: true
   ```

2. **Is the watcher enabled?**
   ```typescript
   watchers: { request: true }
   ```

3. **Are you accessing the correct path?**
   - Default: `http://localhost:3000/nestlens`
   - Check your `path` config

4. **Is data being collected?**
   ```typescript
   // Check storage directly
   const count = await storage.count();
   console.log('Total entries:', count);
   ```

5. **Are filters blocking entries?**
   - Temporarily remove filter function
   - Check filter logic

6. **Check browser console** for errors

### "Access Denied" error

1. **Check environment**:
   ```typescript
   authorization: { allowedEnvironments: ['development', 'local', 'test'] }
   ```
   Make sure `NODE_ENV` — or the variable `authorization.environmentVariable`
   names — matches

2. **Check IP whitelist** (inside `authorization`):
   ```typescript
   authorization: {
     allowedIps: ['127.0.0.1', 'localhost'],
   }
   ```

3. **Check custom auth** (inside `authorization`):
   ```typescript
   authorization: {
     canAccess: (req) => {
       console.log('Auth check:', req.headers);
       return true; // Test with always true
     },
   }
   ```

4. **Check browser console and network tab** for specific error

### Slow performance

1. **Disable body/response capture**:
   ```typescript
   watchers: {
     request: {
       captureBody: false,
       captureResponse: false,
     },
   }
   ```

2. **Leave out queries you do not need** (`slowThreshold` only marks a query
   slow; every query is recorded whatever it is):
   ```typescript
   watchers: {
     query: {
       ignorePatterns: [/^PRAGMA/, /^SELECT 1$/],
     },
   }
   ```

3. **Disable unused watchers**:
   ```typescript
   watchers: {
     log: false,
     cache: false,
     event: false,
   }
   ```

4. **Add filtering**:
   ```typescript
   filter: (entry) => {
     // Only track errors
     return entry.type === 'exception';
   }
   ```

5. **Check pruning is enabled**:
   ```typescript
   pruning: {
     enabled: true,
     maxAge: 1, // 1 hour
   }
   ```

See [Performance Optimization](/docs/advanced/performance.md).

## Integration Issues

### TypeORM queries not tracked

1. **Enable query watcher**:
   ```typescript
   watchers: { query: true }
   ```

2. **Verify TypeORM is installed**:
   ```bash
   npm list typeorm
   ```

3. **Check initialization order**: NestLens should be imported after TypeORM

4. **Check console logs** for `TypeORM query watcher attached to N DataSource(s)` (logged at application bootstrap when at least one DataSource is found)

### Prisma queries not tracked

1. **Check the console** for `Prisma query watcher attached to N client(s)` at
   bootstrap. Without it, no provider was a Prisma client — make the client a
   provider, or set `globalThis.prisma`.

2. **On Prisma 6.14 and later, look for the warning** that a client was built without
   query logging, and construct it with `log: [{ emit: 'event', level: 'query' }]`.

See [Prisma Integration](/docs/integrations/prisma.md).

### Bull/BullMQ jobs not tracked

1. **Enable job watcher**:
   ```typescript
   watchers: { job: true }
   ```

2. **Register your queues**:
   {/* snippet: skip */}

   ```typescript
   this.jobWatcher.setupQueue(this.emailQueue, 'email');
   ```

See [Bull Integration](/docs/integrations/bull-bullmq.md).

### Redis commands not tracked

1. **Enable Redis watcher**:
   ```typescript
   watchers: { redis: true }
   ```

2. **Provide the Redis client**, in any module:
   {/* snippet: skip */}

   ```typescript
   {
     provide: NESTLENS_REDIS_CLIENT,
     useExisting: RedisService,
   }
   ```
   It has to be a singleton: a request-scoped client is refused, with a warning.

See [Redis Integration](/docs/integrations/redis.md).

## Advanced

### Can I create custom entry types?

Not directly, but you can use existing types creatively:

```typescript
// Use 'event' type for custom events
collector.collect('event', {
  name: 'custom-business-event',
  payload: { /* your data */ },
  listeners: [],
  duration: 0,
});

// Use 'log' type for custom logs
collector.collect('log', {
  // 'verbose' | 'debug' | 'log' | 'warn' | 'error' | 'fatal' — the levels Nest's own
  // logger uses. There is no 'info'; 'log' is its equivalent.
  level: 'log',
  message: 'Custom metric',
  metadata: { /* your data */ },
});
```

### Can I send data to external services?

Yes, implement custom storage:

{/* snippet: skip */}

```typescript
@Injectable()
export class ExternalServiceStorage implements StorageInterface {
  async save(entry: Entry) {
    // Send to external service
    await this.http.post('https://api.example.com/events', entry);

    // Also save locally
    return this.localStorage.save(entry);
  }

  // Implement other methods...
}
```

See [Extending Storage](/docs/advanced/extending-storage.md).

### How do I add custom tags?

Use the TagService:

```typescript
@Injectable()
export class MyService {
  constructor(
    private collector: CollectorService,
    private tagService: TagService,
  ) {}

  async doSomething() {
    // Collect entry
    const entry = await this.collector.collectImmediate('event', {
      name: 'something-happened',
      payload: {},
      listeners: [],
      duration: 0,
    });

    // Add tags
    if (entry?.id) {
      await this.tagService.addTags(entry.id, ['important', 'business']);
    }
  }
}
```

### Can I access the API programmatically?

Yes, NestLens exposes a REST API:

```bash
# Get entries
GET /nestlens/__nestlens__/api/entries?type=request&limit=50

# Get specific entry
GET /nestlens/__nestlens__/api/entries/:id

# Get stats
GET /nestlens/__nestlens__/api/stats

# Get tags
GET /nestlens/__nestlens__/api/tags

# Which watchers are recording, and why the others are not
GET /nestlens/__nestlens__/api/watchers

# Every other API endpoint, with its method, path and parameters
GET /nestlens/__nestlens__/api/tools
```

`api/tools` is read from the controllers themselves, so it lists every API
endpoint the installed version has but itself — the list the
[MCP server](/docs/integrations/mcp) offers an agent.

There is also a Server-Sent Events endpoint that pushes entries as they are
collected — this is what powers the dashboard's [live tail](/docs/dashboard/live-tail):

```bash
GET /nestlens/__nestlens__/stream
```

```javascript
const stream = new EventSource('/nestlens/__nestlens__/stream');
stream.addEventListener('entry', (event) => {
  console.log(JSON.parse(event.data));
});
```

All API endpoints require the same authentication as the dashboard.

## Support

### Where can I get help?

1. **This documentation** — the [Debugging](#debugging) and
   [Integration Issues](#integration-issues) sections above cover the questions
   asked most.
2. **[GitHub Issues](https://github.com/mogretici/nestlens/issues)** — search
   for your problem, then open a bug report or a feature request.

A suspected security vulnerability goes through the
[private reporting form](https://github.com/mogretici/nestlens/security/advisories/new)
instead, never a public issue.

### How do I report a bug?

Search the [existing issues](https://github.com/mogretici/nestlens/issues?q=is%3Aissue)
first, then open a
[bug report](https://github.com/mogretici/nestlens/issues/new?template=bug_report.yml).
The form asks for what a fix needs:

- the NestLens, NestJS and Node versions, the HTTP adapter, the storage driver
  and the package manager
- your `forRoot()` configuration, with secrets replaced by `***`
- the line NestLens logs at startup under `[NestLens]` — it states what is
  recorded, where it is stored and where the dashboard is mounted, which
  answers most configuration questions on its own
- the smallest steps that reproduce it

### How do I request a feature?

Open a
[feature request](https://github.com/mogretici/nestlens/issues/new?template=feature_request.yml).
Describe the problem first — what you are trying to see or do, and what gets in
the way — and how you picture it working second.

### Can I contribute?

Yes. Bug fixes, new watchers, dashboard improvements and documentation are all
welcome as pull requests. [CONTRIBUTING.md](https://github.com/mogretici/nestlens/blob/main/CONTRIBUTING.md)
covers setting up the repository, running the tests and how commit messages
decide the next version.

## Next Steps

- [Getting Started](/docs/getting-started/installation.md)
- [Configuration](/docs/configuration/basic-config.md)
- [Dashboard Overview](/docs/dashboard/overview.md)
- [Security Best Practices](/docs/security/access-control.md)

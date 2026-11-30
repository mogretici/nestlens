# Storage Configuration

NestLens supports multiple storage backends to persist monitoring data. Choose the one that best fits your needs.

## Storage Drivers

| Driver | Use Case | Dependencies |
|--------|----------|--------------|
| **Memory** (default) | Development, Docker, Testing | None |
| **SQLite** | Persistent local storage | `better-sqlite3` |
| **Redis** | Production, Distributed | `ioredis` |

## StorageConfig Interface

```typescript
interface StorageConfig {
  maxEntries?: number; // every driver; default 10000, 0 for no ceiling
  driver?: StorageDriver; // 'memory' (default) | 'sqlite' | 'redis'
  sqlite?: SqliteStorageConfig;
  redis?: RedisStorageConfig;
  memory?: MemoryStorageConfig;
}
```

---

## In-Memory Storage (Default)

Zero configuration, works everywhere including Docker containers. Data is lost when the application restarts.

### Configuration

```typescript
NestLensModule.forRoot({
  // Uses in-memory storage by default - no config needed
})

// Or explicitly:
NestLensModule.forRoot({
  storage: {
    driver: 'memory',
    maxEntries: 10000, // Default: 10000
  },
})
```

### How many entries a store keeps

`storage.maxEntries` applies to every driver, and the oldest go first when it
is reached.

```typescript
NestLensModule.forRoot({
  storage: {
    driver: 'sqlite',
    maxEntries: 50_000, // the ceiling, whichever driver is in use
  },
})
```

:::caution Age alone is not a bound
`pruning.maxAge` deletes what is old; it does not stop a store growing inside
that window. At a thousand requests a second the default twenty-four hours is
eighty-six million entries — enough to fill a disk, or a Redis instance, long
before anything is old enough to be pruned. Leave `maxEntries` set unless
something else bounds the store.

`maxEntries: 0` turns the ceiling off and relies on age alone. It is a
reasonable choice where the volume is known; it is a choice worth making
deliberately.
:::

The ceiling is held on the write path, not by the pruning timer: each process
checks it every hundred entries it saves (every `maxEntries`, when that is
fewer), so a store can sit up to that far past it per writing process, and two
processes trimming at once can leave it a little under. Measured with four
processes writing 20,000 entries into one store with `maxEntries: 5000`: 5,000
in memory, 5,064 on SQLite, 4,991 on Redis.

`maxEntries` counts entries, not bytes. What one costs is its payload, which is
what the application handed over: a log line is around 100 bytes, a GraphQL
operation carrying a mobile client's headers about 2.3 KB, an exception with
[`stackTraceSanitization: 'none'`](../security/data-masking.md#stack-traces)
1.8 KB for a shallow stack and more for a deep one. Size the store — a Redis
instance's `maxmemory` above all — for `maxEntries` times what yours measure.

`storage.memory.maxEntries` still works and still means the same thing. Where
both are given, the driver-specific one wins.

### When to Use

- Local development
- Docker containers without volumes
- Testing environments
- Quick prototyping
- When persistence is not needed

---

## SQLite Storage

Persistent storage using a local SQLite database file. Ideal for development when you need data to survive restarts.

### Installation

```bash
npm install better-sqlite3
```

### Configuration

```typescript
NestLensModule.forRoot({
  storage: {
    driver: 'sqlite',
    sqlite: {
      filename: '.cache/nestlens.db', // Default path
    },
  },
})
```

### SqliteStorageConfig

```typescript
interface SqliteStorageConfig {
  filename?: string;  // Database file path (default: '.cache/nestlens.db')
}
```

### Filename Examples

```typescript
// Default location (recommended)
{ filename: '.cache/nestlens.db' }

// Absolute path
{ filename: '/var/lib/myapp/nestlens.db' }

// Environment-specific
{ filename: `nestlens-${process.env.NODE_ENV}.db` }
```

## Running more than one process

Entries are recorded by the process that handled the request, and read back by
the process that serves the dashboard. When those are not the same process, the
driver decides what you see.

| Topology | `memory` | `sqlite` | `redis` |
| --- | --- | --- | --- |
| One process (`nest start`, a single container) | ✅ | ✅ | ✅ |
| PM2 or Node `cluster`, several workers on one host | ❌ each worker sees only itself | ✅ shared file | ✅ |
| Several replicas of a container | ❌ | ❌ unless the file is on shared storage | ✅ |
| Serverless / short-lived processes | ❌ nothing survives the process | ⚠️ needs a writable, persistent path | ✅ |

With the default in-memory driver in a clustered application, the dashboard
shows whichever worker answered the request: entries appear, a refresh shows a
different set, and live-tail follows one worker only. Nothing is broken — the
entries are real, they are simply spread across processes that cannot see each
other.

NestLens warns at startup when it can tell this is happening:

```
[StorageFactory] In-memory storage in a clustered process: each worker keeps its
own entries, so the dashboard shows only the worker that answered the request.
Use the sqlite or redis driver for one shared view.
```

It can only tell on the same host — several replicas of a container look exactly
like a single process from the inside. If you run more than one, choose `redis`,
or `sqlite` on a volume every replica mounts.

### Upgrading NestLens with an existing database

The database file outlives the version that wrote it, so NestLens migrates it in
place on startup: missing columns are added, missing indexes are created, and
the file is stamped with the schema version it now holds (`PRAGMA user_version`).
Nothing is dropped and nothing is rewritten, so entries recorded by an older
release stay readable.

Going the other way — opening a file with an **older** NestLens than the one
that wrote it — logs a warning:

```
[SqliteStorage] .cache/nestlens.db was written by a newer NestLens
(schema 3, this version reads 2).
```

It still opens and still reads, as far as that version understands the file, but
anything a newer schema added is invisible to it. If you have deliberately
downgraded, point `filename` at a new file instead.

### WAL Mode

SQLite is automatically configured with Write-Ahead Logging (WAL) mode for:

- **Better concurrency** - Readers don't block writers
- **Improved performance** - Faster write operations
- **Crash recovery** - Atomic and durable changes

WAL creates additional files alongside your database:

```
.cache/nestlens.db           # Main database file
.cache/nestlens.db-wal       # Write-ahead log
.cache/nestlens.db-shm       # Shared memory file
```

### When to Use

- Development with persistence needs
- Single-instance deployments
- When you need to inspect data after restart

---

## Redis Storage

Distributed storage using Redis. Ideal for production environments with multiple instances.

### Installation

```bash
npm install ioredis
```

### Configuration

```typescript
// Using URL (recommended for production)
NestLensModule.forRoot({
  storage: {
    driver: 'redis',
    redis: {
      url: process.env.REDIS_URL,
      db: 1, // a database of NestLens's own — see below
    },
  },
})

// Using individual options
NestLensModule.forRoot({
  storage: {
    driver: 'redis',
    redis: {
      host: 'localhost',
      port: 6379,
      password: 'secret',
      db: 0,
      keyPrefix: 'nestlens:',
    },
  },
})
```

### RedisStorageConfig

```typescript
interface RedisStorageConfig {
  host?: string;          // Redis host (default: 'localhost')
  port?: number;          // Redis port (default: 6379)
  password?: string;      // Redis password
  db?: number;            // Redis database number (default: 0)
  keyPrefix?: string;     // Key prefix (default: 'nestlens:')
  url?: string;           // Connection URL (overrides host/port/password)
  commandTimeout?: number; // Command timeout in ms (default: 5000)
}
```

:::caution Give NestLens a database of its own
`REDIS_URL` usually points at the database the application already uses, and
that is database 0. `keyPrefix` keeps the keys distinct; it does not keep them
safe. A `FLUSHDB` meant for the cache takes the entries with it.

`db` decides the database whether or not a `url` is given: NestLens puts it into
the URL, which is the one place ioredis reads it from. Set both and they must
agree, or the disagreement is reported at startup.
:::

### Memory, and the eviction policy

`maxmemory` and `maxmemory-policy` belong to the instance, not to a database:
a database of its own does not give NestLens memory of its own. Under an
`allkeys-*` policy a full instance evicts keys whether or not they expire, and
NestLens's do not: an entry is read when it is listed and seldom after, so it
is what LRU takes first, and the application's cache and NestLens evict each
other. NestLens says so at startup when it can read the policy:

```text
This Redis evicts keys without an expiry when it is full (maxmemory-policy allkeys-lru at 128 MB) …
```

An evicted entry is gone from the dashboard, and its id is taken out of every
structure that holds it — the sorted sets, its request's set, its family's set
and its tags' sets, read from `entries:refs` — the next time the ceiling or
pruning reaches it. Before 0.21.1 it was not: the id stayed counted for good,
so a 128 MB `allkeys-lru` instance reported about 190,000 entries against
`maxEntries: 100_000`, and its sets held 118 MB of ids of entries that no
longer existed. A store an earlier version wrote is repaired once, in the
background after startup, resuming where it stopped if the application
restarts first.

`entries:refs` costs about 140 to 240 bytes per entry — 194 and 238 measured
with a request, a family and two tags, in stores of 20,000 and 90,000 — and
more with more tags; count it when
sizing `maxEntries` against `maxmemory`.

Give NestLens an instance whose policy is `noeviction`, or a `volatile-*` one
(which only evicts keys with an expiry, so never an entry) — a full instance
then refuses the write and NestLens logs it — or keep `maxEntries` small
enough that the entries fit in what the instance can spare. `CONFIG` is
disabled on many managed services; there NestLens cannot read the policy and
says nothing, so check it with the provider.

### Redis Key Structure

NestLens uses the following Redis key patterns:

```
{prefix}entries:{id}           # Entry data (Hash)
{prefix}entries:all            # All entry IDs (Sorted Set, score = id)
{prefix}entries:type:{type}    # Entry IDs by type (Sorted Set, score = id)
{prefix}entries:type:request:rest # Requests that are not GraphQL operations (Sorted Set)
{prefix}entries:refs           # {id}:r, {id}:f, {id}:t — each entry's request, family and tags (Hash)
{prefix}entries:createdAt      # Entry IDs by save time (Sorted Set), used for pruning
{prefix}entries:request:{id}   # Entry IDs by request (Set)
{prefix}entries:sequence       # Counter for entry IDs
{prefix}schema                 # Index layout version; an upgrade rescores once
{prefix}tags:{entryId}         # Tags for entry (Set)
{prefix}tags:index:{tag}       # Entry IDs by tag (Set)
{prefix}tags:names             # Every tag name written, for the tag list (Set; counts are read from tags:index)
{prefix}family:{hash}          # Entry IDs by family hash (Set)
{prefix}monitored              # Hash of monitored tags
{prefix}monitored:sequence     # Counter for monitored tag IDs
{prefix}repair                 # Progress of the one-time background reference repair (Hash); phase 'done' once finished
```

### When to Use

- Production environments
- Multiple application instances
- Horizontal scaling
- When you need shared storage across instances

---

## Database Schema (SQLite)

### nestlens_entries Table

```sql
CREATE TABLE nestlens_entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL,
  request_id TEXT,
  payload TEXT NOT NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  family_hash TEXT,
  resolved_at TEXT
);

-- Indexes
CREATE INDEX idx_nestlens_type ON nestlens_entries(type);
CREATE INDEX idx_nestlens_request_id ON nestlens_entries(request_id);
CREATE INDEX idx_nestlens_created_at ON nestlens_entries(created_at);
CREATE INDEX idx_nestlens_family_hash ON nestlens_entries(family_hash);
```

### nestlens_tags Table

```sql
CREATE TABLE nestlens_tags (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  entry_id INTEGER NOT NULL,
  tag TEXT NOT NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (entry_id) REFERENCES nestlens_entries(id) ON DELETE CASCADE
);
```

### nestlens_monitored_tags Table

```sql
CREATE TABLE nestlens_monitored_tags (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tag TEXT NOT NULL UNIQUE,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
```

---

## Payload Examples

Different entry types store different payload structures:

### Request Entry

```json
{
  "method": "GET",
  "url": "http://localhost:3000/api/users",
  "path": "/api/users",
  "statusCode": 200,
  "duration": 45,
  "ip": "127.0.0.1",
  "userAgent": "Mozilla/5.0...",
  "controllerAction": "UserController.findAll"
}
```

### Query Entry

```json
{
  "query": "SELECT * FROM users WHERE id = $1",
  "parameters": [123],
  "duration": 12,
  "slow": false,
  "source": "typeorm"
}
```

### Exception Entry

```json
{
  "name": "BadRequestException",
  "message": "Invalid input",
  "stack": "Error: Invalid input\n    at UserController.create...",
  "code": 400
}
```

---

## Best Practices

### Development

```typescript
// Simple in-memory for quick development
NestLensModule.forRoot({})

// SQLite for persistent debugging
NestLensModule.forRoot({
  storage: {
    driver: 'sqlite',
    sqlite: { filename: '.cache/nestlens.db' },
  },
})
```

### Docker

```typescript
// In-memory works without volumes
NestLensModule.forRoot({
  storage: { driver: 'memory' },
})

// Or SQLite with volume mount
NestLensModule.forRoot({
  storage: {
    driver: 'sqlite',
    sqlite: { filename: '/app/data/nestlens.db' },
  },
})
```

### Production

```typescript
NestLensModule.forRoot({
  enabled: process.env.NESTLENS_ENABLED === 'true',
  storage: {
    driver: 'redis',
    redis: { url: process.env.REDIS_URL },
  },
  pruning: {
    enabled: true,
    maxAge: 24,
  },
})
```

### Version Control

Add to `.gitignore`:

```gitignore
# NestLens database files
.cache/
nestlens.db
nestlens.db-wal
nestlens.db-shm
```

---

## Troubleshooting

### SQLite: "Database is locked"

1. WAL mode should handle this automatically
2. Check file permissions
3. Ensure no other processes hold locks

### SQLite: File Permission Issues

```bash
chmod 664 .cache/nestlens.db
chown myapp:myapp .cache/nestlens.db
```

### Redis: Connection Issues

```typescript
// Test connection
import Redis from 'ioredis';
const client = new Redis(process.env.REDIS_URL);
client.ping().then(console.log); // Should print "PONG"
```

### Memory: Data Loss

This is expected behavior. Use SQLite or Redis if you need persistence.

---

## Migration Between Drivers

NestLens doesn't provide automatic migration between storage drivers. When switching:

1. Export important data via the API if needed
2. Change the storage configuration
3. Restart the application
4. Old data will not be available in the new storage

---

## Next Steps

- [Pruning Configuration](./pruning.md) - Automatic data cleanup
- [Basic Configuration](./basic-config.md) - General NestLens settings
- [Rate Limiting Configuration](./rate-limiting.md) - API protection
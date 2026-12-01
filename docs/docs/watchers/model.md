---
sidebar_position: 13
---

# Model Watcher

The Model Watcher tracks ORM model operations (TypeORM and Prisma), monitoring CRUD operations, entity changes, and database interactions at a higher level than raw queries.

## What Gets Captured

- Operation type (find, create, update, delete, save)
- Entity/model name
- ORM source (TypeORM or Prisma)
- Operation duration
- Number of records affected
- Entity data (if enabled, with masking)
- Where conditions
- Error messages

## Configuration

```typescript
NestLensModule.forRoot({
  watchers: {
    model: {
      enabled: true,
      ignoreEntities: ['Migration', 'AuditLog'],
      captureData: false, // Set to true to capture entity data
    },
  },
})
```

## Configuration Options

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `enabled` | boolean | `false` | Enable/disable model tracking |
| `ignoreEntities` | string[] | `[]` | Entity names to ignore |
| `captureData` | boolean | `false` | Capture entity data (with masking) |

### When an option is off

`captureData` is off by default, and an insert, an update or a Prisma call then
lists the entity it left out under `payload.notCaptured`:
`{ field: 'data', option: 'watchers.model.captureData' }`. A load or a delete
records no entity either way and lists nothing. The dashboard shows a *Data*
tab saying *Not captured — captureData is off for the Model watcher*.

## Payload Structure

```typescript
interface ModelEntry {
  type: 'model';
  payload: {
    action: 'find' | 'create' | 'update' | 'delete' | 'save';
    entity: string;             // Entity/model name
    source: 'typeorm' | 'prisma';
    duration: number;           // Operation time (ms)
    recordCount?: number;       // Number of records affected
    data?: unknown;             // Entity data (masked, if captureData: true)
    where?: unknown;            // Query conditions
    error?: string;             // Error message
    notCaptured?: { field: string; option: string }[]; // What a capture option kept out
  };
}
```

## Usage Example

### TypeORM Setup

Provide an entity subscriber under `NESTLENS_MODEL_SUBSCRIBER`, and add it to
the DataSource yourself. TypeORM calls only the subscribers on its DataSource,
and one listed in the DataSource's `subscribers` option is an instance TypeORM
builds for itself — not the provider NestLens wraps, so nothing would be
recorded. A provider that adds itself in its constructor, the way the NestJS
documentation registers a subscriber, is the one TypeORM calls:

```typescript
import { Injectable, Module } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntitySubscriberInterface } from 'typeorm';
import { NESTLENS_MODEL_SUBSCRIBER } from 'nestlens';

@Injectable()
export class ModelEventsSubscriber implements EntitySubscriberInterface {
  constructor(@InjectDataSource() dataSource: DataSource) {
    dataSource.subscribers.push(this);
  }

  // The watcher wraps the hooks that exist, and times an insert, update or
  // removal from its `before` hook to its `after` hook, so declare them all.
  afterLoad(): void {}
  beforeInsert(): void {}
  afterInsert(): void {}
  beforeUpdate(): void {}
  afterUpdate(): void {}
  beforeRemove(): void {}
  afterRemove(): void {}
}

@Module({
  providers: [
    ModelEventsSubscriber,
    { provide: NESTLENS_MODEL_SUBSCRIBER, useExisting: ModelEventsSubscriber },
  ],
})
export class DatabaseModule {}
```

Do not also list it in the DataSource's `subscribers`: TypeORM would call that
second instance as well, unrecorded.

### Prisma Setup

`setupPrismaClient()` returns the client to use, and on Prisma 6.14 and later that
is a **different object** from the one passed in — see the note below. Keep the
one it hands back:

```typescript
import { Injectable, OnModuleInit } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { ModelWatcher } from 'nestlens';

@Injectable()
export class PrismaService implements OnModuleInit {
  client = new PrismaClient();

  constructor(private readonly modelWatcher: ModelWatcher) {}

  async onModuleInit() {
    await this.client.$connect();
    // Recorded from here on; queries through the old client are not. With
    // watchers.model off this hands the same client back and installs nothing.
    this.client = this.modelWatcher.setupPrismaClient(this.client);
  }
}
```

:::info Which Prisma API is used
Prisma 6.13 and earlier have `$use`, the middleware API, which is installed into
the client itself — there the returned client is the same object, and a service
that extends `PrismaClient` works as before.

Prisma removed `$use` in 6.14.0, and NestLens uses a
[client extension](https://www.prisma.io/docs/orm/prisma-client/client-extensions)
instead. Extensions do not modify the client: `$extends` returns a new one, and
only queries made through *that* are recorded. This is why the example above
holds the client in a field rather than extending `PrismaClient` — `this` cannot
be replaced from inside its own method.
:::

### Model Operations

```typescript
@Injectable()
export class UserService {
  constructor(
    @InjectRepository(User)
    private userRepository: Repository<User>,
  ) {}

  async findAll() {
    // Tracked as: action: 'find', entity: 'User'
    return this.userRepository.find();
  }

  async findOne(id: string) {
    // Tracked with where condition
    return this.userRepository.findOne({ where: { id } });
  }

  async create(data: CreateUserDto) {
    // Tracked as: action: 'create', entity: 'User'
    const user = this.userRepository.create(data);
    return this.userRepository.save(user);
  }

  async update(id: string, data: UpdateUserDto) {
    // Tracked as: action: 'update', entity: 'User'
    await this.userRepository.update(id, data);
    return this.findOne(id);
  }

  async remove(id: string) {
    // Tracked as: action: 'delete', entity: 'User'
    return this.userRepository.delete(id);
  }
}
```

## Dashboard View

In the NestLens dashboard, model entries show:

- Timeline of model operations
- Most active entities
- CRUD operation distribution
- Slow operations
- Entity access patterns
- Data modification frequency

## Sensitive Data Masking

When `captureData: true`, sensitive fields are automatically masked:

- `password`
- `passwordHash`
- `secret`
- `token`
- `apiKey`
- `accessToken`
- `refreshToken`
- `creditCard`
- `ssn`
- `privateKey`

```typescript
// With captureData: true
const user = await userRepository.save({
  email: 'user@example.com',
  password: 'secret123', // Shown as: '***REDACTED***'
  name: 'John Doe',      // Shown normally
});
```

## Prisma Operations

```typescript
// All tracked automatically
await prisma.user.findMany(); // action: 'find'
await prisma.user.findUnique({ where: { id } }); // action: 'find'
await prisma.user.create({ data }); // action: 'create'
await prisma.user.update({ where: { id }, data }); // action: 'update'
await prisma.user.delete({ where: { id } }); // action: 'delete'
```

## Performance Analysis

### Identify N+1 Problems

```typescript
// BAD: N+1 queries (visible in dashboard)
const users = await this.userRepository.find();
for (const user of users) {
  user.posts = await this.postRepository.find({
    where: { userId: user.id }
  });
}
// Dashboard shows: 1 User.find + N Post.find operations

// GOOD: Single query with relations
const users = await this.userRepository.find({
  relations: ['posts'],
});
// Dashboard shows: 1 User.find operation
```

## Filtering Entities

```typescript
NestLensModule.forRoot({
  watchers: {
    model: {
      ignoreEntities: [
        'Migration',      // Ignore migration entities
        'AuditLog',       // Ignore audit logs
        'SessionStore',   // Ignore session storage
      ],
    },
  },
})
```

## Related Watchers

- [Query Watcher](./query) - See raw SQL queries for model operations
- [Request Watcher](./request) - See model operations per request
- [Exception Watcher](./exception) - Track model-related errors

---
sidebar_position: 2
---

# Quick Start

Get NestLens running in 3 simple steps.

## Step 1: Import the Module

```typescript title="app.module.ts"
import { Module } from '@nestjs/common';
import { NestLensModule } from 'nestlens';

@Module({
  imports: [
    NestLensModule.forRoot({
      enabled: process.env.NODE_ENV !== 'production',
    }),
  ],
})
export class AppModule {}
```

`forRoot` belongs in the root module, once. It is global: a feature module takes
`CollectorService` or a watcher such as `GateWatcher` in its constructor without
importing `NestLensModule` again.

## Step 2: (Optional) Use NestLens Logger

An application with a logger of its own — pino, winston, anything installed
with `app.useLogger()` — skips this step: NestLens records through that logger
and leaves it printing as before. See
[Keep Your Own Logger](/docs/watchers/log#keep-your-own-logger).

An application on Nest's own console logger records its logs with
`NestLensLogger`, which prints the same lines:

```typescript title="main.ts"
import { NestFactory } from '@nestjs/core';
import { NestLensLogger } from 'nestlens';
import { AppModule } from './app.module';

async function bootstrap() {
  const app = await NestFactory.create(AppModule, {
    bufferLogs: true,
  });

  const logger = app.get(NestLensLogger);
  app.useLogger(logger);

  await app.listen(3000);
}
bootstrap();
```

## Step 3: Access the Dashboard

Start your NestJS application and open:

```
http://localhost:3000/nestlens
```

You should see the NestLens dashboard!

To mount it somewhere else, set [`path`](/docs/configuration/basic-config) — the
dashboard and its API move together:

```typescript
NestLensModule.forRoot({ path: '/admin/monitoring' });
// Dashboard at http://localhost:3000/admin/monitoring
```

### Getting a 403 instead?

```json
{ "message": "NestLens is not available in this environment", "statusCode": 403 }
```

NestLens only serves the dashboard in `development`, `local` and `test` by
default, regardless of `enabled`. If your `NODE_ENV` is anything else — `dev`,
`staging`, `production` — add it explicitly:

```typescript
NestLensModule.forRoot({
  authorization: {
    allowedEnvironments: ['development', 'local', 'test', 'dev'],
  },
});
```

See [Authorization](/docs/configuration/authorization) for IP whitelisting and
role-based access.

## What's Tracked by Default

With zero configuration, NestLens tracks:
- All HTTP requests and responses
- Database queries (TypeORM and Prisma auto-detected; Prisma 6.14+ needs query logging on the client)
- Unhandled exceptions
- Application logs, through the logger the application installed, or `NestLensLogger` — see Step 2

## Next Steps

- [First Steps](/docs/getting-started/first-steps) - Tour the dashboard
- [Configuration](/docs/configuration/basic-config) - Customize NestLens
- [Watchers](/docs/watchers/overview) - Enable more watchers

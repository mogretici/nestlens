---
sidebar_position: 5
---

# Log Watcher

The Log Watcher collects application logs emitted through NestJS's `Logger` — printed by Nest's console logger, by `NestLensLogger`, or by pino, winston or any logger of your own — providing a centralized view of all log messages with context and correlation.

## What Gets Captured

- Log level (verbose, debug, log, warn, error, fatal)
- Log message
- Context (logger name/category)
- Stack trace (for errors)
- Metadata: the one plain object passed after the message, as in
  `logger.log('Order placed', { orderId: 7 }, 'OrderService')`, up to 64KB
- Request correlation ID

## Configuration

```typescript
NestLensModule.forRoot({
  watchers: {
    log: {
      enabled: true,
      minLevel: 'log', // 'verbose', 'debug', 'log', 'warn', 'error', 'fatal'
    },
  },
})
```

## Configuration Options

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `enabled` | boolean | `true` | Enable/disable log tracking |
| `minLevel` | string | `'log'` | Minimum log level to capture |

## Payload Structure

```typescript
interface LogEntry {
  type: 'log';
  payload: {
    level: 'verbose' | 'debug' | 'log' | 'warn' | 'error' | 'fatal';
    message: string;            // Log message
    context?: string;           // Logger context/name
    stack?: string;             // Stack trace (for errors)
    metadata?: Record<string, unknown>; // The plain object passed after the message
  };
}
```

## Usage Example

Which way the Logs tab fills depends on the logger the application prints
with:

- **Nest's own console logger** — no `logger` option, no `useLogger()`:
  install `NestLensLogger`, below. It prints what the console logger prints.
- **A logger of your own** — pino, winston, anything given to `useLogger()` or
  the `logger` option: nothing to do. NestLens wraps it; see
  [Keep Your Own Logger](#keep-your-own-logger).

### Using NestLens Logger

Make NestLens logger the application's logger, when the application prints
with Nest's own console logger. NestLens does not replace that one on its own,
so with the watcher on and this line missing, the Logs tab stays empty and the
log watcher reports itself `waiting`.

```typescript
// main.ts
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { NestLensLogger } from 'nestlens';

async function bootstrap() {
  const app = await NestFactory.create(AppModule, {
    bufferLogs: true, // held until the logger below is installed, then recorded
  });

  app.useLogger(app.get(NestLensLogger));

  await app.listen(3000);
}
bootstrap();
```

Call `useLogger` before `app.listen()` or `app.init()`: the startup warning reads
which logger is installed when bootstrap ends. It replaces any logger the
application had, so an application with a logger of its own keeps it instead;
see [Keep Your Own Logger](#keep-your-own-logger).

A line is recorded when it is printed: a level switched off with
`app.useLogger(['warn', 'error'])` or the `logger` option is neither.

### Logging in Services

```typescript
import { Injectable, Logger } from '@nestjs/common';

@Injectable()
export class UserService {
  private readonly logger = new Logger(UserService.name);

  async create(data: CreateUserDto) {
    this.logger.log('Creating new user');
    this.logger.debug(`User data: ${JSON.stringify(data)}`);

    try {
      const user = await this.userRepository.save(data);
      this.logger.log(`User created with ID: ${user.id}`);
      return user;
    } catch (error) {
      this.logger.error('Failed to create user', error.stack);
      throw error;
    }
  }

  async findOne(id: string) {
    this.logger.verbose(`Finding user ${id}`);
    const user = await this.userRepository.findOne({ where: { id } });

    if (!user) {
      this.logger.warn(`User ${id} not found`);
      return null;
    }

    return user;
  }
}
```

### Log Levels

```typescript
// Verbose: Detailed diagnostic information
this.logger.verbose('User query cache hit');

// Debug: Debugging information
this.logger.debug(`Processing ${items.length} items`);

// Log: General informational messages
this.logger.log('Application started successfully');

// Warn: Warning messages
this.logger.warn('Database connection slow (500ms)');

// Error: Error messages with optional stack trace
this.logger.error('Failed to process payment', error.stack);
```

### Setting Minimum Log Level

```typescript
// Development: Capture everything
NestLensModule.forRoot({
  watchers: {
    log: {
      minLevel: 'debug',
    },
  },
})

// Production: Only important logs
NestLensModule.forRoot({
  watchers: {
    log: {
      minLevel: 'warn', // Only warnings and errors
    },
  },
})
```

## Dashboard View

![Log Detail View](/img/screenshots/log_detail.png)

In the NestLens dashboard, log entries appear in the Logs tab showing:

- Timeline of all logs
- Log level badges (colored by severity)
- Context/logger names
- Log message search
- Frequency charts by level
- Logs correlated with requests
- Stack trace viewer (for errors)

### Filters Available

- **Levels** (`levels`) - verbose, debug, log, warn, error, fatal
- **Contexts** (`contexts`) - Logger context names
- **Search** (`search`) - The message, context and stack
- **Time window** (`window`) - The last 5 minutes to 24 hours

Every filter and what it matches: [Filtering](../dashboard/filtering.md#log-filters).

## Log Contexts

Organize logs by context:

```typescript
@Injectable()
export class AuthService {
  private readonly logger = new Logger('AuthService');
  // All logs will have context: 'AuthService'

  async login(credentials: LoginDto) {
    this.logger.log('User login attempt');
    // Shows: [AuthService] User login attempt
  }
}

@Injectable()
export class PaymentService {
  private readonly logger = new Logger('PaymentService');
  // All logs will have context: 'PaymentService'

  async processPayment(amount: number) {
    this.logger.log(`Processing payment: $${amount}`);
    // Shows: [PaymentService] Processing payment: $100
  }
}
```

## Request Correlation

Logs automatically correlate with the current HTTP request:

```typescript
@Get(':id')
async findOne(@Param('id') id: string) {
  this.logger.log(`Fetching user ${id}`);
  // This log is linked to the current request

  const user = await this.userService.findOne(id);
  // Logs in findOne() are also linked to this request

  return user;
}
```

In the dashboard, click on a request to see all related logs.

## Structured Logging

Use structured log messages for better searchability:

```typescript
// GOOD: Structured
this.logger.log(`User ${userId} updated profile field: ${field}`);

// BETTER: Include identifiers
this.logger.log(
  `User ${userId} updated profile`,
  JSON.stringify({ field, oldValue, newValue })
);

// BAD: Vague
this.logger.log('Profile updated');
```

## Performance Considerations

### 1. Avoid Excessive Debug Logs

```typescript
// BAD: Logging in tight loops
for (const item of items) {
  this.logger.debug(`Processing item ${item.id}`); // Too many logs!
}

// GOOD: Aggregate logging
this.logger.debug(`Processing ${items.length} items`);
items.forEach(item => this.process(item));
this.logger.debug('Processing complete');
```

### 2. Use Appropriate Log Levels

```typescript
// Development
this.logger.debug(`Cache key: ${key}`);

// Production (won't be captured if minLevel is 'log')
NestLensModule.forRoot({
  watchers: {
    log: {
      minLevel: 'log', // debug logs are ignored
    },
  },
})
```

### 3. Conditional Logging

```typescript
if (process.env.NODE_ENV === 'development') {
  this.logger.debug(`Detailed debug info: ${JSON.stringify(data)}`);
}
```

## Log Filtering

NestLens's own lines — the pruning service starting, a storage write failing —
are printed by your logger and never recorded: recording them would fill the
Logs tab with NestLens talking about itself, and record a storage failure into
the storage that is failing. They are told apart by the call they come from,
not by their context, so a service of yours named like one of NestLens's —
`MetricsCollector`, `CollectorService`, `NestLensBridge` — is recorded as
usual. To leave lines of your own out, use [`filter`](../advanced/filtering-entries.md).

## Error Logging Best Practices

```typescript
try {
  await this.riskyOperation();
} catch (error) {
  // GOOD: Include stack trace
  this.logger.error(
    `Operation failed: ${error.message}`,
    error.stack,
    'OperationContext'
  );

  // BAD: No stack trace
  this.logger.error(`Operation failed: ${error.message}`);
}
```

## Keep Your Own Logger

An application that logs with pino, winston or a logger of its own keeps it.
When the application initialises, NestLens wraps the logger installed with
`app.useLogger()` or the `logger` option: every call still reaches it with the
same arguments and prints exactly as before, and each one is recorded once.
Nothing to configure, and the log watcher reports itself `recording`.

```typescript
// main.ts — nestjs-pino, as its README sets it up
import { NestFactory } from '@nestjs/core';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module';

async function bootstrap() {
  const app = await NestFactory.create(AppModule, { bufferLogs: true });
  app.useLogger(app.get(Logger)); // wrapped by NestLens at app.init()
  await app.listen(3000);
}
bootstrap();
```

It is wrapped during `app.init()`, which `app.listen()` runs. With
`bufferLogs: true`, as above, Nest holds every startup line until after that —
to the end of `init()` on NestJS 12, until the application listens before it —
so those are recorded too. Without it, module initialisation and route mapping
are printed before the wrapper is there, and reach your logger only.

A logger installed after the application initialised is not wrapped: the
log watcher says so, and names this line. That is the case of a standalone
`NestFactory.createApplicationContext()`, which initialises before it returns,
and of a `useLogger()` call after `app.init()`. Hand NestLens the logger
yourself there:

```typescript
import { Logger } from 'nestjs-pino';
import { WINSTON_MODULE_NEST_PROVIDER } from 'nest-winston';
import { NestLensLogger } from 'nestlens';

// nestjs-pino
app.useLogger(app.get(NestLensLogger).wrap(app.get(Logger)));

// nest-winston
app.useLogger(app.get(NestLensLogger).wrap(app.get(WINSTON_MODULE_NEST_PROVIDER)));
```

`wrap()` returns your logger with every `log`, `error`, `warn`, `debug`,
`verbose` and `fatal` call recorded after your logger has handled it. Every
other member is your logger's own — nest-winston's `getWinstonLogger` and
`setContext`, say — a level your logger does not have stays missing, and a
call your logger throws on throws unchanged. A logger already wrapped, and
`NestLensLogger` itself, are returned as they are.

A call is recorded as Nest's `Logger` makes it: the context is the last
argument, a plain object after the message is the metadata, and for `error`
the string before the context is the stack. A level is recorded when your
logger prints it, as far as it can say: a `ConsoleLogger` is asked whether the
level is enabled, and a logger that takes `setLogLevels` is held to the levels
Nest last set through it. Then `minLevel` applies.

NestLens does not wrap:

- **Nest's own console logger.** Each `Logger` prints through one of its own,
  which is what gives `new Logger(name, { timestamp: true })` its `+5ms`; one
  wrapper in its place would lose it. Install `NestLensLogger` instead.
- **`@nestjs/testing`'s logger,** which prints only errors: a wrapper would
  record lines nobody saw. `app.useLogger(app.get(NestLensLogger))` records
  in a test.
- **`logger: false`,** which prints nothing.

The wrapper is handed back when the application closes.

### Lines Logged on pino Directly

`PinoLogger`, `@InjectPinoLogger()`, pino-http's `req.log` and a pino instance
of your own write to pino without passing through Nest's `Logger`, so the
wrapper never sees them. Hand pino NestLens's hooks to record those as well:

```typescript
import { Module } from '@nestjs/common';
import { LoggerModule } from 'nestjs-pino';
import { NestLensLogger, NestLensModule } from 'nestlens';

@Module({
  imports: [
    NestLensModule.forRoot(),
    LoggerModule.forRootAsync({
      inject: [NestLensLogger],
      useFactory: (nestLens: NestLensLogger) => ({
        pinoHttp: { hooks: nestLens.pinoHooks() },
      }),
    }),
  ],
})
export class AppModule {}
```

Or, on a pino of your own, `pino({ hooks: nestLens.pinoHooks() })`. pino calls
the hook for the levels it writes, so a level pino has switched off is not
recorded. A `logMethod` of your own goes in as `pinoHooks({ logMethod })` and
runs first; what it hands pino is what is recorded. A `streamWrite` of your
own goes in as `pinoHooks({ streamWrite })` the same way, and runs before
NestLens reads the line. The message is the one pino writes, with its `%s` and
`%d` filled in; the merging object is the metadata, its `context` — where
nestjs-pino puts the Nest context — the context, and its `err` the stack.

The fields are read from the line pino writes, after its
[`redact`](https://getpino.io/#/docs/redaction) and `serializers`, not from the
arguments. A path you redact is recorded as `[Redacted]`, or not at all with
`remove: true`, and a serializer's output is what is stored. Only the merging
object's own keys are recorded: pino's `time`, `pid` and `hostname` and a
child logger's bindings are not. Pass the whole object `pinoHooks()` returns,
since the line comes through its `streamWrite`. With `logMethod` alone, or for
a line over 256 KB or one a `streamWrite` of yours turned into something other
than JSON, the entry has its message and level and no fields. A stack is
recorded when the error is under pino's default `errorKey`, `err`.

### Lines Logged on winston Directly

The same for winston: a transport that records every line winston emits.

```typescript
import { Module } from '@nestjs/common';
import { WinstonModule } from 'nest-winston';
import * as winston from 'winston';
import { NestLensLogger, NestLensModule } from 'nestlens';

@Module({
  imports: [
    NestLensModule.forRoot(),
    WinstonModule.forRootAsync({
      inject: [NestLensLogger],
      useFactory: (nestLens: NestLensLogger) => ({
        transports: [new winston.transports.Console(), nestLens.winstonTransport()],
      }),
    }),
  ],
})
export class AppModule {}
```

winston hands a transport only the levels it emits — the logger's `level`, or
`winstonTransport({ level })` for this one. npm's and syslog's levels are
recorded as Nest's: `info` and `http` as `log`, `silly` as `verbose`, `crit`
and above as `fatal`. The transport is built on the `winston-transport` your
winston depends on.

### Each Line Once

With nestjs-pino installed as the application logger and the hooks on its
pino, a line logged through Nest's `Logger` reaches both. It is recorded once:
the wrapper records it, and the hook or transport called inside that same call
leaves it. A line logged on pino or winston directly reaches only the hook or
the transport, and is recorded there.

### Two Applications in One Process

Nest's `Logger` is process-wide: `app.useLogger()` installs one logger that
every `Logger` call in the process reaches, whichever application made it. The
first NestLens application to initialise wraps that logger, and every line in
the process is recorded in its storage, including the lines the second
application logs. The second leaves the logger alone, so no line is recorded
twice, and its log watcher reports `waiting` with the reason. When the first
closes, it hands the logger back and the second wraps it, so from then on the
second records every line. If the application installed a different logger in
the meantime, that logger is left alone.

To record each application's lines in its own storage, log through that
application's own `NestLensLogger`, taken by injection, or through the logger
its `wrap()` returned. Those record into the application that owns them,
whichever logger is installed for the process.

## Related Watchers

- [Request Watcher](./request) - See logs related to specific requests
- [Exception Watcher](./exception) - See error logs with stack traces
- [Query Watcher](./query) - Cross-reference logs with database queries

---
sidebar_position: 16
---

# Command Watcher

The Command Watcher records the three buses of `@nestjs/cqrs`: every command
the `CommandBus` executes, every query the `QueryBus` executes and every event
the `EventBus` publishes. Each is a `command` entry, and its `kind` says which
bus it went through.

## What Gets Captured

- Kind: `command`, `query` or `event`
- Name (the class name)
- Handler name, when the message carries one in a string `handler` property —
  the bus does not say which handler ran
- Status: `completed` or `failed`, in one entry per command or query recorded
  when it settles; one entry for an event, when it is published. A handler that
  throws something that is not an `Error` — `undefined` included — is `failed`
- Duration of a command or a query
- Payload: the command, query or event itself
- Result: what the handler of a command or a query returned — with
  `capturePayload: false`, only if `captureResult: true` says so
- Error messages
- Metadata: `timestamp`, `userId`, `correlationId` and `version`, when the
  message has them. They are copied out of the payload, so they are recorded
  only when it is — not with `capturePayload: false` or `maxPayloadSize: 0` —
  and masked by the same terms: `security.dataMasking.sensitiveParams:
  ['userId']` masks `userId` in both
- The request that dispatched it, as for every entry

An event is recorded once, when the bus takes it, as `completed` — or `failed`,
if `publish()` threw. Its handlers run after that on the bus's own stream, and
`@nestjs/cqrs` sends a failing handler's error to the `UnhandledExceptionBus`,
not back to the caller of `publish()`, so the event's entry has no duration and
no handler result. `publishAll()` records one entry per event.

A command a saga dispatches goes through the `CommandBus`, so it is recorded
like any other.

## Configuration

```typescript
NestLensModule.forRoot({
  watchers: {
    command: {
      enabled: true,
      capturePayload: true,
      captureResult: true,
      maxPayloadSize: 64 * 1024, // 64KB
    },
  },
})
```

## Configuration Options

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `enabled` | boolean | `false` | Enable/disable command, query and event tracking |
| `capturePayload` | boolean | `true` | Capture the command, query or event, and the metadata read from it |
| `captureResult` | boolean | `capturePayload` | Capture what a command or query returned; unset, it follows `capturePayload` |
| `maxPayloadSize` | number | `64 * 1024` | Max payload size (bytes). `0` records the size only, never the content or the metadata |

### When an option is off

`capturePayload: false` leaves `payload` out, and the metadata read from it
with it; `captureResult` — which follows `capturePayload` unless set — leaves
out `result` of a command or query that completed. The entry lists each under
`payload.notCaptured` with the option, such as
`{ field: 'result', option: 'watchers.command.captureResult' }`, and the
dashboard shows a *Payload* or *Result* tab saying *Not captured — captureResult
is off for the Command watcher*.

## Payload Structure

```typescript
interface CommandEntry {
  type: 'command';
  payload: {
    name: string;               // Command, query or event class name
    kind?: 'command' | 'query' | 'event'; // Absent on entries from before 0.21.0: commands
    handler?: string;           // The message's own `handler` string, if it has one
    status: 'completed' | 'failed'; // 'executing' only on entries from before 0.21.0
    duration?: number;          // Execution time (ms); none for an event
    payload?: unknown;          // The command, query or event
    result?: unknown;           // What the handler returned
    error?: string;             // Error message
    metadata?: Record<string, unknown>; // Read from the payload; absent when it is not captured
    notCaptured?: { field: string; option: string }[]; // What a capture option kept out
  };
}
```

## Usage Example

### Setup

Import `CqrsModule` and switch the watcher on. NestLens finds the
`CommandBus`, `QueryBus` and `EventBus` where `CqrsModule` provides them, in any
module, so nothing has to be handed over:

```typescript
// Install: npm install @nestjs/cqrs
import { CqrsModule } from '@nestjs/cqrs';

@Module({
  imports: [
    NestLensModule.forRoot({ watchers: { command: true } }),
    CqrsModule.forRoot(),
  ],
})
export class AppModule {}
```

Every argument a bus is called with reaches it unchanged, including the
`AsyncContext` that `@nestjs/cqrs` 11 and later take after a command, a query
or an event.

`NESTLENS_COMMAND_BUS` still works. It records a bus `@nestjs/cqrs` does not
provide, such as one of your own with an `execute()` method, as commands. A
`CommandBus` provided there as well as by `CqrsModule` is recorded once:

```typescript
import { NESTLENS_COMMAND_BUS } from 'nestlens';

@Module({
  providers: [{ provide: NESTLENS_COMMAND_BUS, useExisting: MyCommandBus }],
})
export class AppModule {}
```

### Define Commands

```typescript
export class CreateUserCommand {
  constructor(
    public readonly email: string,
    public readonly name: string,
    public readonly password: string,
  ) {}
}

export class UpdateUserCommand {
  constructor(
    public readonly userId: string,
    public readonly data: Partial<User>,
  ) {}
}

export class DeleteUserCommand {
  constructor(public readonly userId: string) {}
}
```

### Command Handlers

```typescript
import { CommandHandler, ICommandHandler } from '@nestjs/cqrs';

@CommandHandler(CreateUserCommand)
export class CreateUserHandler implements ICommandHandler<CreateUserCommand> {
  constructor(private userRepository: UserRepository) {}

  async execute(command: CreateUserCommand): Promise<User> {
    // Automatically tracked
    const user = await this.userRepository.create({
      email: command.email,
      name: command.name,
      password: command.password,
    });

    return user;
  }
}

@CommandHandler(UpdateUserCommand)
export class UpdateUserHandler implements ICommandHandler<UpdateUserCommand> {
  async execute(command: UpdateUserCommand): Promise<User> {
    return await this.userRepository.update(
      command.userId,
      command.data,
    );
  }
}
```

### Executing Commands

```typescript
@Controller('users')
export class UserController {
  constructor(private commandBus: CommandBus) {}

  @Post()
  async create(@Body() dto: CreateUserDto) {
    // Command execution is tracked
    const command = new CreateUserCommand(
      dto.email,
      dto.name,
      dto.password,
    );
    return await this.commandBus.execute(command);
  }

  @Put(':id')
  async update(@Param('id') id: string, @Body() dto: UpdateUserDto) {
    const command = new UpdateUserCommand(id, dto);
    return await this.commandBus.execute(command);
  }

  @Delete(':id')
  async remove(@Param('id') id: string) {
    const command = new DeleteUserCommand(id);
    return await this.commandBus.execute(command);
  }
}
```

### Queries and Events

```typescript
@QueryHandler(GetUserQuery)
export class GetUserHandler implements IQueryHandler<GetUserQuery> {
  execute({ userId }: GetUserQuery): Promise<User> {
    // Recorded as kind 'query', with the user it returned
    return this.userRepository.findOneByOrFail({ id: userId });
  }
}

// Recorded as kind 'event', once, when it is published
this.eventBus.publish(new UserCreatedEvent(user.id));
```

## Dashboard View

The Commands page has a **Kind** filter (`commandKinds`), and each entry shows
its kind beside its status. Command entries show:

- Command execution timeline
- Most executed commands
- Slow commands
- Failed commands with errors
- Command execution patterns
- Average duration per command type

## Command Metadata

Add metadata to track additional context:

```typescript
export class CreateOrderCommand {
  constructor(
    public readonly userId: string,
    public readonly items: OrderItem[],
    // Metadata fields
    public readonly timestamp = new Date(),
    public readonly correlationId = uuid(),
  ) {}
}
```

## Error Handling

```typescript
@CommandHandler(ProcessPaymentCommand)
export class ProcessPaymentHandler implements ICommandHandler<ProcessPaymentCommand> {
  async execute(command: ProcessPaymentCommand) {
    try {
      return await this.paymentGateway.charge(command);
    } catch (error) {
      // Error tracked automatically
      throw new PaymentFailedException(error.message);
    }
  }
}
```

## Command Validation

```typescript
@CommandHandler(CreateUserCommand)
export class CreateUserHandler implements ICommandHandler<CreateUserCommand> {
  async execute(command: CreateUserCommand) {
    // Validation failures are tracked
    if (!command.email || !command.name) {
      throw new BadRequestException('Missing required fields');
    }

    return await this.userRepository.create(command);
  }
}
```

## Related Watchers

- [Request Watcher](./request) - See which requests triggered commands
- [Event Watcher](./event) - Track events emitted by commands
- [Exception Watcher](./exception) - Track command failures

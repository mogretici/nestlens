/**
 * The exception watcher in a standalone application context.
 *
 * `NestFactory.createApplicationContext()` has no HTTP server and, on
 * NestJS 9, no `ApplicationConfig`: Nest provides the token with the value
 * `undefined`, so the watcher's `onModuleInit` read `getGlobalFilters` off
 * `undefined` and the context — a worker, a CLI, a cron process — failed to
 * start with `Cannot read properties of undefined (reading
 * 'getGlobalFilters')`. A context has no global filters to read, and the
 * watcher's status still has to answer.
 */
import { describe, it, expect } from 'vitest';
import { ApplicationConfig, HttpAdapterHost } from '@nestjs/core';
import { CollectorService } from '../../core/collector.service';
import { NestLensConfig } from '../../nestlens.config';
import { ExceptionWatcher } from '../../watchers/exception.watcher';

const watcher = (): ExceptionWatcher =>
  new ExceptionWatcher(
    {
      collect: async () => undefined,
      collectImmediate: async () => null,
    } as unknown as CollectorService,
    { watchers: { exception: true } } as NestLensConfig,
    { httpAdapter: undefined } as unknown as HttpAdapterHost,
    // What NestJS 9 injects for ApplicationConfig in an application context.
    undefined as unknown as ApplicationConfig,
  );

describe('ExceptionWatcher without an ApplicationConfig (an application context on NestJS 9)', () => {
  it('initialises', () => {
    expect(() => watcher().onModuleInit()).not.toThrow();
  });

  it('answers its status before and after initialising', () => {
    const subject = watcher();
    expect(subject.watcherStatus().state).toBe('recording');

    subject.onModuleInit();
    expect(subject.watcherStatus()).toMatchObject({
      state: 'recording',
      reason: 'Installed as a global exception filter for HTTP handlers.',
    });
  });
});

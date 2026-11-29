#!/usr/bin/env node
/**
 * The application under test, in a process of its own.
 *
 * Separate from the load generator on purpose: `fetch` is not free, and 32
 * concurrent clients sharing an event loop with the server they are measuring
 * produce a number about the harness. Here the CPU and memory reported back are
 * the server's alone.
 *
 * Driven over IPC by benchmark-load.mjs; not useful on its own.
 */
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
require('reflect-metadata');

const { Module, Controller, Get, Post, Body, Inject, Logger } = require('@nestjs/common');
const { NestFactory } = require('@nestjs/core');
const { TypeOrmModule } = require('@nestjs/typeorm');
const { DataSource, EntitySchema } = require('typeorm');
const { NestLensModule, NestLensLogger } = require('../dist/index.js');
const { STORAGE } = require('../dist/core/storage/storage.interface.js');
const { CollectorService } = require('../dist/core/collector.service.js');

const [portArg, configArg] = process.argv.slice(2);
const port = Number(portArg);
const nestlens = configArg === 'none' ? undefined : JSON.parse(configArg);

/** A product table in SQLite, in memory: what `GET /bench/work` reads one row at a time. */
const Product = new EntitySchema({
  name: 'Product',
  columns: { id: { type: Number, primary: true, generated: true }, name: { type: String } },
});

const logger = new Logger('Bench');

class BenchController {
  constructor(dataSource) {
    this.products = dataSource.getRepository('Product');
  }
  ping() {
    return { ok: true };
  }
  order(body) {
    return { id: 'o_1', total: body?.items?.length ?? 0 };
  }
  /**
   * What a handler usually does besides answering: five lookups, one per item
   * (an N+1, so detection counts and tags), an outgoing call, a log line.
   */
  async work() {
    let found = 0;
    for (let id = 1; id <= 5; id += 1) {
      if (await this.products.findOneBy({ id })) found += 1;
    }
    await fetch(`http://127.0.0.1:${port}/bench/ping`);
    logger.log(`worked on ${found} products`);
    return { found };
  }
}

const describe = (name) => Object.getOwnPropertyDescriptor(BenchController.prototype, name);
Get('ping')(BenchController.prototype, 'ping', describe('ping'));
Get('work')(BenchController.prototype, 'work', describe('work'));
Inject(DataSource)(BenchController, undefined, 0);
Body()(BenchController.prototype, 'order', 0);
Post('order')(BenchController.prototype, 'order', describe('order'));
Controller('bench')(BenchController);

class AppModule {}
Module({
  imports: [
    ...(nestlens ? [NestLensModule.forRoot(nestlens)] : []),
    TypeOrmModule.forRoot({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [Product],
      synchronize: true,
    }),
  ],
  controllers: [BenchController],
})(AppModule);

// The application logger is NestLens's where it is on, so the log line is
// recorded; the child's stdout is discarded either way.
const app = await NestFactory.create(AppModule, { bufferLogs: true });
app.useLogger(nestlens ? app.get(NestLensLogger) : new Logger());
await app.get(DataSource).getRepository('Product').save(
  Array.from({ length: 5 }, (_, i) => ({ name: `product ${i}` })),
);
await app.listen(port, '127.0.0.1');

let mark = process.cpuUsage();

process.on('message', (command) => {
  if (command === 'mark') {
    global.gc?.();
    mark = process.cpuUsage();
    process.send?.({ ok: true });
    return;
  }

  if (command === 'report') {
    const cpu = process.cpuUsage(mark);
    global.gc?.();
    const memory = process.memoryUsage();

    // Reported so a case that looks cheap because it recorded nothing cannot
    // pass for a case that is cheap.
    entriesRecorded().then((entries) =>
      process.send?.({
        cpuMs: (cpu.user + cpu.system) / 1000,
        rss: memory.rss / 1024 / 1024,
        heap: memory.heapUsed / 1024 / 1024,
        entries,
      }),
    );
    return;
  }

  if (command === 'stop') {
    app.close().then(() => process.exit(0));
  }
});

async function entriesRecorded() {
  if (!nestlens) return 0;

  try {
    await app.get(CollectorService).flush();
    const stats = await app.get(STORAGE).getStats();
    return stats?.total ?? 0;
  } catch {
    return -1;
  }
}

// Also runnable on its own, so a profiler can be pointed at it:
//   node --cpu-prof scripts/benchmark-load-server.mjs 4201 '{}'
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    app.close().then(() => process.exit(0));
  });
}

process.send?.({ ready: true });

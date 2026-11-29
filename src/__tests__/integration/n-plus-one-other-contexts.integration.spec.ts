/**
 * N+1 detection outside the HTTP requests the request watcher records.
 *
 * Detection counts per request context and lets a context go when the
 * request watcher records its entry. A microservice message and a WebSocket
 * message open contexts of their own, and their watchers never let them go:
 * their findings were lost, and under message load the bounded list of
 * contexts dropped the HTTP requests in flight beside them. An HTTP request
 * the request watcher skips — an `ignorePaths` route, NestLens's own API, one a
 * guard turned away — never let its context go either.
 *
 * So a message's entry now lists its N+1s like a request's, and every request
 * context is let go when its response is done, whether or not an entry was
 * recorded.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import 'reflect-metadata';
import { Controller, Get, INestApplication, Injectable, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ExpressAdapter } from '@nestjs/platform-express';
import { ClientProxy, ClientProxyFactory, MessagePattern, Transport } from '@nestjs/microservices';
import { InjectRepository, TypeOrmModule } from '@nestjs/typeorm';
import { Column, Entity, PrimaryGeneratedColumn, Repository } from 'typeorm';
import { firstValueFrom } from 'rxjs';
import { createServer } from 'node:net';
import request from 'supertest';
import { NestLensModule } from '../../nestlens.module';
import { CollectorService } from '../../core/collector.service';
import { STORAGE, StorageInterface } from '../../core/storage/storage.interface';
import { NPlusOneDetector } from '../../watchers/query/n-plus-one-detector';
import { MessageEntry, QueryEntry } from '../../types';

@Entity()
class Part {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column()
  name!: string;
}

@Injectable()
class Parts {
  constructor(@InjectRepository(Part) private readonly parts: Repository<Part>) {}

  async seed(): Promise<void> {
    await this.parts.save(Array.from({ length: 6 }, (_, i) => ({ name: `p${i}` })));
  }

  /** One lookup per id: the N+1. */
  async oneByOne(): Promise<number> {
    let found = 0;
    for (let id = 1; id <= 6; id += 1) {
      if (await this.parts.findOneBy({ id })) found += 1;
    }
    return found;
  }
}

@Controller()
class PartsController {
  constructor(private readonly parts: Parts) {}

  @MessagePattern('parts.lines')
  lines(): Promise<number> {
    return this.parts.oneByOne();
  }

  @Get('health')
  health(): Promise<number> {
    return this.parts.oneByOne();
  }
}

const freePort = async (): Promise<number> =>
  new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });

@Module({
  imports: [
    NestLensModule.forRoot({
      watchers: {
        request: { ignorePaths: ['/health'] },
        message: true,
        query: { nPlusOne: { minRepeats: 5, minTotalDuration: 0 } },
      },
    }),
    TypeOrmModule.forRoot({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [Part],
      synchronize: true,
    }),
    TypeOrmModule.forFeature([Part]),
  ],
  controllers: [PartsController],
  providers: [Parts],
})
class PartsModule {}

describe('N+1 detection in message handlers and skipped HTTP routes', () => {
  vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

  let app: INestApplication;
  let client: ClientProxy;

  beforeAll(async () => {
    const port = await freePort();
    app = await NestFactory.create(PartsModule, new ExpressAdapter(), { logger: false });
    app.connectMicroservice({ transport: Transport.TCP, options: { host: '127.0.0.1', port } });
    await app.startAllMicroservices();
    await app.listen(0, '127.0.0.1');
    await app.get(Parts).seed();
    client = ClientProxyFactory.create({
      transport: Transport.TCP,
      options: { host: '127.0.0.1', port },
    });
    await client.connect();
  });

  afterAll(async () => {
    await client?.close();
    await app?.close();
  });

  const settle = async (): Promise<void> => {
    await app.get(CollectorService).flush();
    await new Promise((resolve) => setTimeout(resolve, 30));
  };

  it("lists the lookup a message handler ran per item on the message's entry, and tags each run", async () => {
    expect(await firstValueFrom(client.send('parts.lines', {}))).toBe(6);
    await settle();

    const storage = app.get<StorageInterface>(STORAGE);
    const [message] = (await storage.find({ type: 'message', limit: 10 })) as MessageEntry[];
    expect(message?.payload.nPlusOne).toEqual([
      expect.objectContaining({ count: 6, query: expect.stringMatching(/from "part"/) }),
    ]);
    expect(await storage.getEntryTags(message!.id!)).toContain('N+1');

    const runs = ((await storage.find({ type: 'query', limit: 100 })) as QueryEntry[]).filter(
      (entry) => entry.requestId === message!.requestId,
    );
    expect(runs).toHaveLength(6);
    for (const run of runs) expect(await storage.getEntryTags(run.id!)).toContain('N+1');
    expect(app.get(NPlusOneDetector).trackedRequests).toBe(0);
  });

  it('lets go of a request the request watcher skips, once its response is done', async () => {
    await request(app.getHttpServer()).get('/health').expect(200);
    await new Promise((resolve) => setImmediate(resolve));

    expect(app.get(NPlusOneDetector).trackedRequests).toBe(0);
  });
});

/**
 * A credential an API takes as a path segment never reaches storage.
 *
 * Telegram puts the bot token in the path, and Slack and Discord the webhook
 * secret. The HTTP client watcher records every call the application makes,
 * in `url` and again in `path`, and masking — which works from field names —
 * had nothing to go on. Driven through the module: a real `fetch` to a local
 * server under those paths, then a search of everything stored.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { CollectorService } from '../../core/collector.service';
import { STORAGE, StorageInterface } from '../../core/storage/storage.interface';
import { NestLensModule } from '../../nestlens.module';

const TELEGRAM = 'LEAKtelegramToken_0123456789';
const SLACK = 'LEAKslackSecret0123456789';
const DISCORD = 'LEAKdiscord-Token_0123';
const CUSTOM = 'leak0123456789abcdef0123456789ab';

describe('credentials in a URL path', () => {
  vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

  let app: INestApplication;
  let server: Server;
  let base: string;

  beforeAll(async () => {
    server = createServer((_req, res) => res.end('{}'));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const moduleRef = await Test.createTestingModule({
      imports: [
        NestLensModule.forRoot({
          watchers: { httpClient: true },
          security: { dataMasking: { sensitiveUrlPaths: [/\/ci-hooks\/([a-z0-9]{32})/] } },
        }),
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('are masked in every outgoing call stored', async () => {
    const paths = [
      `/bot123456:${TELEGRAM}/sendMessage?chat_id=1`,
      `/services/T0001/B0002/${SLACK}`,
      `/api/webhooks/987654/${DISCORD}`,
      `/ci-hooks/${CUSTOM}`,
    ];
    for (const path of paths) await (await fetch(`${base}${path}`)).text();

    const storage = app.get<StorageInterface>(STORAGE);
    const collector = app.get(CollectorService);
    let stored: unknown[] = [];
    await vi.waitFor(async () => {
      await collector.flush();
      stored = await storage.find({ type: 'http-client' });
      expect(stored).toHaveLength(paths.length);
    });

    const everything = JSON.stringify(stored);
    for (const secret of [TELEGRAM, SLACK, DISCORD, CUSTOM]) {
      expect(everything).not.toContain(secret);
    }
    expect(everything).toContain('/bot123456:***REDACTED***/sendMessage');
  });
});

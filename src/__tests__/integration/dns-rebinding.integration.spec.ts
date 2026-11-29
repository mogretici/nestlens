/**
 * A page on another site cannot reach a NestLens on a developer's localhost
 * by rebinding its own name to 127.0.0.1.
 *
 * DNS rebinding: `rebind.attacker.example:3000` first resolves to the
 * attacker's server, which serves a page, and then to `127.0.0.1`. The page's
 * requests to its own origin now reach the developer's application. To the
 * browser they are same-origin, so `Sec-Fetch-Site: same-origin` and an
 * `Origin` equal to `Host` pass SameOriginGuard, and the socket address is
 * loopback, so `allowedIps: ['127.0.0.1']` passes too. What the browser cannot
 * change is the `Host` header: it is the attacker's name. Over a loopback
 * connection NestLens now answers only a loopback name, or one the
 * application lists in `authorization.allowedHosts`.
 *
 * Real sockets on both HTTP adapters, mounted on the application and on a
 * listener of NestLens's own. The non-loopback side is in the guard's unit
 * spec, as a test cannot make a loopback connection arrive anywhere else.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { INestApplication, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ExpressAdapter } from '@nestjs/platform-express';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import type { AddressInfo } from 'net';
import request from 'supertest';
import { NestLensModule } from '../../nestlens.module';
import { NestLensConfig } from '../../nestlens.config';
import { NestLensDashboardServer } from '../../api/dashboard-server';

type Platform = 'express' | 'fastify';
type Mount = 'mounted on the application' | 'on a listener of its own';

const API = '/nestlens/__nestlens__/api';

async function boot(config: NestLensConfig, platform: Platform): Promise<INestApplication> {
  @Module({ imports: [NestLensModule.forRoot(config)] })
  class AppModule {}

  const adapter = platform === 'express' ? new ExpressAdapter() : new FastifyAdapter();
  const app = await NestFactory.create(AppModule, adapter, { logger: false, abortOnError: false });
  await app.listen(0, '127.0.0.1');
  return app;
}

/** What a rebound page's own same-origin request carries. */
const rebound = { 'Sec-Fetch-Site': 'same-origin', Origin: 'http://rebind.attacker.example:3000' };

describe.each<Platform>(['express', 'fastify'])('DNS rebinding on %s', (platform) => {
  describe.each<Mount>(['mounted on the application', 'on a listener of its own'])(
    '%s',
    (mount) => {
      vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

      let app: INestApplication;
      let target: Parameters<typeof request>[0];

      beforeAll(async () => {
        const server = mount === 'on a listener of its own';
        app = await boot(
          {
            authorization: { allowedIps: ['127.0.0.1'], allowedHosts: ['dev.myapp.test'] },
            ...(server ? { server: { host: '127.0.0.1', port: 0 } } : {}),
          },
          platform,
        );
        target = server
          ? `http://127.0.0.1:${(app.get(NestLensDashboardServer).address() as AddressInfo).port}`
          : app.getHttpServer();
      });

      afterAll(async () => {
        await app?.close();
      });

      it('refuses a read under the attacker’s name', async () => {
        const response = await request(target)
          .get(`${API}/entries`)
          .set('Host', 'rebind.attacker.example:3000')
          .set(rebound);

        expect(response.status).toBe(403);
      });

      it('refuses the dashboard page under the attacker’s name', async () => {
        const response = await request(target)
          .get('/nestlens')
          .set('Host', 'rebind.attacker.example:3000')
          .set(rebound);

        expect(response.status).toBe(403);
      });

      it('refuses a write under the attacker’s name', async () => {
        const response = await request(target)
          .post(`${API}/recording/pause`)
          .set('Host', 'rebind.attacker.example:3000')
          .set(rebound);

        expect(response.status).toBe(403);
      });

      it.each([
        'localhost:3000',
        'localhost',
        'app.localhost:3000',
        '127.0.0.1:3000',
        '[::1]:3000',
      ])('answers under the loopback name %s', async (host) => {
        const response = await request(target).get(`${API}/entries`).set('Host', host);

        expect(response.status).toBe(200);
      });

      it('answers under a name listed in allowedHosts, in any case and with any port', async () => {
        const response = await request(target)
          .get(`${API}/entries`)
          .set('Host', 'Dev.MyApp.test:8443');

        expect(response.status).toBe(200);
      });
    },
  );
});

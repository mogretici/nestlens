/**
 * A webhook's recipient is where it was sent.
 *
 * The documented shape is `sendWebhook({ url, data })`, and the watcher looked
 * for the recipient in `to`, `recipient`, `recipients` and `email` only, so
 * every webhook was recorded as sent to `unknown`. It reads `url` now — and
 * keeps only its origin, since a webhook URL often carries its secret in the
 * path or the query (`https://hooks.slack.com/services/T…/B…/<token>`).
 *
 * Following AAA (Arrange-Act-Assert).
 */
import { describe, it, expect, vi } from 'vitest';
import type { Mocked } from 'vitest';
import { Test } from '@nestjs/testing';
import { CollectorService } from '../../core/collector.service';
import { NESTLENS_CONFIG } from '../../nestlens.config';
import {
  NESTLENS_NOTIFICATION_SERVICE,
  NotificationWatcher,
} from '../../watchers/notification.watcher';
import type { NotificationEntry } from '../../types';

const recipientOf = async (url: string): Promise<NotificationEntry['payload']['recipient']> => {
  const collector = { collect: vi.fn() } as unknown as Mocked<CollectorService>;
  const service = { sendWebhook: async (_options: { url: string; data: unknown }) => undefined };
  const moduleRef = await Test.createTestingModule({
    providers: [
      NotificationWatcher,
      { provide: CollectorService, useValue: collector },
      { provide: NESTLENS_CONFIG, useValue: { watchers: { notification: true } } },
      { provide: NESTLENS_NOTIFICATION_SERVICE, useValue: service },
    ],
  }).compile();
  moduleRef.get(NotificationWatcher).onModuleInit();

  await service.sendWebhook({ url, data: { event: 'order.shipped' } });

  return (collector.collect.mock.calls[0][1] as NotificationEntry['payload']).recipient;
};

describe('a webhook notification', () => {
  it('is recorded as sent to the origin of its URL', async () => {
    expect(await recipientOf('https://hooks.example.com/services/T000/B000/s3cr3t?sig=1')).toBe(
      'https://hooks.example.com/***',
    );
  });

  it('keeps a port, which is part of where it went', async () => {
    expect(await recipientOf('http://127.0.0.1:3000/webhooks/order-events')).toBe(
      'http://127.0.0.1:3000/***',
    );
  });

  it('masks a URL it cannot read like any other recipient', async () => {
    expect(await recipientOf('/webhooks/order-events')).toBe('/***');
  });
});

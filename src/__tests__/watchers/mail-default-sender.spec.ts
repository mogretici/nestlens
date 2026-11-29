/**
 * A mail's sender is recorded when it comes from the mailer's defaults.
 *
 * Nodemailer takes a default sender as `createTransport(transport, { from })`,
 * and `@nestjs-modules/mailer` passes its `defaults` there. A mail sent
 * without `from` is sent from that address, but the watcher recorded the
 * options as passed, so every such mail said `from: null`. The defaults are
 * read where each keeps them: nodemailer's transporter on `_defaults`,
 * `MailerService` on `mailerOptions.defaults` — measured on nodemailer 10.6
 * and @nestjs-modules/mailer 4.0. An address object is written the way a
 * header writes it.
 *
 * Following AAA (Arrange-Act-Assert).
 */
import { describe, it, expect, vi } from 'vitest';
import type { Mocked } from 'vitest';
import { Test } from '@nestjs/testing';
import { CollectorService } from '../../core/collector.service';
import { NESTLENS_CONFIG } from '../../nestlens.config';
import { MailWatcher, NESTLENS_MAILER_SERVICE } from '../../watchers/mail.watcher';
import type { MailEntry } from '../../types';

const fromOf = async (
  mailer: Record<string, unknown> & { sendMail: (options: object) => Promise<unknown> },
  options: Record<string, unknown> = {},
): Promise<string | undefined> => {
  const collector = { collect: vi.fn() } as unknown as Mocked<CollectorService>;
  const moduleRef = await Test.createTestingModule({
    providers: [
      MailWatcher,
      { provide: CollectorService, useValue: collector },
      { provide: NESTLENS_CONFIG, useValue: { watchers: { mail: true } } },
      { provide: NESTLENS_MAILER_SERVICE, useValue: mailer },
    ],
  }).compile();
  moduleRef.get(MailWatcher).onModuleInit();

  await mailer.sendMail({ to: 'bob@example.com', subject: 'Hi', ...options });

  return (collector.collect.mock.calls[0][1] as MailEntry['payload']).from;
};

const send = async (): Promise<unknown> => ({ messageId: '<1@example.com>' });

describe('the sender of a mail', () => {
  it("is the nodemailer transporter's default when the mail names none", async () => {
    const transporter = { _defaults: { from: '"Shop" <shop@example.com>' }, sendMail: send };

    expect(await fromOf(transporter)).toBe('"Shop" <shop@example.com>');
  });

  it("is MailerService's default when the mail names none", async () => {
    const mailerService = {
      mailerOptions: { defaults: { from: 'noreply@example.com' } },
      sendMail: send,
    };

    expect(await fromOf(mailerService)).toBe('noreply@example.com');
  });

  it("is the mail's own when it names one", async () => {
    const transporter = { _defaults: { from: 'shop@example.com' }, sendMail: send };

    expect(await fromOf(transporter, { from: 'billing@example.com' })).toBe('billing@example.com');
  });

  it('is written as a header writes it when given as an address object', async () => {
    const transporter = {
      _defaults: { from: { name: 'Shop', address: 'shop@example.com' } },
      sendMail: send,
    };

    expect(await fromOf(transporter)).toBe('"Shop" <shop@example.com>');
  });

  it('is absent when neither the mail nor the mailer names one', async () => {
    expect(await fromOf({ sendMail: send })).toBeUndefined();
  });
});

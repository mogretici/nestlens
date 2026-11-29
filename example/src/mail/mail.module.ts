import { Global, Module } from '@nestjs/common';
import { NESTLENS_MAILER_SERVICE } from 'nestlens';
import { createTransport } from 'nodemailer';
import { MAILER, MailService } from './mail.service';

/**
 * A nodemailer transporter that delivers nowhere.
 *
 * `jsonTransport` builds the whole message — headers, envelope, body — and
 * hands it back as JSON instead of opening a connection, so nothing leaves the
 * machine and no SMTP server is needed in CI. The mail watcher wraps
 * `sendMail()` on the transporter handed to it, which is the same call an
 * application with a real SMTP transport makes.
 */
@Global()
@Module({
  providers: [
    {
      provide: MAILER,
      useFactory: () =>
        createTransport(
          { jsonTransport: true },
          { from: '"NestLens Example" <shop@example.com>' },
        ),
    },
    { provide: NESTLENS_MAILER_SERVICE, useExisting: MAILER },
    MailService,
  ],
  exports: [MAILER, MailService],
})
export class MailModule {}

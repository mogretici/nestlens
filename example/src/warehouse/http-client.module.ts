import { Global, Module } from '@nestjs/common';
import { HttpModule, HttpService } from '@nestjs/axios';
import { NESTLENS_HTTP_CLIENT } from 'nestlens';
import { SelfUrl } from './self-url';

/**
 * The application's one `HttpService`, handed to the HTTP client watcher.
 *
 * Global so every module calls out through the same axios instance — the one
 * NestLens has its interceptors on.
 */
@Global()
@Module({
  imports: [HttpModule.register({ timeout: 5_000 })],
  providers: [
    SelfUrl,
    { provide: NESTLENS_HTTP_CLIENT, useExisting: HttpService },
  ],
  exports: [HttpModule, SelfUrl],
})
export class HttpClientModule {}

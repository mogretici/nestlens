import { Injectable, NestMiddleware, Optional } from '@nestjs/common';
import { NestLensRequest } from '../types';
import { NPlusOneDetector } from '../watchers/query/n-plus-one-detector';
import { newRequestId, runInRequestContext } from './request-context';

interface Closable {
  once?(event: 'close', listener: () => void): unknown;
}

/**
 * Opens a request context around everything the application does for a request.
 *
 * Runs before guards, interceptors and the handler, so an entry recorded by any
 * watcher — a query, a cache read, an outgoing HTTP call — can be attributed to
 * the request that caused it without being handed one.
 *
 * The id is also written onto the request object, which is where the request and
 * exception watchers already look for it, so both halves agree on one id per
 * request.
 */
@Injectable()
export class RequestContextMiddleware implements NestMiddleware {
  constructor(@Optional() private readonly nPlusOne?: NPlusOneDetector) {}

  use(request: NestLensRequest, response: Closable, next: () => void): void {
    const requestId = request.nestlensRequestId ?? newRequestId();
    request.nestlensRequestId = requestId;

    // Once the response is done, the request's N+1 count is let go. The
    // request watcher reads it first when it records the request; a request
    // it does not record — an ignored path, NestLens's own API, one a guard
    // turned away — was followed until the bounded list pushed it out, and
    // pushed out requests still in flight with it.
    response.once?.('close', () => {
      setImmediate(() => this.nPlusOne?.finish(requestId));
    });

    runInRequestContext(requestId, next);
  }
}

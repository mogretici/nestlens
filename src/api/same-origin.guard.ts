import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { ErrorCode } from './constants/error-codes';
import { NestLensApiException } from './exceptions/nestlens-api.exception';

interface HeaderBag {
  headers: Record<string, string | string[] | undefined>;
}

const header = (request: HeaderBag, name: string): string | undefined => {
  const value = request.headers[name];
  return Array.isArray(value) ? value[0] : value;
};

/** The media type, without parameters, lower-cased. */
const mediaType = (contentType: string | undefined): string =>
  (contentType ?? '').split(';')[0].trim().toLowerCase();

/**
 * Refuses a request another site's page could have made a browser send.
 *
 * The dashboard's API is same-origin JSON, and the guard in front of it often
 * passes a browser on its own: an IP whitelist of `127.0.0.1`, a `canAccess`
 * that reads a session cookie. A page on any other site can then make that
 * browser POST, and for an endpoint that runs the application's code again
 * that is a request forgery with real effects. Three checks close it, each
 * enough on its own in some browser and none needing a token:
 *
 * - The body has to be `application/json`. The content types a page may send
 *   without asking — a form's `application/x-www-form-urlencoded`,
 *   `multipart/form-data`, `text/plain` — are refused with a 415, and JSON from
 *   another origin needs a CORS preflight the application has to approve.
 * - `Sec-Fetch-Site`, which every current browser sends and a page cannot set,
 *   has to be `same-origin` or `none` (typed into the address bar, a tool).
 * - Without it, from an older browser, an `Origin` has to be the host the
 *   request came to. `null` — a sandboxed frame, a `data:` URL — is refused.
 *
 * A caller that sends neither header is not a browser: `curl`, a script, the
 * MCP server. Those are what the guard before this one is for.
 */
@Injectable()
export class SameOriginGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<HeaderBag>();

    if (mediaType(header(request, 'content-type')) !== 'application/json') {
      throw new NestLensApiException(
        ErrorCode.UNSUPPORTED_MEDIA_TYPE,
        'This endpoint takes a JSON body, sent with Content-Type: application/json',
      );
    }

    const site = header(request, 'sec-fetch-site');
    if (site !== undefined) {
      if (site === 'same-origin' || site === 'none') return true;
      throw new ForbiddenException('Refused: the request came from another site');
    }

    const origin = header(request, 'origin');
    if (origin === undefined) return true;

    let originHost: string;
    try {
      originHost = new URL(origin).host;
    } catch {
      throw new ForbiddenException('Refused: the request came from an opaque origin');
    }

    if (originHost.length === 0 || originHost !== header(request, 'host')) {
      throw new ForbiddenException('Refused: the request came from another origin');
    }

    return true;
  }
}

import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { ErrorCode } from './constants/error-codes';
import { NestLensApiException } from './exceptions/nestlens-api.exception';

interface HeaderBag {
  method?: string;
  headers: Record<string, string | string[] | undefined>;
}

/** Methods a cross-site page can trigger and that change nothing here. */
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** Whether the request carries a body, by the headers that announce one. */
const hasBody = (request: HeaderBag): boolean =>
  Number(header(request, 'content-length') ?? 0) > 0 ||
  header(request, 'transfer-encoding') !== undefined;

const header = (request: HeaderBag, name: string): string | undefined => {
  const value = request.headers[name];
  return Array.isArray(value) ? value[0] : value;
};

/** The media type, without parameters, lower-cased. */
const mediaType = (contentType: string | undefined): string =>
  (contentType ?? '').split(';')[0].trim().toLowerCase();

/**
 * Refuses a state-changing request another site's page could have made a
 * browser send.
 *
 * The dashboard's API is same-origin JSON, and the guard in front of it often
 * passes a browser on its own: an IP whitelist of `127.0.0.1`, a `canAccess`
 * that reads a session cookie. A page on any other site can then make that
 * browser POST — `<form method="post">` needs no script and no preflight — and
 * pause recording, run pruning, delete every entry or replay a request; with
 * `app.enableCors()` a cross-site `fetch` reaches DELETE and PATCH as well.
 * Every API controller carries this guard, and `GET`, `HEAD` and `OPTIONS`
 * pass it untouched. For the rest, three checks close it, each enough on its
 * own in some browser and none needing a token:
 *
 * - A body has to be `application/json`, and a request without one may not
 *   name another type. The content types a page may send without asking — a
 *   form's `application/x-www-form-urlencoded`, `multipart/form-data`,
 *   `text/plain` — are refused with a 415, and JSON from another origin needs
 *   a CORS preflight the application has to approve. A bodyless call that
 *   names no type — the dashboard's, `curl -X POST`, nestlens-mcp's — passes
 *   on to the origin checks.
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
    if (SAFE_METHODS.has((request.method ?? 'GET').toUpperCase())) return true;

    const type = mediaType(header(request, 'content-type'));
    if (type === '' ? hasBody(request) : type !== 'application/json') {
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

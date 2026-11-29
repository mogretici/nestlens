import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { SameOriginGuard } from './same-origin.guard';

/**
 * SameOriginGuard's origin checks, for a `GET` that reaches the application.
 *
 * SameOriginGuard lets every `GET` through: a `GET` changes nothing. A query
 * plan does not change anything either, but it runs a statement on the
 * application's database, and a page on another site could make a browser the
 * guard lets in ask for one in a loop. So this route takes the checks a
 * state-changing one does — `Sec-Fetch-Site` must be `same-origin` or `none`,
 * an `Origin` must be the host — by handing SameOriginGuard the request as a
 * bodyless `POST`, which keeps the rules in one place. A request with neither
 * header, a script's or nestlens-mcp's, passes as before.
 */
@Injectable()
export class SameOriginReadGuard implements CanActivate {
  private readonly checks = new SameOriginGuard();

  canActivate(context: ExecutionContext): boolean {
    const http = context.switchToHttp();
    const request = http.getRequest<object>();
    const asWrite = new Proxy(request, {
      get: (target, property) =>
        property === 'method' ? 'POST' : (Reflect.get(target, property) as unknown),
    });

    return this.checks.canActivate({
      ...context,
      switchToHttp: () => ({ ...http, getRequest: () => asWrite }),
    } as unknown as ExecutionContext);
  }
}

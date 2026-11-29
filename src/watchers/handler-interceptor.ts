import { CallHandler, NestInterceptor } from '@nestjs/common';
import { DiscoveryService } from '@nestjs/core';
import { Observable } from 'rxjs';
import { INTERCEPTORS_METADATA_KEY } from '../core/nest-metadata-keys';
import { runInRequestContext } from '../core/request-context';

type Method = (...args: unknown[]) => unknown;

/** The classes the application registered, as written: a factory or a value provider has none. */
const classesOf = (wrappers: { metatype?: unknown; inject?: unknown }[]): Set<object> =>
  new Set(
    wrappers
      .filter(({ metatype, inject }) => typeof metatype === 'function' && !inject)
      .map(({ metatype }) => metatype as object),
  );

export const controllerClasses = (discovery: DiscoveryService): Set<object> =>
  classesOf(discovery.getControllers());

export const providerClasses = (discovery: DiscoveryService): Set<object> =>
  classesOf(discovery.getProviders());

/**
 * Every method of these classes, inherited ones included, that carries `key`.
 *
 * A set of functions rather than of names: a controller extending another
 * shares its handlers, and Nest reads the metadata from the function itself.
 */
export const methodsMarkedWith = (classes: Iterable<object>, key: string): Set<Method> => {
  const found = new Set<Method>();

  for (const type of classes) {
    for (
      let prototype = (type as { prototype?: object }).prototype;
      prototype && prototype !== Object.prototype;
      prototype = Object.getPrototypeOf(prototype) as object
    ) {
      for (const name of Object.getOwnPropertyNames(prototype)) {
        if (name === 'constructor') continue;
        const method = Object.getOwnPropertyDescriptor(prototype, name)?.value as unknown;
        if (typeof method === 'function' && Reflect.hasMetadata(key, method)) {
          found.add(method as Method);
        }
      }
    }
  }

  return found;
};

/**
 * Binds an interceptor to each method, as `@UseInterceptors(interceptor)` on
 * the method would, innermost of the ones it has; the function returned
 * unbinds it.
 *
 * Done this way because the global interceptors are not reliably there for a
 * message handler. A hybrid application's microservice gets them only when it
 * was connected with `inheritAppConfig: true`, which is off by default, and
 * it builds its handlers inside `connectMicroservice()` — before any lifecycle
 * hook runs. So the binding is written while the providers are being created,
 * which is ahead of every `connectMicroservice()` and `listen()`, and it is
 * read by Nest exactly where it reads the application's own decorators: a
 * standalone microservice, a hybrid one with or without `inheritAppConfig`,
 * and a gateway on either Socket.IO or `ws` all get it.
 *
 * Bound as an instance, as `@UseInterceptors(new X())` is, because an
 * interceptor named by class is looked up among the providers Nest found while
 * scanning, and that is over by now. The metadata belongs to the class, which
 * outlives the application: an application that closes takes its interceptor
 * off again, so the next one in the process — a test suite booting the same
 * module again — does not call a watcher whose collector has gone.
 */
export const bindInterceptor = (
  methods: Iterable<Method>,
  interceptor: NestInterceptor,
): (() => void) => {
  const bound = [...methods];

  for (const method of bound) {
    const current = (Reflect.getMetadata(INTERCEPTORS_METADATA_KEY, method) as unknown[]) ?? [];
    Reflect.defineMetadata(INTERCEPTORS_METADATA_KEY, [...current, interceptor], method);
  }

  return () => {
    for (const method of bound) {
      const current = (Reflect.getMetadata(INTERCEPTORS_METADATA_KEY, method) as unknown[]) ?? [];
      const rest = current.filter((item) => item !== interceptor);

      if (rest.length > 0) Reflect.defineMetadata(INTERCEPTORS_METADATA_KEY, rest, method);
      else Reflect.deleteMetadata(INTERCEPTORS_METADATA_KEY, method);
    }
    bound.length = 0;
  };
};

/**
 * The rest of the chain — the inner interceptors, the pipes and the handler —
 * run in a request context of its own.
 *
 * Both halves are inside it on purpose. NestJS 10 and later bind the chain to
 * the async context `handle()` is called in; NestJS 9 starts it with a plain
 * `defer()`, when it is subscribed to, which is after this interceptor has
 * returned. Measured on 9.4.3: with `handle()` alone in the context, a query
 * the handler ran carried no request id.
 */
export const inRequestContext = (requestId: string, next: CallHandler): Observable<unknown> =>
  new Observable((subscriber) =>
    runInRequestContext(requestId, () => next.handle().subscribe(subscriber)),
  );

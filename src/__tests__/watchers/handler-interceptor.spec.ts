/**
 * Binding an interceptor to an application's handlers, and taking it off again.
 *
 * The metadata belongs to the application's classes, so whatever is written
 * there has to leave the application's own decorators exactly as they were.
 */
import { describe, expect, it } from 'vitest';
import { CallHandler, ExecutionContext, NestInterceptor, UseInterceptors } from '@nestjs/common';
import { MessagePattern } from '@nestjs/microservices';
import { Observable } from 'rxjs';
import {
  INTERCEPTORS_METADATA_KEY,
  PATTERN_HANDLER_METADATA_KEY,
} from '../../core/nest-metadata-keys';
import { bindInterceptor, methodsMarkedWith } from '../../watchers/handler-interceptor';

class Passing implements NestInterceptor {
  intercept(_context: ExecutionContext, next: CallHandler): Observable<unknown> {
    return next.handle();
  }
}

const own = new Passing();

class BaseController {
  @MessagePattern('inherited')
  inherited(): void {}
}

class OrdersController extends BaseController {
  @UseInterceptors(own)
  @MessagePattern('own')
  withOwn(): void {}

  unmarked(): void {}
}

/** A second controller sharing the base's handler. */
class RefundsController extends BaseController {}

const interceptorsOf = (method: object): unknown =>
  Reflect.getMetadata(INTERCEPTORS_METADATA_KEY, method);

describe('methodsMarkedWith', () => {
  it("finds a class's handlers, inherited ones included, once each", () => {
    const found = methodsMarkedWith(
      [OrdersController, RefundsController],
      PATTERN_HANDLER_METADATA_KEY,
    );

    expect([...found].map((method) => method.name).sort()).toEqual(['inherited', 'withOwn']);
  });
});

describe('bindInterceptor', () => {
  it('binds innermost, and gives back exactly what the application had', () => {
    const watcher = new Passing();
    const methods = methodsMarkedWith([OrdersController], PATTERN_HANDLER_METADATA_KEY);

    const unbind = bindInterceptor(methods, watcher);

    expect(interceptorsOf(OrdersController.prototype.withOwn)).toEqual([own, watcher]);
    expect(interceptorsOf(BaseController.prototype.inherited)).toEqual([watcher]);
    expect(interceptorsOf(OrdersController.prototype.unmarked)).toBeUndefined();

    unbind();

    expect(interceptorsOf(OrdersController.prototype.withOwn)).toEqual([own]);
    expect(interceptorsOf(BaseController.prototype.inherited)).toBeUndefined();
  });

  it('takes off only its own, when two applications are bound at once', () => {
    const first = new Passing();
    const second = new Passing();
    const methods = () => methodsMarkedWith([BaseController], PATTERN_HANDLER_METADATA_KEY);

    const unbindFirst = bindInterceptor(methods(), first);
    const unbindSecond = bindInterceptor(methods(), second);
    unbindFirst();

    expect(interceptorsOf(BaseController.prototype.inherited)).toEqual([second]);

    unbindSecond();
    unbindSecond();
    expect(interceptorsOf(BaseController.prototype.inherited)).toBeUndefined();
  });
});

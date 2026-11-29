/**
 * No route that changes something is reachable without SameOriginGuard.
 *
 * The cross-site check is a guard a route has to carry, and a route added
 * later without it would take a form posted from any page. So every handler
 * of every NestLens controller is read from Nest's own metadata: one whose
 * method is not GET has to have the guard, on itself or on its controller.
 */
import { describe, it, expect } from 'vitest';
import 'reflect-metadata';
import { RequestMethod } from '@nestjs/common';
import { GUARDS_METADATA, METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { NestLensApiController } from '../../api/api.controller';
import { DashboardController } from '../../api/dashboard.controller';
import { ReplayController } from '../../api/replay.controller';
import { SameOriginGuard } from '../../api/same-origin.guard';
import { NestLensStreamController } from '../../api/stream.controller';
import { TagController } from '../../api/tag.controller';
import { WatcherStatusController } from '../../api/watcher-status.controller';

const CONTROLLERS = [
  NestLensApiController,
  TagController,
  WatcherStatusController,
  ReplayController,
  NestLensStreamController,
  DashboardController,
];

const guardsOf = (target: object): unknown[] =>
  (Reflect.getMetadata(GUARDS_METADATA, target) as unknown[] | undefined) ?? [];

const routes = CONTROLLERS.flatMap((controller) =>
  Object.getOwnPropertyNames(controller.prototype)
    .filter((name) => name !== 'constructor')
    .map((name) => {
      const handler = (controller.prototype as unknown as Record<string, unknown>)[name];
      if (
        typeof handler !== 'function' ||
        Reflect.getMetadata(PATH_METADATA, handler) === undefined
      ) {
        return undefined;
      }
      const method = Reflect.getMetadata(METHOD_METADATA, handler) as RequestMethod;
      return {
        route: `${controller.name}.${name}`,
        method,
        guarded: [...guardsOf(controller), ...guardsOf(handler)].includes(SameOriginGuard),
      };
    })
    .filter((route): route is NonNullable<typeof route> => route !== undefined),
);

describe('state-changing routes', () => {
  it('finds the routes, the ones that change something included', () => {
    expect(routes.length).toBeGreaterThan(30);
    expect(
      routes.filter(({ method }) => method !== RequestMethod.GET).length,
    ).toBeGreaterThanOrEqual(11);
  });

  it('are each behind SameOriginGuard', () => {
    const open = routes
      .filter(({ method, guarded }) => method !== RequestMethod.GET && !guarded)
      .map(({ route }) => route);

    expect(open).toEqual([]);
  });
});

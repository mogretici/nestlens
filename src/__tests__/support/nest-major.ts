/**
 * The installed NestJS major, for suites that need a release of it.
 *
 * The compatibility matrix installs NestJS 9 to 12 over the repository's own
 * devDependencies, which stay on the NestJS 12 line. nestjs-pino 5 and
 * nest-winston 2 admit NestJS 11 and 12 only, so on the 9 and 10 rows their
 * suites skip and say why, rather than failing on a pairing no application
 * has. What they cover is covered on every row that can run it.
 */
import { describe, it } from 'vitest';

const { version } = require('@nestjs/common/package.json') as { version: string };

export const nestMajor = Number(version.split('.')[0]);

/** NestJS 10 added `fatal`, to `Logger` and to `ConsoleLogger`. */
export const itWithFatal: ReturnType<typeof it.skipIf> = it.skipIf(nestMajor < 10);

/** `describe` where nestjs-pino 5 and nest-winston 2 run: NestJS 11 and later. */
export const describeOnNest11: ReturnType<typeof describe.skipIf> = describe.skipIf(nestMajor < 11);

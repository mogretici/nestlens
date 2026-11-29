/**
 * The trace an entry carries, as the API serves it: a filter that finds every
 * entry of one trace, and the link to it on the entry's own response — which
 * is what the dashboard renders and what an agent reads through MCP.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import 'reflect-metadata';
import { ArgumentMetadata, BadRequestException } from '@nestjs/common';
import { NestLensApiController } from '../../api/api.controller';
import { CursorQueryDto } from '../../api/dto';
import { NestLensValidationPipe } from '../../api/pipes/nestlens-validation.pipe';
import { buildToolManifest } from '../../api/tools';
import { CollectorService } from '../../core/collector.service';
import { PruningService } from '../../core/pruning.service';
import { MemoryStorage } from '../../core/storage/memory.storage';
import { NestLensConfig } from '../../nestlens.config';
import { Entry } from '../../types';

const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';
const OTHER = '0af7651916cd43dd8448eb211c80319c';
const SPAN = '00f067aa0ba902b7';

const pipe = new NestLensValidationPipe();
const asQuery = async (value: Record<string, string>): Promise<CursorQueryDto> =>
  (await pipe.transform(value, {
    type: 'query',
    metatype: CursorQueryDto,
  } as ArgumentMetadata)) as CursorQueryDto;

let storage: MemoryStorage;
const controllerWith = (config: NestLensConfig = {}) =>
  new NestLensApiController(
    storage,
    config,
    {} as PruningService,
    { getRecordingStatus: vi.fn() } as unknown as CollectorService,
  );

const save = (entry: Omit<Entry, 'createdAt'>): Promise<Entry> =>
  storage.save({ ...entry, createdAt: new Date().toISOString() } as Entry);

beforeEach(async () => {
  storage = new MemoryStorage();
  await storage.initialize();
});

afterEach(async () => {
  await storage.close();
});

describe('GET entries/cursor?traceId=', () => {
  it('returns every type recorded in the trace, and nothing from another', async () => {
    await save({ type: 'log', payload: { level: 'log', message: 'in', traceId: TRACE } });
    await save({
      type: 'query',
      payload: { query: 'SELECT 1', duration: 1, slow: false, traceId: TRACE },
    });
    await save({ type: 'log', payload: { level: 'log', message: 'other', traceId: OTHER } });
    await save({ type: 'log', payload: { level: 'log', message: 'untraced' } });

    const query = await asQuery({ traceId: TRACE });
    const result = await controllerWith().getEntriesWithCursor(query);

    expect(result.data.map((entry) => entry.type).sort()).toEqual(['log', 'query']);
  });

  it('takes an id written in capitals, as some backends display it', async () => {
    const query = await asQuery({ traceId: TRACE.toUpperCase() });

    expect(query.toFilters()).toEqual({ traceId: TRACE });
  });

  it.each(['not-a-trace', TRACE.slice(1), `${TRACE}0`, `${TRACE.slice(1)}g`])(
    'refuses %s, which no trace has',
    async (traceId) => {
      await expect(asQuery({ traceId })).rejects.toThrow(BadRequestException);
    },
  );

  it('is a parameter of the cursor tool, so an agent can follow a trace', () => {
    const manifest = buildToolManifest([NestLensApiController]);
    const cursor = manifest.tools.find((tool) => tool.name === 'get_entries_with_cursor');

    expect(cursor?.parameters.map((parameter) => parameter.name)).toEqual(
      expect.arrayContaining(['traceId']),
    );
    expect(cursor?.description).toContain('traceId');
  });
});

describe('GET entries/:id', () => {
  const template = 'https://grafana.example.com/explore?traceId={traceId}&spanId={spanId}';

  it("links to the entry's trace when a traceUrl is configured", async () => {
    const saved = await save({
      type: 'log',
      payload: { level: 'log', message: 'm', traceId: TRACE, spanId: SPAN },
    });

    const response = await controllerWith({ openTelemetry: { traceUrl: template } }).getEntry(
      saved.id as number,
    );

    expect(response).toMatchObject({
      traceUrl: `https://grafana.example.com/explore?traceId=${TRACE}&spanId=${SPAN}`,
    });
  });

  it('says nothing of a link without a template, or for an entry with no trace', async () => {
    const traced = await save({
      type: 'log',
      payload: { level: 'log', message: 'm', traceId: TRACE },
    });
    const untraced = await save({ type: 'log', payload: { level: 'log', message: 'm' } });

    expect(await controllerWith().getEntry(traced.id as number)).not.toHaveProperty('traceUrl');
    expect(
      await controllerWith({ openTelemetry: { traceUrl: template } }).getEntry(
        untraced.id as number,
      ),
    ).not.toHaveProperty('traceUrl');
  });

  it('makes no link with correlation switched off', async () => {
    const saved = await save({
      type: 'log',
      payload: { level: 'log', message: 'm', traceId: TRACE },
    });

    const response = await controllerWith({
      openTelemetry: { enabled: false, traceUrl: template },
    }).getEntry(saved.id as number);

    expect(response).not.toHaveProperty('traceUrl');
  });
});

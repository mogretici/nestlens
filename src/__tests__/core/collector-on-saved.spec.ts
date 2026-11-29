/**
 * Telling a watcher the id its entry was saved under.
 *
 * An entry is buffered and written up to a second later, and only then has an
 * id. N+1 detection decides about a query after earlier runs of it have been
 * recorded, and tags those runs by id, so it needs to hear each id once the
 * entry is saved — and nothing when the entry is never saved.
 */
import { afterEach, describe, it, expect, vi } from 'vitest';
import { Logger } from '@nestjs/common';
import { CollectorService } from '../../core/collector.service';
import { MemoryStorage } from '../../core/storage/memory.storage';
import { NestLensConfig } from '../../nestlens.config';
import { Entry } from '../../types';

const payload = (query: string) => ({ query, duration: 1, slow: false, source: 'typeorm' });

const collectors: CollectorService[] = [];
const collectorWith = (config: NestLensConfig = {}) => {
  const storage = new MemoryStorage();
  const collector = new CollectorService(storage, config);
  collectors.push(collector);
  return { collector, storage };
};

afterEach(async () => {
  await Promise.all(collectors.splice(0).map((collector) => collector.shutdown()));
});

describe('CollectorService.collect, onSaved', () => {
  it('is called with the id the entry was saved under', async () => {
    const { collector, storage } = collectorWith();
    const ids: number[] = [];

    await collector.collect('query', payload('select 1'), 'r1', (id) => ids.push(id));
    await collector.collect('query', payload('select 2'), 'r1');
    await collector.collect('query', payload('select 3'), 'r1', (id) => ids.push(id));
    await collector.flush();

    const saved = await storage.find({ type: 'query' });
    const byQuery = new Map(
      saved.map((entry: Entry) => [entry.payload as { query: string }, entry.id]),
    );
    const idOf = (query: string) =>
      [...byQuery].find(([entryPayload]) => entryPayload.query === query)?.[1];

    expect(ids).toEqual([idOf('select 1'), idOf('select 3')]);
  });

  it('is not called for an entry that is never saved', async () => {
    const dropped = vi.fn();
    const paused = collectorWith();
    paused.collector.pause();
    await paused.collector.collect('query', payload('select 1'), 'r1', dropped);

    const filtered = collectorWith({ filter: () => false });
    await filtered.collector.collect('query', payload('select 1'), 'r1', dropped);

    const batchDropped = collectorWith({ filterBatch: () => [] });
    await batchDropped.collector.collect('query', payload('select 1'), 'r1', dropped);
    await batchDropped.collector.flush();

    await paused.collector.flush();
    await filtered.collector.flush();

    expect(dropped).not.toHaveBeenCalled();
  });

  it('keeps the batch going when one throws', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { collector, storage } = collectorWith();
    const after = vi.fn();

    await collector.collect('query', payload('select 1'), 'r1', () => {
      throw new Error('boom');
    });
    await collector.collect('query', payload('select 2'), 'r1', after);
    await collector.flush();

    expect(after).toHaveBeenCalledTimes(1);
    expect(await storage.count('query')).toBe(2);
    warn.mockRestore();
  });
});

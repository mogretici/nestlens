/**
 * A wrapped batch method is recorded with the outcome it reported.
 *
 * The example's product import found two faults. A wrapped `process()` was
 * recorded `completed` whatever it returned, and its counts were read with
 * `r.processed || r.successful || r.success || totalItems`, so an import that
 * rejected every row — `{ processed: 0, failed: 2 }` — was recorded as two of
 * two processed, two failed, completed. The batch documentation promises
 * `completed` when nothing failed, `partial` when some did and `failed` when
 * all did, which is what `trackBatch()` already computed.
 *
 * Following AAA (Arrange-Act-Assert).
 */
import { describe, it, expect, vi } from 'vitest';
import type { Mocked } from 'vitest';
import { Test } from '@nestjs/testing';
import { CollectorService } from '../../core/collector.service';
import { NESTLENS_CONFIG } from '../../nestlens.config';
import { BatchWatcher, NESTLENS_BATCH_PROCESSOR } from '../../watchers/batch.watcher';
import type { BatchEntry } from '../../types';

type Payload = BatchEntry['payload'];

const recordOf = async (
  process: (name: string, items: unknown[], options?: unknown) => unknown,
  items: unknown[] = [1, 2, 3, 4],
): Promise<Payload> => {
  const collector = { collect: vi.fn() } as unknown as Mocked<CollectorService>;
  const processor = { process };
  const moduleRef = await Test.createTestingModule({
    providers: [
      BatchWatcher,
      { provide: CollectorService, useValue: collector },
      { provide: NESTLENS_CONFIG, useValue: { watchers: { batch: true } } },
      { provide: NESTLENS_BATCH_PROCESSOR, useValue: processor },
    ],
  }).compile();
  moduleRef.get(BatchWatcher).onModuleInit();

  try {
    await processor.process('import', items, { batchSize: 2 });
  } catch {
    // The failure is the caller's; what was recorded is the subject here.
  }

  expect(collector.collect).toHaveBeenCalledTimes(1);
  return collector.collect.mock.calls[0][1] as Payload;
};

const pick = ({ totalItems, processedItems, failedItems, status }: Payload) => ({
  totalItems,
  processedItems,
  failedItems,
  status,
});

describe('a wrapped batch method', () => {
  it('is completed when nothing failed', async () => {
    expect(pick(await recordOf(async () => ({ processed: 4, failed: 0 })))).toEqual({
      totalItems: 4,
      processedItems: 4,
      failedItems: 0,
      status: 'completed',
    });
  });

  it('is partial when some items failed', async () => {
    expect(pick(await recordOf(async () => ({ processed: 1, failed: 3 })))).toEqual({
      totalItems: 4,
      processedItems: 1,
      failedItems: 3,
      status: 'partial',
    });
  });

  it('is failed when none was processed, and says none was', async () => {
    expect(pick(await recordOf(async () => ({ processed: 0, failed: 4 })))).toEqual({
      totalItems: 4,
      processedItems: 0,
      failedItems: 4,
      status: 'failed',
    });
  });

  it('counts the errors it returned as failures when it gave no number', async () => {
    const payload = await recordOf(async () => ({ processed: 2, errors: ['a', 'b'] }));

    expect(pick(payload)).toEqual({
      totalItems: 4,
      processedItems: 2,
      failedItems: 2,
      status: 'partial',
    });
    expect(payload.errors).toEqual(['a', 'b']);
  });

  it('takes what was not reported failed as processed', async () => {
    expect(pick(await recordOf(async () => ({ failed: 1 })))).toEqual({
      totalItems: 4,
      processedItems: 3,
      failedItems: 1,
      status: 'partial',
    });
  });

  it('reads a synchronous result the same way', async () => {
    expect(pick(await recordOf(() => ({ successful: 0, failed: 4 })))).toMatchObject({
      processedItems: 0,
      status: 'failed',
    });
  });

  it('is failed, with every item, when it throws', async () => {
    const payload = await recordOf(async () => {
      throw new Error('disk full');
    });

    expect(pick(payload)).toEqual({
      totalItems: 4,
      processedItems: 0,
      failedItems: 4,
      status: 'failed',
    });
    expect(payload.errors).toEqual(['disk full']);
  });

  it('is completed with every item when it returns no counts', async () => {
    expect(pick(await recordOf(async () => undefined))).toEqual({
      totalItems: 4,
      processedItems: 4,
      failedItems: 0,
      status: 'completed',
    });
  });
});

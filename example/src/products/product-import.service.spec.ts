import { describe, expect, it, vi } from 'vitest';
import { QueryFailedError, type Repository } from 'typeorm';
import { ProductImportService } from './product-import.service';
import type { Product } from './product.entity';

const repository = (
  insert: (row: Partial<Product>) => Promise<unknown>,
): Repository<Product> => ({ insert }) as unknown as Repository<Product>;

describe('ProductImportService.process', () => {
  it('imports the valid rows and reports the rest with their reasons', async () => {
    const insert = vi.fn((row: Partial<Product>) =>
      row.name === 'Widget'
        ? Promise.reject(
            new QueryFailedError(
              'INSERT',
              [],
              new Error('UNIQUE constraint failed: products.name'),
            ),
          )
        : Promise.resolve({}),
    );
    const importer = new ProductImportService(repository(insert));

    const result = await importer.process(
      'product-import',
      [
        { name: 'Sprocket', price: 4.5, stock: 40 },
        { name: '', price: 1, stock: 1 },
        { name: 'Free', price: 0, stock: 1 },
        { name: 'Negative', price: 1, stock: -1 },
        { name: 'Widget', price: 2, stock: 2 },
      ],
      { batchSize: 5 },
    );

    expect(result).toEqual({
      processed: 1,
      failed: 4,
      errors: [
        'Row 2: name is required',
        'Row 3: price must be a positive number',
        'Row 4: stock must be a whole number, zero or more',
        'Row 5: UNIQUE constraint failed: products.name',
      ],
    });
    expect(insert).toHaveBeenCalledTimes(2);
  });

  it('lets a failure that is not the row’s fault stop the import', async () => {
    const importer = new ProductImportService(
      repository(() => Promise.reject(new Error('disk I/O error'))),
    );

    await expect(
      importer.process('product-import', [{ name: 'A', price: 1, stock: 1 }], {
        batchSize: 1,
      }),
    ).rejects.toThrow('disk I/O error');
  });
});

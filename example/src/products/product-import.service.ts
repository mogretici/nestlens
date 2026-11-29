import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { QueryFailedError, Repository } from 'typeorm';
import type { ProductImportRow } from './dto/import-products.input';
import { Product } from './product.entity';

export interface ImportResult {
  processed: number;
  failed: number;
  errors: string[];
}

/**
 * Imports product rows one by one, keeping the good ones.
 *
 * Handed to the batch watcher, which wraps `process(name, items, options)` and
 * reads the counts from what it returns.
 */
@Injectable()
export class ProductImportService {
  private readonly logger = new Logger(ProductImportService.name);

  constructor(
    @InjectRepository(Product) private readonly products: Repository<Product>,
  ) {}

  async process(
    name: string,
    rows: ProductImportRow[],
    options: { batchSize: number },
  ): Promise<ImportResult> {
    const result: ImportResult = { processed: 0, failed: 0, errors: [] };

    for (const [index, row] of rows.entries()) {
      const problem = invalid(row);
      if (problem) {
        result.failed += 1;
        result.errors.push(`Row ${index + 1}: ${problem}`);
        continue;
      }

      try {
        await this.products.insert({
          name: row.name as string,
          price: row.price as number,
          stock: row.stock as number,
          category: typeof row.category === 'string' ? row.category : null,
        });
        result.processed += 1;
      } catch (error) {
        if (!(error instanceof QueryFailedError)) throw error;
        result.failed += 1;
        result.errors.push(`Row ${index + 1}: ${error.message}`);
      }
    }

    this.logger.log(
      `${name}: ${result.processed} imported, ${result.failed} rejected (batch size ${options.batchSize})`,
    );
    return result;
  }
}

const invalid = (row: ProductImportRow): string | undefined => {
  if (typeof row.name !== 'string' || row.name.trim() === '') {
    return 'name is required';
  }
  if (typeof row.price !== 'number' || !(row.price > 0)) {
    return 'price must be a positive number';
  }
  if (!Number.isInteger(row.stock) || (row.stock as number) < 0) {
    return 'stock must be a whole number, zero or more';
  }
  return undefined;
};

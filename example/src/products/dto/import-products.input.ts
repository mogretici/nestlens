import { ArrayMaxSize, ArrayMinSize, IsArray, IsObject } from 'class-validator';

/**
 * One row of an import, as it arrives.
 *
 * Deliberately not validated field by field here: a bad row is the import's to
 * report — counted as failed, with its reason — not a reason to refuse the
 * whole file.
 */
export interface ProductImportRow {
  name?: unknown;
  price?: unknown;
  stock?: unknown;
  category?: unknown;
}

export class ImportProductsInput {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @IsObject({ each: true })
  rows!: ProductImportRow[];
}

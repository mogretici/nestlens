import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type BetterSqlite3 from 'better-sqlite3';
import { DataSource } from 'typeorm';

export const EXPORTABLE_TABLES = [
  'users',
  'products',
  'orders',
  'order_items',
] as const;
export type ExportableTable = (typeof EXPORTABLE_TABLES)[number];

export interface ExportOptions {
  table: string;
  format: 'json' | 'csv';
}

export interface ExportResult {
  format: 'json' | 'csv';
  source: string;
  destination: 'response';
  recordCount: number;
  fileSize: number;
  content: string;
}

export interface BackupResult {
  format: 'binary';
  source: 'main';
  destination: 'memory';
  fileSize: number;
  compressed: false;
}

const isExportable = (table: string): table is ExportableTable =>
  (EXPORTABLE_TABLES as readonly string[]).includes(table);

const csvText = (value: unknown): string => {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  return JSON.stringify(value);
};

const csvCell = (value: unknown): string => {
  const text = csvText(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

const toCsv = (rows: Record<string, unknown>[]): string => {
  if (rows.length === 0) return '';
  const columns = Object.keys(rows[0]);
  return [
    columns.join(','),
    ...rows.map((row) =>
      columns.map((column) => csvCell(row[column])).join(','),
    ),
  ].join('\n');
};

/**
 * Table exports and a database backup.
 *
 * The dump watcher wraps `export` and `backup` and reads what they return —
 * format, source, record count, size — so the dashboard shows each one as it
 * happened. A table that is not exportable fails, and is recorded as failed.
 */
@Injectable()
export class ExportService {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  async export(options: ExportOptions): Promise<ExportResult> {
    if (!isExportable(options.table)) {
      throw new NotFoundException(`${options.table} cannot be exported`);
    }

    const rows: Record<string, unknown>[] = await this.dataSource.query(
      `SELECT * FROM "${options.table}" ORDER BY id`,
    );
    const content =
      options.format === 'csv' ? toCsv(rows) : JSON.stringify(rows, null, 2);

    return {
      format: options.format,
      source: options.table,
      destination: 'response',
      recordCount: rows.length,
      fileSize: Buffer.byteLength(content),
      content,
    };
  }

  /** The whole database as SQLite's own file format, the way `.backup` writes it. */
  backup(): BackupResult {
    const database = (
      this.dataSource.driver as unknown as {
        databaseConnection: BetterSqlite3.Database;
      }
    ).databaseConnection;

    return {
      format: 'binary',
      source: 'main',
      destination: 'memory',
      fileSize: database.serialize().byteLength,
      compressed: false,
    };
  }
}

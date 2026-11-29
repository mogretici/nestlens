import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { SchedulerRegistry } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { CronJob } from 'cron';
import { Repository } from 'typeorm';
import { Order } from '../orders/order.entity';

export const SALES_REPORT_JOB = 'sales-report';

export interface SalesByStatus {
  status: string;
  orders: number;
  revenue: number;
}

export type SalesReportRun =
  | { status: 'completed'; report: SalesByStatus[] }
  | { status: 'failed'; error: string };

/**
 * An hourly sales report, registered with `SchedulerRegistry.addCronJob()`.
 *
 * Registered by hand rather than with `@Cron` because a failure is then
 * reported: `@nestjs/schedule` catches what a decorated method throws and only
 * logs it, while a job added to the registry fails where the schedule watcher
 * can see it. `waitForCompletion` makes the tick last as long as the report —
 * without it `cron` does not wait for an async tick, and neither its duration
 * nor its failure belongs to the run.
 *
 * `runNow()` is the report's "run it now" button. `failOnPurpose` makes that
 * one run fail, so the failed state can be seen without breaking anything.
 */
@Injectable()
export class SalesReportJob implements OnModuleInit {
  private readonly logger = new Logger(SalesReportJob.name);
  private failNextRun = false;
  private lastRun?: SalesReportRun;

  constructor(
    private readonly registry: SchedulerRegistry,
    @InjectRepository(Order) private readonly orders: Repository<Order>,
  ) {}

  onModuleInit(): void {
    const job = CronJob.from({
      cronTime: '0 0 * * * *',
      onTick: () => this.report(),
      waitForCompletion: true,
      errorHandler: (error) =>
        this.logger.error(`The sales report failed: ${String(error)}`),
    });
    this.registry.addCronJob(SALES_REPORT_JOB, job);
    job.start();
  }

  /** Fires the registered job's tick, as the schedule would. */
  async runNow({
    failOnPurpose,
  }: {
    failOnPurpose: boolean;
  }): Promise<SalesReportRun | undefined> {
    this.failNextRun = failOnPurpose;
    await this.registry.getCronJob(SALES_REPORT_JOB).fireOnTick();
    return this.lastRun;
  }

  private async report(): Promise<void> {
    const failOnPurpose = this.failNextRun;
    this.failNextRun = false;

    try {
      const report = await this.orders
        .createQueryBuilder('o')
        .select('o.status', 'status')
        .addSelect('COUNT(*)', 'orders')
        .addSelect('ROUND(SUM(o.total), 2)', 'revenue')
        .groupBy('o.status')
        .orderBy('o.status')
        .getRawMany<SalesByStatus>();

      if (failOnPurpose) {
        throw new Error(
          'The report warehouse refused the upload (failOnPurpose)',
        );
      }

      this.lastRun = { status: 'completed', report };
      this.logger.log(`Sales report: ${report.length} status group(s)`);
    } catch (error) {
      this.lastRun = {
        status: 'failed',
        error: error instanceof Error ? error.message : String(error),
      };
      throw error;
    }
  }
}

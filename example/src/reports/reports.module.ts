import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { NESTLENS_DUMP_SERVICE } from 'nestlens';
import { Order } from '../orders/order.entity';
import { ExportService } from './export.service';
import { ReportsController } from './reports.controller';
import { SalesReportJob } from './sales-report.job';

@Module({
  imports: [TypeOrmModule.forFeature([Order])],
  controllers: [ReportsController],
  providers: [
    ExportService,
    SalesReportJob,
    { provide: NESTLENS_DUMP_SERVICE, useExisting: ExportService },
  ],
})
export class ReportsModule {}

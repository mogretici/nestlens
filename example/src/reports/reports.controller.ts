import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsBoolean, IsIn, IsOptional } from 'class-validator';
import type { Response } from 'express';
import { AbilityGuard, RequireAbility } from '../authorization/ability.guard';
import type { BackupResult } from './export.service';
import { ExportService } from './export.service';
import type { SalesReportRun } from './sales-report.job';
import { SalesReportJob } from './sales-report.job';

class ExportQuery {
  @IsOptional()
  @IsIn(['json', 'csv'])
  format?: 'json' | 'csv';
}

class RunReportInput {
  @IsOptional()
  @IsBoolean()
  failOnPurpose?: boolean;
}

@ApiTags('reports')
@Controller('reports')
@UseGuards(AbilityGuard)
export class ReportsController {
  constructor(
    private readonly exports: ExportService,
    private readonly salesReport: SalesReportJob,
  ) {}

  @Get('exports/:table')
  @RequireAbility({ gate: 'ReportPolicy', action: 'export', subject: 'Report' })
  @ApiOperation({ summary: 'Export a table as JSON or CSV; admins only' })
  async export(
    @Param('table') table: string,
    @Query() query: ExportQuery,
    @Res() response: Response,
  ): Promise<void> {
    const format = query.format ?? 'json';
    const { content } = await this.exports.export({ table, format });
    response.type(format).attachment(`${table}.${format}`).send(content);
  }

  @Post('backup')
  @RequireAbility({ gate: 'ReportPolicy', action: 'backup', subject: 'Report' })
  @ApiOperation({ summary: 'Back the database up; admins only' })
  backup(): BackupResult {
    return this.exports.backup();
  }

  @Post('sales/run')
  @RequireAbility({ gate: 'ReportPolicy', action: 'run', subject: 'Report' })
  @ApiOperation({
    summary: 'Run the hourly sales report now; failOnPurpose makes it fail',
  })
  runSalesReport(
    @Body() body: RunReportInput,
  ): Promise<SalesReportRun | undefined> {
    return this.salesReport.runNow({
      failOnPurpose: body.failOnPurpose === true,
    });
  }
}

import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Res,
  UseFilters,
  UseGuards,
  UseInterceptors,
  UsePipes,
} from '@nestjs/common';
import { NESTLENS_API_PREFIX } from '../nestlens.config';
import { ReplayResult, ReplayService, ReplayStatus } from '../core/replay/replay.service';
import { ReplayRequestDto } from './dto';
import { NestLensGuard } from './api.guard';
import { SameOriginGuard } from './same-origin.guard';
import { NestLensApiExceptionFilter } from './filters/api-exception.filter';
import { NestLensApiResponseInterceptor } from './interceptors/api-response.interceptor';
import { NestLensTool } from './tools';
import { NestLensValidationPipe } from './pipes';

/**
 * Sending a recorded request through the application again. The unused
 * `@Res() _res` is explained on `NestLensApiController`.
 */
@Controller(`${NESTLENS_API_PREFIX}/api/replay`)
@UsePipes(new NestLensValidationPipe())
@UseGuards(NestLensGuard)
@UseFilters(NestLensApiExceptionFilter)
@UseInterceptors(NestLensApiResponseInterceptor)
export class ReplayController {
  constructor(private readonly replays: ReplayService) {}

  @NestLensTool({
    description:
      'Whether request replay is on, and if not, why and what to set to turn it on. Also the values masking stores in place of real ones (a replay holding one is refused) and the limits on what a replay may carry.',
  })
  @Get('status')
  async getReplayStatus(@Res() _res?: unknown): Promise<{ data: ReplayStatus }> {
    return { data: this.replays.status() };
  }

  /**
   * Behind `SameOriginGuard` as well as the API's guard: this is the one
   * endpoint whose effect is outside NestLens, so a page on another site must
   * not be able to make a signed-in browser call it.
   */
  @NestLensTool({
    description:
      "Send a recorded HTTP request through this application again, edited, and return the application's answer. Start from the entry's method, path (with its query string), headers and body; replace every masked value (***REDACTED***, ***) with the real one or leave that header out, or the call is refused. The path is a path on this application only, never a URL. This runs the application's code again with every side effect it has — writes, payments, emails — so call it only when the user asked for this request to be sent again. The replay is recorded as a request entry tagged REPLAY, with payload.replayOf set to entryId.",
    destructive: true,
  })
  @Post()
  @HttpCode(HttpStatus.OK)
  @UseGuards(SameOriginGuard)
  async replayRequest(
    @Body() body: ReplayRequestDto,
    @Res() _res?: unknown,
  ): Promise<{ data: ReplayResult }> {
    return { data: await this.replays.replay(body) };
  }
}

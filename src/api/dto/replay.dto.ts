import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  MaxLength,
  Min,
} from 'class-validator';
import { REPLAY_LIMITS, REPLAY_METHODS, ReplayMethod } from '../../core/replay/replay-request';

/**
 * Body of `POST replay`: the request as the reader edited it.
 *
 * Nothing here names a host, a port, a scheme or a URL, so there is nothing a
 * caller could point elsewhere: `path` is checked to be a path on this
 * application before anything is sent. Headers are lines, as `curl -H` takes
 * them. A line is bounded here by its name and value together; each is then
 * bounded on its own when the line is read.
 */
export class ReplayRequestDto {
  @IsInt()
  @Min(1)
  entryId!: number;

  @IsIn(REPLAY_METHODS)
  method!: ReplayMethod;

  @IsString()
  @MaxLength(REPLAY_LIMITS.pathLength)
  path!: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(REPLAY_LIMITS.headers)
  @IsString({ each: true })
  @MaxLength(REPLAY_LIMITS.headerNameLength + 2 + REPLAY_LIMITS.headerValueLength, { each: true })
  headers?: string[];

  @IsOptional()
  @IsString()
  @MaxLength(REPLAY_LIMITS.bodyLength)
  body?: string;
}

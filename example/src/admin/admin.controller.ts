import { CACHE_MANAGER } from '@nestjs/cache-manager';
import {
  Controller,
  Delete,
  HttpCode,
  Inject,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Cache } from 'cache-manager';
import { AbilityGuard, RequireAbility } from '../authorization/ability.guard';

@ApiTags('admin')
@Controller('admin')
@UseGuards(AbilityGuard)
export class AdminController {
  constructor(@Inject(CACHE_MANAGER) private readonly cache: Cache) {}

  @Delete('cache')
  @HttpCode(204)
  @RequireAbility({ gate: 'CachePolicy', action: 'clear', subject: 'Cache' })
  @ApiOperation({ summary: 'Empty the cache; admins only (x-user-id)' })
  async clearCache(): Promise<void> {
    await this.cache.clear();
  }
}

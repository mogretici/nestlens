import { Global, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { NESTLENS_GATE_SERVICE } from 'nestlens';
import { User } from '../users/user.entity';
import { AbilityGuard } from './ability.guard';
import { AuthorizationService } from './authorization.service';
import { CurrentUserResolver } from './current-user.resolver';

@Global()
@Module({
  imports: [TypeOrmModule.forFeature([User])],
  providers: [
    AuthorizationService,
    CurrentUserResolver,
    AbilityGuard,
    { provide: NESTLENS_GATE_SERVICE, useExisting: AuthorizationService },
  ],
  exports: [AuthorizationService, CurrentUserResolver, AbilityGuard],
})
export class AuthorizationModule {}

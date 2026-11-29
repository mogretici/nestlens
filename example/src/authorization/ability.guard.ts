import {
  CanActivate,
  ExecutionContext,
  Injectable,
  SetMetadata,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { CurrentUserResolver } from './current-user.resolver';
import { AuthorizationService } from './authorization.service';

export interface Ability {
  gate: string;
  action: string;
  subject: string;
}

const ABILITY = Symbol('ability');

/** The gate a route needs, checked by `AbilityGuard`. */
export const RequireAbility = (ability: Ability): MethodDecorator =>
  SetMetadata(ABILITY, ability);

/**
 * Checks a route's ability for the user named by the `x-user-id` header.
 *
 * A stand-in for real authentication, which this example does not have: the
 * header names a seeded user, and the gate decides what that user may do.
 */
@Injectable()
export class AbilityGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly authorization: AuthorizationService,
    private readonly currentUser: CurrentUserResolver,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const ability = this.reflector.get<Ability | undefined>(
      ABILITY,
      context.getHandler(),
    );
    if (!ability) return true;

    const user = await this.currentUser.fromRequest(
      context.switchToHttp().getRequest(),
    );
    if (!user) {
      throw new UnauthorizedException('Send x-user-id with a user id');
    }

    return this.authorization.can(
      ability.gate,
      ability.action,
      ability.subject,
      user,
    );
  }
}

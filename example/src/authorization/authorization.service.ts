import { Injectable } from '@nestjs/common';
import type { Order } from '../orders/order.entity';
import type { User } from '../users/user.entity';

type Subject = string | Order | User | null;

/**
 * Who may do what.
 *
 * The gate watcher wraps `can` and `allows` on this service and reads each call
 * as `(gate, action?, subject?, user?)`. Both decide through `decide`, which
 * is not one of the names it wraps, so a call is recorded once.
 */
@Injectable()
export class AuthorizationService {
  can(
    gate: string,
    action: string,
    subject: Subject,
    user: User | undefined,
  ): boolean {
    return this.decide(gate, action, subject, user);
  }

  allows(gate: string, subject: Subject, user: User | undefined): boolean {
    return this.decide(gate, 'access', subject, user);
  }

  private decide(
    gate: string,
    action: string,
    subject: Subject,
    user: User | undefined,
  ): boolean {
    if (!user) return false;
    if (user.role === 'admin') return true;

    // A member may cancel an order of their own, and do nothing else that
    // needs a gate.
    return (
      gate === 'OrderPolicy' &&
      action === 'cancel' &&
      typeof subject === 'object' &&
      subject !== null &&
      'userId' in subject &&
      subject.userId === user.id
    );
  }
}

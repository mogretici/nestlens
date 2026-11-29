import { describe, expect, it } from 'vitest';
import type { Order } from '../orders/order.entity';
import type { User } from '../users/user.entity';
import { AuthorizationService } from './authorization.service';

const user = (id: number, role: User['role']): User => ({
  id,
  role,
  name: `User ${id}`,
  email: `${id}@example.com`,
  phone: null,
});

const orderOf = (userId: number | null): Order => ({ id: 9, userId }) as Order;

describe('AuthorizationService', () => {
  const authorization = new AuthorizationService();

  it('lets an admin through every gate', () => {
    const admin = user(1, 'admin');

    expect(authorization.can('UserPolicy', 'delete', 'User', admin)).toBe(true);
    expect(authorization.allows('viewReports', 'Report', admin)).toBe(true);
  });

  it('refuses a member what needs an admin', () => {
    expect(
      authorization.can('OrderPolicy', 'ship', 'Order', user(2, 'member')),
    ).toBe(false);
  });

  it('lets a member cancel an order of their own, and no one else’s', () => {
    const member = user(2, 'member');

    expect(authorization.can('OrderPolicy', 'cancel', orderOf(2), member)).toBe(
      true,
    );
    expect(authorization.can('OrderPolicy', 'cancel', orderOf(3), member)).toBe(
      false,
    );
    expect(
      authorization.can('OrderPolicy', 'cancel', orderOf(null), member),
    ).toBe(false);
  });

  it('refuses everyone it does not know', () => {
    expect(
      authorization.can('OrderPolicy', 'cancel', orderOf(2), undefined),
    ).toBe(false);
  });
});

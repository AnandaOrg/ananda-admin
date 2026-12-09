import { and, eq, inArray, lt, or, sql, type SQL } from 'drizzle-orm';
import { isoDate } from '@ananda/shared';
import { customers, orders } from '../db/schema';
import type { AuthContext } from '../common/context';

/**
 * Record scope, applied on the server to every list, detail, search, export and notification
 * (FR-AUTH-2). Brokers see their own records; Warehouse sees orders to ship only.
 */
export function orderScope(auth: AuthContext): SQL | undefined {
  switch (auth.perms.scope) {
    case 'own':
      return eq(orders.brokerId, auth.user.id);
    case 'shipping':
      // A warehouse team member tied to one warehouse sees only the orders that ship from it.
      return and(
        inArray(orders.status, ['at_warehouse', 'delivered', 'delivered_part', 'invoiced']),
        auth.user.warehouseId ? sql`coalesce(${orders.warehouseId}, (select id from warehouses where is_main)) = ${auth.user.warehouseId}::uuid` : undefined,
      );
    default:
      return undefined;
  }
}

/** The warehouse a warehouse team member works in, or null when they (or the user) are not tied to one. */
export function ownWarehouse(auth: AuthContext): string | null {
  return auth.perms.scope === 'shipping' ? auth.user.warehouseId : null;
}

/** Brokers also see customers that are free to claim, so they can claim them. */
export function customerScope(auth: AuthContext): SQL | undefined {
  switch (auth.perms.scope) {
    case 'own':
      return or(eq(customers.brokerId, auth.user.id), and(eq(customers.status, 'active'), lt(customers.ownedUntil, isoDate())));
    case 'shipping':
      return sql`false`;
    default:
      return undefined;
  }
}

export function brokerFilter(auth: AuthContext): string | null {
  return auth.perms.scope === 'own' ? auth.user.id : null;
}

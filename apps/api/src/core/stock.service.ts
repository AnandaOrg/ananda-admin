import { BadRequestException, Injectable } from '@nestjs/common';
import { and, eq, gte, inArray, isNull, sql } from 'drizzle-orm';
import { FLAVOURS, SALES_AVERAGE_WINDOW_DAYS, addDays, runway, type Flavour, type RunwayCalc } from '@ananda/shared';
import { InjectDb, type Db, type DbOrTx } from '../db/db.module';
import { orderLines, orders, purchaseLines, purchases, stockMovements, suppliers, warehouses } from '../db/schema';

export interface FlavourStock {
  flavour: Flavour;
  inStock: number;
  reserved: number;
  available: number;
  onTheWay: number;
  nextArrivalOn: string | null;
  avgLandedCostCents: number;
  stockValueCents: number;
  soldLast60: number;
  leadTimeDays: number;
  runway: RunwayCalc;
}

type ByFlavour = Record<Flavour, number>;
const zero = (): ByFlavour => ({ aloha: 0, gaia: 0, santorini: 0, kyoto: 0 });

/**
 * One definition for every stock figure (PRD §7.2):
 * in stock = Σ movements at the warehouse; reserved = units on allocated orders not yet sent;
 * available = in stock − reserved.
 *
 * Every figure is for all warehouses together unless a warehouse id is given (9 Dec 2026). An order
 * reserves at the warehouse it ships from, which is the main warehouse until it is sent.
 */
@Injectable()
export class StockService {
  constructor(@InjectDb() private readonly db: Db) {}

  /** The main warehouse's id: where stock goes when no warehouse is named. */
  async mainWarehouseId(tx: DbOrTx = this.db): Promise<string> {
    const [w] = await tx.select({ id: warehouses.id }).from(warehouses).where(eq(warehouses.isMain, true)).limit(1);
    if (!w) throw new Error('No main warehouse');
    return w.id;
  }

  /** A warehouse by id, or the main one when none is named. Unknown ids are a field error. */
  async warehouse(tx: DbOrTx = this.db, id?: string | null, field = 'warehouseId') {
    const [w] = await tx
      .select({ id: warehouses.id, name: warehouses.name, isMain: warehouses.isMain, address: warehouses.address })
      .from(warehouses)
      .where(id ? eq(warehouses.id, id) : eq(warehouses.isMain, true));
    if (!w) throw new BadRequestException({ message: 'Choose a warehouse from the list', fields: { [field]: 'Choose a warehouse from the list' } });
    return w;
  }

  async inStock(tx: DbOrTx = this.db, eventId: string | null = null, warehouseId?: string): Promise<ByFlavour> {
    const rows = await tx
      .select({ flavour: stockMovements.flavour, units: sql<number>`coalesce(sum(${stockMovements.units}), 0)::int` })
      .from(stockMovements)
      .where(and(eventId ? eq(stockMovements.eventId, eventId) : isNull(stockMovements.eventId), !eventId && warehouseId ? eq(stockMovements.warehouseId, warehouseId) : undefined))
      .groupBy(stockMovements.flavour);
    const out = zero();
    for (const r of rows) out[r.flavour] = Number(r.units);
    return out;
  }

  async reserved(tx: DbOrTx = this.db, excludeOrderId?: string, warehouseId?: string): Promise<ByFlavour> {
    const main = warehouseId ? await this.mainWarehouseId(tx) : null;
    const rows = await tx
      .select({ flavour: orderLines.flavour, units: sql<number>`coalesce(sum(${orderLines.units}), 0)::int` })
      .from(orderLines)
      .innerJoin(orders, eq(orders.id, orderLines.orderId))
      .where(
        and(
          eq(orders.allocated, true),
          inArray(orders.status, ['payment_to_confirm', 'ready_to_send']),
          // A hold past its date no longer reserves stock, even before the daily job records the release.
          sql`(${orders.reservedUntil} is null or ${orders.reservedUntil} > now())`,
          excludeOrderId ? sql`${orders.id} <> ${excludeOrderId}` : undefined,
          warehouseId ? sql`coalesce(${orders.warehouseId}, ${main}::uuid) = ${warehouseId}::uuid` : undefined,
        ),
      )
      .groupBy(orderLines.flavour);
    const out = zero();
    for (const r of rows) out[r.flavour] = Number(r.units);
    return out;
  }

  async available(tx: DbOrTx = this.db, excludeOrderId?: string, warehouseId?: string): Promise<ByFlavour> {
    const [s, r] = await Promise.all([this.inStock(tx, null, warehouseId), this.reserved(tx, excludeOrderId, warehouseId)]);
    const out = zero();
    for (const f of FLAVOURS) out[f] = s[f] - r[f];
    return out;
  }

  /** Weighted average landed unit cost per flavour across received purchases. */
  async avgLandedCost(tx: DbOrTx = this.db): Promise<ByFlavour> {
    const rows = await tx
      .select({
        flavour: purchaseLines.flavour,
        cost: sql<number>`coalesce(sum(${purchases.landedUnitCostCents} * coalesce(${purchaseLines.unitsReceived}, ${purchaseLines.units})) / nullif(sum(coalesce(${purchaseLines.unitsReceived}, ${purchaseLines.units})), 0), 0)::float`,
      })
      .from(purchaseLines)
      .innerJoin(purchases, eq(purchases.id, purchaseLines.purchaseId))
      .where(and(eq(purchases.status, 'received'), sql`${purchases.landedUnitCostCents} is not null`))
      .groupBy(purchaseLines.flavour);
    const out = zero();
    for (const r of rows) out[r.flavour] = Number(r.cost);
    return out;
  }

  async overview(tx: DbOrTx = this.db, warehouseId?: string): Promise<FlavourStock[]> {
    const since = addDays(new Date(), -SALES_AVERAGE_WINDOW_DAYS);
    const [inStock, reserved, cost, transit, sold, leadTimes] = await Promise.all([
      this.inStock(tx, null, warehouseId),
      this.reserved(tx, undefined, warehouseId),
      this.avgLandedCost(tx),
      tx
        .select({
          flavour: purchaseLines.flavour,
          units: sql<number>`sum(${purchaseLines.units})::int`,
          next: sql<string | null>`min(${purchases.expectedOn})::text`,
        })
        .from(purchaseLines)
        .innerJoin(purchases, eq(purchases.id, purchaseLines.purchaseId))
        .where(and(inArray(purchases.status, ['ordered', 'on_the_way']), warehouseId ? eq(purchases.warehouseId, warehouseId) : undefined))
        .groupBy(purchaseLines.flavour),
      tx
        .select({ flavour: stockMovements.flavour, units: sql<number>`coalesce(-sum(${stockMovements.units}), 0)::int` })
        .from(stockMovements)
        .where(and(inArray(stockMovements.kind, ['dispatch', 'return', 'event_sale']), gte(stockMovements.createdAt, since), warehouseId ? eq(stockMovements.warehouseId, warehouseId) : undefined))
        .groupBy(stockMovements.flavour),
      this.defaultLeadTimes(tx),
    ]);
    return FLAVOURS.map((flavour) => {
      const t = transit.find((x) => x.flavour === flavour);
      const soldLast60 = Math.max(0, Number(sold.find((x) => x.flavour === flavour)?.units ?? 0));
      const available = inStock[flavour] - reserved[flavour];
      return {
        flavour,
        inStock: inStock[flavour],
        reserved: reserved[flavour],
        available,
        onTheWay: Number(t?.units ?? 0),
        nextArrivalOn: t?.next ?? null,
        avgLandedCostCents: cost[flavour],
        stockValueCents: Math.round(inStock[flavour] * cost[flavour]),
        soldLast60,
        leadTimeDays: leadTimes[flavour],
        runway: runway(available, soldLast60, leadTimes[flavour]),
      };
    });
  }

  async defaultLeadTimes(tx: DbOrTx = this.db): Promise<ByFlavour> {
    const rows = await tx.select({ lead: suppliers.leadTimeDays, defaults: suppliers.defaultFlavours }).from(suppliers).where(eq(suppliers.status, 'approved'));
    const out: ByFlavour = { aloha: 30, gaia: 30, santorini: 30, kyoto: 30 };
    for (const r of rows) for (const f of r.defaults as Flavour[]) out[f] = r.lead;
    return out;
  }

  /**
   * What is left in a warehouse, per flavour, as lots by best-before date, oldest first (undated last).
   * Stock goes out oldest date first (9 Dec 2026: "Inventory sells the oldest dates first"). Rows that left
   * with a date (shipments, write-offs, moves) come off that date's lot; what left without one (event stock,
   * older rows, or a lot whose date changed since) comes off the oldest lots.
   */
  async lots(tx: DbOrTx, warehouseId: string): Promise<Record<Flavour, { bestBeforeOn: string | null; units: number }[]>> {
    const rows = await tx
      .select({ flavour: stockMovements.flavour, bestBeforeOn: stockMovements.bestBeforeOn, units: sql<number>`coalesce(sum(${stockMovements.units}), 0)::int` })
      .from(stockMovements)
      .where(and(isNull(stockMovements.eventId), eq(stockMovements.warehouseId, warehouseId)))
      .groupBy(stockMovements.flavour, stockMovements.bestBeforeOn)
      .orderBy(sql`${stockMovements.bestBeforeOn} asc nulls last`);
    const out = { aloha: [], gaia: [], santorini: [], kyoto: [] } as Record<Flavour, { bestBeforeOn: string | null; units: number }[]>;
    for (const f of FLAVOURS) {
      const lots = rows.filter((r) => r.flavour === f).map((r) => ({ bestBeforeOn: r.bestBeforeOn, units: Number(r.units) }));
      // Anything that went below zero left without a matching lot: take it from the oldest lots instead.
      let owed = lots.reduce((t, l) => t + Math.max(0, -l.units), 0);
      for (const l of lots) {
        if (l.units <= 0) continue;
        const n = Math.min(owed, l.units);
        l.units -= n;
        owed -= n;
      }
      out[f] = lots.filter((l) => l.units > 0);
    }
    return out;
  }

  /** The best-before dates each order's shipped cartons came from, per flavour, oldest first: what the warehouse picks. */
  async pickDates(tx: DbOrTx, orderIds: string[]): Promise<Map<string, Partial<Record<Flavour, string[]>>>> {
    const out = new Map<string, Partial<Record<Flavour, string[]>>>();
    if (!orderIds.length) return out;
    const rows = await tx
      .selectDistinct({ orderId: stockMovements.orderId, flavour: stockMovements.flavour, bestBeforeOn: stockMovements.bestBeforeOn })
      .from(stockMovements)
      .where(and(inArray(stockMovements.orderId, orderIds), eq(stockMovements.kind, 'dispatch'), sql`${stockMovements.bestBeforeOn} is not null`))
      .orderBy(stockMovements.bestBeforeOn);
    for (const r of rows) {
      const m = out.get(r.orderId!) ?? {};
      (m[r.flavour] ??= []).push(r.bestBeforeOn!);
      out.set(r.orderId!, m);
    }
    return out;
  }

  /** Splits units leaving a warehouse into the lots they come from, oldest best-before first. */
  private async take(tx: DbOrTx, warehouseId: string, flavour: Flavour, units: number) {
    const lots = (await this.lots(tx, warehouseId))[flavour];
    const parts: { bestBeforeOn: string | null; units: number }[] = [];
    let need = units;
    for (const l of lots) {
      if (need <= 0) break;
      const n = Math.min(need, l.units);
      parts.push({ bestBeforeOn: l.bestBeforeOn, units: n });
      need -= n;
    }
    if (need > 0) parts.push({ bestBeforeOn: null, units: need });
    return parts;
  }

  /** The warehouse for a ledger row: the one named, else the order's (Ships from), else the purchase's (Deliver to), else the main one. */
  private async warehouseFor(tx: DbOrTx, m: { warehouseId?: string | null; orderId?: string; purchaseId?: string }) {
    let warehouseId = m.warehouseId ?? null;
    if (!warehouseId && m.orderId) [{ id: warehouseId }] = await tx.select({ id: orders.warehouseId }).from(orders).where(eq(orders.id, m.orderId));
    if (!warehouseId && m.purchaseId) [{ id: warehouseId }] = await tx.select({ id: purchases.warehouseId }).from(purchases).where(eq(purchases.id, m.purchaseId));
    return warehouseId ?? (await this.mainWarehouseId(tx));
  }

  /**
   * One ledger change. Units leaving a warehouse are written as one row per best-before lot they come
   * from (oldest first), so a shipment says which dates to pick.
   */
  async move(
    tx: DbOrTx,
    m: { flavour: Flavour; units: number; kind: (typeof stockMovements.$inferInsert)['kind']; reason?: string; note?: string; orderId?: string; purchaseId?: string; eventId?: string | null; warehouseId?: string | null; bestBeforeOn?: string | null; byId?: string | null },
  ) {
    if (m.units === 0) return;
    const warehouseId = await this.warehouseFor(tx, m);
    const base = { ...m, warehouseId, eventId: m.eventId ?? null, byId: m.byId ?? null };
    // Shipments and write-offs say which dates left; other rows (events, returns, receipts) stay one row.
    if (m.units > 0 || m.eventId || (m.kind !== 'dispatch' && m.kind !== 'adjustment')) {
      await tx.insert(stockMovements).values({ ...base, bestBeforeOn: m.bestBeforeOn ?? null });
      return;
    }
    for (const part of await this.take(tx, warehouseId, m.flavour, -m.units)) await tx.insert(stockMovements).values({ ...base, units: -part.units, bestBeforeOn: part.bestBeforeOn });
  }

  /** Cartons moved between warehouses: the oldest lots leave the source and arrive with their dates. */
  async transfer(tx: DbOrTx, m: { flavour: Flavour; units: number; fromId: string; toId: string; note?: string; byId: string }) {
    for (const part of await this.take(tx, m.fromId, m.flavour, m.units)) {
      const row = { flavour: m.flavour, kind: 'transfer' as const, note: m.note ?? null, byId: m.byId, bestBeforeOn: part.bestBeforeOn, eventId: null };
      await tx.insert(stockMovements).values({ ...row, units: -part.units, warehouseId: m.fromId, reason: 'transfer_out' });
      await tx.insert(stockMovements).values({ ...row, units: part.units, warehouseId: m.toId, reason: 'transfer_in' });
    }
  }
}

import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { and, desc, eq, gte, inArray, isNotNull, ne, sql, type SQL } from 'drizzle-orm';
import { FLAVOURS, UNITS_PER_CARTON, canEdit, canView, isoDate, type CartonsByFlavour, type EventInput, type Flavour } from '@ananda/shared';
import { InjectDb, type Db, type Tx } from '../db/db.module';
import { commissionEntries, eventSales, events, expenses, orders, roles, stockMovements, users, warehouses } from '../db/schema';
import { AuditService } from '../core/audit.service';
import { NotifyService } from '../core/notify.service';
import { SettingsService } from '../core/settings.service';
import { StockService } from '../core/stock.service';
import { brokerFilter } from '../core/scope';
import type { AuthContext } from '../common/context';

type ByFlavour = Record<Flavour, number>;
type EventRow = typeof events.$inferSelect;

function statusOf(e: Pick<EventRow, 'startsOn' | 'endsOn'>, today = isoDate()): 'upcoming' | 'on' | 'past' {
  if (e.startsOn > today) return 'upcoming';
  if (e.endsOn < today) return 'past';
  return 'on';
}
const sumOf = (b: ByFlavour) => FLAVOURS.reduce((s, f) => s + b[f], 0);
const zero = (): ByFlavour => ({ aloha: 0, gaia: 0, santorini: 0, kyoto: 0 });

/**
 * Events & festivals (PRD §5.9). An event holds its own stock in the ledger (stock_movements with
 * event_id): moving cartons to an event writes −units at the warehouse and +units at the event.
 * Event sales are recorded as event_sale movements whose `by_id` is the broker who sold them.
 */
@Injectable()
export class EventsService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly stock: StockService,
    private readonly audit: AuditService,
    private readonly notify: NotifyService,
    private readonly settings: SettingsService,
  ) {}

  /** Brokers see the events they are invited to; everyone else with access sees all. */
  private scope(auth: AuthContext): SQL | undefined {
    const own = brokerFilter(auth);
    return own ? sql`${events.brokerIds} @> ${JSON.stringify([own])}::jsonb` : undefined;
  }

  private seesCosts(auth: AuthContext) {
    return canView(auth.perms.areas, 'expenses');
  }

  /**
   * Money taken at events, excl. VAT: recorded event sales plus orders linked to the event whose
   * payment request went out. Brokers only count their own.
   */
  private async salesMoney(auth: AuthContext, ids: string[], since?: Date) {
    if (!ids.length) return new Map<string, number>();
    const own = brokerFilter(auth);
    const [taken, linked] = await Promise.all([
      this.db
        .select({ eventId: eventSales.eventId, cents: sql<number>`coalesce(sum(${eventSales.netCents}), 0)::int` })
        .from(eventSales)
        .where(and(inArray(eventSales.eventId, ids), since ? gte(eventSales.createdAt, since) : undefined, own ? eq(eventSales.brokerId, own) : undefined))
        .groupBy(eventSales.eventId),
      this.db
        .select({ eventId: orders.eventId, cents: sql<number>`coalesce(sum(${orders.netCents}), 0)::int` })
        .from(orders)
        .where(
          and(
            inArray(orders.eventId, ids),
            isNotNull(orders.requestSentAt),
            ne(orders.status, 'cancelled'),
            since ? gte(orders.requestSentAt, since) : undefined,
            own ? eq(orders.brokerId, own) : undefined,
          ),
        )
        .groupBy(orders.eventId),
    ]);
    const out = new Map<string, number>();
    for (const r of [...taken, ...linked]) if (r.eventId) out.set(r.eventId, (out.get(r.eventId) ?? 0) + Number(r.cents));
    return out;
  }

  async list(auth: AuthContext) {
    const rows = await this.db.select().from(events).where(this.scope(auth)).orderBy(desc(events.startsOn));
    const ids = rows.map((r) => r.id);
    const yearStart = new Date(new Date().getFullYear(), 0, 1);
    const costs = this.seesCosts(auth);
    const [ledger, sales, salesYear, spend, names] = ids.length
      ? await Promise.all([
          this.db
            .select({ eventId: stockMovements.eventId, units: sql<number>`coalesce(sum(${stockMovements.units}), 0)::int`, sold: sql<number>`coalesce(-sum(${stockMovements.units}) filter (where ${stockMovements.kind} = 'event_sale'), 0)::int` })
            .from(stockMovements)
            .where(inArray(stockMovements.eventId, ids))
            .groupBy(stockMovements.eventId),
          this.salesMoney(auth, ids),
          this.salesMoney(auth, ids, yearStart),
          costs
            ? this.db
                .select({ eventId: expenses.eventId, netCents: sql<number>`coalesce(sum(${expenses.netCents}), 0)::int`, yearCents: sql<number>`coalesce(sum(${expenses.netCents}) filter (where ${expenses.spentOn} >= ${isoDate(yearStart)}), 0)::int` })
                .from(expenses)
                .where(inArray(expenses.eventId, ids))
                .groupBy(expenses.eventId)
            : Promise.resolve([] as { eventId: string | null; netCents: number; yearCents: number }[]),
          this.brokerNames(rows.flatMap((r) => r.brokerIds)),
        ])
      : [[], new Map<string, number>(), new Map<string, number>(), [], new Map<string, string>()];
    const today = isoDate();
    const items = rows.map((r) => {
      const l = ledger.find((x) => x.eventId === r.id);
      const e = spend.find((x) => x.eventId === r.id);
      return {
        id: r.id,
        name: r.name,
        startsOn: r.startsOn,
        endsOn: r.endsOn,
        place: r.place,
        kind: r.kind,
        sellers: r.sellers,
        status: statusOf(r, today),
        brokers: r.brokerIds.map((id) => ({ id, name: names.get(id) ?? '' })),
        stockUnits: Number(l?.units ?? 0),
        soldUnits: Number(l?.sold ?? 0),
        salesCents: sales.get(r.id) ?? 0,
        ...(costs ? { expensesCents: Number(e?.netCents ?? 0) } : {}),
      };
    });
    return {
      tiles: {
        stockUnits: items.reduce((s, i) => s + i.stockUnits, 0),
        eventsWithStock: items.filter((i) => i.stockUnits > 0).length,
        upcoming: items.filter((i) => i.status !== 'past').length,
        salesThisYearCents: [...salesYear.values()].reduce((s, v) => s + v, 0),
        ...(costs ? { expensesThisYearCents: spend.reduce((s, x) => s + Number(x.yearCents), 0) } : {}),
      },
      items,
    };
  }

  private async brokerNames(ids: string[]) {
    const unique = [...new Set(ids)];
    if (!unique.length) return new Map<string, string>();
    const rows = await this.db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, unique));
    return new Map(rows.map((r) => [r.id, r.name]));
  }

  private async load(auth: AuthContext, id: string, tx: Db | Tx = this.db, lock = false) {
    const q = tx.select().from(events).where(and(eq(events.id, id), this.scope(auth)));
    const [row] = lock ? await q.for('update') : await q;
    if (!row) throw new NotFoundException({ message: 'Event not found' });
    return row;
  }

  async detail(auth: AuthContext, id: string) {
    const e = await this.load(auth, id);
    const costs = this.seesCosts(auth);
    const edit = canEdit(auth.perms.areas, 'events') && !brokerFilter(auth);
    const own = brokerFilter(auth);
    const main = await this.stock.mainWarehouseId();
    const [atEvent, available, moves, names, spend, rules, taken] = await Promise.all([
      this.stock.inStock(this.db, id),
      edit ? this.stock.available(this.db, undefined, main) : Promise.resolve(null),
      this.db
        .select({ id: stockMovements.id, flavour: stockMovements.flavour, units: stockMovements.units, kind: stockMovements.kind, createdAt: stockMovements.createdAt, byId: stockMovements.byId, byName: users.name })
        .from(stockMovements)
        .leftJoin(users, eq(users.id, stockMovements.byId))
        .where(eq(stockMovements.eventId, id))
        .orderBy(desc(stockMovements.createdAt)),
      this.brokerNames([...e.brokerIds, ...(await this.db.selectDistinct({ id: eventSales.brokerId }).from(eventSales).where(eq(eventSales.eventId, id))).map((r) => r.id)]),
      costs
        ? this.db
            .select({ id: expenses.id, spentOn: expenses.spentOn, category: expenses.category, description: expenses.description, netCents: expenses.netCents, totalCents: expenses.totalCents, paid: expenses.paid })
            .from(expenses)
            .where(eq(expenses.eventId, id))
            .orderBy(desc(expenses.spentOn))
        : Promise.resolve(null),
      this.settings.rules(),
      this.db
        .select({ brokerId: eventSales.brokerId, cents: sql<number>`coalesce(sum(${eventSales.netCents}), 0)::int` })
        .from(eventSales)
        .where(and(eq(eventSales.eventId, id), own ? eq(eventSales.brokerId, own) : undefined))
        .groupBy(eventSales.brokerId),
    ]);
    const linked = (await this.salesMoney(auth, [id])).get(id) ?? 0;
    // Add a broker (9 Dec 2026): the active brokers not on the event yet.
    const addable =
      edit && e.sellers !== 'staff'
        ? (
            await this.db
              .select({ id: users.id, name: users.name })
              .from(users)
              .innerJoin(roles, eq(roles.id, users.roleId))
              .where(and(eq(roles.baseRole, 'broker'), eq(users.status, 'active')))
              .orderBy(users.name)
          ).filter((b) => !e.brokerIds.includes(b.id))
        : [];
    const takenBy = new Map(taken.map((r) => [r.brokerId, Number(r.cents)]));
    const moved = zero();
    const sold = zero();
    const bySeller = new Map<string, { brokerId: string; name: string; units: ByFlavour }>();
    for (const m of moves) {
      if (m.kind === 'event_out' || m.kind === 'event_in') moved[m.flavour] += m.units;
      if (m.kind === 'event_sale') {
        sold[m.flavour] -= m.units;
        const key = m.byId ?? 'unknown';
        const s = bySeller.get(key) ?? { brokerId: key, name: m.byName ?? '', units: zero() };
        s.units[m.flavour] -= m.units;
        bySeller.set(key, s);
      }
    }
    // 9 Dec 2026: Sales by broker lists every broker on the event, sales or not, then anyone removed who
    // already sold there (what they sold stays in the event's sales and in their commission).
    if (e.sellers !== 'staff') for (const b of e.brokerIds) if (!bySeller.has(b)) bySeller.set(b, { brokerId: b, name: names.get(b) ?? '', units: zero() });
    const order = (k: string) => (e.brokerIds.includes(k) ? e.brokerIds.indexOf(k) : e.brokerIds.length);
    const sales = [...bySeller.values()]
      .filter((s) => !own || s.brokerId === own)
      .sort((a, b) => order(a.brokerId) - order(b.brokerId))
      .map((s) => {
        const units = sumOf(s.units);
        // A13: event sales earn the normal commission; each sale also writes a Ready to pay entry.
        // Staff sales (A13) earn nothing.
        return {
          brokerId: s.brokerId,
          name: s.name || names.get(s.brokerId) || '',
          onEvent: e.brokerIds.includes(s.brokerId),
          invited: e.pendingBrokerIds.includes(s.brokerId),
          units,
          cartons: Math.floor(units / UNITS_PER_CARTON),
          byFlavour: s.units,
          commissionCents: e.sellers === 'staff' ? 0 : units * rules.commissionPerUnitCents,
          salesCents: takenBy.get(s.brokerId) ?? 0,
        };
      });
    return {
      event: { id: e.id, name: e.name, startsOn: e.startsOn, endsOn: e.endsOn, place: e.place, kind: e.kind, sellers: e.sellers, status: statusOf(e), createdAt: e.createdAt },
      brokers: e.brokerIds.map((a) => ({ id: a, name: names.get(a) ?? '' })),
      stock: FLAVOURS.map((f) => ({ flavour: f, units: atEvent[f], cartons: Math.floor(atEvent[f] / UNITS_PER_CARTON), movedUnits: moved[f], soldUnits: sold[f] })),
      totals: { stockUnits: sumOf(atEvent), soldUnits: sumOf(sold), movedUnits: sumOf(moved), salesCents: linked },
      warehouseAvailableCartons: available ? Object.fromEntries(FLAVOURS.map((f) => [f, Math.max(0, Math.floor(available[f] / UNITS_PER_CARTON))])) : null,
      // Move stock (9 Dec 2026): free cartons in each warehouse, main first.
      warehouses: edit ? await this.warehouseStock() : [],
      sales,
      movements: moves
        .filter((m) => !own || m.kind !== 'event_sale' || m.byId === own)
        .map((m) => ({ id: m.id, flavour: m.flavour, units: m.units, kind: m.kind, createdAt: m.createdAt, byName: m.byName })),
      ...(spend ? { expenses: spend, expensesCents: spend.reduce((s, x) => s + x.netCents, 0) } : {}),
      addableBrokers: addable,
      // The broker viewing it has not answered their invitation yet.
      myInvite: own && e.pendingBrokerIds.includes(own) ? 'pending' : null,
      canEdit: edit,
    };
  }

  private async warehouseStock() {
    const all = await this.db.select({ id: warehouses.id, name: warehouses.name, isMain: warehouses.isMain }).from(warehouses).orderBy(desc(warehouses.isMain), warehouses.createdAt);
    const out = [];
    for (const w of all) {
      const free = await this.stock.available(this.db, undefined, w.id);
      out.push({ ...w, availableCartons: Object.fromEntries(FLAVOURS.map((f) => [f, Math.max(0, Math.floor(free[f] / UNITS_PER_CARTON))])) as Record<Flavour, number> });
    }
    return out;
  }

  private async assertBrokers(ids: string[]) {
    if (!ids.length) return;
    const rows = await this.db
      .select({ id: users.id })
      .from(users)
      .innerJoin(roles, eq(roles.id, users.roleId))
      .where(and(inArray(users.id, ids), eq(roles.baseRole, 'broker')));
    if (rows.length !== new Set(ids).size) throw new BadRequestException({ message: 'Choose brokers from the list', fields: { brokerIds: 'Choose brokers from the list' } });
  }

  async create(auth: AuthContext, input: EventInput) {
    if (input.endsOn < input.startsOn) throw new BadRequestException({ message: 'Check the highlighted fields', fields: { endsOn: 'The end date is before the start date' } });
    const sellers = input.sellers ?? 'brokers';
    // When ANANDA staff sell, no broker is invited (Royi A13).
    const brokerIds = sellers === 'staff' ? [] : [...new Set(input.brokerIds)];
    await this.assertBrokers(brokerIds);
    return this.db.transaction(async (tx) => {
      const [row] = await tx.insert(events).values({ name: input.name, startsOn: input.startsOn, endsOn: input.endsOn, place: input.place, kind: input.kind, sellers, brokerIds, pendingBrokerIds: brokerIds, createdById: auth.user.id }).returning();
      await this.audit.log(auth, { category: 'events', action: 'event_created', recordType: 'event', recordId: row.id, recordLabel: row.name, meta: { startsOn: row.startsOn, endsOn: row.endsOn, place: row.place, kind: row.kind, sellers, brokerIds } }, tx);
      await this.notify.send('event', { users: brokerIds }, { event: row.name, startsOn: row.startsOn, endsOn: row.endsOn, place: row.place }, `/events/${row.id}`, tx);
      return { id: row.id };
    });
  }

  /** Add a broker to an event (9 Dec 2026): they get the invitation in their app. */
  async addBroker(auth: AuthContext, id: string, brokerId: string) {
    await this.assertBrokers([brokerId]);
    return this.db.transaction(async (tx) => {
      const e = await this.load(auth, id, tx, true);
      if (e.sellers === 'staff') throw new ConflictException({ message: 'ANANDA staff sell at this event, so no brokers are added' });
      if (e.brokerIds.includes(brokerId)) throw new ConflictException({ message: 'This broker is already on the event' });
      const [b] = await tx.select({ name: users.name }).from(users).where(eq(users.id, brokerId));
      await tx.update(events).set({ brokerIds: [...e.brokerIds, brokerId], pendingBrokerIds: [...e.pendingBrokerIds.filter((x) => x !== brokerId), brokerId] }).where(eq(events.id, id));
      await this.audit.log(auth, { category: 'events', action: 'event_broker_added', recordType: 'event', recordId: id, recordLabel: e.name, changes: { brokerIds: { from: e.brokerIds, to: [...e.brokerIds, brokerId] } }, meta: { brokerId, brokerName: b?.name } }, tx);
      await this.notify.send('event', { users: [brokerId] }, { event: e.name, startsOn: e.startsOn, endsOn: e.endsOn, place: e.place }, `/events/${id}`, tx);
      return { ok: true, name: b?.name ?? '' };
    });
  }

  /**
   * Remove a broker from an event (9 Dec 2026). They can no longer sell at the stand and are told, with
   * the Admin's optional message. What they already sold stays in Event sales and in their commission.
   */
  async removeBroker(auth: AuthContext, id: string, brokerId: string, message?: string) {
    return this.db.transaction(async (tx) => {
      const e = await this.load(auth, id, tx, true);
      if (!e.brokerIds.includes(brokerId)) throw new NotFoundException({ message: 'This broker is not on the event' });
      const [b] = await tx.select({ name: users.name }).from(users).where(eq(users.id, brokerId));
      const left = e.brokerIds.filter((x) => x !== brokerId);
      await tx.update(events).set({ brokerIds: left, pendingBrokerIds: e.pendingBrokerIds.filter((x) => x !== brokerId) }).where(eq(events.id, id));
      const note = message?.trim() || '';
      await this.audit.log(auth, { category: 'events', action: 'event_broker_removed', recordType: 'event', recordId: id, recordLabel: e.name, changes: { brokerIds: { from: e.brokerIds, to: left } }, meta: { brokerId, brokerName: b?.name, message: note || null } }, tx);
      await this.notify.send('event_removed', { users: [brokerId] }, { event: e.name, message: note, hasMessage: note ? 'yes' : 'no' }, '/events', tx);
      return { ok: true, name: b?.name ?? '' };
    });
  }

  /** A broker answers their invitation (9 Dec 2026): accept, or decline and come off the event. Admins are told. */
  async answer(auth: AuthContext, id: string, accept: boolean) {
    const me = brokerFilter(auth);
    if (!me) throw new BadRequestException({ message: 'Only the invited broker can answer' });
    return this.db.transaction(async (tx) => {
      const e = await this.load(auth, id, tx, true);
      if (!e.pendingBrokerIds.includes(me)) throw new ConflictException({ message: 'You have already answered this invitation' });
      const pending = e.pendingBrokerIds.filter((x) => x !== me);
      const brokerIds = accept ? e.brokerIds : e.brokerIds.filter((x) => x !== me);
      await tx.update(events).set({ pendingBrokerIds: pending, brokerIds }).where(eq(events.id, id));
      await this.audit.log(auth, { category: 'events', action: accept ? 'event_invite_accepted' : 'event_invite_declined', recordType: 'event', recordId: id, recordLabel: e.name, meta: { brokerId: me } }, tx);
      await this.notify.send('event_answer', { roles: ['system_admin', 'admin'] }, { broker: auth.user.name, event: e.name, accepted: accept ? 'yes' : 'no' }, `/events/${id}`, tx);
      return { ok: true, accepted: accept };
    });
  }

  private units(cartons: CartonsByFlavour): ByFlavour {
    return Object.fromEntries(FLAVOURS.map((f) => [f, Math.max(0, Math.floor(cartons[f] ?? 0)) * UNITS_PER_CARTON])) as ByFlavour;
  }

  /** Move cartons to the event or back to the warehouse: two ledger rows per flavour. */
  async moveStock(auth: AuthContext, id: string, direction: 'to_event' | 'back', cartons: CartonsByFlavour, warehouseId?: string) {
    const units = this.units(cartons);
    if (sumOf(units) === 0) throw new BadRequestException({ message: 'Enter the cartons to move', fields: { cartons: 'Enter the cartons to move' } });
    return this.db.transaction(async (tx) => {
      const e = await this.load(auth, id, tx, true);
      // Event stock comes from, and goes back to, the warehouse chosen (the main one by default).
      const main = (await this.stock.warehouse(tx, warehouseId)).id;
      const from = direction === 'to_event' ? await this.stock.available(tx, undefined, main) : await this.stock.inStock(tx, id);
      const fields: Record<string, string> = {};
      for (const f of FLAVOURS) {
        if (units[f] > from[f]) fields[`cartons.${f}`] = `Only ${Math.max(0, Math.floor(from[f] / UNITS_PER_CARTON))} cartons ${direction === 'to_event' ? 'available' : 'at the event'}`;
      }
      if (Object.keys(fields).length) throw new BadRequestException({ message: direction === 'to_event' ? 'Not enough stock at the warehouse' : 'Not that much stock at the event', fields });
      const kind = direction === 'to_event' ? 'event_out' : 'event_in';
      const sign = direction === 'to_event' ? 1 : -1;
      for (const f of FLAVOURS) {
        if (!units[f]) continue;
        await this.stock.move(tx, { flavour: f, units: -sign * units[f], kind, reason: direction, eventId: null, warehouseId: main, byId: auth.user.id });
        await this.stock.move(tx, { flavour: f, units: sign * units[f], kind, reason: direction, eventId: id, warehouseId: main, byId: auth.user.id });
      }
      const moved = Object.fromEntries(FLAVOURS.filter((f) => units[f]).map((f) => [f, units[f] / UNITS_PER_CARTON]));
      await this.audit.log(auth, { category: 'stock', action: direction === 'to_event' ? 'stock_to_event' : 'stock_back_from_event', recordType: 'event', recordId: id, recordLabel: e.name, meta: { cartons: moved, warehouseId: main } }, tx);
      return { ok: true, cartons: sumOf(units) / UNITS_PER_CARTON };
    });
  }

  /** Cartons sold at the event by an invited broker, or by ANANDA staff with no commission (FR-EVT-3, A13). */
  async recordSale(auth: AuthContext, id: string, brokerIdIn: string | undefined, cartons: CartonsByFlavour, amountNetCents: number) {
    const units = this.units(cartons);
    if (sumOf(units) === 0) throw new BadRequestException({ message: 'Enter the cartons sold', fields: { cartons: 'Enter the cartons sold' } });
    return this.db.transaction(async (tx) => {
      const e = await this.load(auth, id, tx, true);
      const staff = e.sellers === 'staff';
      // Staff events: the sale is the person recording it, and it earns no commission.
      const brokerId = staff ? auth.user.id : (brokerIdIn ?? '');
      if (!staff && !e.brokerIds.includes(brokerId)) throw new BadRequestException({ message: 'Choose a broker invited to this event', fields: { brokerId: 'Choose a broker invited to this event' } });
      const atEvent = await this.stock.inStock(tx, id);
      const fields: Record<string, string> = {};
      for (const f of FLAVOURS) if (units[f] > atEvent[f]) fields[`cartons.${f}`] = `Only ${Math.floor(atEvent[f] / UNITS_PER_CARTON)} cartons at the event`;
      if (Object.keys(fields).length) throw new BadRequestException({ message: 'Not that much stock at the event', fields });
      for (const f of FLAVOURS) {
        if (units[f]) await this.stock.move(tx, { flavour: f, units: -units[f], kind: 'event_sale', reason: 'event_sale', eventId: id, byId: brokerId });
      }
      const [broker] = await tx.select({ name: users.name }).from(users).where(eq(users.id, brokerId));
      const sold = Object.fromEntries(FLAVOURS.filter((f) => units[f]).map((f) => [f, units[f] / UNITS_PER_CARTON]));
      const [sale] = await tx.insert(eventSales).values({ eventId: id, brokerId, units: sumOf(units), netCents: amountNetCents, recordedById: auth.user.id }).returning({ id: eventSales.id });
      await this.audit.log(
        auth,
        {
          category: 'events',
          action: 'event_sale_recorded',
          recordType: 'event',
          recordId: id,
          recordLabel: e.name,
          money: true,
          changes: { netCents: { from: null, to: amountNetCents } },
          meta: { saleId: sale.id, brokerId, brokerName: broker?.name, cartons: sold },
        },
        tx,
      );
      if (staff) return { ok: true, cartons: sumOf(units) / UNITS_PER_CARTON, commissionCents: 0, netCents: amountNetCents };
      // A13: brokers sell at events with the normal commission, payable straight away (no customer payment to wait for).
      const rules = await this.settings.rules(tx);
      const total = sumOf(units);
      const amountCents = total * rules.commissionPerUnitCents;
      const [entry] = await tx
        .insert(commissionEntries)
        .values({ brokerId, eventId: id, orderId: null, units: total, amountCents, status: 'ready', readyAt: new Date() })
        .returning({ id: commissionEntries.id });
      await this.audit.log(
        auth,
        {
          category: 'commission',
          action: 'event_commission_ready',
          recordType: 'user',
          recordId: brokerId,
          recordLabel: broker?.name,
          money: true,
          changes: { amountCents: { from: null, to: amountCents } },
          meta: { entryId: entry.id, eventId: id, eventName: e.name, units: total, perUnitCents: rules.commissionPerUnitCents },
        },
        tx,
      );
      return { ok: true, cartons: total / UNITS_PER_CARTON, commissionCents: amountCents, netCents: amountNetCents };
    });
  }
}


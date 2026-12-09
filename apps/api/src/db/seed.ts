/* Demo data. Orders go through the real services so numbers, documents, stock movements,
 * commission and audit entries are consistent; dates are then moved into the past so the
 * monthly reports have history. Run with `pnpm db:reset`. */
import 'dotenv/config';
import 'reflect-metadata';
process.env.SMTP_HOST ??= 'localhost';
process.env.SEEDING = '1';

import { NestFactory } from '@nestjs/core';
import { eq, inArray, sql } from 'drizzle-orm';
import {
  FLAVOURS,
  ROLE_DEFAULTS,
  SYSTEM_ROLES,
  UNITS_PER_CARTON,
  exciseCentsForUnits,
  isoDate,
  landedUnitCostCents,
  type CartonsByFlavour,
  type Flavour,
  type SystemRole,
} from '@ananda/shared';
import { AppModule } from '../app.module';
import { DB, type Db } from './db.module';
import * as s from './schema';
import { OrdersService } from '../orders/orders.service';
import { AccountingService } from '../accounting/accounting.service';
import { ApprovalsService } from '../approvals/approvals.service';
import { SettingsService } from '../core/settings.service';
import { NumberingService } from '../core/numbering.service';
import type { AuthContext } from '../common/context';
import { BrokerSetupService } from '../brokers/setup.service';

const ROLE_NAMES: Record<SystemRole, [string, string]> = {
  system_admin: ['System admin', 'Everything, including users, roles and settings.'],
  admin: ['Admin', 'Approvals, payments, warehouse, invoices, all reports.'],
  broker: ['Broker', 'Own customers and orders, New sale, own commission.'],
  warehouse: ['Warehouse', 'Orders to ship, signed notes, stock counts. Never prices.'],
  finance: ['Finance', 'Payments, invoices, expenses and reports.'],
};

const days = (n: number) => new Date(Date.now() - n * 86_400_000);

async function main() {
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
  const db = app.get<Db>(DB);
  // Demo data never reaches Smetni, even when SMETNI_API_KEY is set (e.g. on Preview).
  app.get(AccountingService).disable();
  const orders = app.get(OrdersService);
  const approvals = app.get(ApprovalsService);
  const settings = app.get(SettingsService);
  const numbering = app.get(NumberingService);
  const brokerSetup = app.get(BrokerSetupService);

  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(s.users);
  if (n > 0) {
    console.log('Database already has data. Run `pnpm db:reset` for a fresh start.');
    await app.close();
    return;
  }

  // ---------- Roles and people ----------
  const roleIds = {} as Record<SystemRole, string>;
  for (const key of SYSTEM_ROLES) {
    const d = ROLE_DEFAULTS[key];
    const [r] = await db
      .insert(s.roles)
      .values({ key, name: ROLE_NAMES[key][0], description: ROLE_NAMES[key][1], baseRole: key, isSystem: true, scope: d.scope, twoStepRequired: d.twoStepRequired, areas: d.areas, sensitive: d.sensitive })
      .returning();
    roleIds[key] = r.id;
  }
  const people: Array<{ key: string; name: string; email: string; role: SystemRole; phone?: string; language?: string }> = [
    { key: 'royi', name: 'Royi Levi', email: 'royi@ananda.bg', role: 'system_admin', language: 'en' },
    { key: 'maya', name: 'Maya Petrova', email: 'maya@ananda.bg', role: 'admin', language: 'bg' },
    { key: 'elena', name: 'Elena Dimova', email: 'finance@ananda.bg', role: 'finance', language: 'bg' },
    { key: 'georgi', name: 'Georgi Ivanov', email: 'warehouse@ananda.bg', role: 'warehouse', phone: '+359 88 410 2210', language: 'bg' },
    { key: 'ivan', name: 'Ivan Kolev', email: 'ivan@ananda.bg', role: 'broker', phone: '+359 88 712 3344', language: 'bg' },
    { key: 'petya', name: 'Petya Georgieva', email: 'petya@ananda.bg', role: 'broker', phone: '+359 89 220 1188', language: 'bg' },
    { key: 'dimitar', name: 'Dimitar Stoyanov', email: 'dimitar@ananda.bg', role: 'broker', phone: '+359 87 554 9021', language: 'en' },
    // A new broker who signed the broker agreement and waits for an Admin to countersign.
    { key: 'nikolay', name: 'Nikolay Marinov', email: 'nikolay@ananda.bg', role: 'broker', phone: '+359 88 903 5512', language: 'bg' },
  ];
  // Two-step sign-in is not pre-configured: roles that require it scan a QR code and confirm a code
  // at their first sign-in, so every person gets their own authenticator key.
  const uid: Record<string, string> = {};
  for (const p of people) {
    const [u] = await db
      .insert(s.users)
      .values({ name: p.name, email: p.email, phone: p.phone, roleId: roleIds[p.role], language: p.language ?? 'en', status: 'active' })
      .returning();
    uid[p.key] = u.id;
  }
  const ctx = (key: string): AuthContext => {
    const p = people.find((x) => x.key === key)!;
    const d = ROLE_DEFAULTS[p.role];
    return {
      user: { id: uid[key], name: p.name, email: p.email, language: 'en', roleId: roleIds[p.role], totpEnabled: d.twoStepRequired, warehouseId: null },
      sessionId: '00000000-0000-0000-0000-000000000000',
      device: 'desktop',
      twoStepPassed: true,
      perms: { roleId: roleIds[p.role], roleKey: p.role, roleName: ROLE_NAMES[p.role][0], baseRole: p.role, scope: d.scope, areas: d.areas, sensitive: d.sensitive, previewing: false, twoStepRequired: d.twoStepRequired },
    };
  };
  const admin = ctx('maya');

  // ---------- Settings ----------
  await settings.set('company', { name: 'ANANDA', legalName: 'Ananda Drinks EOOD', vatNumber: 'BG207581144', address: 'ul. Tsar Simeon 81', city: 'Sofia', country: 'BG', email: 'office@ananda.bg', phone: '+359 2 491 7700' }, uid.royi);
  // Warehouses (9 Dec 2026): the migration made the main one; Sofia holds all the stock, Varna is seasonal and empty.
  const [mainWh] = await db
    .update(s.warehouses)
    .set({ name: 'Sofia', operator: 'Alexander Logistics OOD', address: 'Kazichene Industrial Zone, bl. 4, Sofia', contactName: 'Stefan Iliev', contactPhone: '+359 88 712 4410', usedFor: 'All orders, all year', contractSignedOn: '2026-03-01', contractRenewsOn: '2027-03-01', contractFees: '€0.65 a pallet a day · €600 monthly minimum' })
    .where(eq(s.warehouses.isMain, true))
    .returning();
  await db.insert(s.warehouses).values({ name: 'Varna', operator: 'Black Sea Storage EOOD', address: 'West Industrial Zone, Varna', contactName: 'Nadia Petrova', contactPhone: '+359 88 330 2195', usedFor: 'Beach season, May to September', createdById: uid.maya });
  await settings.set('bank', { bank: 'UniCredit Bulbank', iban: 'BG80UNCR70001523456789', bic: 'UNCRBGSF', accounts: ['UniCredit Bulbank · EUR'] }, uid.royi);
  await settings.set('email', { warehouse: 'warehouse@ananda.bg', accounting: 'accounting@ananda.bg', sender: 'ANANDA <office@ananda.bg>', replyTo: 'royi@ananda.bg', copyBroker: true }, uid.royi);

  // ---------- Suppliers and purchases ----------
  const [sup1] = await db
    .insert(s.suppliers)
    .values({ company: 'Lagoon Beverage Packing S.r.l.', country: 'IT', vatNumber: 'IT04917650231', contactName: 'Giulia Bianchi', ordersEmail: 'orders@lagoonpack.it', phone: '+39 045 801 2290', approvedFlavours: [...FLAVOURS], defaultFlavours: ['aloha', 'gaia'], leadTimeDays: 35, paymentTermsDays: 30, unitPriceCents: 270 })
    .returning();
  const [sup2] = await db
    .insert(s.suppliers)
    .values({ company: 'Nordic Pouch Co. ApS', country: 'DK', vatNumber: 'DK39125504', contactName: 'Mads Jensen', ordersEmail: 'sales@nordicpouch.dk', phone: '+45 31 22 18 09', approvedFlavours: ['santorini', 'kyoto', 'gaia'], defaultFlavours: ['santorini', 'kyoto'], leadTimeDays: 28, paymentTermsDays: 21, unitPriceCents: 265 })
    .returning();

  async function purchase(supplier: typeof sup1, cartons: CartonsByFlavour, orderedDaysAgo: number, expectedInDays: number, received: boolean, freightCents: number, paid: boolean) {
    const number = await numbering.next(db, 'purchase');
    const lines = FLAVOURS.filter((f) => cartons[f]).map((f) => ({ flavour: f, cartons: cartons[f]!, units: cartons[f]! * UNITS_PER_CARTON }));
    const totalUnits = lines.reduce((x, l) => x + l.units, 0);
    const goodsCents = Math.round(totalUnits * supplier.unitPriceCents);
    const exciseCents = exciseCentsForUnits(totalUnits);
    const arrived = received ? isoDate(days(orderedDaysAgo - 30)) : null;
    const [p] = await db
      .insert(s.purchases)
      .values({
        number,
        supplierId: supplier.id,
        warehouseId: mainWh.id,
        status: received ? 'received' : orderedDaysAgo > 10 ? 'on_the_way' : 'ordered',
        orderedOn: isoDate(days(orderedDaysAgo)),
        expectedOn: isoDate(new Date(Date.now() + expectedInDays * 86_400_000)),
        arrivedOn: arrived,
        totalCartons: lines.reduce((x, l) => x + l.cartons, 0),
        totalUnits,
        unitsReceived: received ? totalUnits : null,
        goodsCents,
        freightCents: received ? freightCents : 0,
        exciseCents: received ? exciseCents : 0,
        landedUnitCostCents: received ? landedUnitCostCents(goodsCents, freightCents, exciseCents, totalUnits) : null,
        supplierInvoiceReceived: received,
        createdById: uid.maya,
        createdAt: days(orderedDaysAgo),
      })
      .returning();
    await db.insert(s.purchaseLines).values(lines.map((l) => ({ purchaseId: p.id, ...l, unitPriceCents: supplier.unitPriceCents, unitsReceived: received ? l.units : null })));
    await db.insert(s.documents).values({ type: 'purchase_order', number, purchaseId: p.id, language: 'en', data: { lines, supplier: supplier.company }, totalCents: goodsCents, createdById: uid.maya, createdAt: days(orderedDaysAgo) });
    if (received) {
      for (const l of lines) await db.insert(s.stockMovements).values({ flavour: l.flavour, units: l.units, kind: 'purchase_receipt', purchaseId: p.id, warehouseId: mainWh.id, byId: uid.maya, createdAt: new Date(arrived!) });
      const due = isoDate(days(orderedDaysAgo - 30 - supplier.paymentTermsDays));
      const [inv] = await db.insert(s.payables).values({ kind: 'supplier_invoice', party: supplier.company, supplierId: supplier.id, purchaseId: p.id, invoiceNumber: `${supplier.country}-${number}`, dueOn: due, netCents: goodsCents, vatRate: 0, amountCents: goodsCents, paidCents: paid ? goodsCents : 0 }).returning();
      await db.insert(s.payables).values({ kind: 'freight', party: 'DSV Road EOOD', purchaseId: p.id, invoiceNumber: `DSV-${number}`, dueOn: due, netCents: freightCents, vatRate: 0.2, amountCents: Math.round(freightCents * 1.2), paidCents: paid ? Math.round(freightCents * 1.2) : 0 });
      await db.insert(s.payables).values({ kind: 'excise', party: 'Customs Agency', purchaseId: p.id, dueOn: arrived!, netCents: exciseCents, vatRate: 0, amountCents: exciseCents, paidCents: exciseCents });
      if (paid) await db.insert(s.payablePayments).values({ payableId: inv.id, paidOn: due, amountCents: goodsCents, paidFrom: 'UniCredit Bulbank · EUR', bankReference: `SEPA ${number}`, recordedById: uid.elena });
      await db.insert(s.shipments).values({ purchaseId: p.id, carrier: 'DSV Road', mode: 'road', route: `${supplier.country} → Sofia`, departOn: isoDate(days(orderedDaysAgo - 20)), arriveOn: arrived, status: 'arrived' });
    } else {
      await db.insert(s.shipments).values({ purchaseId: p.id, carrier: 'DSV Road', mode: 'road', route: `${supplier.country} → Sofia`, departOn: isoDate(days(Math.max(0, orderedDaysAgo - 12))), arriveOn: isoDate(new Date(Date.now() + expectedInDays * 86_400_000)), status: orderedDaysAgo > 10 ? 'in_transit' : 'booked' });
    }
    return p;
  }

  await purchase(sup1, { aloha: 900, gaia: 800 }, 240, -200, true, 410_000, true);
  await purchase(sup2, { santorini: 700, kyoto: 650 }, 220, -185, true, 380_000, true);
  await purchase(sup1, { aloha: 600, gaia: 500, santorini: 200 }, 110, -75, true, 360_000, false);
  await purchase(sup2, { kyoto: 400, santorini: 300 }, 45, -6, false, 0, false); // late
  await purchase(sup1, { aloha: 500, gaia: 400 }, 14, 20, false, 0, false);

  // ---------- Customers ----------
  const custData: Array<[string, string, string, string, string, string, string, number]> = [
    ['Sunset Beach Bar OOD', 'BG204511873', 'Sunny Beach', 'Sunny Beach, Kambanite 4', 'Nikolai Hristov', '+359 88 900 1122', 'ivan', 7],
    ['Varna Sea Garden EOOD', 'BG203877411', 'Varna', 'Varna, bul. Slivnitsa 12', 'Teodora Marinova', '+359 87 551 0193', 'ivan', 14],
    ['Sofia Rooftop Lounge OOD', 'BG206110428', 'Sofia', 'Sofia, ul. Graf Ignatiev 30', 'Kalin Petkov', '+359 89 404 7781', 'petya', 7],
    ['Plovdiv Old Town Wines EOOD', 'BG115623009', 'Plovdiv', 'Plovdiv, ul. Saborna 22', 'Mila Atanasova', '+359 88 213 5566', 'petya', 7],
    ['Bansko Ski Lodge AD', 'BG101447782', 'Bansko', 'Bansko, ul. Pirin 88', 'Stefan Iliev', '+359 87 778 3301', 'dimitar', 21],
    ['Burgas Port Kitchen OOD', 'BG102994510', 'Burgas', 'Burgas, ul. Aleksandrovska 51', 'Raya Koleva', '+359 89 655 2290', 'ivan', 7],
    ['Golden Sands Resort AD', 'BG103558214', 'Varna', 'Golden Sands, Resort Centre', 'Boris Todorov', '+359 88 300 4455', 'dimitar', 14],
    ['Veliko Tarnovo Craft House EOOD', 'BG104882106', 'Veliko Tarnovo', 'Veliko Tarnovo, ul. Gurko 9', 'Yana Nikolova', '+359 87 120 9988', 'petya', 7],
  ];
  const cid: string[] = [];
  for (const [name, vat, city, addr, contact, phone, broker, terms] of custData) {
    const [c] = await db
      .insert(s.customers)
      .values({ companyName: name, vatNumber: vat, vatValid: true, vatCheckedAt: new Date(), country: 'BG', registeredAddress: addr, deliveryAddress: addr, city, contactName: contact, phone, invoiceEmail: `office@${name.toLowerCase().split(' ')[0]}.bg`, proformaLanguage: 'bg', paymentTermsDays: terms, brokerId: uid[broker], status: 'active', approvedAt: days(250), approvedById: uid.maya, createdById: uid[broker], createdAt: days(250) })
      .returning();
    await db.insert(s.customerContacts).values({ customerId: c.id, name: contact, phone, email: c.invoiceEmail, role: 'Main contact' });
    cid.push(c.id);
  }

  // ---------- Orders through the real flow ----------
  async function shift(orderId: string, ageDays: number) {
    const iv = sql.raw(`interval '${Math.round(ageDays)} days'`);
    await db.execute(sql`update orders set created_at = created_at - ${iv}, request_sent_at = request_sent_at - ${iv}, paid_at = paid_at - ${iv}, sent_to_warehouse_at = sent_to_warehouse_at - ${iv}, delivered_at = delivered_at - ${iv}, invoiced_at = invoiced_at - ${iv}, reserved_until = reserved_until - ${iv}, proforma_expires_at = proforma_expires_at - ${iv}, payment_due_on = payment_due_on - ${iv} where id = ${orderId}`);
    await db.execute(sql`update payments set received_on = received_on - ${iv}, created_at = created_at - ${iv} where order_id = ${orderId}`);
    await db.execute(sql`update documents set created_at = created_at - ${iv} where order_id = ${orderId}`);
    await db.execute(sql`update stock_movements set created_at = created_at - ${iv} where order_id = ${orderId}`);
    await db.execute(sql`update commission_entries set created_at = created_at - ${iv}, ready_at = ready_at - ${iv} where order_id = ${orderId}`);
  }
  const fakeNote = { buffer: Buffer.from('%PDF-1.4\n% signed delivery note (demo)\n'), originalname: 'signed-note.pdf', mimetype: 'application/pdf' };

  type Stage = 'draft' | 'sent' | 'paid' | 'warehouse' | 'delivered' | 'invoiced';
  async function order(broker: string, customer: number, cartons: CartonsByFlavour, stage: Stage, ageDays: number) {
    const a = ctx(broker);
    const { id } = await orders.createDraft(a, { customerId: cid[customer], cartons });
    if (stage !== 'draft') {
      await orders.sendPaymentRequest(a, id);
      if (stage !== 'sent') {
        const [o] = await db.select().from(s.orders).where(eq(s.orders.id, id));
        await orders.confirmPayment(ctx('elena'), id, { receivedOn: isoDate(), amountCents: o.totalCents, method: 'bank_transfer', bankReference: `BNK${Math.floor(100000 + Math.random() * 899999)}` });
        const [paid] = await db.select().from(s.orders).where(eq(s.orders.id, id));
        if (stage !== 'paid' && paid.status === 'ready_to_send') {
          await orders.sendToWarehouse(admin, id);
          if (stage === 'delivered' || stage === 'invoiced') {
            await orders.deliver(ctx('georgi'), id, fakeNote);
            if (stage === 'invoiced') await orders.issueInvoice(ctx('elena'), id);
          }
        }
      }
    }
    await shift(id, ageDays);
    return id;
  }

  // History across the year for P&L and deal profit.
  const history: Array<[string, number, CartonsByFlavour, number]> = [
    ['ivan', 0, { aloha: 30, gaia: 20, kyoto: 10 }, 200],
    ['petya', 2, { santorini: 40, kyoto: 30 }, 185],
    ['ivan', 1, { aloha: 120, gaia: 100, santorini: 60 }, 170],
    ['dimitar', 4, { aloha: 60, kyoto: 50 }, 150],
    ['petya', 3, { gaia: 30, santorini: 30 }, 132],
    ['ivan', 5, { aloha: 45, gaia: 45, kyoto: 30 }, 118],
    ['dimitar', 6, { aloha: 150, gaia: 120, santorini: 90, kyoto: 90 }, 96],
    ['petya', 2, { aloha: 40, santorini: 40 }, 80],
    ['ivan', 0, { aloha: 60, gaia: 40 }, 64],
    ['petya', 7, { kyoto: 50, gaia: 20 }, 48],
    ['ivan', 1, { aloha: 90, santorini: 60 }, 33],
    ['dimitar', 4, { gaia: 60, kyoto: 40 }, 22],
  ];
  for (const [broker, c, cart, age] of history) await order(broker, c, cart, 'invoiced', age);

  await order('petya', 3, { aloha: 30, gaia: 30 }, 'delivered', 6);
  await order('ivan', 5, { santorini: 25, kyoto: 25 }, 'delivered', 4);
  await order('dimitar', 6, { aloha: 80, gaia: 60 }, 'warehouse', 2);
  await order('ivan', 1, { aloha: 50, gaia: 30, kyoto: 20 }, 'paid', 1);
  // Kyoto runs short: this one waits for the late purchase.
  await order('petya', 7, { kyoto: 400, santorini: 60 }, 'paid', 3);
  const poOrderId = await order('ivan', 0, { aloha: 40, kyoto: 20 }, 'sent', 2);
  // A broker's upload on their own order (10 Nov feedback): the customer's purchase order, shown in Documents; the Admins are told.
  const poFile = Buffer.from('%PDF-1.4\n% Customer purchase order PO-1187 (demo)\n');
  const po = await orders.upload(ctx('ivan'), poOrderId, { buffer: poFile, originalname: 'PO-Sunset-Beach.pdf', mimetype: 'application/pdf', size: poFile.length }, { kind: 'purchase_order' });
  await db.execute(sql`update documents set created_at = now() - interval '1 day' where id = ${po.id}`);
  await order('petya', 2, { gaia: 50, santorini: 30 }, 'sent', 12);
  await order('dimitar', 4, { aloha: 60, gaia: 40, santorini: 20 }, 'sent', 38);
  await order('ivan', 5, { kyoto: 45 }, 'sent', 110);
  await order('dimitar', 6, { aloha: 20, gaia: 15 }, 'draft', 4);
  await order('petya', 3, { santorini: 30 }, 'draft', 1);

  // Pending requests for the "Needs your OK" queue.
  const draftId = await order('ivan', 1, { aloha: 120, gaia: 100 }, 'draft', 0);
  await orders.requestSpecialPrice(ctx('ivan'), draftId, 505, 'Repeat customer, wants the 417+ tier price for 220 cartons.');
  const sentId = await order('petya', 2, { santorini: 30, kyoto: 30 }, 'sent', 1);
  await orders.requestCorrection(ctx('petya'), sentId, { santorini: 30, kyoto: 20, aloha: 10 }, 'Customer swapped 10 Kyoto for Aloha.');
  const [newCust] = await db
    .insert(s.customers)
    .values({ companyName: 'Sozopol Harbour Café EOOD', vatNumber: 'BG205339918', vatValid: true, vatCheckedAt: new Date(), country: 'BG', registeredAddress: 'Sozopol, ul. Kraybrezhna 7', city: 'Sozopol', contactName: 'Vesela Dobreva', phone: '+359 88 640 1203', invoiceEmail: 'hello@sozopolharbour.bg', proformaLanguage: 'bg', brokerId: uid.ivan, status: 'needs_approval', createdById: uid.ivan })
    .returning();
  await db.insert(s.approvalRequests).values({ type: 'new_customer', customerId: newCust.id, requestedById: uid.ivan, reason: 'Summer café on the harbour, 3 venues.' });

  // One customer whose ownership has run out: free to claim.
  await db.update(s.customers).set({ ownedUntil: isoDate(days(12)) }).where(eq(s.customers.id, cid[7]));

  // An archived house customer (no broker): the Customers "Archived" chip.
  await db.insert(s.customers).values({ companyName: 'Pirin Mountain Hotel EOOD', vatNumber: 'BG040534040', vatValid: true, vatCheckedAt: new Date(), country: 'BG', registeredAddress: 'ul. Pirin 12', postcode: '2770', city: 'Bansko', contactName: 'Georgi Dimov', phone: '', invoiceEmail: 'office@pirinhotel.bg', proformaLanguage: 'bg', paymentTerms: 'before_shipping', brokerId: null, status: 'archived', approvedAt: new Date(), createdById: uid.royi });

  // Approve-and-decline examples for the broker view.
  const [declined] = await db
    .insert(s.customers)
    .values({ companyName: 'Rila Trail Hut', vatNumber: 'BG000000001', vatValid: false, country: 'BG', registeredAddress: 'Rila', contactName: 'Unknown', phone: '-', invoiceEmail: 'info@rilahut.bg', brokerId: uid.dimitar, status: 'needs_approval', createdById: uid.dimitar })
    .returning();
  const [req] = await db.insert(s.approvalRequests).values({ type: 'new_customer', customerId: declined.id, requestedById: uid.dimitar }).returning();
  await approvals.decline(admin, req.id, 'wrong_details', 'The VAT number is not valid in VIES. Please check it with the customer.');

  // Some commission already paid out.
  await db.update(s.commissionEntries).set({ status: 'paid', sentAt: days(60), paidAt: days(55) }).where(inArray(s.commissionEntries.orderId, sql`(select id from orders where paid_at < now() - interval '90 days')`));

  // ---------- Events, expenses, bank ----------
  const [evt] = await db.insert(s.events).values({ name: 'Spirit of Burgas', startsOn: isoDate(days(95)), endsOn: isoDate(days(92)), place: 'Burgas, North Beach', kind: 'festival', brokerIds: [uid.ivan, uid.dimitar], createdById: uid.maya }).returning();
  for (const [f, cartons] of [['aloha', 20], ['gaia', 15]] as Array<[Flavour, number]>) {
    await db.insert(s.stockMovements).values({ flavour: f, units: -cartons * 24, kind: 'event_out', reason: 'to_event', warehouseId: mainWh.id, byId: uid.maya, createdAt: days(96) });
    await db.insert(s.stockMovements).values({ flavour: f, units: cartons * 24, kind: 'event_out', eventId: evt.id, reason: 'to_event', warehouseId: mainWh.id, byId: uid.maya, createdAt: days(96) });
    const soldUnits = Math.round(cartons * 0.7) * 24;
    await db.insert(s.stockMovements).values({ flavour: f, units: -soldUnits, kind: 'event_sale', eventId: evt.id, warehouseId: mainWh.id, byId: uid.ivan, createdAt: days(92) });
    // Brokers sell at events with the normal commission (A13); this festival was paid out.
    await db.insert(s.commissionEntries).values({ brokerId: uid.ivan, eventId: evt.id, units: soldUnits, amountCents: soldUnits * 50, status: 'paid', readyAt: days(92), sentAt: days(60), paidAt: days(55), createdAt: days(92) });
  }
  // What the festival took (FR-EVT-3): 600 units sold, excl. VAT.
  await db.insert(s.eventSales).values({ eventId: evt.id, brokerId: uid.ivan, units: 600, netCents: 270_000, recordedById: uid.maya, createdAt: days(92) });
  const exp: Array<[number, string, string, number, string | null]> = [];
  for (let m = 0; m < 10; m++) {
    exp.push([m * 30 + 3, 'office', 'Office rent, Sofia', 120_000, null]);
    exp.push([m * 30 + 8, 'software', 'Accounting software', 4_900, null]);
    if (m % 2 === 0) exp.push([m * 30 + 15, 'marketing', 'Instagram campaign', 35_000, null]);
    if (m % 3 === 1) exp.push([m * 30 + 20, 'travel', 'Broker travel, Black Sea coast', 18_500, null]);
  }
  exp.push([93, 'events', 'Spirit of Burgas stand and staff', 240_000, evt.id]);
  // Statuses (24 Nov design round): older ones paid by bank transfer; the recent ones To pay (due 14 days after),
  // one of them already Late and one Sent to pay.
  for (const [age, category, description, net, eventId] of exp) {
    const paid = age > 20;
    const sent = !paid && category === 'marketing';
    // The software bill is due 2 days after it, so it shows as Late.
    const dueAge = sent ? age - 30 : category === 'software' ? age - 2 : age - 14;
    await db.insert(s.expenses).values({
      spentOn: isoDate(days(age)),
      category,
      description,
      netCents: net,
      vatRate: 0.2,
      totalCents: Math.round(net * 1.2),
      paid,
      paidOn: paid ? isoDate(days(Math.max(0, age - 3))) : null,
      paidVia: paid ? (category === 'travel' ? 'card' : 'bank_transfer') : null,
      dueOn: paid ? null : isoDate(days(dueAge)),
      sentAt: sent ? days(Math.max(0, age - 2)) : null,
      eventId,
      createdById: uid.elena,
    });
  }
  await db.insert(s.bankBalances).values({ account: 'UniCredit Bulbank · EUR', balanceOn: isoDate(days(9)), balanceCents: 8_642_310, recordedById: uid.elena });

  // ---------- Broker set-up: company and bank details, broker agreement ----------
  const brokerDetails: Array<[string, string, string, string, string, string, string, string]> = [
    ['ivan', 'Kolev Trade EOOD', 'BG204518873', 'ul. Graf Ignatiev 12', 'Sofia', 'Fibank', 'BG11FINV91501014771636', 'FINVBGSF'],
    ['petya', 'PG Sales OOD', 'BG205992014', 'bul. Vasil Levski 44', 'Plovdiv', 'DSK Bank', 'BG80STSA93000024158731', 'STSABGSF'],
    ['dimitar', 'Stoyanov Consult EOOD', 'BG203877215', 'ul. Tsar Simeon 5', 'Varna', 'UniCredit Bulbank', 'BG42UNCR70001522734511', 'UNCRBGSF'],
    ['nikolay', 'Marinov Distribution EOOD', 'BG206114390', 'ul. Aleksandrovska 21', 'Burgas', 'Postbank', 'BG47BPBI79401068452301', 'BPBIBGSF'],
  ];
  for (const [key, companyName, vatNumber, address, city, bankName, iban, bic] of brokerDetails) {
    const who = ctx(key);
    await brokerSetup.saveCompany(who, { registeredIn: 'bg', country: 'BG', vatNumber, companyName, address, city, vatRegistered: true, managerName: who.user.name, managerRole: 'Manager', payoutEmail: who.user.email });
    await brokerSetup.saveBank(who, { accountHolder: companyName, iban, bic, bankName });
    await brokerSetup.sign(who, { method: 'app', name: who.user.name }, null);
    if (key !== 'nikolay') await brokerSetup.countersign(ctx('royi'), uid[key], { name: 'Royi Levi', agree: true });
  }
  // The long-standing brokers signed when they joined; only Nikolay's request is new.
  await db.update(s.brokerProfiles).set({ companyAt: days(260), detailsAt: days(260), signedAt: days(260), countersignedAt: days(259), updatedAt: days(259) }).where(inArray(s.brokerProfiles.userId, [uid.ivan, uid.petya, uid.dimitar]));
  await db.update(s.brokerProfiles).set({ companyAt: days(1), detailsAt: days(1), signedAt: days(1), updatedAt: days(1) }).where(eq(s.brokerProfiles.userId, uid.nikolay));
  await db.update(s.notifications).set({ readAt: days(259), createdAt: days(260) }).where(sql`${s.notifications.type} in ('broker_signed', 'broker_setup_done') and ${s.notifications.link} not like ${'%' + uid.nikolay}`);
  await db.update(s.notifications).set({ createdAt: days(1) }).where(sql`${s.notifications.type} = 'broker_signed' and ${s.notifications.link} like ${'%' + uid.nikolay}`);

  await app.close();
  console.log('\nSeeded ANANDA demo data.');
  console.log('Sign in with any of these: enter the e-mail, then open the sign-in link from the inbox (Mailpit locally):');
  for (const p of people) console.log(`  ${p.email.padEnd(24)} ${ROLE_NAMES[p.role][0]}`);
  console.log('Admins and Finance set up two-step sign-in at their first sign-in: scan the QR code, then confirm a code (000000 works locally). Brokers and the warehouse are never asked for a code.');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

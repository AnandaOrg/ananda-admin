import { BadRequestException, ConflictException, HttpException, HttpStatus, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { and, eq, inArray, lt, sql } from 'drizzle-orm';
import { InjectDb, type Db, type DbOrTx, type Tx } from '../db/db.module';
import { accountingSync, customers, documents, orders, type AccountingEntity, type AccountingSyncStatus } from '../db/schema';
import { AuditService } from '../core/audit.service';
import { NotifyService } from '../core/notify.service';
import { SettingsService } from '../core/settings.service';
import type { AuthContext } from '../common/context';
import { SMETNI_DEFAULT_URL, SmetniApi, type SmetniInvoiceInput, type SmetniOutcome } from './smetni.client';
import { clientHash, clientInput, describeRejection, missingClientFields, newIdempotencyKey, totalsOf } from './smetni.mapping';

type SyncRow = typeof accountingSync.$inferSelect;

/** What Smetni made for an order's invoice: its number becomes the invoice number in ANANDA. */
export interface SmetniInvoiceRef {
  syncId: string;
  documentId: string;
  number: string;
  netCents: number | null;
  vatCents: number | null;
  totalCents: number | null;
}

/** A sync that is still being sent: another click waits this long before it may try again. */
const IN_FLIGHT_MS = 90_000;

/** 502: Smetni did not answer, so we don't know yet. The message tells the user what to do. */
class SmetniUnavailable extends HttpException {
  constructor(message: string) {
    super({ message, code: 'smetni_unavailable' }, HttpStatus.BAD_GATEWAY);
  }
}

/**
 * Accounting in Smetni: customers become Smetni clients, invoices are issued there (Smetni numbers them),
 * credit notes are marked for entry by hand until Smetni's API accepts them.
 *
 * Switched on by SMETNI_API_KEY. Without it every method that would call Smetni is skipped by its callers
 * (`enabled` is false) and ANANDA numbers its own invoices as before.
 *
 * Never call Smetni inside a database transaction: claim the record in one transaction, call Smetni, then
 * record the result in another.
 */
@Injectable()
export class AccountingService {
  private readonly log = new Logger('Smetni');
  private api: SmetniApi | null;
  private bankCache: { id: string; at: number } | null = null;

  constructor(
    @InjectDb() private readonly db: Db,
    private readonly audit: AuditService,
    private readonly notify: NotifyService,
    private readonly settings: SettingsService,
  ) {
    const key = process.env.SMETNI_API_KEY?.trim();
    this.api = key ? new SmetniApi({ baseUrl: process.env.SMETNI_API_URL?.trim() || SMETNI_DEFAULT_URL, apiKey: key, timeoutMs: 30_000 }) : null;
  }

  get enabled(): boolean {
    return this.api !== null;
  }

  /** For the demo seed: nothing it creates goes to Smetni, whatever the environment says. */
  disable() {
    this.api = null;
  }

  private get smetni(): SmetniApi {
    if (!this.api) throw new ConflictException({ message: 'Smetni is not connected (SMETNI_API_KEY is not set)' });
    return this.api;
  }

  // ---------- The sync record ----------

  /**
   * Takes the record for one send, inside the caller's transaction. Only one send per record runs at a time;
   * a record that is done, or that a person must check first, is refused with the reason.
   */
  async claim(tx: Tx, entity: AccountingEntity, localId: string, userId: string | null, makeKey?: () => string): Promise<SyncRow> {
    await tx
      .insert(accountingSync)
      .values({ entity, localId, status: 'pending', requestedById: userId, idempotencyKey: makeKey?.() ?? null })
      .onConflictDoNothing({ target: [accountingSync.entity, accountingSync.localId] });
    const [row] = await tx.select().from(accountingSync).where(and(eq(accountingSync.entity, entity), eq(accountingSync.localId, localId))).for('update');
    const fresh = row.attempts === 0 && row.status === 'pending';
    if (!fresh) {
      if (row.status === 'synced' && entity !== 'customer') throw new ConflictException({ message: 'This is already in Smetni' });
      if (row.status === 'pending' && row.lastAttemptAt && Date.now() - row.lastAttemptAt.getTime() < IN_FLIGHT_MS) {
        throw new ConflictException({ message: 'This is being sent to Smetni right now. Try again in a minute.' });
      }
      if (row.status === 'needs_check') throw new ConflictException({ message: row.lastError ?? 'Check this in Smetni first' });
    }
    const [claimed] = await tx
      .update(accountingSync)
      .set({
        status: row.status === 'created' ? 'created' : 'pending',
        attempts: row.attempts + 1,
        lastAttemptAt: new Date(),
        requestedById: userId ?? row.requestedById,
        idempotencyKey: row.idempotencyKey ?? makeKey?.() ?? null,
        updatedAt: new Date(),
      })
      .where(eq(accountingSync.id, row.id))
      .returning();
    return claimed;
  }

  private async mark(id: string, status: AccountingSyncStatus, patch: Partial<SyncRow> = {}, tx: DbOrTx = this.db) {
    await tx
      .update(accountingSync)
      .set({ ...patch, status, updatedAt: new Date() })
      .where(eq(accountingSync.id, id));
  }

  // ---------- Customers → Smetni clients ----------

  /**
   * The Smetni client to invoice this customer as. Created on the first invoice, and again when the invoice
   * details (name, VAT, address) changed since: Smetni's API cannot update a client, and an invoice must carry
   * the buyer's current details.
   */
  async ensureClient(auth: AuthContext, customerId: string): Promise<string> {
    const [c] = await this.db.select().from(customers).where(eq(customers.id, customerId));
    if (!c) throw new NotFoundException({ message: 'Customer not found' });
    const missing = missingClientFields(c);
    if (missing.length) {
      const label: Record<string, string> = { companyName: 'company name', registeredAddress: 'registered address', city: 'city', postcode: 'postcode' };
      throw new BadRequestException({
        code: 'smetni_customer_incomplete',
        message: `Add the ${missing.map((m) => label[m]).join(', ')} of ${c.companyName} first. Smetni needs them on every invoice.`,
        fields: Object.fromEntries(missing.map((m) => [m, 'Needed for the invoice in Smetni'])),
      });
    }
    const hash = clientHash(c);
    if (c.smetniClientId && c.smetniClientHash === hash) return c.smetniClientId;
    // Linked by hand: trust the link and remember the details it now stands for.
    if (c.smetniClientId && c.smetniClientHash === null) {
      await this.db.update(customers).set({ smetniClientHash: hash }).where(eq(customers.id, c.id));
      return c.smetniClientId;
    }

    const sync = await this.db.transaction((tx) => this.claim(tx, 'customer', c.id, auth.user.id));
    const r = await this.smetni.createClient(clientInput(c));
    if (r.kind !== 'ok') {
      const message = r.kind === 'rejected' ? describeRejection(r) : r.message;
      await this.mark(sync.id, r.kind === 'rejected' ? 'failed' : 'unknown', { lastError: message });
      this.log.warn(`Client for customer ${c.id} not created: ${message}`);
      if (r.kind === 'unknown') throw new SmetniUnavailable(`${message}. Try again in a minute.`);
      throw this.refusal(r, `Smetni did not accept ${c.companyName} as a client: ${message}`);
    }
    const previous = c.smetniClientId;
    await this.db.transaction(async (tx) => {
      await tx.update(customers).set({ smetniClientId: r.value.id, smetniClientHash: hash }).where(eq(customers.id, c.id));
      await this.mark(sync.id, 'synced', { externalId: r.value.id, externalNumber: r.value.clientNumber ?? null, lastError: null }, tx);
      await this.audit.log(
        auth,
        {
          category: 'customers',
          action: previous ? 'smetni_client_replaced' : 'smetni_client_created',
          recordType: 'customer',
          recordId: c.id,
          recordLabel: c.companyName,
          changes: { smetniClientId: { from: previous, to: r.value.id } },
        },
        tx,
      );
      if (previous) await this.notify.send('smetni_client_replaced', { roles: ['system_admin', 'admin', 'finance'] }, { customer: c.companyName }, `/customers/${c.id}`, tx);
    });
    return r.value.id;
  }

  /** Customer card › link to a client that already exists in Smetni (before its first invoice from ANANDA). */
  async linkCustomer(auth: AuthContext, customerId: string, smetniClientId: string | null) {
    const [c] = await this.db.select().from(customers).where(eq(customers.id, customerId));
    if (!c) throw new NotFoundException({ message: 'Customer not found' });
    const id = smetniClientId?.trim() || null;
    if (id) {
      const r = await this.smetni.getClient(id);
      if (r.kind === 'unknown') throw new SmetniUnavailable(`${r.message}. Try again in a minute.`);
      if (r.kind === 'rejected') {
        if (r.status === 404 || r.status === 422 || r.status === 400) throw new BadRequestException({ message: 'Smetni has no client with this ID', fields: { smetniClientId: 'Smetni has no client with this ID' } });
        throw this.refusal(r, describeRejection(r));
      }
    }
    await this.db.transaction(async (tx) => {
      await tx.update(customers).set({ smetniClientId: id, smetniClientHash: null }).where(eq(customers.id, c.id));
      await this.audit.log(auth, { category: 'customers', action: 'smetni_client_linked', recordType: 'customer', recordId: c.id, recordLabel: c.companyName, changes: { smetniClientId: { from: c.smetniClientId, to: id } } }, tx);
    });
    return { ok: true, smetniClientId: id };
  }

  // ---------- Invoices ----------

  /** Claims the order's invoice for a send (inside the order's transaction). */
  claimInvoice(tx: Tx, orderId: string, orderNumber: string, userId: string) {
    return this.claim(tx, 'invoice', orderId, userId, () => newIdempotencyKey(orderNumber, randomUUID()));
  }

  /**
   * Issues the invoice in Smetni, or returns the one it already made for this order (same idempotency key).
   * Throws with a message for the user when Smetni says no or does not answer; the sync record keeps why.
   */
  async pushInvoice(sync: SyncRow, build: (bankAccountId: string) => SmetniInvoiceInput): Promise<SmetniInvoiceRef> {
    if (sync.status === 'created' && sync.externalId && sync.externalNumber) return this.refOf(sync);
    const fail = async (status: AccountingSyncStatus, message: string) => {
      await this.mark(sync.id, status, { lastError: message });
      this.log.warn(`Invoice for order ${sync.localId}: ${status}: ${message}`);
    };
    let bankAccountId: string;
    try {
      bankAccountId = await this.bankAccountId();
    } catch (e) {
      await fail('failed', e instanceof HttpException ? String((e.getResponse() as { message?: string }).message ?? e.message) : 'Smetni bank account lookup failed');
      throw e;
    }
    const r = await this.smetni.createInvoice(build(bankAccountId), sync.idempotencyKey!);
    if (r.kind === 'unknown') {
      await fail('unknown', r.message);
      throw new SmetniUnavailable(`${r.message}. Press Issue invoice again: Smetni will not make a second invoice for this order.`);
    }
    if (r.kind === 'rejected') {
      if (r.status === 409 && r.code === 'idempotency_key_unavailable') {
        const message = 'The invoice Smetni made for this order was deleted there. Check Smetni, then send it as a new invoice.';
        await fail('needs_check', message);
        throw new ConflictException({ code: 'smetni_needs_check', message });
      }
      const message = describeRejection(r);
      await fail('failed', message);
      throw this.refusal(r, `Smetni did not accept the invoice: ${message}`);
    }
    const inv = r.value;
    if (!inv?.id || !inv.documentNumber || inv.status === 'draft') {
      const message = `Smetni kept the invoice as a draft without a number${inv?.id ? ` (Smetni document ${inv.id})` : ''}. Issue or delete it in Smetni, then send it as a new invoice.`;
      await fail('needs_check', message);
      throw new ConflictException({ code: 'smetni_needs_check', message });
    }
    const totals = totalsOf(inv.totals);
    const [row] = await this.db
      .update(accountingSync)
      .set({
        status: 'created',
        externalId: inv.id,
        externalNumber: inv.documentNumber,
        externalNetCents: totals?.netCents ?? null,
        externalVatCents: totals?.vatCents ?? null,
        externalTotalCents: totals?.totalCents ?? null,
        lastError: null,
        updatedAt: new Date(),
      })
      .where(eq(accountingSync.id, sync.id))
      .returning();
    return this.refOf(row);
  }

  /**
   * A send ended before Smetni made the invoice (e.g. the customer lacks a postcode): let the next click
   * try again at once. Statuses pushInvoice already set (failed, unknown, needs_check, created) are kept.
   */
  async releaseInvoice(syncId: string, error: unknown) {
    const res = error instanceof HttpException ? (error.getResponse() as { message?: string }) : null;
    const message = res?.message ?? (error instanceof Error ? error.message : 'Not sent');
    await this.db
      .update(accountingSync)
      .set({ status: 'failed', lastError: String(message).slice(0, 500), updatedAt: new Date() })
      .where(and(eq(accountingSync.id, syncId), eq(accountingSync.status, 'pending')));
  }

  private refOf(row: SyncRow): SmetniInvoiceRef {
    return { syncId: row.id, documentId: row.externalId!, number: row.externalNumber!, netCents: row.externalNetCents, vatCents: row.externalVatCents, totalCents: row.externalTotalCents };
  }

  /** The invoice is recorded in ANANDA (same transaction as the document). Tells Finance if Smetni's total differs. */
  async invoiceRecorded(tx: Tx, ref: SmetniInvoiceRef, order: { id: string; number: string }, ourTotalCents: number) {
    await this.mark(ref.syncId, 'synced', { lastError: null }, tx);
    if (ref.totalCents !== null && ref.totalCents !== ourTotalCents) {
      await this.notify.send('smetni_total_mismatch', { roles: ['system_admin', 'admin', 'finance'] }, { order: order.number, doc: ref.number, smetniCents: ref.totalCents, ourCents: ourTotalCents }, `/sales/${order.id}`, tx);
    }
  }

  /** Smetni's bank account for invoices: the one with ANANDA's IBAN (Settings › Bank), else Smetni's default. */
  private async bankAccountId(): Promise<string> {
    const fromEnv = process.env.SMETNI_BANK_ACCOUNT_ID?.trim();
    if (fromEnv) return fromEnv;
    if (this.bankCache && Date.now() - this.bankCache.at < 10 * 60_000) return this.bankCache.id;
    const r = await this.smetni.bankAccounts();
    if (r.kind === 'unknown') throw new SmetniUnavailable(`${r.message}. Try again in a minute.`);
    if (r.kind === 'rejected') throw this.refusal(r, `Smetni did not list its bank accounts: ${describeRejection(r)}`);
    const accounts = r.value.data ?? [];
    const iban = (await this.settings.get('bank')).iban?.replace(/\s+/g, '').toUpperCase();
    const pick = accounts.find((a) => iban && a.iban?.replace(/\s+/g, '').toUpperCase() === iban) ?? accounts.find((a) => a.isDefault) ?? accounts[0];
    if (!pick) throw new BadRequestException({ code: 'smetni_no_bank_account', message: 'Add a bank account in Smetni first: an issued invoice needs one.' });
    this.bankCache = { id: pick.id, at: Date.now() };
    return pick.id;
  }

  /** "Send as a new invoice" after Smetni lost the first one: a new key, so Smetni makes a new invoice. */
  async newInvoiceKey(auth: AuthContext, orderId: string) {
    return this.db.transaction(async (tx) => {
      const [o] = await tx.select({ id: orders.id, number: orders.number, status: orders.status }).from(orders).where(eq(orders.id, orderId));
      if (!o) throw new NotFoundException({ message: 'Order not found' });
      const [row] = await tx.select().from(accountingSync).where(and(eq(accountingSync.entity, 'invoice'), eq(accountingSync.localId, orderId))).for('update');
      if (!row || row.status !== 'needs_check') throw new ConflictException({ message: 'Nothing to check for this invoice' });
      await this.mark(row.id, 'failed', { idempotencyKey: newIdempotencyKey(o.number, randomUUID()), externalId: null, externalNumber: null, externalNetCents: null, externalVatCents: null, externalTotalCents: null, lastError: null }, tx);
      await this.audit.log(auth, { category: 'documents', action: 'smetni_invoice_reset', recordType: 'order', recordId: o.id, recordLabel: o.number, meta: { previousKey: row.idempotencyKey, previousError: row.lastError } }, tx);
      return { ok: true };
    });
  }

  // ---------- Credit notes ----------

  /**
   * Smetni's API makes invoices only, so a credit note is marked for entry by hand and Finance is told.
   * Call after the credit note's transaction commits.
   */
  async creditNoteIssued(auth: AuthContext, doc: { id: string; number: string }, order: { id: string; number: string }) {
    await this.db.transaction(async (tx) => {
      await tx.insert(accountingSync).values({ entity: 'credit_note', localId: doc.id, status: 'manual', requestedById: auth.user.id }).onConflictDoNothing({ target: [accountingSync.entity, accountingSync.localId] });
      await this.notify.send('smetni_manual', { roles: ['system_admin', 'admin', 'finance'] }, { doc: doc.number, order: order.number }, `/sales/${order.id}`, tx);
    });
  }

  /** A person entered the credit note in Smetni (optionally with the number Smetni gave it). */
  async creditNoteEntered(auth: AuthContext, documentId: string, smetniNumber?: string | null) {
    return this.db.transaction(async (tx) => {
      const [doc] = await tx.select({ id: documents.id, number: documents.number, orderId: documents.orderId, type: documents.type }).from(documents).where(eq(documents.id, documentId));
      if (!doc || doc.type !== 'credit_note') throw new NotFoundException({ message: 'Credit note not found' });
      const [row] = await tx.select().from(accountingSync).where(and(eq(accountingSync.entity, 'credit_note'), eq(accountingSync.localId, documentId))).for('update');
      if (!row || row.status !== 'manual') throw new ConflictException({ message: 'This credit note is not waiting to be entered in Smetni' });
      await this.mark(row.id, 'done', { externalNumber: smetniNumber?.trim() || null }, tx);
      await this.audit.log(auth, { category: 'documents', action: 'smetni_credit_note_entered', recordType: 'order', recordId: doc.orderId ?? doc.id, recordLabel: doc.number ?? undefined, meta: { documentId, smetniNumber: smetniNumber?.trim() || null } }, tx);
      return { ok: true };
    });
  }

  // ---------- Reading ----------

  /** The order's Smetni state for the order page: the invoice send and each credit note. */
  async forOrder(orderId: string, creditNoteIds: string[]) {
    if (!this.enabled) return { enabled: false as const, invoice: null, creditNotes: {} as Record<string, { status: AccountingSyncStatus; smetniNumber: string | null }> };
    const rows = await this.db
      .select()
      .from(accountingSync)
      .where(
        creditNoteIds.length
          ? sql`(${accountingSync.entity} = 'invoice' and ${accountingSync.localId} = ${orderId}) or (${accountingSync.entity} = 'credit_note' and ${inArray(accountingSync.localId, creditNoteIds)})`
          : and(eq(accountingSync.entity, 'invoice'), eq(accountingSync.localId, orderId)),
      );
    const inv = rows.find((r) => r.entity === 'invoice');
    return {
      enabled: true as const,
      invoice: inv ? { status: inv.status, lastError: inv.lastError, attempts: inv.attempts, lastAttemptAt: inv.lastAttemptAt, smetniNumber: inv.externalNumber } : null,
      creditNotes: Object.fromEntries(rows.filter((r) => r.entity === 'credit_note').map((r) => [r.localId, { status: r.status, smetniNumber: r.externalNumber }])),
    };
  }

  /** Settings: is Smetni connected, and which bank account invoices use. Calls Smetni. */
  async status() {
    if (!this.api) return { enabled: false, connected: false, baseUrl: null, bankAccount: null, series: [], error: null };
    const ping = await this.api.ping();
    if (ping.kind !== 'ok') return { enabled: true, connected: false, baseUrl: this.api.baseUrl, bankAccount: null, series: [], error: ping.kind === 'rejected' ? describeRejection(ping) : ping.message };
    const [bank, series] = await Promise.all([this.api.bankAccounts(), this.api.invoiceSeries()]);
    let bankAccount: { id: string; iban: string; name: string | null } | null = null;
    try {
      const id = await this.bankAccountId();
      const a = bank.kind === 'ok' ? (bank.value.data ?? []).find((x) => x.id === id) : undefined;
      bankAccount = { id, iban: a?.iban ?? '', name: a?.name ?? null };
    } catch {
      bankAccount = null;
    }
    return {
      enabled: true,
      connected: true,
      baseUrl: this.api.baseUrl,
      bankAccount,
      seriesId: process.env.SMETNI_SERIES_ID?.trim() || null,
      series: series.kind === 'ok' ? (series.value.data ?? []).map((s) => ({ id: s.id, name: s.name, prefix: s.prefix ?? null, isDefault: !!s.isDefault })) : [],
      error: null,
    };
  }

  /** The numbering series for new invoices: SMETNI_SERIES_ID, else Smetni's default. */
  get seriesId(): string | null {
    return process.env.SMETNI_SERIES_ID?.trim() || null;
  }

  // ---------- Daily check ----------

  /**
   * Invoices that did not reach Smetni and were left so (no one pressed Issue invoice again): Finance and
   * the Admins hear about each once a day, with what to do.
   */
  async remindStuck() {
    if (!this.enabled) return { reminded: 0 };
    const hourAgo = new Date(Date.now() - 60 * 60_000);
    const rows = await this.db
      .select({ id: accountingSync.id, status: accountingSync.status, orderId: orders.id, number: orders.number })
      .from(accountingSync)
      .innerJoin(orders, eq(orders.id, accountingSync.localId))
      .where(
        and(
          eq(accountingSync.entity, 'invoice'),
          inArray(accountingSync.status, ['failed', 'unknown', 'needs_check', 'created', 'pending']),
          lt(accountingSync.updatedAt, hourAgo),
          inArray(orders.status, ['delivered', 'delivered_part']),
        ),
      );
    for (const r of rows) {
      const state = r.status === 'pending' ? 'unknown' : r.status;
      await this.notify.send('smetni_invoice_stuck', { roles: ['system_admin', 'admin', 'finance'] }, { order: r.number, state }, `/sales/${r.orderId}`);
    }
    return { reminded: rows.length };
  }

  /** A 4xx from Smetni as our error: a bad key is the server's problem, anything else is the input's. */
  private refusal(r: Extract<SmetniOutcome<unknown>, { kind: 'rejected' }>, message: string): HttpException {
    if (r.status === 401 || r.status === 403) {
      return new HttpException({ code: 'smetni_key', message: `Smetni refused the API key (${r.message}). Check SMETNI_API_KEY and its scopes.` }, HttpStatus.BAD_GATEWAY);
    }
    return new BadRequestException({ code: `smetni_${r.code}`, message });
  }
}

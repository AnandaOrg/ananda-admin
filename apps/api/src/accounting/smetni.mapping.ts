/*
 * ANANDA → Smetni: what a customer and an invoice look like in Smetni. Pure functions with no package
 * imports, so tests can load them directly.
 */
import { createHash } from 'node:crypto';
import type { SmetniClientInput, SmetniInvoiceInput, SmetniLineItem, SmetniOutcome, SmetniTotals } from './smetni.client';

/** The customer fields Smetni needs, as stored in `customers`. */
export interface CustomerForSmetni {
  companyName: string;
  vatNumber: string;
  country: string;
  registeredAddress: string;
  city: string | null;
  postcode: string | null;
  contactName: string;
  invoiceEmail: string;
  proformaLanguage: string;
}

/** Smetni supports bg and en for a Bulgarian organization; Hebrew customers get English. */
export function smetniLanguage(lang: string | null | undefined): 'bg' | 'en' {
  return lang === 'bg' ? 'bg' : 'en';
}

const clean = (v: string | null | undefined) => (v ?? '').replace(/\s+/g, ' ').trim();

/** Fields Smetni requires on every client that the customer card leaves optional. Keys are customer form fields. */
export function missingClientFields(c: CustomerForSmetni): ('companyName' | 'registeredAddress' | 'city' | 'postcode')[] {
  const out: ('companyName' | 'registeredAddress' | 'city' | 'postcode')[] = [];
  if (!clean(c.companyName)) out.push('companyName');
  if (!clean(c.registeredAddress)) out.push('registeredAddress');
  if (!clean(c.city)) out.push('city');
  if (!clean(c.postcode)) out.push('postcode');
  return out;
}

/**
 * The company's identifiers for Smetni. A Bulgarian company needs its ЕИК (legalId) or a valid BG VAT number:
 * "BG123456789" is sent as the VAT number and its digits as the ЕИК; bare digits are an ЕИК (not VAT registered).
 */
export function identifiers(vatNumber: string, country: string): { vatNumber?: string; legalId?: string } {
  const v = vatNumber.replace(/[\s.-]/g, '').toUpperCase();
  if (!v) return {};
  if (/^\d{9,13}$/.test(v)) return country.toUpperCase() === 'BG' ? { legalId: v } : { vatNumber: v };
  const bg = /^BG(\d{9,10})$/.exec(v);
  if (bg) return { vatNumber: v, legalId: bg[1] };
  return { vatNumber: v };
}

export function clientInput(c: CustomerForSmetni): SmetniClientInput {
  const country = clean(c.country).toUpperCase() || 'BG';
  const email = clean(c.invoiceEmail);
  return {
    type: 'company',
    companyName: clean(c.companyName),
    ...identifiers(c.vatNumber, country),
    country,
    city: clean(c.city),
    postalCode: clean(c.postcode),
    address: clean(c.registeredAddress),
    ...(clean(c.contactName) ? { contactName: clean(c.contactName) } : {}),
    // The phone is free text in ANANDA; Smetni needs a dial code and a national number, so it is left out.
    ...(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? { email } : {}),
    currency: 'EUR',
    preferredLanguage: smetniLanguage(c.proformaLanguage),
  };
}

/**
 * Fingerprint of what prints on an invoice as the buyer. When it changes, the next invoice needs a new
 * Smetni client (the API cannot update clients). Phone, contact and e-mail changes don't count.
 */
export function clientHash(c: CustomerForSmetni): string {
  const parts = [c.companyName, c.vatNumber.replace(/[\s.-]/g, ''), c.country, c.registeredAddress, c.city, c.postcode].map((x) => clean(x).toLowerCase());
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 32);
}

export interface InvoiceLineForSmetni {
  flavour: string;
  units: number;
  unitPriceCents: number;
}

export interface InvoiceForSmetni {
  clientId: string;
  seriesId?: string | null;
  bankAccountId: string;
  /** YYYY-MM-DD, today. */
  issueDate: string;
  /** YYYY-MM-DD, the delivery day (the tax event). */
  taxEventDate?: string | null;
  /** YYYY-MM-DD when the customer pays after the invoice (30 days after delivery); otherwise it is already paid. */
  dueOn?: string | null;
  language: string;
  orderNumber: string;
  vatRate: number;
  lines: InvoiceLineForSmetni[];
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Same product wording as the printed paper: "ANANDA Aloha · 250 ml". */
export function lineItems(lines: InvoiceLineForSmetni[], language: 'bg' | 'en', vatRate: number): SmetniLineItem[] {
  return lines
    .filter((l) => l.units > 0)
    .map((l) => ({
      description: `ANANDA ${cap(l.flavour)} · 250 ml`,
      quantity: l.units,
      pricePerUnit: l.unitPriceCents,
      vatRate,
      taxCode: 'standard' as const,
      unit: language === 'bg' ? 'бр.' : 'pcs',
    }));
}

export function invoiceInput(x: InvoiceForSmetni): SmetniInvoiceInput {
  const language = smetniLanguage(x.language);
  const taxEventDate = x.taxEventDate && x.taxEventDate <= x.issueDate ? x.taxEventDate : x.issueDate;
  return {
    clientId: x.clientId,
    documentType: 'invoice',
    status: 'issued',
    ...(x.seriesId ? { seriesId: x.seriesId } : {}),
    bankAccountId: x.bankAccountId,
    issueDate: x.issueDate,
    taxEventDate,
    // Paid before the invoice: due on the day it is issued. Otherwise the due day we told the customer.
    ...(x.dueOn && x.dueOn >= x.issueDate ? { dueDate: `${x.dueOn}T00:00:00Z` } : { paymentTermDays: 0 }),
    language,
    // Also what a person searches for in Smetni to find the order's invoice.
    purchaseOrderNumber: x.orderNumber,
    lineItems: lineItems(x.lines, language, x.vatRate),
  };
}

export function totalsOf(t: SmetniTotals | null | undefined): { netCents: number; vatCents: number; totalCents: number } | null {
  if (!t || typeof t.grossTotal !== 'number') return null;
  return { netCents: t.netTotal, vatCents: t.vatTotal, totalCents: t.grossTotal };
}

/** One readable sentence from a refusal, e.g. "validation failed (lineItems[0].description: description_required)". */
export function describeRejection(o: Extract<SmetniOutcome<unknown>, { kind: 'rejected' }>): string {
  const fields = Object.entries(o.fields)
    .slice(0, 3)
    .map(([k, v]) => `${k.replace(/^body\./, '')}: ${v}`);
  return fields.length ? `${o.message} (${fields.join('; ')})` : o.message;
}

/** The key we send so a repeated send returns the same invoice. New per invoice, kept across retries. */
export function newIdempotencyKey(orderNumber: string, uuid: string): string {
  return `ananda-invoice-${orderNumber}-${uuid}`.slice(0, 120);
}

/*
 * Smetni (accounting) REST API, v1. Plain TypeScript with no Nest or package imports, so tests can load
 * it directly (node --test --experimental-strip-types).
 *
 * Every call ends in one of three outcomes instead of throwing:
 *  - ok:       Smetni answered 2xx.
 *  - rejected: Smetni answered 4xx. Nothing was created; fix the input (or the key) and send again.
 *  - unknown:  no answer, a timeout or a 5xx. A create may or may not have happened. Invoices are safe to
 *              send again with the same Idempotency-Key; clients are not (Smetni has no key for them).
 */

export const SMETNI_DEFAULT_URL = 'https://api.smetni.ai/v1';

export interface SmetniConfig {
  /** e.g. https://api.smetni.ai/v1 (production) or https://api.dev.smetni.ai/v1 (development). */
  baseUrl: string;
  apiKey: string;
  timeoutMs?: number;
  /** For tests. */
  fetch?: typeof fetch;
}

export type SmetniOutcome<T> =
  | { kind: 'ok'; status: number; value: T }
  | { kind: 'rejected'; status: number; code: string; message: string; fields: Record<string, string>; requestId: string | null }
  | { kind: 'unknown'; status: number | null; message: string };

export interface SmetniClientInput {
  type: 'company' | 'individual';
  companyName?: string;
  vatNumber?: string;
  legalId?: string;
  country?: string;
  city: string;
  postalCode: string;
  address: string;
  contactName?: string;
  email?: string;
  currency?: string;
  preferredLanguage?: string;
}

export interface SmetniClient {
  id: string;
  clientNumber?: string | null;
  companyName?: string | null;
  country?: string | null;
  currency?: string | null;
  preferredLanguage?: string | null;
  type?: string;
  vatNumber?: string | null;
}

export type SmetniTaxCode = 'standard' | 'reduced' | 'zero' | 'exempt' | 'reverse_charge' | 'oss' | 'not_registered';

export interface SmetniLineItem {
  description: string;
  quantity: number;
  /** Minor units (cents) of the client's billing currency. */
  pricePerUnit: number;
  /** Percent, e.g. 20. */
  vatRate: number;
  taxCode?: SmetniTaxCode;
  unit?: string;
  itemId?: string;
}

export interface SmetniInvoiceInput {
  clientId: string;
  documentType: 'invoice';
  status: 'draft' | 'issued';
  seriesId?: string;
  bankAccountId?: string;
  /** YYYY-MM-DD */
  issueDate?: string;
  /** YYYY-MM-DD */
  taxEventDate?: string;
  /** RFC 3339, e.g. 2026-12-31T00:00:00Z. paymentTermDays wins when both are sent. */
  dueDate?: string;
  paymentTermDays?: number;
  language?: string;
  purchaseOrderNumber?: string;
  description?: string;
  additionalNotes?: string;
  lineItems: SmetniLineItem[];
}

export interface SmetniTotals {
  netTotal: number;
  vatTotal: number;
  grossTotal: number;
  discountTotal?: number;
  taxGroups?: { netAmount: number; vatAmount: number; vatRate: number }[] | null;
}

export interface SmetniInvoice {
  id: string;
  documentNumber: string | null;
  documentType: string;
  status: string;
  currency: string;
  clientId: string | null;
  seriesId: string;
  totals: SmetniTotals;
}

export interface SmetniBankAccount {
  id: string;
  iban: string;
  bic?: string;
  currency?: string;
  name?: string;
  isDefault?: boolean;
}

export interface SmetniSeries {
  id: string;
  name: string;
  prefix?: string;
  isDefault?: boolean;
}

export interface SmetniPage<T> {
  data: T[] | null;
  hasMore: boolean;
  nextCursor?: string;
}

interface SmetniErrorBody {
  error?: { type?: string; code?: string; message?: string; request_id?: string; errors?: { location?: string; message?: string }[] | null };
}

/**
 * A refusal that did not come from Smetni's application, e.g. "Smetni answered 403 (CloudFront, POP IAD89,
 * Error from cloudfront): Request blocked…". The headers and the start of the body show who blocked it.
 */
export function foreignAnswer(res: Pick<Response, 'status' | 'headers'>, body: string): string {
  const h = (k: string) => res.headers.get(k);
  const via = [
    h('via')?.includes('cloudfront') || h('x-amz-cf-id') ? 'CloudFront' : h('server'),
    h('x-amz-cf-pop') ? `POP ${h('x-amz-cf-pop')}` : null,
    h('x-cache'),
  ].filter(Boolean);
  const text = body
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
  return `Smetni answered ${res.status}${via.length ? ` (${via.join(', ')})` : ''}${text ? `: ${text}` : ''}`;
}

export class SmetniApi {
  readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly timeoutMs: number;
  private readonly fetchFn: typeof fetch;

  constructor(cfg: SmetniConfig) {
    this.baseUrl = cfg.baseUrl.replace(/\/+$/, '');
    this.apiKey = cfg.apiKey;
    this.timeoutMs = cfg.timeoutMs ?? 30_000;
    this.fetchFn = cfg.fetch ?? fetch;
  }

  ping() {
    return this.get<{ status: string; version?: string }>('/ping');
  }

  /** clients:write. Not idempotent: every successful call makes a new client. */
  createClient(input: SmetniClientInput) {
    return this.request<SmetniClient>('POST', '/clients', input);
  }

  /** clients:read */
  getClient(id: string) {
    return this.get<SmetniClient>(`/clients/${encodeURIComponent(id)}`);
  }

  /**
   * documents:write. The same idempotencyKey returns the invoice Smetni already made for it (even if the
   * body changed), so a timed-out send can be repeated safely. Use a new key only for a new invoice.
   */
  createInvoice(input: SmetniInvoiceInput, idempotencyKey: string) {
    return this.request<SmetniInvoice>('POST', '/documents', input, { 'Idempotency-Key': idempotencyKey });
  }

  /** documents:read */
  getDocument(id: string) {
    return this.get<SmetniInvoice & Record<string, unknown>>(`/documents/${encodeURIComponent(id)}`);
  }

  /** bank-accounts:read */
  bankAccounts() {
    return this.get<SmetniPage<SmetniBankAccount>>('/bank-accounts?limit=100');
  }

  /** invoice-series:read */
  invoiceSeries() {
    return this.get<SmetniPage<SmetniSeries>>('/invoice-series?limit=100');
  }

  /** Reads are retried once when Smetni does not answer; they never change anything. */
  private async get<T>(path: string): Promise<SmetniOutcome<T>> {
    const first = await this.request<T>('GET', path);
    return first.kind === 'unknown' ? this.request<T>('GET', path) : first;
  }

  private async request<T>(method: 'GET' | 'POST', path: string, body?: unknown, headers: Record<string, string> = {}): Promise<SmetniOutcome<T>> {
    let res: Response;
    try {
      res = await this.fetchFn(this.baseUrl + path, {
        method,
        headers: {
          accept: 'application/json',
          authorization: `Bearer ${this.apiKey}`,
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
          ...headers,
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (e) {
      const timedOut = e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError');
      return { kind: 'unknown', status: null, message: timedOut ? `Smetni did not answer within ${Math.round(this.timeoutMs / 1000)} seconds` : 'Smetni could not be reached' };
    }
    const text = await res.text().catch(() => '');
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    if (res.ok) return { kind: 'ok', status: res.status, value: json as T };
    if (res.status >= 500 || res.status === 408 || res.status === 429) {
      return { kind: 'unknown', status: res.status, message: `Smetni answered ${res.status}` };
    }
    const err = (json as SmetniErrorBody | null)?.error ?? {};
    const fields: Record<string, string> = {};
    for (const x of err.errors ?? []) if (x?.location) fields[x.location] = x.message ?? 'invalid';
    return {
      kind: 'rejected',
      status: res.status,
      code: err.code ?? `http_${res.status}`,
      // Not Smetni's own error (e.g. a firewall or CDN in front of it said no): say who answered and what.
      message: err.message ?? foreignAnswer(res, text),
      fields,
      requestId: err.request_id ?? null,
    };
  }
}

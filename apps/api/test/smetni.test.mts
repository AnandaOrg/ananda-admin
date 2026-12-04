/* Smetni (accounting): the customer and invoice mapping, and how the client reads Smetni's answers.
 * Static: a fake fetch stands in for Smetni, nothing leaves the machine and no server is needed. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SmetniApi } from '../src/accounting/smetni.client.ts';
import { clientHash, clientInput, describeRejection, identifiers, invoiceInput, missingClientFields, smetniLanguage } from '../src/accounting/smetni.mapping.ts';

const customer = {
  companyName: 'Vino Bar EOOD',
  vatNumber: 'BG 123456789',
  country: 'BG',
  registeredAddress: '12 Vitosha Blvd',
  city: 'Sofia',
  postcode: '1000',
  contactName: 'Maria Ivanova',
  invoiceEmail: 'invoices@vinobar.bg',
  proformaLanguage: 'bg',
};

// ---------- Mapping ----------

test('a Bulgarian VAT number goes as the VAT number and its digits as the ЕИК', () => {
  assert.deepEqual(identifiers('BG 123456789', 'BG'), { vatNumber: 'BG123456789', legalId: '123456789' });
  assert.deepEqual(identifiers('123456789', 'BG'), { legalId: '123456789' });
  assert.deepEqual(identifiers('nl123456789b01', 'NL'), { vatNumber: 'NL123456789B01' });
  assert.deepEqual(identifiers('', 'BG'), {});
});

test('the customer becomes a company client in EUR, in Bulgarian or English', () => {
  const c = clientInput(customer);
  assert.equal(c.type, 'company');
  assert.equal(c.companyName, 'Vino Bar EOOD');
  assert.equal(c.vatNumber, 'BG123456789');
  assert.equal(c.legalId, '123456789');
  assert.equal(c.city, 'Sofia');
  assert.equal(c.postalCode, '1000');
  assert.equal(c.address, '12 Vitosha Blvd');
  assert.equal(c.currency, 'EUR');
  assert.equal(c.preferredLanguage, 'bg');
  assert.equal(c.email, 'invoices@vinobar.bg');
  assert.equal(clientInput({ ...customer, proformaLanguage: 'he' }).preferredLanguage, 'en');
  assert.equal(clientInput({ ...customer, invoiceEmail: 'not an e-mail' }).email, undefined);
  assert.equal(smetniLanguage('he'), 'en');
});

test('city, postcode and address are required by Smetni', () => {
  assert.deepEqual(missingClientFields(customer), []);
  assert.deepEqual(missingClientFields({ ...customer, city: null, postcode: ' ' }), ['city', 'postcode']);
});

test('the client fingerprint changes with the invoice details only', () => {
  const h = clientHash(customer);
  assert.equal(clientHash({ ...customer, contactName: 'Someone else', invoiceEmail: 'x@y.bg', proformaLanguage: 'en' }), h);
  assert.equal(clientHash({ ...customer, companyName: ' vino  bar eood ', vatNumber: 'BG123456789' }), h);
  assert.notEqual(clientHash({ ...customer, registeredAddress: '1 Other St' }), h);
  assert.notEqual(clientHash({ ...customer, vatNumber: 'BG999999999' }), h);
});

const base = {
  clientId: 'c-1',
  seriesId: null,
  bankAccountId: 'b-1',
  issueDate: '2026-12-04',
  taxEventDate: '2026-12-02',
  language: 'bg',
  orderNumber: 'S-0042',
  vatRate: 20,
  lines: [
    { flavour: 'aloha', units: 48, unitPriceCents: 250 },
    { flavour: 'kyoto', units: 0, unitPriceCents: 250 },
  ],
};

test('a paid order is issued due today, with its lines in units', () => {
  const x = invoiceInput(base);
  assert.equal(x.status, 'issued');
  assert.equal(x.documentType, 'invoice');
  assert.equal(x.paymentTermDays, 0);
  assert.equal(x.dueDate, undefined);
  assert.equal(x.seriesId, undefined);
  assert.equal(x.purchaseOrderNumber, 'S-0042');
  assert.equal(x.taxEventDate, '2026-12-02');
  assert.deepEqual(x.lineItems, [{ description: 'ANANDA Aloha · 250 ml', quantity: 48, pricePerUnit: 250, vatRate: 20, taxCode: 'standard', unit: 'бр.' }]);
});

test('30 days after delivery: the due day we told the customer; English for Hebrew customers', () => {
  const x = invoiceInput({ ...base, dueOn: '2027-01-01', language: 'he', seriesId: 's-1', taxEventDate: '2026-12-30' });
  assert.equal(x.dueDate, '2027-01-01T00:00:00Z');
  assert.equal(x.paymentTermDays, undefined);
  assert.equal(x.language, 'en');
  assert.equal(x.seriesId, 's-1');
  assert.equal(x.lineItems[0].unit, 'pcs');
  // A tax event can't be after the issue day.
  assert.equal(x.taxEventDate, '2026-12-04');
});

// ---------- The HTTP client ----------

type Call = { url: string; init: RequestInit };
function fake(responses: (Response | Error)[]) {
  const calls: Call[] = [];
  const fn = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const r = responses.shift();
    if (!r) throw new Error('no more responses');
    if (r instanceof Error) throw r;
    return r;
  }) as unknown as typeof fetch;
  return { fn, calls };
}
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const api = (f: typeof fetch) => new SmetniApi({ baseUrl: 'https://smetni.test/v1/', apiKey: 'sk_test', fetch: f, timeoutMs: 50 });

test('an invoice goes with the key as a bearer token and the idempotency key', async () => {
  const { fn, calls } = fake([json(201, { id: 'd-1', documentNumber: '0000000123', status: 'issued', totals: { netTotal: 100, vatTotal: 20, grossTotal: 120 } })]);
  const r = await api(fn).createInvoice(invoiceInput(base), 'key-1');
  assert.equal(r.kind, 'ok');
  assert.equal(calls[0].url, 'https://smetni.test/v1/documents');
  const h = calls[0].init.headers as Record<string, string>;
  assert.equal(h.authorization, 'Bearer sk_test');
  assert.equal(h['Idempotency-Key'], 'key-1');
  assert.equal(JSON.parse(String(calls[0].init.body)).clientId, 'c-1');
});

test('a 422 is a refusal with the fields Smetni names', async () => {
  const { fn } = fake([json(422, { error: { type: 'invalid_request_error', code: 'validation_error', message: 'validation failed', errors: [{ location: 'body.lineItems[0].description', message: 'description_required' }] } })]);
  const r = await api(fn).createInvoice(invoiceInput(base), 'key-1');
  assert.equal(r.kind, 'rejected');
  if (r.kind !== 'rejected') return;
  assert.equal(r.code, 'validation_error');
  assert.deepEqual(r.fields, { 'body.lineItems[0].description': 'description_required' });
  assert.equal(describeRejection(r), 'validation failed (lineItems[0].description: description_required)');
});

test('a 409 for a deleted draft keeps its code', async () => {
  const { fn } = fake([json(409, { error: { type: 'invalid_request_error', code: 'idempotency_key_unavailable', message: 'gone' } })]);
  const r = await api(fn).createInvoice(invoiceInput(base), 'key-1');
  assert.ok(r.kind === 'rejected' && r.status === 409 && r.code === 'idempotency_key_unavailable');
});

test('a 5xx, a timeout or no connection is unknown, and a create is not repeated', async () => {
  for (const answer of [json(503, {}), new DOMException('timed out', 'TimeoutError'), new TypeError('fetch failed')]) {
    const { fn, calls } = fake([answer, json(201, {})]);
    const r = await api(fn).createInvoice(invoiceInput(base), 'key-1');
    assert.equal(r.kind, 'unknown');
    assert.equal(calls.length, 1);
  }
});

test('a read with no answer is tried once more', async () => {
  const { fn, calls } = fake([json(502, {}), json(200, { status: 'ok' })]);
  const r = await api(fn).ping();
  assert.equal(r.kind, 'ok');
  assert.equal(calls.length, 2);
});

test('a refused key is a refusal (401), not unknown', async () => {
  const { fn } = fake([json(401, { error: { type: 'authentication_error', code: 'invalid_api_key', message: 'Invalid API key' } })]);
  const r = await api(fn).getClient('c-1');
  assert.ok(r.kind === 'rejected' && r.status === 401);
});

test('a block in front of Smetni (no Smetni error body) says who answered and what', async () => {
  const html = '<html><head><title>ERROR</title><style>p{}</style></head><body><h1>403 ERROR</h1><p>The request could not be satisfied. Request blocked.</p></body></html>';
  const res = new Response(html, { status: 403, headers: { 'content-type': 'text/html', via: '1.1 abc.cloudfront.net (CloudFront)', 'x-amz-cf-pop': 'IAD89-C1', 'x-cache': 'Error from cloudfront' } });
  const { fn } = fake([res]);
  const r = await api(fn).ping();
  assert.ok(r.kind === 'rejected');
  if (r.kind !== 'rejected') return;
  assert.match(r.message, /^Smetni answered 403 \(CloudFront, POP IAD89-C1, Error from cloudfront\): ERROR 403 ERROR The request could not be satisfied\. Request blocked\.$/);
});

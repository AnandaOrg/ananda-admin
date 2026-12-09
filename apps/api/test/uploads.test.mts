/* Broker uploads (9 Dec 2026): archived with a reason instead of deleted; Seen by Admin once an Admin opens it.
 * Needs the API running. */
import { test } from 'node:test';
import assert from 'node:assert/strict';

const API = process.env.API_URL ?? 'http://localhost:4010/api';
const CODE = process.env.DEV_TWO_STEP_CODE ?? '000000';

class Client {
  cookie = '';
  async req(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const isForm = body instanceof FormData;
    const res = await fetch(API + path, {
      method,
      headers: { ...(body && !isForm ? { 'content-type': 'application/json' } : {}), ...(this.cookie ? { cookie: this.cookie } : {}), ...headers },
      body: body ? (isForm ? body : JSON.stringify(body)) : undefined,
    });
    const set = res.headers.get('set-cookie');
    if (set) this.cookie = set.split(';')[0];
    const text = await res.text();
    return { status: res.status, data: text.startsWith('{') || text.startsWith('[') ? JSON.parse(text) : null };
  }
  async login(email: string) {
    const link = await this.req('POST', '/auth/link', { email });
    assert.ok(link.data?.devToken, `sign-in link for ${email}`);
    const r = await this.req('POST', '/auth/link/verify', { token: link.data.devToken, device: 'desktop' });
    assert.equal(r.status, 200, `login ${email}`);
    if (r.data.twoStep === 'setup') assert.equal((await this.req('POST', '/auth/two-step/setup')).status, 201);
    if (r.data.twoStep !== 'none') assert.equal((await this.req('POST', '/auth/two-step/verify', { code: CODE })).status, 200);
    return this;
  }
}
const as = (email: string) => new Client().login(email);

async function myOrderWithUpload(ivan: Client) {
  const orders = (await ivan.req('GET', '/orders')).data.items as { id: string; status: string }[];
  const order = orders.find((o) => o.status !== 'cancelled' && o.status !== 'draft')!;
  assert.ok(order, 'the broker has an order');
  const fd = new FormData();
  fd.append('file', new Blob([Buffer.from('%PDF-1.4 test')], { type: 'application/pdf' }), 'customer-po.pdf');
  fd.append('kind', 'purchase_order');
  const up = await ivan.req('POST', `/orders/${order.id}/uploads`, fd);
  assert.equal(up.status, 201, JSON.stringify(up.data));
  return { orderId: order.id, docId: up.data.id as string };
}
const docOf = async (c: Client, orderId: string, docId: string) => ((await c.req('GET', `/orders/${orderId}`)).data.documents as { id: string; openedAt: string | null; archivedAt: string | null; archiveReason: string | null; archiveNote: string | null }[]).find((d) => d.id === docId)!;

test('a broker archives their own upload with a reason; nothing is deleted and the Admin still sees it', async () => {
  const [ivan, admin, petya] = await Promise.all(['ivan', 'maya', 'petya'].map((n) => as(`${n}@ananda.bg`)));
  const { orderId, docId } = await myOrderWithUpload(ivan);

  // "Something else" needs a note.
  const noNote = await ivan.req('POST', `/orders/${orderId}/uploads/${docId}/archive`, { reason: 'other' });
  assert.equal(noNote.status, 400);
  assert.ok(noNote.data.fields.note);
  assert.equal((await petya.req('POST', `/orders/${orderId}/uploads/${docId}/archive`, { reason: 'mistake' })).status, 404, 'another broker cannot reach it');
  assert.equal((await admin.req('POST', `/orders/${orderId}/uploads/${docId}/archive`, { reason: 'mistake' })).status, 403, 'only the uploader archives');

  const ok = await ivan.req('POST', `/orders/${orderId}/uploads/${docId}/archive`, { reason: 'other', note: 'The customer sent a clearer copy' });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  for (const who of [ivan, admin]) {
    const d = await docOf(who, orderId, docId);
    assert.ok(d.archivedAt, 'archived, still listed');
    assert.equal(d.archiveReason, 'other');
    assert.equal(d.archiveNote, 'The customer sent a clearer copy');
  }
  assert.equal((await admin.req('GET', `/documents/${docId}/file`)).status, 200, 'the Admin can still open it');
  assert.equal((await ivan.req('POST', `/orders/${orderId}/uploads/${docId}/archive`, { reason: 'mistake' })).status, 409, 'archived once');
});

test('Seen by Admin: an upload is new until an Admin opens it', async () => {
  const [ivan, admin] = await Promise.all(['ivan', 'maya'].map((n) => as(`${n}@ananda.bg`)));
  const { orderId, docId } = await myOrderWithUpload(ivan);
  assert.equal((await docOf(ivan, orderId, docId)).openedAt, null);
  assert.equal((await admin.req('GET', `/documents/${docId}/file`)).status, 200);
  assert.ok((await docOf(ivan, orderId, docId)).openedAt, 'seen once the Admin opens it');
});

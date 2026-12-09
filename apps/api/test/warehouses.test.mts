/* Warehouses (9 Dec 2026): stock per warehouse, moving stock between them, Deliver to, Ships from, oldest
 * best-before first, warehouse team tied to one warehouse, and event invitations. Needs the API running. */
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
const today = () => new Date().toISOString().slice(0, 10);
type Wh = { id: string; name: string; isMain: boolean };
type Ship = { id: string; warehouseName: string; lines: { flavour: string; bestBefore: string[] }[] };

async function setup() {
  const [ivan, admin, finance, warehouse] = await Promise.all(['ivan', 'maya', 'finance', 'warehouse'].map((n) => as(`${n}@ananda.bg`)));
  const sites = (await admin.req('GET', '/warehouses')).data as Wh[];
  const main = sites.find((w) => w.isMain)!;
  const second = sites.find((w) => !w.isMain);
  assert.ok(second, 'the demo data has a second warehouse');
  return { ivan, admin, finance, warehouse, main, second: second! };
}
const available = async (c: Client, wh: string, f: string) => ((await c.req('GET', `/inventory?warehouse=${wh}`)).data.flavours as { flavour: string; available: number }[]).find((x) => x.flavour === f)!.available;

/** A purchase delivered to `wh`, received today, with best-before dates per flavour. */
async function receivedPurchase(admin: Client, wh: string, cartons: Record<string, number>, dates: Record<string, string>) {
  const sup = ((await admin.req('GET', '/suppliers')).data.items as { id: string; status: string; approvedFlavours: string[] }[]).find((s) => s.status === 'approved' && Object.keys(cartons).every((f) => s.approvedFlavours.includes(f)))!;
  const expectedOn = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
  const made = await admin.req('POST', '/purchases', { supplierId: sup.id, warehouseId: wh, expectedOn, cartons });
  assert.equal(made.status, 201, JSON.stringify(made.data));
  const detail = (await admin.req('GET', `/purchases/${made.data.id}`)).data;
  assert.equal(detail.warehouse.id, wh, 'Deliver to is kept');
  const units = Object.fromEntries(Object.entries(cartons).map(([f, c]) => [f, c * 24]));
  const fd = new FormData();
  fd.append('data', JSON.stringify({ arrivedOn: today(), unitsReceived: units }));
  const rec = await admin.req('POST', `/purchases/${made.data.id}/receive`, fd);
  assert.equal(rec.status, 200, JSON.stringify(rec.data));
  const bb = await admin.req('POST', `/purchases/${made.data.id}/best-before`, { dates });
  assert.equal(bb.status, 200, JSON.stringify(bb.data));
  return made.data.id as string;
}

/** A paid order for the given cartons, sent to the warehouse it ships from. */
async function shipped(t: Awaited<ReturnType<typeof setup>>, cartons: Record<string, number>, warehouseId: string) {
  const { ivan, admin, finance } = t;
  const customer = ((await ivan.req('GET', '/customers')).data.items as { id: string; mine: boolean; status: string; paymentTerms?: string }[]).find((c) => c.mine && c.status === 'active')!;
  const made = await ivan.req('POST', '/orders', { customerId: customer.id, cartons });
  assert.equal(made.status, 201, JSON.stringify(made.data));
  const id = made.data.id as string;
  assert.equal((await ivan.req('POST', `/orders/${id}/send`)).status, 200);
  const o = (await admin.req('GET', `/orders/${id}`)).data;
  if (o.order.paidCents < o.order.totalCents && o.order.status === 'payment_to_confirm') {
    const pay = { receivedOn: today(), amountCents: o.order.totalCents, method: 'bank_transfer', bankReference: 'WH-TEST' };
    assert.equal((await finance.req('POST', `/orders/${id}/confirm-payment`, pay, { 'x-two-step-code': CODE })).status, 200);
  }
  const sent = await admin.req('POST', `/orders/${id}/send-to-warehouse`, { warehouseId });
  assert.equal(sent.status, 200, JSON.stringify(sent.data));
  return id;
}

test('stock moves between warehouses, only what is free, and shows in the ledger', async () => {
  const { admin, main, second } = await setup();
  const before = await available(admin, second.id, 'aloha');
  const r = await admin.req('POST', '/inventory/transfers', { fromId: main.id, toId: second.id, cartons: { aloha: 2 }, note: 'test move' });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(await available(admin, second.id, 'aloha'), before + 48);
  const tooMuch = await admin.req('POST', '/inventory/transfers', { fromId: second.id, toId: main.id, cartons: { kyoto: 100_000 } });
  assert.equal(tooMuch.status, 400);
  assert.ok(tooMuch.data.fields['cartons.kyoto'], 'says how many are free');
  assert.equal((await admin.req('POST', '/inventory/transfers', { fromId: main.id, toId: main.id, cartons: { aloha: 1 } })).status, 400, 'same warehouse twice');
  const moves = (await admin.req('GET', `/inventory/movements?warehouse=${second.id}&kind=transfer&limit=5`)).data.items as { kind: string; units: number }[];
  assert.ok(moves.some((m) => m.kind === 'transfer' && m.units === 48), 'the move is in the ledger');
  // Put it back so the demo stock stays where it was.
  assert.equal((await admin.req('POST', '/inventory/transfers', { fromId: second.id, toId: main.id, cartons: { aloha: 2 } })).status, 201);
});

test('Ships from: a warehouse short of the cartons is refused; stock goes out oldest best-before first', async () => {
  const t = await setup();
  const { admin, main, second } = t;
  // Start from an empty second warehouse: whatever is free there moves back to the main one.
  const left = (await admin.req('GET', `/inventory?warehouse=${second.id}`)).data.flavours as { flavour: string; available: number }[];
  const back = Object.fromEntries(left.filter((x) => x.available >= 24).map((x) => [x.flavour, Math.floor(x.available / 24)]));
  if (Object.keys(back).length) assert.equal((await admin.req('POST', '/inventory/transfers', { fromId: second.id, toId: main.id, cartons: back })).status, 201);
  // Two deliveries to the second warehouse; the later one has the OLDER date, so it goes out first.
  await receivedPurchase(admin, second.id, { aloha: 30, gaia: 30 }, { aloha: '2028-06-30', gaia: '2028-06-30' });
  await receivedPurchase(admin, second.id, { aloha: 30, gaia: 30 }, { aloha: '2028-03-31', gaia: '2028-03-31' });

  const first = await shipped(t, { aloha: 22, gaia: 20 }, second.id);
  const second2 = await shipped(t, { aloha: 22, gaia: 20 }, second.id);
  const cards = (await admin.req('GET', '/warehouse/to-ship')).data as Ship[];
  const a = cards.find((c) => c.id === first)!;
  const b = cards.find((c) => c.id === second2)!;
  assert.equal(a.warehouseName, second.name);
  assert.deepEqual(a.lines.find((l) => l.flavour === 'aloha')!.bestBefore, ['2028-03-31'], 'first order: the oldest date only');
  assert.deepEqual(b.lines.find((l) => l.flavour === 'aloha')!.bestBefore, ['2028-03-31', '2028-06-30'], 'second order: the rest of the old lot, then the newer one');

  // An order bigger than what is left there cannot ship from it.
  const ivan = t.ivan;
  const customer = ((await ivan.req('GET', '/customers')).data.items as { id: string; mine: boolean; status: string }[]).find((c) => c.mine && c.status === 'active')!;
  const big = await ivan.req('POST', '/orders', { customerId: customer.id, cartons: { kyoto: 42 } });
  assert.equal(big.status, 201);
  assert.equal((await ivan.req('POST', `/orders/${big.data.id}/send`)).status, 200);
  const o = (await admin.req('GET', `/orders/${big.data.id}`)).data;
  if (o.order.status === 'payment_to_confirm') {
    const pay = { receivedOn: today(), amountCents: o.order.totalCents, method: 'bank_transfer', bankReference: 'WH-SHORT' };
    assert.equal((await t.finance.req('POST', `/orders/${big.data.id}/confirm-payment`, pay, { 'x-two-step-code': CODE })).status, 200);
  }
  const detail = (await admin.req('GET', `/orders/${big.data.id}`)).data;
  if (detail.order.status === 'ready_to_send') {
    assert.ok(detail.shipsFrom.options.find((w: { id: string; missingCartons: number }) => w.id === second.id).missingCartons > 0, 'Ships from says it is short');
    const refused = await admin.req('POST', `/orders/${big.data.id}/send-to-warehouse`, { warehouseId: second.id });
    assert.equal(refused.status, 400, JSON.stringify(refused.data));
    assert.ok(refused.data.fields.warehouseId);
  }
});

test('a warehouse team member tied to one warehouse sees only its orders', async () => {
  const { main, second } = await setup();
  // Changing a member is for the System admin.
  const admin = await as('royi@ananda.bg');
  const team = (await admin.req('GET', '/users')).data as { id: string; email: string; warehouseId: string | null }[];
  const me = team.find((u) => u.email === 'warehouse@ananda.bg')!;
  try {
    assert.equal((await admin.req('PATCH', `/users/${me.id}`, { warehouseId: second.id })).status, 200);
    const tied = await as('warehouse@ananda.bg');
    const cards = (await tied.req('GET', '/warehouse/to-ship')).data as Ship[];
    assert.ok(cards.every((c) => c.warehouseName === second.name), 'only the second warehouse');
    const sites = (await tied.req('GET', '/warehouses')).data as Wh[];
    assert.deepEqual(sites.map((w) => w.id), [second.id], 'only their warehouse is listed');
    assert.equal((await admin.req('PATCH', `/users/${me.id}`, { warehouseId: main.id })).status, 200);
  } finally {
    assert.equal((await admin.req('PATCH', `/users/${me.id}`, { warehouseId: null })).status, 200);
  }
});

test('event invitations: invited brokers answer; declining takes them off the event; Admins are told', async () => {
  const { admin, ivan } = await setup();
  const ivanId = (await ivan.req('GET', '/auth/me')).data.user.id as string;
  const start = new Date(Date.now() + 20 * 86_400_000).toISOString().slice(0, 10);
  const made = await admin.req('POST', '/events', { name: `Invite test ${Date.now()}`, startsOn: start, endsOn: start, place: 'Varna', kind: 'event', brokerIds: [ivanId] });
  assert.equal(made.status, 201, JSON.stringify(made.data));
  const id = made.data.id as string;
  let d = (await admin.req('GET', `/events/${id}`)).data;
  assert.equal(d.sales.find((s: { brokerId: string }) => s.brokerId === ivanId).invited, true, 'Invited · waiting for their answer');
  assert.equal((await ivan.req('GET', `/events/${id}`)).data.myInvite, 'pending');
  assert.equal((await ivan.req('POST', `/events/${id}/answer`, { accept: true })).status, 200);
  d = (await admin.req('GET', `/events/${id}`)).data;
  assert.equal(d.sales.find((s: { brokerId: string }) => s.brokerId === ivanId).invited, false);
  assert.equal((await ivan.req('POST', `/events/${id}/answer`, { accept: true })).status, 409, 'answers once');

  // Removed and added again: invited again, and this time declines.
  assert.equal((await admin.req('POST', `/events/${id}/brokers/${ivanId}/remove`, { message: 'test' })).status, 200);
  assert.equal((await admin.req('POST', `/events/${id}/brokers`, { brokerId: ivanId })).status, 200);
  assert.equal((await ivan.req('POST', `/events/${id}/answer`, { accept: false })).status, 200);
  d = (await admin.req('GET', `/events/${id}`)).data;
  assert.ok(!d.brokers.some((b: { id: string }) => b.id === ivanId), 'off the event after declining');
  const told = ((await admin.req('GET', '/notifications')).data.items as { type: string; link: string }[]).filter((n) => n.type === 'event_answer' && n.link === `/events/${id}`);
  assert.equal(told.length, 2, 'Admins told about both answers');
});

// Mock-D1 smoke test: node:sqlite দিয়ে D1-এর মতো prepare/bind/all/first/run/batch বানিয়ে
// Worker-এর আসল handler চালানো হয়। চালান: node test/smoke.mjs
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import worker from '../src/index.js';

const sqlite = new DatabaseSync(':memory:');
sqlite.exec(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
// schema আবার চালালে দ্বিগুণ হয় কিনা
sqlite.exec(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));

class Stmt {
  constructor(sql) { this.sql = sql; this.params = []; }
  bind(...p) { const s = new Stmt(this.sql); s.params = p; return s; }
  async all() { return { results: sqlite.prepare(this.sql).all(...this.params) }; }
  async first() { return sqlite.prepare(this.sql).get(...this.params) ?? null; }
  async run() {
    const info = sqlite.prepare(this.sql).run(...this.params);
    return { meta: { last_row_id: Number(info.lastInsertRowid), changes: info.changes } };
  }
}
const DB = {
  prepare: sql => new Stmt(sql),
  async batch(stmts) {
    sqlite.exec('BEGIN');
    try {
      const out = [];
      for (const s of stmts) out.push(await s.run());
      sqlite.exec('COMMIT');
      return out;
    } catch (e) { sqlite.exec('ROLLBACK'); throw e; }
  },
};
const env = { DB, ASSETS: { fetch: async () => new Response('<html>front</html>') } };

let passed = 0, failed = 0;
const check = (name, cond, extra = '') => {
  if (cond) { passed++; console.log('  ✓', name); }
  else { failed++; console.log('  ✗', name, extra); }
};
async function call(method, path, body, cookie) {
  const req = new Request('http://test' + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(cookie ? { cookie } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const res = await worker.fetch(req, env);
  const text = await res.text();
  let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data, setCookie: res.headers.get('set-cookie') || '' };
}

console.log('— public —');
let r = await call('GET', '/api/shop');
check('shop info', r.data.shop.name === 'মুদি বন্ধু ঘর' && r.data.shop.phone === '01641161446');
check('6 categories (schema twice, no dup)', r.data.categories.length === 6, JSON.stringify(r.data.categories.length));
check('free delivery area', r.data.delivery_areas[0].name === 'আনসার রোড' && r.data.delivery_areas[0].charge === 0);
r = await call('GET', '/api/products');
check('12 sample products', r.data.products.length === 12 && r.data.products.every(p => p.is_sample));
check('no cost_price leak', !JSON.stringify(r.data).includes('cost_price'));
r = await call('GET', '/api/products?q=' + encodeURIComponent('তেল'));
check('search তেল = 2', r.data.products.length === 2);
r = await call('POST', '/api/cart/quote', { items: [{ product_id: 1, qty: 2 }, { product_id: 5, qty: 1 }] });
check('quote totals 955/10/0/945', r.data.subtotal === 955 && r.data.discount === 10 && r.data.delivery_charge === 0 && r.data.total === 945, JSON.stringify(r.data));
check('quote no cost_price', !JSON.stringify(r.data).includes('cost_price'));

console.log('— order —');
r = await call('POST', '/api/orders', { name: 'পরীক্ষা', mobile: '01712345678', address: 'আনসার রোড', payment_method: 'bKash', txn_id: 'TXN123', items: [{ product_id: 1, qty: 2 }] });
check('order created Pending', r.status === 201 && r.data.order.payment_status === 'Pending' && r.data.order.total === 760, JSON.stringify(r.data));
const orderNo = r.data.order.order_no;
r = await call('GET', `/api/orders/track?order_no=${orderNo}&mobile=01712345678`);
check('track ok', r.status === 200 && r.data.order.items.length === 1);
r = await call('GET', `/api/orders/track?order_no=${orderNo}&mobile=01812345678`);
check('track wrong mobile blocked', r.status === 404);
r = await call('POST', '/api/orders', { name: 'x', mobile: '123', address: 'y', payment_method: 'COD', items: [{ product_id: 1, qty: 1 }] });
check('invalid mobile rejected', r.status === 400);
r = await call('POST', '/api/orders', { name: 'x', mobile: '01712345678', address: 'y', payment_method: 'bKash', items: [{ product_id: 1, qty: 1 }] });
check('bKash without txn rejected', r.status === 400);

console.log('— complaint + assistant —');
r = await call('POST', '/api/complaints', { name: 'পরীক্ষা', mobile: '01712345678', message: 'ডেলিভারি দেরি', type: 'ডেলিভারি দেরি' });
check('complaint no', r.status === 201 && /^CMP-/.test(r.data.complaint_no));
const cmpNo = r.data.complaint_no;
r = await call('GET', `/api/complaints/track?complaint_no=${cmpNo}&mobile=01712345678`);
check('complaint track', r.status === 200);
r = await call('POST', '/api/assistant', { message: 'সয়াবিন তেলের দাম কত?' });
check('assistant price+sample', r.data.reply.includes('185') && r.data.reply.includes('নমুনা'), r.data.reply);
r = await call('POST', '/api/assistant', { message: `${orderNo} 01712345678` });
check('assistant order status', r.data.reply.includes(orderNo), r.data.reply);
r = await call('POST', '/api/assistant', { message: 'আবহাওয়া কেমন?' });
check('assistant honest dont-know', r.data.reply.includes('জানি না'), r.data.reply);

console.log('— admin auth —');
r = await call('GET', '/api/admin/status');
check('setup needed', r.data.setup_needed === true && r.data.logged_in === false);
r = await call('GET', '/api/admin/dashboard');
check('admin blocked without login', r.status === 401);
r = await call('POST', '/api/admin/setup', { username: 'admin', password: 'short' });
check('short password rejected', r.status === 400);
r = await call('POST', '/api/admin/setup', { username: 'admin', password: 'test-password-123' });
check('setup ok', r.status === 201);
r = await call('POST', '/api/admin/setup', { username: 'admin', password: 'test-password-123' });
check('second setup blocked', r.status === 400);
r = await call('POST', '/api/admin/login', { username: 'admin', password: 'wrong-password' });
check('wrong password rejected', r.status === 401);
r = await call('POST', '/api/admin/login', { username: 'admin', password: 'test-password-123' });
check('login ok + cookie', r.status === 200 && r.setCookie.includes('session=') && r.setCookie.includes('HttpOnly'));
const cookie = r.setCookie.split(';')[0];

console.log('— admin work —');
r = await call('GET', '/api/admin/dashboard', undefined, cookie);
check('dashboard counts', r.data.sample_products === 12 && r.data.new_orders === 1 && r.data.pending_payments === 1, JSON.stringify(r.data));
r = await call('GET', '/api/admin/orders', undefined, cookie);
const oid = r.data.orders[0].id;
check('admin orders list', r.data.orders.length === 1);
r = await call('PATCH', `/api/admin/orders/${oid}`, { status: 'confirmed', payment_status: 'Paid' }, cookie);
check('confirm + Paid', r.data.order.status === 'confirmed' && r.data.order.payment_status === 'Paid' && r.data.order.stock_deducted === true);
r = await call('GET', '/api/products/1');
check('stock 50→48', r.data.product.stock === 48, String(r.data.product.stock));
r = await call('PATCH', `/api/admin/orders/${oid}`, { status: 'cancelled' }, cookie);
r = await call('GET', '/api/products/1');
check('stock restored 48→50', r.data.product.stock === 50);
r = await call('PATCH', '/api/admin/products/1', { sale_price: 400, is_sample: 0 }, cookie);
check('product edit clears sample', r.data.item.sale_price === 400 && r.data.item.is_sample === 0);
r = await call('POST', '/api/admin/suppliers', { name: 'সাপ্লায়ার', mobile: '01712345678', due: 500 }, cookie);
check('supplier create', r.status === 201 && r.data.item.id > 0);
r = await call('POST', '/api/admin/banners', { title: 'নতুন অফার' }, cookie);
check('banner create', r.status === 201);
r = await call('POST', '/api/admin/delivery-areas', { name: 'মাওনা বাজার', charge: 30, min_order: 200 }, cookie);
check('delivery area create', r.status === 201);
r = await call('POST', '/api/admin/categories', { name: 'নতুন ক্যাটাগরি' }, cookie);
check('category create', r.status === 201);
r = await call('GET', '/api/admin/complaints', undefined, cookie);
const cid = r.data.complaints[0].id;
r = await call('PATCH', `/api/admin/complaints/${cid}`, { status: 'replied', reply: 'দুঃখিত, দেখছি।' }, cookie);
check('complaint reply', r.data.complaint.reply.includes('দুঃখিত'));
r = await call('GET', `/api/complaints/track?complaint_no=${cmpNo}&mobile=01712345678`);
check('customer sees reply', r.data.complaint.reply.includes('দুঃখিত'));
r = await call('GET', '/api/admin/reports', undefined, cookie);
check('reports shape', Array.isArray(r.data.daily) && Array.isArray(r.data.top_products) && Array.isArray(r.data.stock));
r = await call('GET', '/api/admin/customers', undefined, cookie);
check('customers derived', Array.isArray(r.data.customers));
r = await call('GET', '/api/admin/audit', undefined, cookie);
check('audit log entries', r.data.log.length >= 5, String(r.data.log.length));
r = await call('GET', '/api/admin/backup', undefined, cookie);
check('backup export', r.data.app === 'mudi-bondhu-ghar-website' && r.data.tables.products.length === 12);
const backup = r.data;
r = await call('POST', '/api/admin/backup', backup, cookie);
check('backup import round-trip', r.status === 200);
r = await call('GET', '/api/products');
check('products survive import', r.data.products.length === 12);
console.log('— media chunk upload —');
{
  // ~900KB এলোমেলো বাইট: base64 ~1.2M অক্ষর = 400KB করে 3+ টুকরো
  const raw = new Uint8Array(900000);
  for (let i = 0; i < raw.length; i += 65536) crypto.getRandomValues(raw.subarray(i, i + 65536));
  let bin = '';
  for (let i = 0; i < raw.length; i += 0x8000) bin += String.fromCharCode.apply(null, raw.subarray(i, i + 0x8000));
  const b64 = btoa(bin);
  const CH = 400000, total = Math.ceil(b64.length / CH), upId = 'testmedia1234567890abcdef';
  r = await call('POST', '/api/admin/media', { upload_id: upId, seq: 0, total, mime: 'video/mp4', data: b64.slice(0, CH) });
  check('media upload blocked without login', r.status === 401, String(r.status));
  r = await call('POST', '/api/admin/media', { upload_id: upId, seq: 0, total, mime: 'text/html', data: b64.slice(0, CH) }, cookie);
  check('media bad mime rejected', r.status === 400);
  r = await call('POST', '/api/admin/media', { upload_id: upId, seq: 0, total, mime: 'video/mp4', data: 'A'.repeat(CH + 1) }, cookie);
  check('media oversize chunk rejected', r.status === 400);
  r = await call('POST', '/api/admin/media', { upload_id: upId, seq: 0, total: 161, mime: 'video/mp4', data: b64.slice(0, CH) }, cookie);
  check('media too many chunks rejected', r.status === 400);
  r = await call('POST', '/api/admin/media', { upload_id: 'maxchunks1234567890', seq: 0, total: 160, mime: 'video/mp4', data: b64.slice(0, 150000) }, cookie);
  check('media 160 small chunks accepted', r.status === 200 && r.data.total === 160);
  let last;
  for (let seq = 0; seq < total; seq++)
    last = await call('POST', '/api/admin/media', { upload_id: upId, seq, total, mime: 'video/mp4', data: b64.slice(seq * CH, (seq + 1) * CH) }, cookie);
  check('media chunks accepted + complete', last.status === 200 && last.data.complete === true && last.data.url === '/media/' + upId, JSON.stringify(last.data));
  const mres = await worker.fetch(new Request('http://test/media/' + upId), env);
  const got = new Uint8Array(await mres.arrayBuffer());
  check('GET /media byte-identical', mres.status === 200 && got.length === raw.length && got.every((b, i) => b === raw[i]));
  check('GET /media content-type + cache', (mres.headers.get('content-type') || '').includes('video/mp4') && (mres.headers.get('cache-control') || '').includes('immutable'));
  const rres = await worker.fetch(new Request('http://test/media/' + upId, { headers: { range: 'bytes=100-199' } }), env);
  const rgot = new Uint8Array(await rres.arrayBuffer());
  check('GET /media range 206', rres.status === 206 && rgot.length === 100 && rgot.every((b, i) => b === raw[100 + i])
    && rres.headers.get('content-range') === `bytes 100-199/${raw.length}`);
  // অসম্পূর্ণ আপলোড → 404
  await call('POST', '/api/admin/media', { upload_id: 'incomplete1234567890', seq: 0, total: 3, mime: 'image/jpeg', data: b64.slice(0, 1000) }, cookie);
  const ires = await worker.fetch(new Request('http://test/media/incomplete1234567890'), env);
  check('GET /media incomplete 404', ires.status === 404);
  const nres = await worker.fetch(new Request('http://test/media/doesnotexist123'), env);
  check('GET /media missing 404', nres.status === 404);
  // ছবি ব্যানার/পণ্যে /media লিংক বসানো যায়
  r = await call('PATCH', '/api/admin/products/1', { image_url: '/media/' + upId }, cookie);
  check('product image_url /media saved', r.data.item.image_url === '/media/' + upId);
}

console.log('— one-time password reset —');
{
  let resetToken = '';
  try { resetToken = readFileSync(new URL('../../.reset-token.txt', import.meta.url), 'utf8').trim(); } catch (e) {}
  if (resetToken) {
    r = await call('POST', '/api/admin/reset-password', { token: 'wrong-token-value', password: 'new-password-456' });
    check('reset wrong token rejected', r.status === 401);
    r = await call('POST', '/api/admin/reset-password', { token: resetToken, password: 'short' });
    check('reset short password rejected', r.status === 400);
    r = await call('POST', '/api/admin/reset-password', { token: resetToken, password: 'new-password-456' });
    check('reset correct token ok', r.status === 200 && r.data.ok === true, JSON.stringify(r.data));
    r = await call('GET', '/api/admin/dashboard', undefined, cookie);
    check('reset clears old sessions', r.status === 401);
    r = await call('POST', '/api/admin/login', { username: 'admin', password: 'test-password-123' });
    check('old password fails after reset', r.status === 401);
    r = await call('POST', '/api/admin/login', { username: 'admin', password: 'new-password-456' });
    check('new password works after reset', r.status === 200 && r.setCookie.includes('session='));
    const cookie2 = r.setCookie.split(';')[0];
    r = await call('GET', '/api/admin/audit', undefined, cookie2);
    check('reset audit logged', r.data.log.some(x => x.action === 'password_reset'));
  } else {
    console.log('  (skip: .reset-token.txt not present)');
  }
}

r = await call('POST', '/api/admin/logout', {}, cookie);
check('logout ok', r.status === 200);
r = await call('GET', '/api/admin/dashboard', undefined, cookie);
check('session dead after logout', r.status === 401);

console.log('— ADMIN_PASSWORD_HASH secret login —');
{
  // test-only hash of a throwaway password, generated here — not a real credential
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode('throwaway-test-pw'), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 100000 }, key, 256);
  const b64 = b => btoa(String.fromCharCode(...new Uint8Array(b)));
  env.ADMIN_PASSWORD_HASH = `pbkdf2$100000$${b64(salt)}$${b64(bits)}`;
  r = await call('GET', '/api/admin/status');
  check('hash set → no setup needed', r.data.setup_needed === false);
  r = await call('POST', '/api/admin/login', { username: 'admin', password: 'throwaway-test-pw' });
  check('secret-hash login ok', r.status === 200);
  const c2 = r.setCookie.split(';')[0];
  r = await call('GET', '/api/admin/dashboard', undefined, c2);
  check('secret-hash session works', r.status === 200);
  delete env.ADMIN_PASSWORD_HASH;
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);

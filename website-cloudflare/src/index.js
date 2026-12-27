// মুদি বন্ধু ঘর — Cloudflare Worker + D1 সংস্করণ
// Node server.js-এর একই API; ডেটা Cloudflare D1-এ স্থায়ীভাবে থাকে।
// অ্যাডমিন পাসওয়ার্ড: হয় প্রথমবার ওয়েবসাইট থেকে setup (D1-এ হ্যাশ থাকে),
// নয়তো Cloudflare secret ADMIN_PASSWORD_HASH (PBKDF2 ফরম্যাট, README-BN.md দেখুন)।
// কোডে কোনো পাসওয়ার্ড নেই।

const SHOP = { name: 'মুদি বন্ধু ঘর', address: 'মাওনা, আনসার রোড, শ্রীপুর, গাজীপুর', phone: '01641161446', whatsapp: '8801641161446' };
const ORDER_STATUSES = ['new', 'accepted', 'confirmed', 'packaging', 'out_for_delivery', 'delivered', 'cancelled'];
const PAYMENT_STATUSES = ['Pending', 'Paid', 'Failed', 'Refunded'];
const PAYMENT_METHODS = ['COD', 'bKash', 'Nagad', 'Rocket', 'DBBL'];

// ---------- helpers ----------
const int = (v, d = 0) => { const n = parseInt(v, 10); return Number.isFinite(n) ? n : d; };
const str = (v, max = 500) => String(v ?? '').trim().slice(0, max);
const cleanMobile = m => String(m || '').replace(/[\s-]/g, '');
const validMobile = m => /^01[3-9]\d{8}$/.test(cleanMobile(m));
function uid(prefix) {
  const d = new Date();
  const ymd = `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}`;
  const rnd = [...crypto.getRandomValues(new Uint8Array(2))].map(b => b.toString(16).padStart(2, '0')).join('').toUpperCase();
  return `${prefix}-${ymd}-${rnd}`;
}
const json = (obj, status = 200, headers = {}) => {
  if (typeof status === 'object') { headers = status; status = 200; }
  return new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', ...headers } });
};
const err = (msg, status = 400) => json({ error: msg }, status);

// D1 wrappers
const all = async (db, sql, ...p) => (await db.prepare(sql).bind(...p).all()).results || [];
const one = (db, sql, ...p) => db.prepare(sql).bind(...p).first();
const run = (db, sql, ...p) => db.prepare(sql).bind(...p).run();
async function audit(db, admin, action, detail = '') {
  try { await run(db, 'INSERT INTO audit_log(admin,action,detail) VALUES(?,?,?)', admin || '', action, String(detail).slice(0, 500)); } catch (e) {}
}

// ---------- password (PBKDF2-SHA256 via WebCrypto) ----------
const b64 = buf => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
async function pbkdf2(pw, salt, iterations) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pw), 'PBKDF2', false, ['deriveBits']);
  return crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256);
}
async function hashPassword(pw) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iterations = 100000;
  return `pbkdf2$${iterations}$${b64(salt)}$${b64(await pbkdf2(pw, salt, iterations))}`;
}
async function verifyPassword(pw, stored) {
  try {
    const [scheme, iter, saltB64, hashB64] = String(stored || '').split('$');
    if (scheme !== 'pbkdf2') return false;
    const calc = new Uint8Array(await pbkdf2(pw, unb64(saltB64), int(iter)));
    const expected = unb64(hashB64);
    if (calc.length !== expected.length) return false;
    let diff = 0;
    for (let i = 0; i < calc.length; i++) diff |= calc[i] ^ expected[i];
    return diff === 0;
  } catch (e) { return false; }
}

// ---------- auth ----------
function cookies(req) {
  const o = {};
  (req.headers.get('cookie') || '').split(';').forEach(p => {
    const i = p.indexOf('=');
    if (i > 0) o[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim());
  });
  return o;
}
async function currentAdmin(env, req) {
  const t = cookies(req).session;
  if (!t) return null;
  const s = await one(env.DB, 'SELECT * FROM sessions WHERE token=? AND expires>?', t, Date.now());
  if (!s) return null;
  if (s.admin_id === 0) return { id: 0, username: env.ADMIN_USERNAME || 'admin' }; // secret-hash admin
  return (await one(env.DB, 'SELECT id,username FROM admin_users WHERE id=?', s.admin_id)) || null;
}
async function adminExists(env) {
  if (env.ADMIN_PASSWORD_HASH) return true;
  return !!(await one(env.DB, 'SELECT id FROM admin_users LIMIT 1'));
}

// ---------- পণ্যের সাইজ/ওজন (variants) ----------
// products.variants = JSON [{label,sale_price,offer_price,stock}]; খালি থাকলে
// আগের একটাই সাইজ (unit + sale/offer/stock) — পুরনো পণ্য আগের মতোই চলবে।
function parseVariants(p) {
  let v = [];
  try { v = JSON.parse(p.variants || '[]'); } catch (e) { v = []; }
  if (!Array.isArray(v)) v = [];
  v = v.filter(x => x && str(x.label, 60) && int(x.sale_price) > 0).map(x => ({
    label: str(x.label, 60), sale_price: int(x.sale_price),
    offer_price: (x.offer_price && int(x.offer_price) > 0 && int(x.offer_price) < int(x.sale_price)) ? int(x.offer_price) : null,
    stock: Math.max(0, int(x.stock)),
  }));
  if (!v.length) v = [{ label: p.unit || 'টি', sale_price: p.sale_price, offer_price: p.offer_price || null, stock: p.stock || 0 }];
  return v;
}
function cleanVariants(input) {
  if (!Array.isArray(input)) return null;
  const out = [];
  for (const x of input.slice(0, 20)) {
    const label = str(x && x.label, 60), sale = int(x && x.sale_price);
    if (!label || !(sale > 0)) continue;
    const offer = int(x.offer_price);
    out.push({ label, sale_price: sale, offer_price: (offer > 0 && offer < sale) ? offer : null, stock: Math.max(0, int(x.stock)) });
  }
  return out;
}

// ---------- cart quote (server-side, একমাত্র হিসাবের জায়গা) ----------
async function quote(db, items, areaId) {
  if (!Array.isArray(items) || !items.length) throw new Error('কার্ট খালি');
  let subtotal = 0, discount = 0;
  const lines = [];
  for (const it of items) {
    const qty = int(it.qty);
    if (qty < 1 || qty > 999) throw new Error('পরিমাণ ঠিক নয়');
    const p = await one(db, 'SELECT * FROM products WHERE id=? AND active=1', int(it.product_id));
    if (!p) throw new Error('পণ্য পাওয়া যায়নি');
    const vars = parseVariants(p);
    let vi = int(it.variant_index, 0);
    if (it.variant_label) { const f = vars.findIndex(x => x.label === str(it.variant_label, 60)); if (f >= 0) vi = f; }
    if (vi < 0 || vi >= vars.length) vi = 0;
    const v = vars[vi];
    if (qty > v.stock) throw new Error(`“${p.name} (${v.label})” স্টকে আছে মাত্র ${v.stock}`);
    const price = (v.offer_price && v.offer_price > 0 && v.offer_price < v.sale_price) ? v.offer_price : v.sale_price;
    subtotal += v.sale_price * qty;
    discount += (v.sale_price - price) * qty;
    lines.push({ product_id: p.id, product_name: p.name, unit: v.label, variant_label: v.label, variant_index: vi, qty, unit_price: price, cost_price: p.cost_price, line_total: price * qty });
  }
  const area = areaId
    ? await one(db, 'SELECT * FROM delivery_areas WHERE id=? AND active=1', int(areaId))
    : await one(db, 'SELECT * FROM delivery_areas WHERE active=1 ORDER BY id LIMIT 1');
  const delivery = area ? area.charge : 0, minOrder = area ? area.min_order : 0;
  const goods = subtotal - discount;
  return {
    lines, subtotal, discount, delivery_charge: delivery, total: goods + delivery,
    area: area ? { id: area.id, name: area.name, charge: area.charge, min_order: area.min_order } : null,
    min_order: minOrder, below_minimum: goods < minOrder,
  };
}
const pubProduct = p => ({
  id: p.id, name: p.name, category_id: p.category_id, category_name: p.category_name || '',
  description: p.description, sale_price: p.sale_price, offer_price: p.offer_price,
  stock: p.stock, unit: p.unit, image_url: p.image_url, is_sample: !!p.is_sample, active: p.active === undefined ? 1 : p.active,
  variants: parseVariants(p),
}); // cost_price কখনো কাস্টমারকে যায় না
async function pubOrder(db, o) {
  const items = await all(db, 'SELECT product_name,unit,variant_label,qty,unit_price,line_total FROM order_items WHERE order_id=?', o.id);
  return {
    order_no: o.order_no, customer_name: o.customer_name, mobile: o.mobile, address: o.address,
    area_name: o.area_name, notes: o.notes, payment_method: o.payment_method, txn_id: o.txn_id,
    subtotal: o.subtotal, discount: o.discount, delivery_charge: o.delivery_charge, total: o.total,
    status: o.status, payment_status: o.payment_status, created_at: o.created_at, items,
  };
}

// ---------- assistant (শুধু ডেটাবেস থেকে, বানানো তথ্য নয়; read-only, কিছু বদলায় না) ----------
const BN_DIGITS = { '০':'0','১':'1','২':'2','৩':'3','৪':'4','৫':'5','৬':'6','৭':'7','৮':'8','৯':'9' };
const toEnDigits = s => String(s).replace(/[০-৯]/g, d => BN_DIGITS[d]);
// Banglish/ইংরেজি শব্দ -> বাংলা, যাতে "chini dam" লিখলেও বোঝে
const BANGLISH = {
  chini:'চিনি', sugar:'চিনি', lobon:'লবণ', salt:'লবণ', chal:'চাল', rice:'চাল', miniket:'মিনিকেট',
  ata:'আটা', flour:'আটা', dal:'ডাল', lentil:'ডাল', mosur:'মসুর', holud:'হলুদ', turmeric:'হলুদ',
  tel:'তেল', oil:'তেল', soyabin:'সয়াবিন', soybean:'সয়াবিন', sorisha:'সরিষা', mustard:'সরিষা',
  dim:'ডিম', egg:'ডিম', eggs:'ডিম', dudh:'দুধ', milk:'দুধ', gura:'গুঁড়া', saban:'সাবান', soap:'সাবান',
  gas:'গ্যাস', cylinder:'সিলিন্ডার', selinder:'সিলিন্ডার', refill:'রিফিল',
  dam:'দাম', price:'দাম', rate:'দাম', koto:'কত', stock:'স্টক', ache:'আছে', ase:'আছে', available:'আছে',
  delivery:'ডেলিভারি', charge:'চার্জ', free:'ফ্রী', order:'অর্ডার', kinbo:'কিনব', kinte:'কিনতে',
  offer:'অফার', discount:'ছাড়', char:'ছাড়', kom:'কম', kombe:'কমবে', komano:'কমানো',
  dokan:'দোকান', shop:'দোকান', thikana:'ঠিকানা', address:'ঠিকানা', kothay:'কোথায়',
  phone:'ফোন', number:'নম্বর', whatsapp:'হোয়াটসঅ্যাপ', payment:'পেমেন্ট', taka:'টাকা', tk:'টাকা',
  niche:'নিচে', upore:'উপরে', moddhe:'মধ্যে', ki:'কি', ache2:'আছে', list:'তালিকা',
  bkash:'বিকাশ', nagad:'নগদ', rocket:'রকেট', cod:'ক্যাশ', cash:'ক্যাশ',
  ovijog:'অভিযোগ', complaint:'অভিযোগ', problem:'সমস্যা', somossa:'সমস্যা',
  category:'ক্যাটাগরি', ki2:'কি', sob:'সব', shob:'সব', ponno:'পণ্য', product:'পণ্য', products:'পণ্য',
  sosta:'সস্তা', cheapest:'সস্তা', komdam:'সস্তা', details:'বিবরণ', biboron:'বিবরণ',
};
function normalizeMsg(message) {
  let s = toEnDigits(str(message, 500)).toLowerCase();
  s = s.replace(/[?!.,;:'"()\[\]{}।,॥|/\\_-]+/g, ' ');
  const words = s.split(/\s+/).filter(Boolean).map(w => BANGLISH[w] || w);
  return words.join(' ');
}
// বাংলার বিভক্তি ছাঁটা: চিনির->চিনি, তেলের->তেল, ডিমের->ডিম
function stem(w) {
  let s = w;
  for (const suf of ['গুলোর','গুলো','গুলির','দের','এর','র','টা','টি','তে','য়','ে']) {
    if (s.length > suf.length + 1 && s.endsWith(suf)) { s = s.slice(0, -suf.length); break; }
  }
  return s;
}
function editDist(a, b) {
  if (Math.abs(a.length - b.length) > 2) return 99;
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 0; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++)
    dp[i][j] = Math.min(dp[i-1][j] + 1, dp[i][j-1] + 1, dp[i-1][j-1] + (a[i-1] === b[j-1] ? 0 : 1));
  return dp[a.length][b.length];
}
const effPrice = p => (p.offer_price && p.offer_price > 0 && p.offer_price < p.sale_price) ? p.offer_price : p.sale_price;
function productLine(p) {
  const vars = parseVariants(p);
  const parts = vars.map(v => `${v.label} ৳${(v.offer_price && v.offer_price < v.sale_price) ? v.offer_price : v.sale_price}`).join(', ');
  return `“${p.name}” — ${parts}, স্টকে ${p.stock > 0 ? 'আছে' : 'শেষ'}${p.is_sample ? ' (নমুনা দাম)' : ''}`;
}
const STOP = new Set(['দাম','কত','আছে','কি','কী','এর','র','টা','টি','দিন','বলুন','জানতে','চাই','পণ্য','সব','তালিকা','বিবরণ','স্টক','অফার','ছাড়','ডেলিভারি','অর্ডার','টাকা','নিচে','উপরে','মধ্যে','কম','বেশি','সস্তা','দোকান','আমি','আপনি','করব','করতে','হবে','নাকি','আর','ও','এবং','থেকে','জন্য','কেমন','কোথায়','ঠিকানা','ফোন','নম্বর']);
async function assistant(db, message) {
  const raw = str(message, 500);
  const norm = normalizeMsg(raw);
  const words = norm.split(/\s+/).filter(Boolean);
  const stems = words.map(stem);
  const has = (...ws) => ws.some(w => norm.includes(w) || stems.includes(stem(w)));
  const PHONE = '01641-161446';
  // অর্ডার ট্র্যাকিং
  const orderMatch = raw.match(/MBG-\d{8}-[A-F0-9]{4}/i);
  const mobileMatch = toEnDigits(raw).match(/01[3-9]\d{8}/);
  if (orderMatch) {
    if (!mobileMatch) return 'অর্ডারের অবস্থা জানতে অর্ডার নম্বরের সঙ্গে আপনার মোবাইল নম্বরটাও লিখুন। যেমন: ' + orderMatch[0].toUpperCase() + ' 01XXXXXXXXX';
    const o = await one(db, 'SELECT * FROM orders WHERE order_no=? AND mobile=?', orderMatch[0].toUpperCase(), mobileMatch[0]);
    if (!o) return 'দুঃখিত, এই অর্ডার নম্বর ও মোবাইল নম্বরে কোনো অর্ডার পাইনি। নম্বর দুটি আবার দেখে লিখুন, অথবা কল করুন ' + PHONE;
    const st = { new: 'নতুন অর্ডার পেয়েছি', accepted: 'অর্ডার গ্রহণ করা হয়েছে', confirmed: 'অর্ডার নিশ্চিত হয়েছে', packaging: 'প্যাকেজিং চলছে', out_for_delivery: 'ডেলিভারির জন্য পাঠানো হয়েছে', delivered: 'ডেলিভারি সম্পন্ন হয়েছে', cancelled: 'অর্ডার বাতিল হয়েছে' }[o.status];
    return `আপনার অর্ডার ${o.order_no}: ${st}। মোট বিল ৳${o.total}, পেমেন্টের অবস্থা: ${o.payment_status === 'Paid' ? 'পরিশোধিত' : o.payment_status === 'Pending' ? 'বাকি/যাচাই বাকি' : o.payment_status}।`;
  }
  const products = await all(db, 'SELECT p.*,c.name category_name FROM products p LEFT JOIN categories c ON c.id=p.category_id WHERE p.active=1 ORDER BY p.id');
  const categories = await all(db, 'SELECT * FROM categories WHERE active=1 ORDER BY sort,id');
  // পণ্য মেলানো: token overlap + stem + substring + ছোট edit distance
  const queryStems = stems.filter(w => w.length > 1 && !STOP.has(w) && !/^\d+$/.test(w));
  function matchProducts() {
    const scored = [];
    for (const p of products) {
      const nameWords = normalizeMsg(p.name).split(/\s+/).map(stem).filter(w => w.length > 1 && !/^\d+$/.test(w));
      const catWords = normalizeMsg(p.category_name || '').split(/\s+/).map(stem).filter(w => w.length > 1);
      let score = 0;
      for (const q of queryStems) {
        for (const nw of nameWords) {
          if (q === nw) score += 10;
          else if (nw.includes(q) || q.includes(nw)) score += 6;
          else if (q.length >= 3 && editDist(q, nw) <= 1) score += 4;
        }
        for (const cw of catWords) if (q === cw) score += 3;
      }
      if (score > 0) scored.push({ p, score });
    }
    return scored.sort((a, b) => b.score - a.score || a.p.id - b.p.id);
  }
  const matched = matchProducts();
  const best = matched.length && matched[0].score >= 6 ? matched[0].p : null;

  // দামাদামি / ছাড় চাওয়া
  if (has('ছাড়','কমবে','কমানো','কমান','কম দাম','কমাবেন','কম রাখ','দামাদামি','bargain') && !has('অফার কি','অফারগুলো')) {
    const row = await one(db, "SELECT value FROM settings WHERE key='max_discount_percent'").catch(() => null);
    const limit = Math.min(90, Math.max(0, int(row && row.value, 0)));
    if (limit > 0 && best) {
      const price = effPrice(best);
      let offer = Math.floor(price * (100 - limit) / 100);
      if (best.cost_price > 0 && offer < best.cost_price) offer = best.cost_price;
      if (offer < price)
        return `আপনার জন্য “${best.name}”-এ সর্বোচ্চ ${limit}% পর্যন্ত ছাড়ে ৳${offer} (${best.unit || 'টি'}) পর্যন্ত রাখতে পারি${best.is_sample ? ' (নমুনা দাম)' : ''}। এর বেশি কমানো আমার পক্ষে সম্ভব নয়। অর্ডারের সময় এই দামটি উল্লেখ করুন, অথবা মালিকের সঙ্গে কথা বলুন: কল/WhatsApp ${PHONE}।`;
    }
    return `দুঃখিত, দোকানের দাম নির্ধারিত — আমি দাম কমাতে পারি না${best ? `। “${best.name}”-এর দাম ৳${effPrice(best)} (${best.unit || 'টি'})${best.is_sample ? ' (নমুনা দাম)' : ''}` : ''}। বড় অর্ডার হলে মালিকের সঙ্গে সরাসরি কথা বলুন: কল/WhatsApp ${PHONE}। অফারের পণ্য থাকলে সেগুলোতে আগেই ছাড় দেওয়া আছে — “অফার কি কি” লিখলে দেখিয়ে দেব।`;
  }
  // অভিযোগ
  if (has('অভিযোগ','সমস্যা','নষ্ট','ভুল পণ্য','দেরি হয়েছে','ফেরত'))
    return 'দুঃখিত, সমস্যার জন্য। ওয়েবসাইটের “অভিযোগ” অংশে নাম, মোবাইল নম্বর আর সমস্যার বিবরণ লিখে জমা দিন — একটি অভিযোগ নম্বর (CMP-...) পাবেন। অভিযোগ নম্বর + মোবাইল নম্বর দিয়ে পরে উত্তর দেখতে পারবেন। মালিক নিজে দেখে উত্তর দেবেন; টাকা ফেরত বা অর্ডার বাতিলের সিদ্ধান্ত মালিকই নেবেন। জরুরি হলে কল করুন ' + PHONE;
  // অর্ডার কীভাবে / ট্র্যাকিং নির্দেশনা
  if (has('অর্ডার করব','অর্ডার করতে','কীভাবে অর্ডার','কিভাবে অর্ডার','কিনব','কিনতে চাই','অর্ডারের অবস্থা','অর্ডার কোথায়'))
    return 'অর্ডার করা সহজ: ১) পণ্যের কার্ডে “কার্টে যোগ করুন” চাপুন, ২) কার্ট খুলে নাম, মোবাইল নম্বর ও ঠিকানা লিখুন, ৩) পেমেন্ট বেছে “অর্ডার করুন” চাপুন — অর্ডার নম্বর (MBG-...) পাবেন। পরে অর্ডার নম্বর + মোবাইল নম্বর এখানে লিখলেই অবস্থা জানিয়ে দেব। WhatsApp-এও অর্ডার করা যায়: ' + PHONE;
  // ডেলিভারি
  if (has('ডেলিভারি','চার্জ','বাসায় পৌঁছ','হোম ডেলিভারি')) {
    const areas = await all(db, 'SELECT * FROM delivery_areas WHERE active=1 ORDER BY id');
    if (!areas.length) return 'ডেলিভারির তথ্য এখনো বসানো হয়নি। কল করে জেনে নিন: ' + PHONE;
    return 'ডেলিভারি এলাকা ও চার্জ: ' + areas.map(a => `${a.name} — ${a.charge > 0 ? 'চার্জ ৳' + a.charge : 'ফ্রী ডেলিভারি'}${a.min_order ? `, সর্বনিম্ন অর্ডার ৳${a.min_order}` : ''}`).join('; ') + '। ডেলিভারি সকাল ৯টা থেকে রাত ৯টা পর্যন্ত, পৌঁছাতে দূরত্ব অনুযায়ী প্রায় ১০–২০ মিনিট লাগে। কল/WhatsApp: ' + PHONE;
  }
  // ঠিকানা / ফোন / খোলা
  if (has('ঠিকানা','কোথায়','অবস্থান','লোকেশন'))
    return `${SHOP.name}-এর ঠিকানা: মাওনা, আনসার রোড, শ্রীপুর, গাজীপুর (বনবিলাশ গেটের ১০০ গজ পশ্চিমে)। কল/WhatsApp: ${PHONE}`;
  if (has('ফোন','কল','যোগাযোগ','নম্বর','হোয়াটসঅ্যাপ','whatsapp'))
    return `${SHOP.name}-এ কল/WhatsApp করুন: ${PHONE}। ঠিকানা: মাওনা, আনসার রোড, শ্রীপুর, গাজীপুর।`;
  if (has('খোলা','বন্ধ','সময়','কয়টা থেকে','কখন খুল'))
    return 'দোকান প্রতিদিন সকাল ৯টা থেকে রাত ৯টা পর্যন্ত খোলা থাকে। ডেলিভারিও সকাল ৯টা থেকে রাত ৯টা পর্যন্ত, পৌঁছাতে প্রায় ১০–২০ মিনিট লাগে। কল/WhatsApp: ' + PHONE;
  // পেমেন্ট
  if (has('পেমেন্ট','বিকাশ','নগদ','রকেট','ক্যাশ','টাকা দেব','টাকা দিব'))
    return 'পেমেন্ট করা যায়: ক্যাশ অন ডেলিভারি (পণ্য পেয়ে টাকা), বিকাশ, নগদ, রকেট ও ডাচ্-বাংলা ব্যাংক। অনলাইনে পাঠালে অর্ডারের সময় ট্রানজ্যাকশন আইডি দিতে হবে, মালিক যাচাই করলে তবেই Paid দেখাবে। কখনো PIN/OTP দেবেন না — আমরা চাই না।';
  // দামের সীমা: ১০০ টাকার নিচে / উপরে / মধ্যে
  const numMatch = norm.match(/(\d+)\s*টাকা/);
  if (numMatch && has('নিচে','কমে','ভিতরে','মধ্যে','উপরে','বেশি')) {
    const limit = int(numMatch[1]);
    const under = has('নিচে','কমে','ভিতরে','মধ্যে');
    const list = products.filter(p => under ? effPrice(p) <= limit : effPrice(p) >= limit)
      .sort((a, b) => effPrice(a) - effPrice(b)).slice(0, 8);
    if (!list.length) return `দুঃখিত, ৳${limit} টাকার ${under ? 'নিচে' : 'উপরে'} এখন কোনো পণ্য পাইনি। কল করুন ${PHONE}`;
    return `৳${limit} টাকার ${under ? 'নিচে' : 'উপরে'} পণ্যগুলো:\n` + list.map(p => '• ' + productLine(p)).join('\n') + '\nপছন্দ হলে কার্টে যোগ করুন বা WhatsApp করুন ' + PHONE;
  }
  // অফার তালিকা
  if (has('অফার','ছাড়ের পণ্য','discount')) {
    const offers = products.filter(p => effPrice(p) < p.sale_price)
      .sort((a, b) => (b.sale_price - effPrice(b)) - (a.sale_price - effPrice(a))).slice(0, 8);
    if (!offers.length) return 'এখন কোনো পণ্যে অফার/ছাড় চলছে না। নতুন অফার এলে ওয়েবসাইটে দেখতে পাবেন।';
    return 'এখনকার অফারগুলো:\n' + offers.map(p => '• ' + productLine(p)).join('\n') + '\nকার্টে যোগ করে অর্ডার করুন।';
  }
  // সস্তা পণ্য
  if (has('সস্তা','সবচেয়ে কম দাম')) {
    const list = [...products].sort((a, b) => effPrice(a) - effPrice(b)).slice(0, 5);
    return 'সবচেয়ে কম দামের পণ্যগুলো:\n' + list.map(p => '• ' + productLine(p)).join('\n');
  }
  // ক্যাটাগরি তালিকা / ক্যাটাগরির পণ্য
  const catHit = categories.find(c => {
    const cw = normalizeMsg(c.name).split(/\s+/).map(stem).filter(w => w.length > 1 && w !== 'ও');
    return cw.length && cw.every(w => stems.includes(w));
  });
  if (has('ক্যাটাগরি') && !catHit)
    return 'আমাদের ক্যাটাগরিগুলো: ' + categories.map(c => c.name).join(', ') + '। কোনো ক্যাটাগরির নাম লিখলে সেই পণ্যগুলো দেখিয়ে দেব।';
  if (catHit && (has('কি কি','কী কী','তালিকা','সব','পণ্য','আছে') || queryStems.length <= 3)) {
    const list = products.filter(p => p.category_id === catHit.id).slice(0, 10);
    if (list.length && !has('দাম কত') || (list.length && matched.length !== 1))
      return `“${catHit.name}” ক্যাটাগরির পণ্য:\n` + list.map(p => '• ' + productLine(p)).join('\n') + '\nকার্টে যোগ করে অর্ডার করুন, বা WhatsApp ' + PHONE;
  }
  // সব পণ্যের তালিকা
  if (has('সব পণ্য','পণ্যের তালিকা','কি কি আছে','কী কী আছে','কি আছে')) {
    if (!products.length) return 'এখন কোনো পণ্য বসানো নেই। কল করুন ' + PHONE;
    return 'এখন পাওয়া যাচ্ছে:\n' + products.slice(0, 12).map(p => '• ' + productLine(p)).join('\n') +
      (products.length > 12 ? `\nআরও ${products.length - 12}টি পণ্য ওয়েবসাইটে আছে।` : '');
  }
  // নির্দিষ্ট পণ্য: দাম/স্টক/বিবরণ
  if (best) {
    const same = matched.filter(x => x.score >= matched[0].score - 4).slice(0, 4).map(x => x.p);
    if (same.length > 1 && !queryStems.some(q => normalizeMsg(best.name).split(/\s+/).map(stem).includes(q) && q.length > 3))
      return 'কয়েকটি মিল পেয়েছি:\n' + same.map(p => '• ' + productLine(p)).join('\n') + '\nকোনটি চান, নামটা পুরো লিখুন।';
    let reply = productLine(best) + '।';
    if (best.description && !/নমুনা পণ্য/.test(best.description)) reply += ' ' + best.description;
    if (best.stock <= 0) reply += ' এখন স্টক শেষ — কবে আসবে জানতে কল করুন ' + PHONE + '।';
    else reply += ' অর্ডার করতে পণ্যটি কার্টে যোগ করুন, বা WhatsApp করুন ' + PHONE + '।';
    return reply;
  }
  if (has('দাম','স্টক','আছে'))
    return 'দুঃখিত, এই নামে কোনো পণ্য পাইনি — হয়তো এখনো বসানো হয়নি। পণ্যের সঠিক নাম লিখুন, অথবা “কি কি আছে” লিখলে তালিকা দেখিয়ে দেব। কল/WhatsApp: ' + PHONE;
  return 'দুঃখিত, এটা আমি নিশ্চিতভাবে জানি না — ভুল তথ্য দিতে চাই না। পণ্যের নাম লিখলে দাম ও স্টক, “অফার কি কি” লিখলে অফার, “ডেলিভারি চার্জ” লিখলে ডেলিভারির তথ্য, আর অর্ডার নম্বর + মোবাইল নম্বর লিখলে অর্ডারের অবস্থা জানাতে পারব। সরাসরি কথা বলতে কল করুন ' + PHONE;
}


// ---------- auto-init: প্রথমবার টেবিল+নমুনা ডেটা নিজে থেকে বসবে ----------
const INIT_STMTS = ["CREATE TABLE IF NOT EXISTS categories(id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT NOT NULL,sort INTEGER DEFAULT 0,active INTEGER DEFAULT 1)", "CREATE TABLE IF NOT EXISTS products(id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT NOT NULL,category_id INTEGER,description TEXT DEFAULT '',sale_price INTEGER NOT NULL,cost_price INTEGER DEFAULT 0,offer_price INTEGER,stock INTEGER DEFAULT 0,unit TEXT DEFAULT 'টি',image_url TEXT DEFAULT '',active INTEGER DEFAULT 1,is_sample INTEGER DEFAULT 0,created_at TEXT DEFAULT CURRENT_TIMESTAMP)", "CREATE TABLE IF NOT EXISTS delivery_areas(id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT NOT NULL,charge INTEGER DEFAULT 0,min_order INTEGER DEFAULT 0,active INTEGER DEFAULT 1)", "CREATE TABLE IF NOT EXISTS banners(id INTEGER PRIMARY KEY AUTOINCREMENT,title TEXT NOT NULL,subtitle TEXT DEFAULT '',image_url TEXT DEFAULT '',link TEXT DEFAULT '',sort INTEGER DEFAULT 0,active INTEGER DEFAULT 1)", "CREATE TABLE IF NOT EXISTS suppliers(id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT NOT NULL,mobile TEXT DEFAULT '',address TEXT DEFAULT '',note TEXT DEFAULT '',due INTEGER DEFAULT 0)", "CREATE TABLE IF NOT EXISTS orders(id INTEGER PRIMARY KEY AUTOINCREMENT,order_no TEXT UNIQUE NOT NULL,customer_name TEXT NOT NULL,mobile TEXT NOT NULL,address TEXT NOT NULL,area_id INTEGER,area_name TEXT DEFAULT '',notes TEXT DEFAULT '',payment_method TEXT NOT NULL,txn_id TEXT DEFAULT '',subtotal INTEGER NOT NULL,discount INTEGER NOT NULL,delivery_charge INTEGER NOT NULL,total INTEGER NOT NULL,status TEXT DEFAULT 'new',payment_status TEXT DEFAULT 'Pending',stock_deducted INTEGER DEFAULT 0,created_at TEXT DEFAULT CURRENT_TIMESTAMP,updated_at TEXT DEFAULT CURRENT_TIMESTAMP)", "CREATE TABLE IF NOT EXISTS order_items(id INTEGER PRIMARY KEY AUTOINCREMENT,order_id INTEGER NOT NULL,product_id INTEGER,product_name TEXT NOT NULL,unit TEXT DEFAULT '',qty INTEGER NOT NULL,unit_price INTEGER NOT NULL,cost_price INTEGER DEFAULT 0,line_total INTEGER NOT NULL)", "CREATE TABLE IF NOT EXISTS complaints(id INTEGER PRIMARY KEY AUTOINCREMENT,complaint_no TEXT UNIQUE NOT NULL,name TEXT NOT NULL,mobile TEXT NOT NULL,order_no TEXT DEFAULT '',type TEXT DEFAULT 'অন্যান্য',message TEXT NOT NULL,status TEXT DEFAULT 'new',reply TEXT DEFAULT '',created_at TEXT DEFAULT CURRENT_TIMESTAMP,updated_at TEXT DEFAULT CURRENT_TIMESTAMP)", "CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT)", "CREATE TABLE IF NOT EXISTS admin_users(id INTEGER PRIMARY KEY AUTOINCREMENT,username TEXT UNIQUE NOT NULL,password_hash TEXT NOT NULL)", "CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY,admin_id INTEGER NOT NULL,expires INTEGER NOT NULL)", "CREATE TABLE IF NOT EXISTS audit_log(id INTEGER PRIMARY KEY AUTOINCREMENT,admin TEXT DEFAULT '',action TEXT NOT NULL,detail TEXT DEFAULT '',created_at TEXT DEFAULT CURRENT_TIMESTAMP)", "INSERT INTO categories(name,sort) SELECT 'চাল ও আটা',1 WHERE NOT EXISTS(SELECT 1 FROM categories)", "INSERT INTO categories(name,sort) SELECT 'ডাল ও মসলা',2 WHERE (SELECT COUNT(*) FROM categories)=1", "INSERT INTO categories(name,sort) SELECT 'তেল ও ঘি',3 WHERE (SELECT COUNT(*) FROM categories)=2", "INSERT INTO categories(name,sort) SELECT 'চিনি ও লবণ',4 WHERE (SELECT COUNT(*) FROM categories)=3", "INSERT INTO categories(name,sort) SELECT 'গ্যাস সিলিন্ডার',5 WHERE (SELECT COUNT(*) FROM categories)=4", "INSERT INTO categories(name,sort) SELECT 'নিত্যপ্রয়োজনীয়',6 WHERE (SELECT COUNT(*) FROM categories)=5", "INSERT INTO products(name,category_id,description,sale_price,cost_price,offer_price,stock,unit,is_sample)\nSELECT 'মিনিকেট চাল ৫ কেজি',(SELECT id FROM categories WHERE name='চাল ও আটা'),'নমুনা পণ্য — আসল তথ্য অ্যাডমিন প্যানেল থেকে বসান।',380,340,NULL,50,'বস্তা',1\nWHERE NOT EXISTS(SELECT 1 FROM products)", "INSERT INTO products(name,category_id,description,sale_price,cost_price,offer_price,stock,unit,is_sample)\nSELECT 'আটা ২ কেজি',(SELECT id FROM categories WHERE name='চাল ও আটা'),'নমুনা পণ্য — আসল তথ্য অ্যাডমিন প্যানেল থেকে বসান।',120,100,110,60,'প্যাকেট',1\nWHERE (SELECT COUNT(*) FROM products)=1", "INSERT INTO products(name,category_id,description,sale_price,cost_price,offer_price,stock,unit,is_sample)\nSELECT 'মসুর ডাল ১ কেজি',(SELECT id FROM categories WHERE name='ডাল ও মসলা'),'নমুনা পণ্য — আসল তথ্য অ্যাডমিন প্যানেল থেকে বসান।',140,115,NULL,40,'কেজি',1\nWHERE (SELECT COUNT(*) FROM products)=2", "INSERT INTO products(name,category_id,description,sale_price,cost_price,offer_price,stock,unit,is_sample)\nSELECT 'হলুদ গুঁড়া ২০০ গ্রাম',(SELECT id FROM categories WHERE name='ডাল ও মসলা'),'নমুনা পণ্য — আসল তথ্য অ্যাডমিন প্যানেল থেকে বসান।',90,65,NULL,80,'প্যাকেট',1\nWHERE (SELECT COUNT(*) FROM products)=3", "INSERT INTO products(name,category_id,description,sale_price,cost_price,offer_price,stock,unit,is_sample)\nSELECT 'সয়াবিন তেল ১ লিটার',(SELECT id FROM categories WHERE name='তেল ও ঘি'),'নমুনা পণ্য — আসল তথ্য অ্যাডমিন প্যানেল থেকে বসান।',195,175,185,45,'বোতল',1\nWHERE (SELECT COUNT(*) FROM products)=4", "INSERT INTO products(name,category_id,description,sale_price,cost_price,offer_price,stock,unit,is_sample)\nSELECT 'সরিষার তেল ৫০০ মিলি',(SELECT id FROM categories WHERE name='তেল ও ঘি'),'নমুনা পণ্য — আসল তথ্য অ্যাডমিন প্যানেল থেকে বসান।',160,130,NULL,30,'বোতল',1\nWHERE (SELECT COUNT(*) FROM products)=5", "INSERT INTO products(name,category_id,description,sale_price,cost_price,offer_price,stock,unit,is_sample)\nSELECT 'চিনি ১ কেজি',(SELECT id FROM categories WHERE name='চিনি ও লবণ'),'নমুনা পণ্য — আসল তথ্য অ্যাডমিন প্যানেল থেকে বসান।',125,105,NULL,70,'কেজি',1\nWHERE (SELECT COUNT(*) FROM products)=6", "INSERT INTO products(name,category_id,description,sale_price,cost_price,offer_price,stock,unit,is_sample)\nSELECT 'লবণ ১ কেজি',(SELECT id FROM categories WHERE name='চিনি ও লবণ'),'নমুনা পণ্য — আসল তথ্য অ্যাডমিন প্যানেল থেকে বসান।',45,32,NULL,100,'প্যাকেট',1\nWHERE (SELECT COUNT(*) FROM products)=7", "INSERT INTO products(name,category_id,description,sale_price,cost_price,offer_price,stock,unit,is_sample)\nSELECT 'গ্যাস সিলিন্ডার ১২ কেজি (রিফিল)',(SELECT id FROM categories WHERE name='গ্যাস সিলিন্ডার'),'নমুনা পণ্য — আসল তথ্য অ্যাডমিন প্যানেল থেকে বসান।',1450,1320,NULL,15,'টি',1\nWHERE (SELECT COUNT(*) FROM products)=8", "INSERT INTO products(name,category_id,description,sale_price,cost_price,offer_price,stock,unit,is_sample)\nSELECT 'ডিম ১ ডজন',(SELECT id FROM categories WHERE name='নিত্যপ্রয়োজনীয়'),'নমুনা পণ্য — আসল তথ্য অ্যাডমিন প্যানেল থেকে বসান।',150,125,NULL,35,'ডজন',1\nWHERE (SELECT COUNT(*) FROM products)=9", "INSERT INTO products(name,category_id,description,sale_price,cost_price,offer_price,stock,unit,is_sample)\nSELECT 'গুঁড়া দুধ ৫০০ গ্রাম',(SELECT id FROM categories WHERE name='নিত্যপ্রয়োজনীয়'),'নমুনা পণ্য — আসল তথ্য অ্যাডমিন প্যানেল থেকে বসান।',420,370,399,25,'প্যাকেট',1\nWHERE (SELECT COUNT(*) FROM products)=10", "INSERT INTO products(name,category_id,description,sale_price,cost_price,offer_price,stock,unit,is_sample)\nSELECT 'সাবান (গোসলের)',(SELECT id FROM categories WHERE name='নিত্যপ্রয়োজনীয়'),'নমুনা পণ্য — আসল তথ্য অ্যাডমিন প্যানেল থেকে বসান।',65,48,NULL,90,'টি',1\nWHERE (SELECT COUNT(*) FROM products)=11", "INSERT INTO delivery_areas(name,charge,min_order)\nSELECT 'আনসার রোড',0,0 WHERE NOT EXISTS(SELECT 1 FROM delivery_areas)", "INSERT INTO banners(title,subtitle,sort)\nSELECT 'ঘরে বসেই বাজার করুন!','মুদি জিনিস ও গ্যাস সিলিন্ডার — ফ্রী হোম ডেলিভারি (আনসার রোড)',1\nWHERE NOT EXISTS(SELECT 1 FROM banners)", "INSERT INTO banners(title,subtitle,sort)\nSELECT 'আজকের অফার দেখুন','নির্বাচিত পণ্যে ছাড় — স্টক থাকা পর্যন্ত',2\nWHERE (SELECT COUNT(*) FROM banners)=1", "INSERT OR IGNORE INTO settings(key,value) VALUES('announcement','ফ্রী হোম ডেলিভারি — আনসার রোড এলাকায়')", "CREATE TABLE IF NOT EXISTS media_chunks(id TEXT NOT NULL,seq INTEGER NOT NULL,data TEXT NOT NULL,mime TEXT NOT NULL,total INTEGER NOT NULL,PRIMARY KEY(id,seq))"];

// মালিকের পাঠানো ছবির পণ্য (2026-12-18) — একবারই বসবে, দাম নমুনা; মালিক পরে আসল দাম বসাবেন।
const SEED_PRODUCTS_20261218 = [
  ['আইস কুল স্কিন পাউডার ১০০ গ্রাম','নিত্যপ্রয়োজনীয়',120,20,'টি','/products/ice-cool-powder.jpg?v=31'],
  ['বনফুল লাচ্ছা সেমাই ২০০ গ্রাম','চাল ও আটা',60,20,'প্যাকেট','/products/laccha-semai.jpg?v=31'],
  ['ঝিনুক মশার কয়েল ১০টি','নিত্যপ্রয়োজনীয়',90,20,'প্যাকেট','/products/jhinuk-coil.jpg?v=31'],
  ['স্পেশাল পাওয়ার মশার কয়েল ১০ পিস','নিত্যপ্রয়োজনীয়',90,20,'প্যাকেট','/products/power-coil.jpg?v=31'],
  ['জোড়া ইলিশ মার্কা ২৯ নাজির চাউল ২৫ কেজি','চাল ও আটা',1800,10,'বস্তা','/products/jora-ilish-rice.jpg?v=31'],
  ['প্যারাসুট কোকোনাট হেয়ার অয়েল ২০০ মি.লি.','নিত্যপ্রয়োজনীয়',220,20,'বোতল','/products/parachute-oil.jpg?v=31'],
  ['আর্নিকেশ মেডিকেটেড হেয়ার অয়েল ২০০ মিলি','নিত্যপ্রয়োজনীয়',250,20,'বোতল','/products/arnikesh-oil.jpg?v=31'],
  ['হিমসাগর তেল ২০০ মিলি','নিত্যপ্রয়োজনীয়',250,20,'বোতল','/products/himsagar-oil.jpg?v=31'],
  ['MxN ডিশওয়াশ বার','নিত্যপ্রয়োজনীয়',40,30,'টি','/products/dishwash-bar.jpg?v=31'],
  ['ক্লোজআপ মেনথল ফ্রেশ টুথপেস্ট ৮০ গ্রাম','নিত্যপ্রয়োজনীয়',110,20,'টি','/products/closeup.jpg?v=31'],
];

const SEED_PRODUCTS_20261218_B = [
  ['পেপসোডেন্ট জার্মিচেক টুথপেস্ট ৮০ গ্রাম','নিত্যপ্রয়োজনীয়',110,20,'টি','/products/pepsodent.jpg?v=32'],
  ['মি. নুডলস ম্যাজিক মাসালা (ইজি প্যাক)','নিত্যপ্রয়োজনীয়',180,20,'প্যাকেট','/products/mr-noodles.jpg?v=32'],
  ['ডুডলস ইন্সট্যান্ট নুডলস মাসালা ৮ প্যাক','নিত্যপ্রয়োজনীয়',180,20,'প্যাকেট','/products/doodles-noodles.jpg?v=32'],
];
const SEED_PRODUCTS_20261218_C = [
  ['পন্ডস ময়েশ্চারাইজিং বডি লোশন ১০০ মি.লি.','নিত্যপ্রয়োজনীয়',180,20,'টি','/products/ponds-lotion.jpg?v=33'],
  ['ডেটল অরিজিনাল সাবান ৭৫ গ্রাম','নিত্যপ্রয়োজনীয়',65,20,'টি','/products/dettol-soap.jpg?v=33'],
  ['কেয়া লেমন অ্যান্ড কোকো বাটার সাবান','নিত্যপ্রয়োজনীয়',55,20,'টি','/products/keya-soap.jpg?v=33'],
  ['লাক্স ফ্ললেস গ্লো রোজ সোপ ১৫০ গ্রাম','নিত্যপ্রয়োজনীয়',110,20,'টি','/products/lux-soap.jpg?v=33'],
  ['স্মাইল হ্যান্ড টাওয়েল টিস্যু ১৫০ শিট','নিত্যপ্রয়োজনীয়',90,20,'টি','/products/smile-tissue.jpg?v=33'],
  ['লাইফবয় সাবান ১০০ গ্রাম','নিত্যপ্রয়োজনীয়',70,20,'টি','/products/lifebuoy-soap.jpg?v=33'],
  ['ব্যাকট্রল ফ্যামিলি হেলথ সাবান ১০০ গ্রাম','নিত্যপ্রয়োজনীয়',60,20,'টি','/products/bactrol-soap.jpg?v=33'],
  ['অ্যাকনল অ্যাডভান্সড হাইজিন সাবান ১০০ গ্রাম','নিত্যপ্রয়োজনীয়',60,20,'টি','/products/acnol-soap.jpg?v=33'],
  ['পন্ডস ব্রাইট বিউটি সিরাম ফেসিয়াল ফোম','নিত্যপ্রয়োজনীয়',220,20,'টি','/products/ponds-facewash.jpg?v=33'],
  ['মেরিল ভিটামিন সি লিপজেল ১০ গ্রাম','নিত্যপ্রয়োজনীয়',60,20,'টি','/products/meril-lipgel.jpg?v=33'],
];
const SEED_PRODUCTS_20261218_D = [
  ['তিব্বত পমেড (রোজ অয়েল)','নিত্যপ্রয়োজনীয়',150,20,'টি','/products/tibet-pomade.jpg?v=34'],
  ['চমক ফেব্রিক ব্রাইটেনার ১০০ মি.লি.','নিত্যপ্রয়োজনীয়',70,20,'টি','/products/chamak.jpg?v=34'],
  ['মোল্লা সরিষার তেল ২৫০ গ্রাম','তেল ও ঘি',90,20,'টি','/products/molla-mustard.jpg?v=34'],
  ['প্যারাসুট নারিকেল তেল ১৭৫+১৫ মি.লি.','নিত্যপ্রয়োজনীয়',160,20,'টি','/products/parachute-coconut.jpg?v=34'],
  ['হাঁস মার্কা নারিকেল তেল ১৯০ মি.লি.','নিত্যপ্রয়োজনীয়',150,20,'টি','/products/hans-coconut.jpg?v=34'],
  ['গন্ধরাজ পারফিউমড হেয়ার অয়েল ১৯০ মি.লি.','নিত্যপ্রয়োজনীয়',170,20,'টি','/products/gondhraj.jpg?v=34'],
  ['বিদ্যুৎ কালো নিমের মাজন','নিত্যপ্রয়োজনীয়',60,20,'টি','/products/bidyut-majon.jpg?v=34'],
  ['ভ্যাসলিন পেট্রোলিয়াম জেলি','নিত্যপ্রয়োজনীয়',120,20,'টি','/products/vaseline.jpg?v=34'],
  ['মডার্ন হারবাল জিনসেং এন্ড হানি ফেসওয়াশ','নিত্যপ্রয়োজনীয়',180,20,'টি','/products/modern-herbal.jpg?v=34'],
  ['তিব্বত স্নো স্কিন ক্রিম ৫০ গ্রাম','নিত্যপ্রয়োজনীয়',90,20,'টি','/products/tibet-snow.jpg?v=34'],
];
const SEED_PRODUCTS_20261218_E = [
  ['গ্লো অ্যান্ড লাভলি অ্যাডভান্সড মাল্টি ভিটামিন ক্রিম','নিত্যপ্রয়োজনীয়',150,20,'টি','/products/glow-lovely.jpg?v=35'],
];
const SEED_PRODUCTS_20261218_F = [
  ['হলুদের গুঁড়া','ডাল ও মসলা',60,20,'২০০ গ্রাম প্যাকেট','/products/holud-gura.jpg?v=36'],
  ['মরিচের গুঁড়া','ডাল ও মসলা',80,20,'২০০ গ্রাম প্যাকেট','/products/morich-gura.jpg?v=36'],
  ['লবঙ্গ','ডাল ও মসলা',250,20,'১০০ গ্রাম','/products/lobongo.jpg?v=36'],
  ['এলাচ','ডাল ও মসলা',400,20,'১০০ গ্রাম','/products/elach.jpg?v=36'],
  ['দারুচিনি','ডাল ও মসলা',120,20,'১০০ গ্রাম','/products/daruchini.jpg?v=36'],
  ['কালোজিরা','ডাল ও মসলা',80,20,'১০০ গ্রাম','/products/kalojira.jpg?v=36'],
  ['তেজপাতা','ডাল ও মসলা',50,20,'১০০ গ্রাম','/products/tejpata.jpg?v=36'],
  ['ধনিয়ার গুঁড়া','ডাল ও মসলা',60,20,'২০০ গ্রাম প্যাকেট','/products/dhonia-gura.jpg?v=36'],
];
let initDone=false;
async function ensureInit(db){
  if(initDone) return;
  // media_chunks আলাদাভাবে সবসময় নিশ্চিত করা হয় — লাইভ DB-তে products টেবিল
  // আগে থেকেই আছে, তাই শুধু INIT_STMTS-এ রাখলে নতুন টেবিল তৈরি হতো না।
  await run(db, 'CREATE TABLE IF NOT EXISTS media_chunks(id TEXT NOT NULL,seq INTEGER NOT NULL,data TEXT NOT NULL,mime TEXT NOT NULL,total INTEGER NOT NULL,PRIMARY KEY(id,seq))');
  // v61 হোম ডেলিভারি রিভিউ — idempotent migration
  await run(db, "CREATE TABLE IF NOT EXISTS reviews(id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT NOT NULL,stars INTEGER NOT NULL,message TEXT NOT NULL,ip_hash TEXT DEFAULT '',created_at TEXT DEFAULT CURRENT_TIMESTAMP)");
  const row=await one(db,"SELECT name FROM sqlite_master WHERE type='table' AND name='products'").catch(()=>null);
  if (row) { // v60 variants migration — idempotent, পুরনো তথ্য অপরিবর্তিত
    const pc = await all(db, 'PRAGMA table_info(products)').catch(() => []);
    if (pc.length && !pc.some(c => c.name === 'variants'))
      await run(db, "ALTER TABLE products ADD COLUMN variants TEXT DEFAULT ''");
    const oc = await all(db, 'PRAGMA table_info(order_items)').catch(() => []);
    if (oc.length && !oc.some(c => c.name === 'variant_label'))
      await run(db, "ALTER TABLE order_items ADD COLUMN variant_label TEXT DEFAULT ''");
  }
  if(!row){ await db.batch(INIT_STMTS.map(s=>db.prepare(s))); }
  const seeded=await one(db,"SELECT value FROM settings WHERE key='seed_products_20261218'").catch(()=>null);
  if(!seeded){
    const stmts=SEED_PRODUCTS_20261218.map(([name,cat,price,stock,unit,img])=>db.prepare(
      "INSERT INTO products(name,category_id,description,sale_price,cost_price,offer_price,stock,unit,image_url,active,is_sample) SELECT ?,id,'',?,0,NULL,?,?,?,1,1 FROM categories WHERE name=? AND NOT EXISTS(SELECT 1 FROM products WHERE name=?)"
    ).bind(name,price,stock,unit,img,cat,name));
    stmts.push(db.prepare("INSERT OR IGNORE INTO settings(key,value) VALUES('seed_products_20261218','1')"));
    await db.batch(stmts);
  }
  const seededB=await one(db,"SELECT value FROM settings WHERE key='seed_products_20261218_b'").catch(()=>null);
  if(!seededB){
    const stmts=SEED_PRODUCTS_20261218_B.map(([name,cat,price,stock,unit,img])=>db.prepare(
      "INSERT INTO products(name,category_id,description,sale_price,cost_price,offer_price,stock,unit,image_url,active,is_sample) SELECT ?,id,'',?,0,NULL,?,?,?,1,1 FROM categories WHERE name=? AND NOT EXISTS(SELECT 1 FROM products WHERE name=?)"
    ).bind(name,price,stock,unit,img,cat,name));
    stmts.push(db.prepare("UPDATE products SET name='সরকার জোড়া ইলিশ মার্কা ২৯ নাজির চাউল ২৫ কেজি' WHERE name='জোড়া ইলিশ মার্কা ২৯ নাজির চাউল ২৫ কেজি'"));
    stmts.push(db.prepare("INSERT OR IGNORE INTO settings(key,value) VALUES('seed_products_20261218_b','1')"));
    await db.batch(stmts);
  }
  const seededC=await one(db,"SELECT value FROM settings WHERE key='seed_products_20261218_c'").catch(()=>null);
  if(!seededC){
    const stmts=SEED_PRODUCTS_20261218_C.map(([name,cat,price,stock,unit,img])=>db.prepare(
      "INSERT INTO products(name,category_id,description,sale_price,cost_price,offer_price,stock,unit,image_url,active,is_sample) SELECT ?,id,'',?,0,NULL,?,?,?,1,1 FROM categories WHERE name=? AND NOT EXISTS(SELECT 1 FROM products WHERE name=?)"
    ).bind(name,price,stock,unit,img,cat,name));
    stmts.push(db.prepare("INSERT OR IGNORE INTO settings(key,value) VALUES('seed_products_20261218_c','1')"));
    await db.batch(stmts);
  }
  const seededD=await one(db,"SELECT value FROM settings WHERE key='seed_products_20261218_d'").catch(()=>null);
  if(!seededD){
    const stmts=SEED_PRODUCTS_20261218_D.map(([name,cat,price,stock,unit,img])=>db.prepare(
      "INSERT INTO products(name,category_id,description,sale_price,cost_price,offer_price,stock,unit,image_url,active,is_sample) SELECT ?,id,'',?,0,NULL,?,?,?,1,1 FROM categories WHERE name=? AND NOT EXISTS(SELECT 1 FROM products WHERE name=?)"
    ).bind(name,price,stock,unit,img,cat,name));
    stmts.push(db.prepare("INSERT OR IGNORE INTO settings(key,value) VALUES('seed_products_20261218_d','1')"));
    await db.batch(stmts);
  }
  const seededE=await one(db,"SELECT value FROM settings WHERE key='seed_products_20261218_e'").catch(()=>null);
  if(!seededE){
    const stmts=SEED_PRODUCTS_20261218_E.map(([name,cat,price,stock,unit,img])=>db.prepare(
      "INSERT INTO products(name,category_id,description,sale_price,cost_price,offer_price,stock,unit,image_url,active,is_sample) SELECT ?,id,'',?,0,NULL,?,?,?,1,1 FROM categories WHERE name=? AND NOT EXISTS(SELECT 1 FROM products WHERE name=?)"
    ).bind(name,price,stock,unit,img,cat,name));
    stmts.push(db.prepare("INSERT OR IGNORE INTO settings(key,value) VALUES('seed_products_20261218_e','1')"));
    await db.batch(stmts);
  }
  const seededF=await one(db,"SELECT value FROM settings WHERE key='seed_products_20261218_f'").catch(()=>null);
  if(!seededF){
    const stmts=SEED_PRODUCTS_20261218_F.map(([name,cat,price,stock,unit,img])=>db.prepare(
      "INSERT INTO products(name,category_id,description,sale_price,cost_price,offer_price,stock,unit,image_url,active,is_sample) SELECT ?,id,'',?,0,NULL,?,?,?,1,1 FROM categories WHERE name=? AND NOT EXISTS(SELECT 1 FROM products WHERE name=?)"
    ).bind(name,price,stock,unit,img,cat,name));
    stmts.push(db.prepare("INSERT OR IGNORE INTO settings(key,value) VALUES('seed_products_20261218_f','1')"));
    await db.batch(stmts);
  }
  const seededG=await one(db,"SELECT value FROM settings WHERE key='seed_products_20261218_g'").catch(()=>null);
  if(!seededG){
    await db.batch([
      db.prepare("UPDATE products SET image_url=REPLACE(image_url,'?v=36','?v=37') WHERE image_url LIKE '/products/%?v=36'"),
      db.prepare("INSERT OR IGNORE INTO settings(key,value) VALUES('seed_products_20261218_g','1')"),
    ]);
  }
  const seededH=await one(db,"SELECT value FROM settings WHERE key='seed_products_20261218_h'").catch(()=>null);
  if(!seededH){
    await db.batch([
      db.prepare("UPDATE products SET image_url=REPLACE(image_url,'?v=37','?v=38') WHERE image_url LIKE '/products/%?v=37'"),
      db.prepare("INSERT OR IGNORE INTO settings(key,value) VALUES('seed_products_20261218_h','1')"),
    ]);
  }
  const seededCat=await one(db,"SELECT value FROM settings WHERE key='seed_categories_20261219'").catch(()=>null);
  if(!seededCat){
    await db.batch([
      db.prepare("UPDATE categories SET name='চাল / আটা' WHERE name='চাল ও আটা'"),
      db.prepare("UPDATE categories SET name='ডাল ও মশলা' WHERE name='ডাল ও মসলা'"),
      db.prepare("UPDATE categories SET name='জ্বালানি' WHERE name='গ্যাস সিলিন্ডার'"),
      db.prepare("INSERT INTO categories(name,sort,active) SELECT 'চাল / আটা',1,1 WHERE NOT EXISTS(SELECT 1 FROM categories WHERE name='চাল / আটা')"),
      db.prepare("UPDATE categories SET sort=1,active=1 WHERE name='চাল / আটা'"),
      db.prepare("INSERT INTO categories(name,sort,active) SELECT 'ডাল ও মশলা',2,1 WHERE NOT EXISTS(SELECT 1 FROM categories WHERE name='ডাল ও মশলা')"),
      db.prepare("UPDATE categories SET sort=2,active=1 WHERE name='ডাল ও মশলা'"),
      db.prepare("INSERT INTO categories(name,sort,active) SELECT 'তেল ও ঘি',3,1 WHERE NOT EXISTS(SELECT 1 FROM categories WHERE name='তেল ও ঘি')"),
      db.prepare("UPDATE categories SET sort=3,active=1 WHERE name='তেল ও ঘি'"),
      db.prepare("INSERT INTO categories(name,sort,active) SELECT 'জ্বালানি',4,1 WHERE NOT EXISTS(SELECT 1 FROM categories WHERE name='জ্বালানি')"),
      db.prepare("UPDATE categories SET sort=4,active=1 WHERE name='জ্বালানি'"),
      db.prepare("INSERT INTO categories(name,sort,active) SELECT 'প্রসাধনী',5,1 WHERE NOT EXISTS(SELECT 1 FROM categories WHERE name='প্রসাধনী')"),
      db.prepare("UPDATE categories SET sort=5,active=1 WHERE name='প্রসাধনী'"),
      db.prepare("INSERT INTO categories(name,sort,active) SELECT 'ডেজার্ট',6,1 WHERE NOT EXISTS(SELECT 1 FROM categories WHERE name='ডেজার্ট')"),
      db.prepare("UPDATE categories SET sort=6,active=1 WHERE name='ডেজার্ট'"),
      db.prepare("INSERT INTO categories(name,sort,active) SELECT 'বেকারি ও স্ন্যাক্স',7,1 WHERE NOT EXISTS(SELECT 1 FROM categories WHERE name='বেকারি ও স্ন্যাক্স')"),
      db.prepare("UPDATE categories SET sort=7,active=1 WHERE name='বেকারি ও স্ন্যাক্স'"),
      db.prepare("INSERT INTO categories(name,sort,active) SELECT 'অন্যান্য',8,1 WHERE NOT EXISTS(SELECT 1 FROM categories WHERE name='অন্যান্য')"),
      db.prepare("UPDATE categories SET sort=8,active=1 WHERE name='অন্যান্য'"),
      db.prepare("UPDATE products SET category_id=(SELECT id FROM categories WHERE name='চাল / আটা') WHERE id IN (20)"),
      db.prepare("UPDATE products SET category_id=(SELECT id FROM categories WHERE name='ডাল ও মশলা') WHERE id IN (13,50,51,52,53,54,55,56,57)"),
      db.prepare("UPDATE products SET category_id=(SELECT id FROM categories WHERE name='তেল ও ঘি') WHERE id IN (41)"),
      db.prepare("UPDATE products SET category_id=(SELECT id FROM categories WHERE name='জ্বালানি') WHERE id IN (12,14,15)"),
      db.prepare("UPDATE products SET category_id=(SELECT id FROM categories WHERE name='প্রসাধনী') WHERE id IN (16,21,22,23,25,26,29,30,31,32,34,35,36,37,38,39,42,43,44,45,46,47,48,49)"),
      db.prepare("UPDATE products SET category_id=(SELECT id FROM categories WHERE name='ডেজার্ট') WHERE id IN (7,11,17)"),
      db.prepare("UPDATE products SET category_id=(SELECT id FROM categories WHERE name='বেকারি ও স্ন্যাক্স') WHERE id IN (27,28)"),
      db.prepare("UPDATE products SET category_id=(SELECT id FROM categories WHERE name='অন্যান্য') WHERE id IN (8,10,18,19,24,33,40)"),
      db.prepare("UPDATE categories SET active=0 WHERE name IN ('নিত্যপ্রয়োজনীয়','চিনি ও লবণ')"),
      db.prepare("INSERT OR IGNORE INTO settings(key,value) VALUES('seed_categories_20261219','1')"),
    ]);
  }
  const seededNew=await one(db,"SELECT value FROM settings WHERE key='seed_products_20261219'").catch(()=>null);
  if(!seededNew){
    await db.batch([
      db.prepare("INSERT INTO products(name,category_id,description,sale_price,cost_price,offer_price,stock,unit,image_url,is_sample,active) SELECT 'জিরা',(SELECT id FROM categories WHERE name='ডাল ও মশলা'),'নমুনা দাম — মালিক আসল দাম বসাবেন।',120,0,NULL,20,'১০০ গ্রাম','/products/jira.jpg?v=51',1,1 WHERE NOT EXISTS(SELECT 1 FROM products WHERE name='জিরা')"),
      db.prepare("INSERT INTO products(name,category_id,description,sale_price,cost_price,offer_price,stock,unit,image_url,is_sample,active) SELECT 'অ্যাক্টিভ প্রিমিয়াম আটা ১ কেজি',(SELECT id FROM categories WHERE name='চাল / আটা'),'নমুনা দাম — মালিক আসল দাম বসাবেন।',65,0,NULL,20,'প্যাকেট','/products/atta.jpg?v=51',1,1 WHERE NOT EXISTS(SELECT 1 FROM products WHERE name='অ্যাক্টিভ প্রিমিয়াম আটা ১ কেজি')"),
      db.prepare("INSERT INTO products(name,category_id,description,sale_price,cost_price,offer_price,stock,unit,image_url,is_sample,active) SELECT 'মুড়ি',(SELECT id FROM categories WHERE name='বেকারি ও স্ন্যাক্স'),'নমুনা দাম — মালিক আসল দাম বসাবেন।',60,0,NULL,20,'৫০০ গ্রাম','/products/muri.jpg?v=51',1,1 WHERE NOT EXISTS(SELECT 1 FROM products WHERE name='মুড়ি')"),
      db.prepare("INSERT INTO products(name,category_id,description,sale_price,cost_price,offer_price,stock,unit,image_url,is_sample,active) SELECT 'মসুরির ডাল',(SELECT id FROM categories WHERE name='ডাল ও মশলা'),'নমুনা দাম — মালিক আসল দাম বসাবেন।',140,0,NULL,20,'১ কেজি','/products/mosur-dal.jpg?v=51',1,1 WHERE NOT EXISTS(SELECT 1 FROM products WHERE name='মসুরির ডাল')"),
      db.prepare("INSERT INTO products(name,category_id,description,sale_price,cost_price,offer_price,stock,unit,image_url,is_sample,active) SELECT 'চিনিগুঁড়া পোলাও চাল',(SELECT id FROM categories WHERE name='চাল / আটা'),'নমুনা দাম — মালিক আসল দাম বসাবেন।',160,0,NULL,20,'১ কেজি','/products/chinigura-chal.jpg?v=51',1,1 WHERE NOT EXISTS(SELECT 1 FROM products WHERE name='চিনিগুঁড়া পোলাও চাল')"),
      db.prepare("INSERT OR IGNORE INTO settings(key,value) VALUES('seed_products_20261219','1')"),
    ]);
  }
  const seededBulb=await one(db,"SELECT value FROM settings WHERE key='seed_bulb_20261223'").catch(()=>null);
  if(!seededBulb){
    await db.batch([
      db.prepare("INSERT INTO products(name,category_id,description,sale_price,cost_price,offer_price,stock,unit,image_url,is_sample,active) SELECT 'BRIGHT FIT LED বাল্ব',(SELECT id FROM categories WHERE name='অন্যান্য'),'উজ্জ্বল আলো, দীর্ঘস্থায়ী ভরসা। ৬ মাসের ওয়ারেন্টি।',100,0,NULL,20,'টি','/products/bright-fit-bulb.jpg?v=59',0,1 WHERE NOT EXISTS(SELECT 1 FROM products WHERE name='BRIGHT FIT LED বাল্ব')"),
      db.prepare("INSERT OR IGNORE INTO settings(key,value) VALUES('seed_bulb_20261223','1')"),
    ]);
  }
  const seededCat2=await one(db,"SELECT value FROM settings WHERE key='seed_categories_20261227'").catch(()=>null);
  if(!seededCat2){
    await db.batch([
      db.prepare("INSERT INTO categories(name,sort,active) SELECT 'ইলেকট্রিক ও ইলেকট্রনিক্স',9,1 WHERE NOT EXISTS(SELECT 1 FROM categories WHERE name='ইলেকট্রিক ও ইলেকট্রনিক্স')"),
      db.prepare("INSERT INTO categories(name,sort,active) SELECT 'কাঁচাবাজার',10,1 WHERE NOT EXISTS(SELECT 1 FROM categories WHERE name='কাঁচাবাজার')"),
      db.prepare("INSERT INTO categories(name,sort,active) SELECT 'মাছ ও মাংস',11,1 WHERE NOT EXISTS(SELECT 1 FROM categories WHERE name='মাছ ও মাংস')"),
      db.prepare("INSERT OR IGNORE INTO settings(key,value) VALUES('seed_categories_20261227','1')"),
    ]);
  }
  initDone=true;
}

// ---------- media (chunked upload: ছবি/ভিডিও D1-এ টুকরো করে রাখা) ----------
// ফোনের বড় ছবি/ভিডিও একবারে data URL হিসেবে পাঠালে D1 row limit-এ আটকে যেত।
// এখন ফ্রন্টএন্ড base64-কে 150KB টুকরো করে পাঠায় (সার্ভার 400KB পর্যন্ত নেয়), GET /media/:id জোড়া দিয়ে দেয়।
const MEDIA_CHUNK_MAX = 400000;      // প্রতি অনুরোধে base64 অক্ষর
const MEDIA_MAX_CHUNKS = 160;        // 160 x 150KB base64 ≈ 18MB ফাইল (পুরোনো 400KB টুকরোও চলবে)
const MEDIA_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
const MEDIA_MIME_RE = /^(image|video)\/[a-z0-9][a-z0-9.+-]*$/i;
async function serveMedia(db, req, id) {
  if (!MEDIA_ID_RE.test(id)) return err('ফাইল পাওয়া যায়নি', 404);
  const rows = await all(db, 'SELECT seq,data,mime,total FROM media_chunks WHERE id=? ORDER BY seq', id);
  if (!rows.length) return err('ফাইল পাওয়া যায়নি', 404);
  const total = rows[0].total;
  if (rows.length !== total || rows.some((r, i) => r.seq !== i || r.total !== total))
    return err('ফাইল এখনো পুরোপুরি আপলোড হয়নি', 404);
  let bytes;
  try { bytes = unb64(rows.map(r => r.data).join('')); }
  catch (e) { return err('ফাইল নষ্ট হয়ে গেছে', 500); }
  const headers = {
    'Content-Type': rows[0].mime,
    'Cache-Control': 'public, max-age=31536000, immutable',
    'Accept-Ranges': 'bytes',
  };
  // Range সাপোর্ট: ফোনে ভিডিও চালাতে (বিশেষ করে iPhone/Safari) জরুরি
  const range = (req.headers.get('range') || '').match(/^bytes=(\d*)-(\d*)$/);
  if (range && (range[1] !== '' || range[2] !== '')) {
    let start = range[1] === '' ? Math.max(0, bytes.length - int(range[2])) : int(range[1]);
    let end = range[1] === '' ? bytes.length - 1 : (range[2] === '' ? bytes.length - 1 : Math.min(int(range[2]), bytes.length - 1));
    if (start > end || start >= bytes.length)
      return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${bytes.length}` } });
    return new Response(bytes.slice(start, end + 1), {
      status: 206,
      headers: { ...headers, 'Content-Range': `bytes ${start}-${end}/${bytes.length}`, 'Content-Length': String(end - start + 1) },
    });
  }
  return new Response(bytes, { headers: { ...headers, 'Content-Length': String(bytes.length) } });
}

// ---------- routes ----------
export default {
  async fetch(req, env) {
    const db = env.DB;
    const url = new URL(req.url);
    const p = url.pathname, method = req.method;
    try {
      if (p.startsWith('/media/') && (method === 'GET' || method === 'HEAD')) {
        await ensureInit(db);
        return serveMedia(db, req, decodeURIComponent(p.slice('/media/'.length)));
      }
      // ছবির ফাইলগুলো GitHub-এ base64 লেখা হিসেবে আছে (binary push হয় না),
      // তাই এখানে decode করে আসল ছবি হিসেবে পাঠানো হয়।
      if (env.ASSETS && (method === 'GET' || method === 'HEAD') &&
          (p === '/logo.jpg' || p === '/mudi-bondhu-ghar.apk' || p.startsWith('/products/') ||
           p === '/icon-192.png' || p === '/icon-512.png' ||
           p === '/icon-maskable-512.png' || p === '/apple-touch-icon.png')) {
        const asset = await env.ASSETS.fetch(req);
        if (asset.ok) {
          const text = (await asset.text()).trim();
          if (/^[A-Za-z0-9+/=]+$/.test(text) && text.length > 100) {
            const bytes = unb64(text);
            return new Response(method === 'HEAD' ? null : bytes, {
              headers: {
                'Content-Type': p.endsWith('.apk') ? 'application/vnd.android.package-archive' : p.endsWith('.png') ? 'image/png' : 'image/jpeg',
                ...(p.endsWith('.apk') ? { 'Content-Disposition': 'attachment; filename="mudi-bondhu-ghar.apk"' } : {}),
                'Content-Length': String(bytes.length),
                'Cache-Control': 'public, max-age=0, must-revalidate',
              },
            });
          }
        }
        return asset;
      }
      if (!p.startsWith('/api/')) {
        // static frontend (Workers Assets binding: env.ASSETS)
        // /admin = আলাদা মালিকের প্যানেল পেজ (একই index, JS admin-mode চালু করে)
        if (env.ASSETS) {
          if (p === '/admin' || p === '/admin/') {
            const u = new URL(req.url); u.pathname = '/index.html';
            return env.ASSETS.fetch(new Request(u, req));
          }
          return env.ASSETS.fetch(req);
        }
        return new Response('Not found', { status: 404 });
      }
      await ensureInit(db);
      let body = {};
      if (['POST', 'PATCH', 'PUT'].includes(method)) {
        const text = await req.text();
        if (text.length > 5 * 1024 * 1024) return err('তথ্য অনেক বড়', 413);
        if (text) { try { body = JSON.parse(text); } catch (e) { return err('ভুল তথ্য পাঠানো হয়েছে'); } }
      }
      const admin = await currentAdmin(env, req);

      // ---- public API ----
      if (p === '/api/shop' && method === 'GET') {
        const ann = await one(db, "SELECT value FROM settings WHERE key='announcement'");
        return json({
          shop: SHOP, announcement: ann ? ann.value : '',
          categories: await all(db, 'SELECT * FROM categories WHERE active=1 ORDER BY sort,id'),
          banners: await all(db, 'SELECT * FROM banners WHERE active=1 ORDER BY sort,id'),
          delivery_areas: await all(db, 'SELECT * FROM delivery_areas WHERE active=1 ORDER BY id'),
        });
      }
      if (p === '/api/products' && method === 'GET') {
        const search = str(url.searchParams.get('q') || '', 100), cat = int(url.searchParams.get('category'));
        let sql = 'SELECT p.*,c.name category_name FROM products p LEFT JOIN categories c ON c.id=p.category_id WHERE p.active=1';
        const args = [];
        if (cat) { sql += ' AND p.category_id=?'; args.push(cat); }
        if (search) { sql += ' AND (p.name LIKE ? OR p.description LIKE ?)'; args.push('%' + search + '%', '%' + search + '%'); }
        sql += ' ORDER BY p.id';
        return json({ products: (await all(db, sql, ...args)).map(pubProduct) });
      }
      let m = p.match(/^\/api\/products\/(\d+)$/);
      if (m && method === 'GET') {
        const prod = await one(db, 'SELECT p.*,c.name category_name FROM products p LEFT JOIN categories c ON c.id=p.category_id WHERE p.id=? AND p.active=1', int(m[1]));
        if (!prod) return err('পণ্য পাওয়া যায়নি', 404);
        return json({ product: pubProduct(prod) });
      }
      if (p === '/api/cart/quote' && method === 'POST') {
        try {
          const r = await quote(db, body.items, body.area_id);
          const { lines, ...rest } = r;
          return json({ ...rest, items: lines.map(({ cost_price, ...l }) => l) });
        } catch (e) { return err(e.message); }
      }
      if (p === '/api/orders' && method === 'POST') {
        const name = str(body.name, 100), mobile = cleanMobile(body.mobile), address = str(body.address, 300);
        if (!name) return err('নাম লিখুন');
        if (!validMobile(mobile)) return err('সঠিক ১১ সংখ্যার মোবাইল নম্বর লিখুন');
        if (!address) return err('সম্পূর্ণ ঠিকানা লিখুন');
        if (!PAYMENT_METHODS.includes(body.payment_method)) return err('পেমেন্ট পদ্ধতি বেছে নিন');
        const txn = str(body.txn_id, 60);
        if (body.payment_method !== 'COD' && !txn) return err('ট্রানজ্যাকশন আইডি লিখুন (PIN/OTP নয়)');
        let r;
        try { r = await quote(db, body.items, body.area_id); } catch (e) { return err(e.message); }
        if (r.below_minimum) return err(`সর্বনিম্ন অর্ডার ৳${r.min_order}`);
        const orderNo = uid('MBG');
        // D1 batch = atomic transaction. order_items link by order_no subquery
        // because last_insert_rowid is not available across batch statements.
        const stmts = [
          db.prepare(`INSERT INTO orders(order_no,customer_name,mobile,address,area_id,area_name,notes,payment_method,txn_id,subtotal,discount,delivery_charge,total)
            VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`)
            .bind(orderNo, name, mobile, address, r.area ? r.area.id : null, r.area ? r.area.name : '',
              str(body.notes, 300), body.payment_method, txn, r.subtotal, r.discount, r.delivery_charge, r.total),
          ...r.lines.map(l => db.prepare(
            `INSERT INTO order_items(order_id,product_id,product_name,unit,variant_label,qty,unit_price,cost_price,line_total)
             VALUES((SELECT id FROM orders WHERE order_no=?),?,?,?,?,?,?,?,?)`)
            .bind(orderNo, l.product_id, l.product_name, l.unit, l.variant_label || l.unit, l.qty, l.unit_price, l.cost_price, l.line_total)),
        ];
        await db.batch(stmts);
        const o = await one(db, 'SELECT * FROM orders WHERE order_no=?', orderNo);
        return json({ order: await pubOrder(db, o) }, 201);
      }
      if (p === '/api/orders/track' && method === 'GET') {
        const o = await one(db, 'SELECT * FROM orders WHERE order_no=? AND mobile=?',
          str(url.searchParams.get('order_no'), 40).toUpperCase(), cleanMobile(url.searchParams.get('mobile')));
        if (!o) return err('অর্ডার পাওয়া যায়নি — নম্বর দুটি মিলিয়ে দেখুন', 404);
        return json({ order: await pubOrder(db, o) });
      }
      if (p === '/api/complaints' && method === 'POST') {
        const name = str(body.name, 100), mobile = cleanMobile(body.mobile), msg = str(body.message, 1000);
        if (!name || !validMobile(mobile) || !msg) return err('নাম, সঠিক মোবাইল নম্বর ও অভিযোগের বিবরণ লিখুন');
        const no = uid('CMP');
        await run(db, 'INSERT INTO complaints(complaint_no,name,mobile,order_no,type,message) VALUES(?,?,?,?,?,?)',
          no, name, mobile, str(body.order_no, 40), str(body.type, 60) || 'অন্যান্য', msg);
        return json({ complaint_no: no }, 201);
      }
      if (p === '/api/complaints/track' && method === 'GET') {
        const c = await one(db, 'SELECT complaint_no,type,message,status,reply,created_at FROM complaints WHERE complaint_no=? AND mobile=?',
          str(url.searchParams.get('complaint_no'), 40).toUpperCase(), cleanMobile(url.searchParams.get('mobile')));
        if (!c) return err('অভিযোগ পাওয়া যায়নি', 404);
        return json({ complaint: c });
      }
      // ---- হোম ডেলিভারি সেবার রিভিউ (খোলা, সবাই দেখতে ও লিখতে পারবে) ----
      if (p === '/api/reviews' && method === 'GET') {
        const agg = await one(db, 'SELECT COUNT(*) total, COALESCE(AVG(stars),0) avg FROM reviews');
        const reviews = await all(db, 'SELECT id,name,stars,message,created_at FROM reviews ORDER BY id DESC LIMIT 100');
        return json({ reviews, total: agg.total, average: Math.round(agg.avg * 10) / 10 });
      }
      if (p === '/api/reviews' && method === 'POST') {
        const name = str(body.name, 60), message = str(body.message, 500), stars = int(body.stars);
        if (name.length < 2) return err('আপনার নাম লিখুন');
        if (stars < 1 || stars > 5) return err('কত তারকা দেবেন বেছে নিন (১–৫)');
        if (message.length < 3) return err('ডেলিভারি পেয়ে কেমন লেগেছে, একটু লিখুন');
        // স্প্যাম ঠেকাতে: একই ঠিকানা থেকে ঘণ্টায় সর্বোচ্চ ৩টা, একই লেখা বারবার নয়
        const ip = req.headers.get('cf-connecting-ip') || req.headers.get('x-forwarded-for') || '';
        const ipHash = ip ? [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(ip)))].slice(0, 8).map(b => b.toString(16).padStart(2, '0')).join('') : '';
        if (ipHash) {
          const recent = await one(db, "SELECT COUNT(*) c FROM reviews WHERE ip_hash=? AND created_at > datetime('now','-1 hour')", ipHash);
          if (recent.c >= 3) return err('একটু পরে আবার রিভিউ দিন — এক ঘণ্টায় ৩টার বেশি দেওয়া যায় না', 429);
        }
        const dup = await one(db, "SELECT id FROM reviews WHERE name=? AND message=? AND created_at > datetime('now','-1 day')", name, message);
        if (dup) return err('এই রিভিউটা আগেই দেওয়া হয়েছে');
        const ins = await run(db, 'INSERT INTO reviews(name,stars,message,ip_hash) VALUES(?,?,?,?)', name, stars, message, ipHash);
        const agg = await one(db, 'SELECT COUNT(*) total, COALESCE(AVG(stars),0) avg FROM reviews');
        return json({ ok: true, id: ins.meta && ins.meta.last_row_id, total: agg.total, average: Math.round(agg.avg * 10) / 10 }, 201);
      }
      if (p === '/api/assistant' && method === 'POST') {
        if (!str(body.message)) return err('প্রশ্ন লিখুন');
        return json({ reply: await assistant(db, body.message) });
      }

      /* ---------- WebAuthn / ফিঙ্গারপ্রিন্ট (passkey) ---------- */
const b64uToBytes = s => { s = String(s).replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '='; return Uint8Array.from(atob(s), c => c.charCodeAt(0)); };
const bytesToB64u = b => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
function cborDecode(buf, off = 0) {
  const b = buf[off]; const major = b >> 5; let len = b & 31; off++;
  if (len === 24) { len = buf[off]; off++; }
  else if (len === 25) { len = (buf[off] << 8) | buf[off + 1]; off += 2; }
  else if (len === 26) { len = buf[off] * 16777216 + (buf[off + 1] << 16) + (buf[off + 2] << 8) + buf[off + 3]; off += 4; }
  if (major === 0) return [len, off];
  if (major === 1) return [-1 - len, off];
  if (major === 2) return [buf.slice(off, off + len), off + len];
  if (major === 3) return [new TextDecoder().decode(buf.slice(off, off + len)), off + len];
  if (major === 4) { const a = []; for (let i = 0; i < len; i++) { const [v, o] = cborDecode(buf, off); a.push(v); off = o; } return [a, off]; }
  if (major === 5) { const m = new Map(); for (let i = 0; i < len; i++) { const [k, o1] = cborDecode(buf, off); const [v, o2] = cborDecode(buf, o1); m.set(k, v); off = o2; } return [m, off]; }
  return [null, off];
}
async function waChallenge(db) {
  const ch = bytesToB64u(crypto.getRandomValues(new Uint8Array(32)));
  await run(db, "INSERT INTO settings(key,value) VALUES('webauthn_challenge',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
    JSON.stringify({ ch, exp: Date.now() + 5 * 60 * 1000 }));
  return ch;
}
async function waCheckChallenge(db, clientDataJSON) {
  const cd = JSON.parse(new TextDecoder().decode(clientDataJSON));
  const row = await one(db, "SELECT value FROM settings WHERE key='webauthn_challenge'");
  if (!row) return false;
  const saved = JSON.parse(row.value);
  await run(db, "DELETE FROM settings WHERE key='webauthn_challenge'");
  return saved.exp > Date.now() && cd.challenge === saved.ch;
}
function derToRaw(der) {
  let off = 2; if (der[1] & 0x80) off = 2 + (der[1] & 0x7f);
  const readInt = () => { const l = der[off + 1]; let v = der.slice(off + 2, off + 2 + l); off += 2 + l; while (v.length > 32) v = v.slice(1); const out = new Uint8Array(32); out.set(v, 32 - v.length); return out; };
  const r = readInt(); const s = readInt();
  const raw = new Uint8Array(64); raw.set(r); raw.set(s, 32); return raw;
}
      // ---- admin auth ----
      if (p === '/api/admin/status' && method === 'GET') {
        const pk = await one(db, "SELECT value FROM settings WHERE key='webauthn_cred'").catch(() => null);
        return json({ setup_needed: !(await adminExists(env)), logged_in: !!admin, username: admin ? admin.username : null, has_passkey: !!pk });
      }
      if (p === '/api/admin/setup' && method === 'POST') {
        if (await adminExists(env)) return err('অ্যাডমিন ইতিমধ্যে তৈরি — লগইন করুন');
        if (String(body.password || '').length < 8) return err('পাসওয়ার্ড কমপক্ষে ৮ অক্ষরের দিন');
        const username = str(body.username, 50) || 'admin';
        await run(db, 'INSERT INTO admin_users(username,password_hash) VALUES(?,?)', username, await hashPassword(String(body.password)));
        await audit(db, username, 'admin_setup', 'first-run setup');
        return json({ ok: true }, 201);
      }
      if (p === '/api/admin/login' && method === 'POST') {
        const username = str(body.username, 50) || 'admin';
        let adminId = null;
        if (env.ADMIN_PASSWORD_HASH && username === (env.ADMIN_USERNAME || 'admin')
            && await verifyPassword(String(body.password || ''), env.ADMIN_PASSWORD_HASH)) {
          adminId = 0;
        } else {
          const u = await one(db, 'SELECT * FROM admin_users WHERE username=?', username);
          if (u && await verifyPassword(String(body.password || ''), u.password_hash)) adminId = u.id;
        }
        if (adminId === null) return err('ভুল ইউজারনেম বা পাসওয়ার্ড', 401);
        const token = [...crypto.getRandomValues(new Uint8Array(32))].map(b => b.toString(16).padStart(2, '0')).join('');
        await run(db, 'INSERT INTO sessions(token,admin_id,expires) VALUES(?,?,?)', token, adminId, Date.now() + 7 * 24 * 3600 * 1000);
        await audit(db, username, 'login', '');
        return json({ ok: true, username },
          { 'Set-Cookie': `session=${token}; HttpOnly; Path=/; SameSite=Lax; Secure; Max-Age=${7 * 24 * 3600}` });
      }
      if (p === '/api/admin/logout' && method === 'POST') {
        const t = cookies(req).session;
        if (t) await run(db, 'DELETE FROM sessions WHERE token=?', t);
        return json({ ok: true }, { 'Set-Cookie': 'session=; HttpOnly; Path=/; Max-Age=0' });
      }

      if (p === '/api/admin/passkey/register-options' && method === 'POST') {
        if (!admin) return err('আগে পাসওয়ার্ড দিয়ে লগইন করুন', 401);
        return json({ challenge: await waChallenge(db), rp: { name: 'মুদি বন্ধু ঘর' },
          user: { id: bytesToB64u(new TextEncoder().encode('owner')), name: 'owner', displayName: 'মালিক' },
          pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
          authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'preferred' },
          timeout: 60000, attestation: 'none' });
      }
      if (p === '/api/admin/passkey/register' && method === 'POST') {
        if (!admin) return err('আগে পাসওয়ার্ড দিয়ে লগইন করুন', 401);
        const att = b64uToBytes(body.attestationObject || '');
        const cdj = b64uToBytes(body.clientDataJSON || '');
        if (!(await waCheckChallenge(db, cdj))) return err('সময় শেষ — আবার চেষ্টা করুন', 400);
        const [obj] = cborDecode(att);
        const authData = obj.get('authData');
        const credIdLen = (authData[53] << 8) | authData[54];
        const credId = authData.slice(55, 55 + credIdLen);
        const [cose] = cborDecode(authData, 55 + credIdLen);
        const x = cose.get(-2), y = cose.get(-3);
        if (!x || !y) return err('ফিঙ্গারপ্রিন্ট সেট করা যায়নি', 400);
        await run(db, "INSERT INTO settings(key,value) VALUES('webauthn_cred',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
          JSON.stringify({ id: bytesToB64u(credId), x: bytesToB64u(x), y: bytesToB64u(y) }));
        await audit(db, admin.username, 'passkey_register', '');
        return json({ ok: true });
      }
      if (p === '/api/admin/passkey/login-options' && method === 'POST') {
        const row = await one(db, "SELECT value FROM settings WHERE key='webauthn_cred'");
        if (!row) return err('ফিঙ্গারপ্রিন্ট চালু করা নেই', 404);
        const cred = JSON.parse(row.value);
        return json({ challenge: await waChallenge(db), timeout: 60000, userVerification: 'required',
          allowCredentials: [{ type: 'public-key', id: cred.id }] });
      }
      if (p === '/api/admin/passkey/login' && method === 'POST') {
        const row = await one(db, "SELECT value FROM settings WHERE key='webauthn_cred'");
        if (!row) return err('ফিঙ্গারপ্রিন্ট চালু করা নেই', 404);
        const cred = JSON.parse(row.value);
        if (body.id !== cred.id) return err('এই ফিঙ্গারপ্রিন্ট মিলছে না', 401);
        const cdj = b64uToBytes(body.clientDataJSON || '');
        if (!(await waCheckChallenge(db, cdj))) return err('সময় শেষ — আবার চেষ্টা করুন', 400);
        const authData = b64uToBytes(body.authenticatorData || '');
        const sig = derToRaw(b64uToBytes(body.signature || ''));
        const cdHash = new Uint8Array(await crypto.subtle.digest('SHA-256', cdj));
        const signed = new Uint8Array(authData.length + cdHash.length);
        signed.set(authData); signed.set(cdHash, authData.length);
        const key = await crypto.subtle.importKey('jwk',
          { kty: 'EC', crv: 'P-256', x: cred.x, y: cred.y }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
        const ok = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, sig, signed);
        if (!ok) return err('ফিঙ্গারপ্রিন্ট মিলছে না', 401);
        const token = [...crypto.getRandomValues(new Uint8Array(32))].map(b => b.toString(16).padStart(2, '0')).join('');
        await run(db, 'INSERT INTO sessions(token,admin_id,expires) VALUES(?,?,?)', token, 0, Date.now() + 7 * 24 * 3600 * 1000);
        await audit(db, 'owner', 'passkey_login', '');
        return json({ ok: true }, { 'Set-Cookie': `session=${token}; HttpOnly; Path=/; SameSite=Lax; Secure; Max-Age=${7 * 24 * 3600}` });
      }
      // ---- admin API (login required) ----
      if (p.startsWith('/api/admin/')) {
        if (!admin) return err('লগইন প্রয়োজন', 401);
        const revDel = p.match(/^\/api\/admin\/reviews\/(\d+)$/);
        if (revDel && method === 'DELETE') {
          const rev = await one(db, 'SELECT id,name FROM reviews WHERE id=?', int(revDel[1]));
          if (!rev) return err('রিভিউ পাওয়া যায়নি', 404);
          await run(db, 'DELETE FROM reviews WHERE id=?', rev.id);
          await audit(db, admin.username, 'review_delete', '#' + rev.id + ' ' + rev.name);
          const agg = await one(db, 'SELECT COUNT(*) total, COALESCE(AVG(stars),0) avg FROM reviews');
          return json({ ok: true, total: agg.total, average: Math.round(agg.avg * 10) / 10 });
        }
        if (p === '/api/admin/dashboard' && method === 'GET') {
          // Bangladesh time = UTC+6
          const today = await one(db, `SELECT COUNT(*) orders,COALESCE(SUM(total),0) sales FROM orders
            WHERE date(created_at,'+6 hours')=date('now','+6 hours') AND status!='cancelled'`);
          return json({
            today_orders: today.orders, today_sales: today.sales,
            new_orders: (await one(db, "SELECT COUNT(*) c FROM orders WHERE status='new'")).c,
            new_complaints: (await one(db, "SELECT COUNT(*) c FROM complaints WHERE status='new'")).c,
            low_stock: await all(db, 'SELECT id,name,stock,unit FROM products WHERE active=1 AND stock<=5 ORDER BY stock'),
            sample_products: (await one(db, 'SELECT COUNT(*) c FROM products WHERE is_sample=1 AND active=1')).c,
            total_products: (await one(db, 'SELECT COUNT(*) c FROM products WHERE active=1')).c,
            pending_payments: (await one(db, "SELECT COUNT(*) c FROM orders WHERE payment_status='Pending' AND payment_method!='COD' AND status!='cancelled'")).c,
            max_discount_percent: int(((await one(db, "SELECT value FROM settings WHERE key='max_discount_percent'").catch(()=>null))||{}).value, 0),
          });
        }
        if (p === '/api/admin/media' && method === 'POST') {
          const uploadId = str(body.upload_id, 64), mime = str(body.mime, 100).toLowerCase();
          const seq = int(body.seq, -1), total = int(body.total, 0);
          const data = typeof body.data === 'string' ? body.data : '';
          if (!MEDIA_ID_RE.test(uploadId)) return err('আপলোড আইডি ঠিক নয়');
          if (!MEDIA_MIME_RE.test(mime)) return err('শুধু ছবি বা ভিডিও আপলোড করা যাবে');
          if (total < 1 || total > MEDIA_MAX_CHUNKS) return err('ফাইল অনেক বড় — ছোট/খাটো MP4 ভিডিও দিন (সর্বোচ্চ প্রায় ১৮MB)');
          if (seq < 0 || seq >= total) return err('আপলোডের টুকরো নম্বর ঠিক নয়');
          if (!data || data.length > MEDIA_CHUNK_MAX || !/^[A-Za-z0-9+/=]+$/.test(data))
            return err('আপলোডের তথ্য ঠিক নয় — আবার চেষ্টা করুন');
          // INSERT OR REPLACE: নেটওয়ার্কে আটকে একই টুকরো আবার পাঠালে সমস্যা নেই
          await run(db, 'INSERT OR REPLACE INTO media_chunks(id,seq,data,mime,total) VALUES(?,?,?,?,?)',
            uploadId, seq, data, mime, total);
          const got = (await one(db, 'SELECT COUNT(*) c FROM media_chunks WHERE id=?', uploadId)).c;
          if (got >= total) await audit(db, admin.username, 'media_upload', `${uploadId} ${mime} chunks=${total}`);
          return json({ ok: true, received: got, total, complete: got >= total, url: '/media/' + uploadId });
        }
        const TABLES = {
          products: { cols: ['name', 'category_id', 'description', 'sale_price', 'cost_price', 'offer_price', 'stock', 'unit', 'image_url', 'active', 'is_sample', 'variants'],
            num: ['category_id', 'sale_price', 'cost_price', 'offer_price', 'stock', 'active', 'is_sample'] },
          categories: { cols: ['name', 'sort', 'active'], num: ['sort', 'active'] },
          suppliers: { cols: ['name', 'mobile', 'address', 'note', 'due'], num: ['due'] },
          banners: { cols: ['title', 'subtitle', 'image_url', 'link', 'sort', 'active'], num: ['sort', 'active'] },
          'delivery-areas': { table: 'delivery_areas', cols: ['name', 'charge', 'min_order', 'active'], num: ['charge', 'min_order', 'active'] },
        };
        m = p.match(/^\/api\/admin\/(products|categories|suppliers|banners|delivery-areas)(?:\/(\d+))?$/);
        if (m) {
          const cfg = TABLES[m[1]], table = cfg.table || m[1], id = m[2] ? int(m[2]) : null;
          if (method === 'GET' && !id) {
            const items = await all(db, `SELECT * FROM ${table} ORDER BY id`);
            if (m[1] === 'products') items.forEach(x => { x.variants = parseVariants(x); });
            return json({ items });
          }
          if (method === 'GET' && id) {
            const r = await one(db, `SELECT * FROM ${table} WHERE id=?`, id);
            if (r && m[1] === 'products') r.variants = parseVariants(r);
            return r ? json({ item: r }) : err('পাওয়া যায়নি', 404);
          }
          if (method === 'POST' || method === 'PATCH') {
            const vals = {};
            for (const c of cfg.cols) {
              if (body[c] !== undefined)
                vals[c] = cfg.num.includes(c)
                  ? (body[c] === '' || body[c] === null ? null : int(body[c]))
                  : str(body[c], c === 'image_url' ? 2000000 : 1000);
            }
            if (m[1] === 'products') {
              // ভুল/খালি তথ্যে পণ্য নষ্ট বা লুকিয়ে যাবে না — সেভই হবে না
              if (!id && (!vals.name || !(vals.sale_price > 0))) return err('পণ্যের নাম ও বিক্রয়মূল্য আবশ্যক');
              if (vals.name !== undefined && !vals.name) return err('পণ্যের নাম খালি রাখা যাবে না');
              if (vals.sale_price !== undefined && !(vals.sale_price > 0)) return err('বিক্রয়মূল্য ০-এর বেশি হতে হবে');
              if (vals.category_id !== undefined) {
                const cat = vals.category_id ? await one(db, 'SELECT id FROM categories WHERE id=? AND active=1', vals.category_id) : null;
                if (!cat) return err('সঠিক ক্যাটাগরি বেছে নিন');
              }
              if (vals.offer_price !== undefined && vals.offer_price !== null && vals.offer_price <= 0) vals.offer_price = null;
              if (vals.cost_price !== undefined && vals.cost_price !== null && vals.cost_price < 0) vals.cost_price = 0;
              if (vals.stock !== undefined && vals.stock !== null && vals.stock < 0) vals.stock = 0;
              if (vals.active !== undefined) vals.active = vals.active ? 1 : 0;
              if (vals.is_sample !== undefined) vals.is_sample = vals.is_sample ? 1 : 0;
            }
            if (m[1] === 'products' && body.variants !== undefined) {
              const vars = cleanVariants(body.variants);
              if (!vars || !vars.length) return err('অন্তত একটা সাইজের নাম ও দাম দিন');
              vals.variants = JSON.stringify(vars);
              vals.sale_price = vars[0].sale_price;
              vals.offer_price = vars[0].offer_price;
              vals.unit = vars[0].label;
              vals.stock = vars.reduce((a, x) => a + x.stock, 0);
            }
            const keys = Object.keys(vals);
            if (id) {
              if (!keys.length) return err('কিছু বদলানো হয়নি');
              if (!(await one(db, `SELECT id FROM ${table} WHERE id=?`, id))) return err('পাওয়া যায়নি', 404);
              await run(db, `UPDATE ${table} SET ${keys.map(k => k + '=?').join(',')} WHERE id=?`, ...keys.map(k => vals[k]), id);
              await audit(db, admin.username, 'update_' + table, `id=${id} ${keys.join(',')}`);
              const upItem = await one(db, `SELECT * FROM ${table} WHERE id=?`, id);
              if (m[1] === 'products' && upItem) upItem.variants = parseVariants(upItem);
              return json({ item: upItem });
            }
            const info = await run(db, `INSERT INTO ${table}(${keys.join(',')}) VALUES(${keys.map(() => '?').join(',')})`, ...keys.map(k => vals[k]));
            const newId = info.meta.last_row_id;
            await audit(db, admin.username, 'create_' + table, `id=${newId} ${vals.name || vals.title || ''}`);
            const newItem = await one(db, `SELECT * FROM ${table} WHERE id=?`, newId);
            if (m[1] === 'products' && newItem) newItem.variants = parseVariants(newItem);
            return json({ item: newItem }, 201);
          }
          if (method === 'DELETE' && id) {
            if (['products', 'categories', 'banners', 'delivery-areas'].includes(m[1]))
              await run(db, `UPDATE ${table} SET active=0 WHERE id=?`, id); // soft delete
            else await run(db, `DELETE FROM ${table} WHERE id=?`, id);
            await audit(db, admin.username, 'delete_' + table, 'id=' + id);
            return json({ ok: true });
          }
        }
        if (p === '/api/admin/orders' && method === 'GET') {
          const st = str(url.searchParams.get('status'), 30);
          const rows = st
            ? await all(db, 'SELECT * FROM orders WHERE status=? ORDER BY id DESC', st)
            : await all(db, 'SELECT * FROM orders ORDER BY id DESC');
          const orders = [];
          for (const o of rows) orders.push({ ...(await pubOrder(db, o)), id: o.id, stock_deducted: !!o.stock_deducted });
          return json({ orders });
        }
        m = p.match(/^\/api\/admin\/orders\/(\d+)$/);
        if (m && method === 'PATCH') {
          const o = await one(db, 'SELECT * FROM orders WHERE id=?', int(m[1]));
          if (!o) return err('অর্ডার পাওয়া যায়নি', 404);
          const newStatus = body.status !== undefined ? str(body.status, 30) : o.status;
          const newPay = body.payment_status !== undefined ? str(body.payment_status, 20) : o.payment_status;
          if (!ORDER_STATUSES.includes(newStatus)) return err('ভুল অর্ডার অবস্থা');
          if (!PAYMENT_STATUSES.includes(newPay)) return err('ভুল পেমেন্ট অবস্থা');
          const items = await all(db, 'SELECT * FROM order_items WHERE order_id=?', o.id);
          const stmts = [];
          const shouldDeduct = ['confirmed', 'packaging', 'out_for_delivery', 'delivered'].includes(newStatus);
          const adjustStock = async (sign) => {
            for (const it of items) {
              if (!it.product_id) continue;
              const prod = await one(db, 'SELECT * FROM products WHERE id=?', it.product_id);
              if (!prod) continue;
              const vars = parseVariants(prod);
              const vi = vars.findIndex(x => x.label === (it.variant_label || it.unit));
              if (vi >= 0) vars[vi].stock = Math.max(0, vars[vi].stock + sign * it.qty);
              const totalStock = vars.reduce((a, x) => a + x.stock, 0);
              stmts.push(db.prepare('UPDATE products SET stock=?,variants=? WHERE id=?')
                .bind(totalStock, JSON.stringify(vars), it.product_id));
            }
          };
          if (shouldDeduct && !o.stock_deducted) {
            await adjustStock(-1);
            stmts.push(db.prepare('UPDATE orders SET stock_deducted=1 WHERE id=?').bind(o.id));
          }
          if (newStatus === 'cancelled' && o.stock_deducted) {
            await adjustStock(1);
            stmts.push(db.prepare('UPDATE orders SET stock_deducted=0 WHERE id=?').bind(o.id));
          }
          stmts.push(db.prepare('UPDATE orders SET status=?,payment_status=?,updated_at=CURRENT_TIMESTAMP WHERE id=?')
            .bind(newStatus, newPay, o.id));
          await db.batch(stmts); // atomic
          await audit(db, admin.username, 'order_update', `${o.order_no} status=${newStatus} payment=${newPay}`);
          const up = await one(db, 'SELECT * FROM orders WHERE id=?', o.id);
          return json({ order: { ...(await pubOrder(db, up)), id: up.id, stock_deducted: !!up.stock_deducted } });
        }
        if (p === '/api/admin/customers' && method === 'GET')
          return json({ customers: await all(db, `SELECT customer_name name,mobile,COUNT(*) orders,SUM(total) total_spent,MAX(created_at) last_order
            FROM orders WHERE status!='cancelled' GROUP BY mobile ORDER BY total_spent DESC`) });
        if (p === '/api/admin/complaints' && method === 'GET')
          return json({ complaints: await all(db, 'SELECT * FROM complaints ORDER BY id DESC') });
        m = p.match(/^\/api\/admin\/complaints\/(\d+)$/);
        if (m && method === 'PATCH') {
          const c = await one(db, 'SELECT * FROM complaints WHERE id=?', int(m[1]));
          if (!c) return err('পাওয়া যায়নি', 404);
          const st = ['new', 'in_progress', 'replied', 'resolved', 'closed'].includes(body.status) ? body.status : c.status;
          await run(db, 'UPDATE complaints SET status=?,reply=?,updated_at=CURRENT_TIMESTAMP WHERE id=?',
            st, body.reply !== undefined ? str(body.reply, 1000) : c.reply, c.id);
          await audit(db, admin.username, 'complaint_update', `${c.complaint_no} status=${st}`);
          return json({ complaint: await one(db, 'SELECT * FROM complaints WHERE id=?', c.id) });
        }
        if (p === '/api/admin/reports' && method === 'GET') {
          const daily = await all(db, `SELECT date(created_at,'+6 hours') day,COUNT(*) orders,SUM(total) sales FROM orders
            WHERE status!='cancelled' AND created_at>=date('now','-13 days') GROUP BY day ORDER BY day`);
          const profit = await one(db, `SELECT COALESCE(SUM((oi.unit_price-oi.cost_price)*oi.qty),0) profit,COALESCE(SUM(oi.line_total),0) sales
            FROM order_items oi JOIN orders o ON o.id=oi.order_id WHERE o.status IN ('confirmed','packaging','out_for_delivery','delivered')`);
          const top = await all(db, `SELECT oi.product_name,SUM(oi.qty) qty,SUM(oi.line_total) sales FROM order_items oi JOIN orders o ON o.id=oi.order_id
            WHERE o.status!='cancelled' GROUP BY oi.product_name ORDER BY qty DESC LIMIT 10`);
          return json({
            daily, profit: profit.profit, confirmed_sales: profit.sales, top_products: top,
            stock: await all(db, 'SELECT name,stock,unit,sale_price,cost_price FROM products WHERE active=1 ORDER BY stock'),
          });
        }
        if (p === '/api/admin/audit' && method === 'GET')
          return json({ log: await all(db, 'SELECT * FROM audit_log ORDER BY id DESC LIMIT 200') });
        if (p === '/api/admin/settings' && method === 'PATCH') {
          if (body.announcement !== undefined)
            await run(db, "INSERT INTO settings(key,value) VALUES('announcement',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
              str(body.announcement, 300));
          if (body.max_discount_percent !== undefined) {
            const pct = Math.min(90, Math.max(0, int(body.max_discount_percent, 0)));
            await run(db, "INSERT INTO settings(key,value) VALUES('max_discount_percent',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", String(pct));
          }
          await audit(db, admin.username, 'settings_update', Object.keys(body).join(','));
          return json({ ok: true });
        }
        if (p === '/api/admin/backup' && method === 'GET') {
          const tables = ['categories', 'products', 'delivery_areas', 'banners', 'suppliers', 'orders', 'order_items', 'complaints', 'settings', 'audit_log'];
          const data = { app: 'mudi-bondhu-ghar-website', version: 1, exported_at: new Date().toISOString(), tables: {} };
          for (const t of tables) data.tables[t] = await all(db, `SELECT * FROM ${t}`);
          await audit(db, admin.username, 'backup_export', '');
          return json(data, 200, { 'Content-Disposition': 'attachment; filename="mudi-bondhu-ghar-backup.json"' });
        }
        if (p === '/api/admin/backup' && method === 'POST') {
          const tables = ['categories', 'products', 'delivery_areas', 'banners', 'suppliers', 'orders', 'order_items', 'complaints', 'settings'];
          if (!body.tables) return err('সঠিক ব্যাকআপ ফাইল নয়');
          const allowed = {
            categories: ['id', 'name', 'sort', 'active'],
            products: ['id', 'name', 'category_id', 'description', 'sale_price', 'cost_price', 'offer_price', 'stock', 'unit', 'image_url', 'active', 'is_sample', 'created_at', 'variants'],
            delivery_areas: ['id', 'name', 'charge', 'min_order', 'active'],
            banners: ['id', 'title', 'subtitle', 'image_url', 'link', 'sort', 'active'],
            suppliers: ['id', 'name', 'mobile', 'address', 'note', 'due'],
            orders: ['id', 'order_no', 'customer_name', 'mobile', 'address', 'area_id', 'area_name', 'notes', 'payment_method', 'txn_id', 'subtotal', 'discount', 'delivery_charge', 'total', 'status', 'payment_status', 'stock_deducted', 'created_at', 'updated_at'],
            order_items: ['id', 'order_id', 'product_id', 'product_name', 'unit', 'variant_label', 'qty', 'unit_price', 'cost_price', 'line_total'],
            complaints: ['id', 'complaint_no', 'name', 'mobile', 'order_no', 'type', 'message', 'status', 'reply', 'created_at', 'updated_at'],
            settings: ['key', 'value'],
          };
          const stmts = [];
          for (const t of [...tables].reverse()) stmts.push(db.prepare(`DELETE FROM ${t}`));
          for (const t of tables) {
            for (const row of (body.tables[t] || [])) {
              const cols = Object.keys(row).filter(c => allowed[t].includes(c));
              if (!cols.length) continue;
              stmts.push(db.prepare(`INSERT INTO ${t}(${cols.join(',')}) VALUES(${cols.map(() => '?').join(',')})`)
                .bind(...cols.map(c => row[c] ?? null)));
            }
          }
          try { await db.batch(stmts); }
          catch (e) { return err('ব্যাকআপ ফেরত আনা যায়নি: ' + e.message); }
          await audit(db, admin.username, 'backup_import', '');
          return json({ ok: true });
        }
        return err('পাওয়া যায়নি', 404);
      }
      return err('পাওয়া যায়নি', 404);
    } catch (e) {
      console.error(e);
      return err('সার্ভারে সমস্যা হয়েছে', 500);
    }
  },
};

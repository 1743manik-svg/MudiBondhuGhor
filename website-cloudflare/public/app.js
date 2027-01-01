// মুদি বন্ধু ঘর — approved-design frontend (emerald/amber), existing /api/* only.
// ছবি/ভিডিও আপলোড: ফাইল base64 টুকরো (chunk) করে /api/admin/media দিয়ে
// D1-এর media_chunks টেবিলে রাখা হয়, তারপর /media/<id> লিংক দিয়ে চলে।
// ভিডিওর লিংকে ?v=1 থাকে যাতে ব্যানার বোঝে এটা ভিডিও (banners.link='video'-ও থাকে)।
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const bn = n => String(n).replace(/\d/g, d => '০১২৩৪৫৬৭৮৯'[d]);
const tk = n => '৳' + bn(Number(n || 0).toLocaleString('en-IN'));
const CAT_ICON = { 'চাল / আটা': '🍚', 'ডাল ও মশলা': '🌶️', 'তেল ও ঘি': '🫙', 'জ্বালানি': '🛢️', 'প্রসাধনী': '🧴', 'ডেজার্ট': '🍮', 'বেকারি ও স্ন্যাক্স': '🍪', 'অন্যান্য': '🧺', 'ইলেকট্রিক ও ইলেকট্রনিক্স': '🔌', 'কাঁচাবাজার': '🥬', 'মাছ ও মাংস': '🐟' };
const STATUS_BN = { new: 'নতুন অর্ডার', accepted: 'অর্ডার গ্রহণ করা হয়েছে', confirmed: 'অর্ডার নিশ্চিত হয়েছে', packaging: 'প্যাকেজিং চলছে', out_for_delivery: 'ডেলিভারির জন্য পাঠানো হয়েছে', delivered: 'ডেলিভারি সম্পন্ন হয়েছে', cancelled: 'বাতিল হয়েছে' };

let shop = null, products = [], cart = JSON.parse(localStorage.getItem('mbg_cart') || '{}');
let activeCat = 0, searchQ = '', isAdmin = false, adminName = '', bannerId = null, sortMode = 'default';
// পুরনো কার্টের চাবি ছিল শুধু product id — এখন "id:variantIndex"
cart = Object.fromEntries(Object.entries(cart || {}).map(([k, v]) => [k.includes(':') ? k : k + ':0', v]).filter(([, v]) => v > 0));
function variantsOf(p) {
  let v = p && p.variants;
  if (typeof v === 'string') { try { v = JSON.parse(v); } catch (e) { v = null; } }
  if (!Array.isArray(v) || !v.length)
    v = [{ label: (p && p.unit) || 'টি', sale_price: p ? p.sale_price : 0, offer_price: p ? p.offer_price : null, stock: p ? p.stock : 0 }];
  return v;
}
const varPrice = v => (v.offer_price && v.offer_price > 0 && v.offer_price < v.sale_price) ? v.offer_price : v.sale_price;
const cartKey = (id, vi) => id + ':' + (vi || 0);
const parseCartKey = k => { const [id, vi] = String(k).split(':'); return { id: +id, vi: +vi || 0 }; };
const isAdminPage = location.pathname.includes('panel') || location.pathname === '/admin' || location.pathname === '/admin/' || location.hash === '#admin';
let bannerTitleText = 'ঘরে বসেই বাজার করুন!', bannerSubtitleText = 'মুদি জিনিস ও গ্যাস সিলিন্ডার — ফ্রী হোম ডেলিভারি (আনসার রোড)';

async function api(path, opts = {}) {
  const r = await fetch(path, { credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, ...opts });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    const e = new Error(data.error || ('সার্ভার থেকে উত্তর আসেনি ঠিকমতো (কোড ' + r.status + ')'));
    e.status = r.status; e.isServerError = true;
    throw e;
  }
  return data;
}
function toast(msg, ms = 3200) {
  const t = $('#toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(t._h); t._h = setTimeout(() => t.hidden = true, ms);
}

/* ---------- chunked media upload ---------- */
const MEDIA_CHUNK = 150000;            // প্রতি অনুরোধে base64 অক্ষর — ধীর নেটে ছোট টুকরো নিরাপদ (সার্ভার 400000 পর্যন্ত নেয়)
const MEDIA_MAX_BYTES = 18 * 1024 * 1024;
function blobToBase64(blob) {
  return blob.arrayBuffer().then(buf => {
    const bytes = new Uint8Array(buf);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000)
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  });
}
// blob/File বা data URL আপলোড করে /media/<id> লিংক ফেরত দেয়।
// onProgress(শতাংশ) প্রতিটা টুকরোর পর ডাকা হয়। ব্যর্থ হলে Error ছোড়ে —
// ডাকার জায়গায় অবশ্যই বাংলা বার্তা দেখাতে হবে (নীরব catch নয়)।
async function uploadMedia(source, mime, onProgress) {
  let b64;
  if (typeof source === 'string') {           // data URL
    const comma = source.indexOf(',');
    mime = mime || (source.slice(5, source.indexOf(';')) || 'image/jpeg');
    b64 = comma >= 0 ? source.slice(comma + 1) : source;
  } else {
    mime = mime || source.type || 'application/octet-stream';
    if (source.size > MEDIA_MAX_BYTES)
      throw new Error('ফাইলটা অনেক বড় (১৮MB-এর বেশি)। ছোট/খাটো MP4 ভিডিও বাছুন, তারপর আবার চেষ্টা করুন।');
    b64 = await blobToBase64(source);
  }
  const total = Math.max(1, Math.ceil(b64.length / MEDIA_CHUNK));
  if (total > 160) throw new Error('ফাইলটা অনেক বড়। ছোট/খাটো MP4 ভিডিও বাছুন, তারপর আবার চেষ্টা করুন।');
  const uploadId = [...crypto.getRandomValues(new Uint8Array(16))]
    .map(b => b.toString(16).padStart(2, '0')).join('');
  const BACKOFF = [1000, 2000, 4000, 8000, 15000];
  let confirmed = 0;                     // সার্ভার নিশ্চিত করেছে এমন base64 অক্ষর
  for (let seq = 0; seq < total; seq++) {
    const chunk = b64.slice(seq * MEDIA_CHUNK, (seq + 1) * MEDIA_CHUNK);
    let lastErr = null;
    for (let attempt = 0; attempt < 6; attempt++) {   // ধীর নেটেও ধৈর্য ধরে আবার চেষ্টা
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 60000);
      try {
        await api('/api/admin/media', {
          method: 'POST', signal: ctl.signal,
          body: JSON.stringify({ upload_id: uploadId, seq, total, mime, data: chunk }),
        });
        lastErr = null; break;
      } catch (e) {
        lastErr = e;
        // সার্ভার স্পষ্টভাবে না বললে (4xx) আবার চেষ্টা করে লাভ নেই
        if (e.isServerError && e.status >= 400 && e.status < 500 && e.status !== 408 && e.status !== 429) break;
        if (attempt < 5) await new Promise(r => setTimeout(r, BACKOFF[attempt]));
      } finally { clearTimeout(timer); }
    }
    if (lastErr) {
      const pct = Math.round((confirmed / b64.length) * 100);
      if (lastErr.isServerError)
        throw new Error('সার্ভার আপলোড নেয়নি (' + bn(pct) + '% পর্যন্ত গিয়েছিল): ' + lastErr.message);
      throw new Error('ইন্টারনেট সংযোগ মাঝপথে ছিন্ন হয়েছে (' + bn(pct) + '% পর্যন্ত আপলোড হয়েছিল)। ভালো নেটওয়ার্কে আবার চেষ্টা করুন।');
    }
    confirmed += chunk.length;
    if (onProgress) onProgress(Math.round((confirmed / b64.length) * 100));
  }
  return '/media/' + uploadId + (mime.startsWith('video/') ? '?v=1' : '');
}
function showResult(el, html, isErr) {
  el.innerHTML = `<div class="result${isErr ? ' err' : ''}">${html}</div>`;
}

/* ---------- ব্যানার ---------- */
function updateTicker() {
  const parts = [shop && shop.announcement, bannerTitleText, bannerSubtitleText,
    '✅ আনসার রোডে ফ্রী হোম ডেলিভারি', '📞 কল/WhatsApp: 01641-161446', '💵 ক্যাশ অন ডেলিভারি']
    .map(x => String(x || '').trim()).filter(Boolean);
  const text = [...new Set(parts)].join('  •  ') + '  •  ';
  const track = $('#tickerTrack');
  track.innerHTML = `<span class="ticker-text">${esc(text)}</span><span class="ticker-text" aria-hidden="true">${esc(text)}</span>`;
}
function setBannerMedia(src, forceVideo) {
  const v = $('#bannerVideo'), img = $('#bannerImg'), banner = $('#banner');
  $('#bannerMsg').hidden = true;
  if (!src) { v.hidden = true; img.hidden = true; banner.classList.remove('has-media'); $('#bannerControls').hidden = true; return; }
  const isVideo = !!forceVideo || src.startsWith('data:video') || /[?&]v=1(&|$)/.test(src) || /\.(mp4|webm|mov|3gp|m4v)(\?|$)/i.test(src);
  if (isVideo) {
    img.hidden = true; v.hidden = false; banner.classList.add('has-media');
    if (v.getAttribute('src') !== src) v.src = src;
    v.muted = true; $('#soundBtn').textContent = '🔊';
    $('#bannerControls').hidden = false;
    v.play().then(() => $('#playPauseBtn').textContent = '⏸')
      .catch(() => { $('#playPauseBtn').textContent = '▶'; });
    v.onerror = () => {
      const m = $('#bannerMsg');
      m.textContent = 'এই ভিডিওটা এই ফোনের ব্রাউজারে চলছে না। MP4 ভিডিও দিলে সুন্দর চলবে।';
      m.hidden = false;
    };
  } else {
    v.pause(); v.hidden = true; img.src = src; img.hidden = false;
    banner.classList.add('has-media'); $('#bannerControls').hidden = true;
  }
}
$('#playPauseBtn').onclick = () => {
  const v = $('#bannerVideo');
  if (v.paused) { v.play(); $('#playPauseBtn').textContent = '⏸'; }
  else { v.pause(); $('#playPauseBtn').textContent = '▶'; }
};
$('#soundBtn').onclick = () => {
  const v = $('#bannerVideo');
  v.muted = !v.muted;
  if (!v.muted) v.play().catch(() => {});
  $('#soundBtn').textContent = v.muted ? '🔊' : '🔇';
};
$('#bannerEditBtn').onclick = () => { location.href = '/panel.html'; };
function openBannerEditor() {
  openModal(`
    <h2>✏️ ব্যানার বদলান (শুধু অ্যাডমিন)</h2>
    <div class="form-grid">
      <label class="fld-label">নিচের স্লাইড লেখা (বড়)</label><input id="bnTitle" placeholder="যেমন: ঘরে বসেই বাজার করুন!" value="${esc(bannerTitleText)}">
      <label class="fld-label">নিচের স্লাইড লেখা (ছোট)</label><input id="bnSubtitle" placeholder="যেমন: ফ্রী হোম ডেলিভারি" value="${esc(bannerSubtitleText)}">
    </div>
    <p class="hint">গ্যালারি থেকে ভিডিও/ছবি বাছুন — বাছলেই ব্যানারে চলবে আর আপলোড হয়ে স্থায়ীভাবে থেকে যাবে (ভিডিও সর্বোচ্চ প্রায় ১৮MB)। ব্যানারের ওপর কোনো লেখা থাকবে না; লেখা নিচে স্লাইড হয়ে যাবে।</p>
    <div class="row-btns">
      <label class="big-btn amber-btn upload-label" for="bannerFile">🎬 গ্যালারি থেকে ভিডিও / ছবি যোগ করুন</label>
      <button class="big-btn green" id="bnSave">লেখা সেভ করুন</button>
      <button class="big-btn" id="bnClose" style="background:#ecfdf5;color:var(--emerald-dark)">বন্ধ করুন</button>
    </div>`);
  $('#bnClose').onclick = closeModal;
  $('#bnSave').onclick = async () => {
    try {
      const payload = { title: $('#bnTitle').value, subtitle: $('#bnSubtitle').value };
      if (bannerId) await api(`/api/admin/banners/${bannerId}`, { method: 'PATCH', body: JSON.stringify(payload) });
      else { const r = await api('/api/admin/banners', { method: 'POST', body: JSON.stringify({ ...payload, sort: 1, active: 1 }) }); bannerId = r.item.id; }
      bannerTitleText = payload.title; bannerSubtitleText = payload.subtitle; updateTicker();
      toast('✅ স্লাইড লেখা সেভ হয়েছে'); closeModal();
    } catch (e) { toast(e.message); }
  };
}
$('#bannerFile').onchange = async e => {
  const file = e.target.files[0]; e.target.value = '';
  if (!file) return;
  if (!/^(video|image)\//.test(file.type)) return toast('শুধু ভিডিও বা ছবি বাছুন', 5000);
  const isVideo = file.type.startsWith('video/');
  if (isVideo && file.size > MEDIA_MAX_BYTES)
    return toast('ভিডিওটা অনেক বড় (১৮MB-এর বেশি)। ছোট/খাটো MP4 ভিডিও বাছুন।', 7000);
  closeModal();
  const objectUrl = URL.createObjectURL(file);
  setBannerMedia(objectUrl, isVideo);   // আপলোডের আগেই সঙ্গে সঙ্গে চলবে
  const msg = $('#bannerMsg');
  try {
    let url;
    if (isVideo) {
      url = await uploadMedia(file, file.type, pct => {
        msg.textContent = `⏳ ভিডিও আপলোড হচ্ছে… ${bn(pct)}% — পেজ বন্ধ করবেন না`;
        msg.hidden = false;
        if (isAdminPage) toast(`⏳ ভিডিও আপলোড হচ্ছে… ${bn(pct)}% — পেজ বন্ধ করবেন না`, 8000);
      });
    } else {
      let dataUrl = await compressImage(file, 1200, 0.8);
      if (dataUrl.length > 350000) dataUrl = await compressImage(file, 800, 0.65);
      url = await uploadMedia(dataUrl, 'image/jpeg', pct => toast(`⏳ ছবি আপলোড হচ্ছে… ${bn(pct)}%`, 8000));
    }
    if (bannerId) {
      await api(`/api/admin/banners/${bannerId}`, {
        method: 'PATCH',
        body: JSON.stringify({ image_url: url, link: isVideo ? 'video' : '' }),
      });
    } else {
      const r = await api('/api/admin/banners', {
        method: 'POST',
        body: JSON.stringify({ title: bannerTitleText, subtitle: bannerSubtitleText, image_url: url, link: isVideo ? 'video' : '', sort: 1, active: 1 }),
      });
      bannerId = r.item.id;
    }
    msg.hidden = true;
    setBannerMedia(url, isVideo);
    URL.revokeObjectURL(objectUrl);
    toast('✅ ব্যানার আপলোড ও সেভ হয়েছে — সবার ফোনে দেখাবে', 5000);
  } catch (err) {
    msg.textContent = '❌ ' + err.message;
    msg.hidden = false;
    toast('❌ ব্যানার সেভ হয়নি: ' + err.message, 7000);
  }
};
function fileToDataUrl(file) {
  return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(file); });
}
function compressImage(file, maxW, quality) {
  return new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, maxW / img.width);
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(img.src);
      res(c.toDataURL('image/jpeg', quality));
    };
    img.onerror = rej;
    img.src = URL.createObjectURL(file);
  });
}

/* ---------- পণ্য ---------- */
async function loadShop() {
  shop = await api('/api/shop');
  $('#announce').textContent = shop.announcement || '';
  const b = (shop.banners || [])[0];
  if (b) {
    bannerId = b.id;
    if (b.title) bannerTitleText = b.title;
    if (b.subtitle) bannerSubtitleText = b.subtitle;
    if (b.image_url) setBannerMedia(b.image_url, b.link === 'video');
    else { try { const parts = await Promise.all(['/banner1.txt','/banner2.txt'].map(u => fetch(u).then(r => r.text()))); const bin = atob(parts.join('')); const bytes = new Uint8Array(bin.length); for (let i=0;i<bin.length;i++) bytes[i]=bin.charCodeAt(i); setBannerMedia(URL.createObjectURL(new Blob([bytes],{type:'video/mp4'})), true); } catch(e) {} }
  }
  updateTicker();
  $('#coArea').innerHTML = (shop.delivery_areas || []).map(a =>
    `<option value="${a.id}">${esc(a.name)} — ডেলিভারি ${a.charge ? tk(a.charge) : 'ফ্রী'}</option>`).join('');
  renderPills();
}
function renderPills() {
  const cats = [{ id: 0, name: 'সব পণ্য' }, ...(shop.categories || [])];
  $('#categoryPills').innerHTML = cats.map(c =>
    `<button class="pill${activeCat === c.id ? ' active' : ''}" data-cat="${c.id}">${CAT_ICON[c.name] || '🛍️'} ${esc(c.name)}</button>`).join('');
  document.querySelectorAll('.pill').forEach(el => el.onclick = () => { activeCat = +el.dataset.cat; renderPills(); loadProducts(); });
}
async function loadProducts() {
  const q = new URLSearchParams();
  if (activeCat) q.set('category', activeCat);
  if (searchQ) q.set('q', searchQ);
  try {
    const r = await api('/api/products?' + q);
    products = r.products || [];
    renderProducts();
  } catch (e) {
    // লোড ব্যর্থ হলে আগের তালিকাই থাকবে, পণ্য হঠাৎ উধাও হবে না
    toast('❌ পণ্যের তালিকা লোড হয়নি: ' + e.message, 6000);
    if (products.length) renderProducts();
  }
}
function priceHtml(p) {
  const v = variantsOf(p)[0];
  const offer = v.offer_price && v.offer_price < v.sale_price;
  const pct = offer ? Math.round((1 - v.offer_price / v.sale_price) * 100) : 0;
  return offer
    ? `<span class="pprice"><b>${tk(v.offer_price)}</b><span class="pdisc">-${bn(pct)}%</span> <s>${tk(v.sale_price)}</s></span>`
    : `<span class="pprice"><b>${tk(v.sale_price)}</b></span>`;
}

// পণ্যের তৈরি ছবি (মালিকের নির্দেশে বসানো) — নিজের ছবি আপলোড করলে সেটাই দেখাবে,
// শুধু চিনি (id 7)-এর পুরনো ভুল স্ক্রিনশটের বদলে তৈরি ছবি দেখায়।
function productPhoto(p){
  const map=[['চিনি','/products/sugar.jpg?v=60'],['লবণ','/products/salt.jpg?v=60'],['ডিম','/products/eggs.jpg?v=60'],['দুধ','/products/milk.jpg?v=60'],['সাবান','/products/soap.jpg?v=60']];
  const hit=map.find(([k])=>(p.name||'').includes(k));
  if(!hit) return p.image_url||'';
  if(p.id===7) return hit[1];
  return p.image_url||hit[1];
}
function productCard(p) {
  const vars = variantsOf(p);
  const totalStock = vars.reduce((a, v) => a + (v.stock || 0), 0);
  return `<div class="pcard" id="pcard-${p.id}" data-pid="${p.id}">
    <div class="pphoto">
      ${p.is_sample ? '<span class="sample-tag">নমুনা দাম</span>' : ''}
      ${productPhoto(p) ? `<img src="${esc(productPhoto(p))}" alt="${esc(p.name)}" loading="lazy">` : (CAT_ICON[p.category_name] || '🛍️')}
    </div>
    <div class="pbody">
      <div class="pbadge-row"><span class="free-badge">🚚 ফ্রী ডেলিভারি</span></div>
      <div class="pname">${esc(p.name)}</div>
      ${p.description ? `<div class="pdesc">${esc(p.description)}</div>` : ''}
      <div class="punit">${esc(vars.map(v => v.label).join(' • '))}</div>
      ${priceHtml(p)}
      <div class="pstock${totalStock <= 0 ? ' out' : (totalStock <= 5 ? ' low' : '')}">${totalStock > 0 ? (totalStock <= 5 ? `⚠️ স্টক কম: মাত্র ${bn(totalStock)}` : `✅ স্টক আছে (${bn(totalStock)})`) : 'স্টক শেষ'}</div>
      <button class="add-btn" data-add="${p.id}" ${totalStock <= 0 ? 'disabled' : ''}>🧺 কার্টে যোগ করুন</button>
      ${isAdmin ? `<button class="edit-btn" data-edit="${p.id}">✏️ এডিট</button>` : ''}
    </div>
  </div>`;
}
function sortedProducts(list) {
  const price = p => varPrice(variantsOf(p)[0]);
  const disc = p => { const v = variantsOf(p)[0]; return (v.offer_price && v.offer_price < v.sale_price) ? (1 - v.offer_price / v.sale_price) : 0; };
  const arr = [...list];
  if (sortMode === 'price-asc') arr.sort((a, b) => price(a) - price(b));
  else if (sortMode === 'price-desc') arr.sort((a, b) => price(b) - price(a));
  else if (sortMode === 'discount') arr.sort((a, b) => disc(b) - disc(a));
  return arr;
}
function renderProducts() {
  const box = $('#products');
  $('#emptyMsg').hidden = products.length > 0 || isAdmin;
  const emptySlot = isAdmin ? `<div class="pcard add-slot" id="addSlot" role="button" aria-label="নতুন পণ্য যোগ করুন"><div class="add-slot-plus">＋</div><div class="add-slot-text">নতুন পণ্য<br>যোগ করুন</div></div>` : '';
  if (!products.length) { box.innerHTML = emptySlot ? `<div class="grid">${emptySlot}</div>` : ''; const sl=$('#addSlot'); if(sl) sl.onclick=()=>openProductEditor(null); return; }
  if (activeCat || searchQ || sortMode !== 'default') {
    products = sortedProducts(products);
    box.innerHTML = `<div class="grid">${products.map(productCard).join('')}</div>`;
  } else {
    box.innerHTML = (shop.categories || []).map(c => {
      const items = products.filter(p => p.category_id === c.id);
      if (!items.length) return '';
      return `<h2 class="cat-title">${CAT_ICON[c.name] || '🛍️'} ${esc(c.name)}</h2><div class="grid">${items.map(productCard).join('')}</div>`;
    }).join('') + (() => {
      const rest = products.filter(p => !(shop.categories || []).some(c => c.id === p.category_id));
      return rest.length ? `<h2 class="cat-title">🛍️ অন্যান্য</h2><div class="grid">${rest.map(productCard).join('')}</div>` : '';
    })();
  }
  if (emptySlot) { const g=document.createElement('div'); g.className='grid'; g.innerHTML=emptySlot; box.appendChild(g); const sl=$('#addSlot'); if(sl) sl.onclick=()=>openProductEditor(null); }
  box.querySelectorAll('[data-edit]').forEach(el => el.onclick = async e => { e.stopPropagation(); if (!isAdmin) { toast('মালিকের পাসওয়ার্ড দিন'); openAdminLogin(); return; } try { const r = await api('/api/admin/products/' + el.dataset.edit); openProductEditor(r.item); } catch(err){ toast(err.message); } });
  box.querySelectorAll('[data-add]').forEach(el => el.onclick = e => { e.stopPropagation(); openProductDetail(products.find(p => p.id === +el.dataset.add)); });
  box.querySelectorAll('.pcard').forEach(el => el.onclick = () =>
    openProductDetail(products.find(p => p.id === +el.dataset.pid)));
}
const sortSel = $('#sortSelect');
if (sortSel) sortSel.onchange = () => { sortMode = sortSel.value; renderProducts(); };
let searchTimer, allProductsCache = null;
async function ensureAllProducts() {
  if (allProductsCache) return allProductsCache;
  try { const r = await api('/api/products'); allProductsCache = r.products || []; } catch(e) { allProductsCache = products; }
  return allProductsCache;
}
function hideSuggest() { const b = $('#searchSuggest'); if (b) b.hidden = true; }
async function showSuggest(q) {
  const box = $('#searchSuggest'); if (!box) return;
  q = (q || '').trim();
  if (!q) { box.hidden = true; return; }
  const all = await ensureAllProducts();
  const starts = all.filter(p => (p.name || '').startsWith(q));
  const contains = all.filter(p => !(p.name || '').startsWith(q) && (p.name || '').includes(q));
  const hits = [...starts, ...contains].slice(0, 6);
  if (!hits.length) { box.innerHTML = '<button type="button" disabled>কোনো পণ্য পাওয়া যায়নি</button>'; box.hidden = false; return; }
  box.innerHTML = hits.map(p => `<button type="button" data-suggest="${p.id}">${productPhoto(p) ? `<img src="${esc(productPhoto(p))}" alt="">` : ''}<span>${esc(p.name)}</span><span class="sg-price">${tk(varPrice(variantsOf(p)[0]))}</span></button>`).join('');
  box.hidden = false;
  box.querySelectorAll('[data-suggest]').forEach(el => el.onclick = () => {
    const p = hits.find(x => x.id === +el.dataset.suggest);
    hideSuggest();
    if (p) {
      $('#searchInput').value = p.name; searchQ = p.name; activeCat = 0; renderPills();
      products = [p]; renderProducts();
      const card = document.getElementById('pcard-' + p.id);
      if (card) card.scrollIntoView({ behavior: 'smooth', block: 'center' });
      openProductDetail(p);
    }
  });
}
$('#searchInput').oninput = e => {
  showSuggest(e.target.value);
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => { searchQ = e.target.value.trim(); loadProducts().catch(err => toast(err.message)); }, 300);
};
$('#searchInput').onfocus = e => showSuggest(e.target.value);
document.addEventListener('click', e => { if (!e.target.closest('.search-row')) hideSuggest(); });

/* ---------- কার্ট ---------- */
function saveCart() { localStorage.setItem('mbg_cart', JSON.stringify(cart)); updateCartCount(); }
function updateCartCount() {
  const n = Object.values(cart).reduce((a, b) => a + b, 0);
  $('#cartCount').textContent = bn(n);
  const nc = $('#navCartCount');
  if (nc) { nc.textContent = bn(n); nc.hidden = n <= 0; }
}
function addToCart(id, qty = 1, vi = 0) {
  const key = cartKey(id, vi);
  cart[key] = (cart[key] || 0) + qty; saveCart();
  const p = products.find(x => x.id === id) || (allProductsCache || []).find(x => x.id === id);
  const v = p ? variantsOf(p)[vi] : null;
  toast(`🧺 কার্টে যোগ হয়েছে: ${p ? p.name : ''}${v ? ' (' + v.label + ')' : ''}${qty > 1 ? ' × ' + bn(qty) : ''}`);
}
function openProductDetail(p) {
  if (!p) return;
  const vars = variantsOf(p);
  let vi = Math.max(0, vars.findIndex(v => (v.stock || 0) > 0));
  let qty = 1;
  const priceLine = v => {
    const offer = v.offer_price && v.offer_price < v.sale_price;
    const pct = offer ? Math.round((1 - v.offer_price / v.sale_price) * 100) : 0;
    return `<b>${tk(varPrice(v))}</b>${offer ? `<span class="pdisc">-${bn(pct)}%</span> <s>${tk(v.sale_price)}</s>` : ''}`;
  };
  openModal(`
    <div class="sheet-head">
      <div class="sheet-photo">${p.is_sample ? '<span class="sample-tag">নমুনা দাম</span>' : ''}${productPhoto(p) ? `<img src="${esc(productPhoto(p))}" alt="${esc(p.name)}">` : (CAT_ICON[p.category_name] || '🛍️')}</div>
      <div class="sheet-head-info">
        <div class="detail-price" id="dtPrice">${priceLine(vars[vi])}</div>
        <div class="sheet-selected" id="dtSelected">${esc(vars[vi].label)}</div>
        <h2 class="detail-name">${esc(p.name)}</h2>
      </div>
      <button class="sheet-close" id="dtClose" aria-label="বন্ধ করুন">✕</button>
    </div>
    ${p.description ? `<p class="detail-desc">${esc(p.description)}</p>` : ''}
    <div class="sheet-label">সাইজ / ওজন বেছে নিন</div>
    <div class="variant-chips" id="dtVariants">
      ${vars.map((v, i) => `<button type="button" class="variant-chip${i === vi ? ' active' : ''}" data-vi="${i}" ${(v.stock || 0) <= 0 ? 'disabled' : ''}>${esc(v.label)}<small>${tk(varPrice(v))}${(v.stock || 0) <= 0 ? ' • স্টক শেষ' : ''}</small></button>`).join('')}
    </div>
    <div class="detail-meta">
      <div id="dtStock">📦 ${(vars[vi].stock || 0) > 0 ? `স্টক আছে: ${bn(vars[vi].stock)}` : 'স্টক শেষ'}</div>
      <div>🚚 আনসার রোড এলাকায় ফ্রী হোম ডেলিভারি</div>
    </div>
    <div class="qty-row"><span><b>পরিমাণ:</b></span>
      <div class="qty-ctl"><button id="dtDec" aria-label="কমান">−</button><span class="qty-num" id="dtQty">১</span><button id="dtInc" aria-label="বাড়ান">+</button></div>
    </div>
    <div class="detail-actions">
      <button class="buy-now-btn" id="dtBuy">এখনই কিনুন</button>
      <button class="add-cart-btn" id="dtAdd">কার্টে যোগ করুন</button>
    </div>`);
  $('#modalBox').classList.add('variant-sheet');
  const refresh = () => {
    const v = vars[vi];
    $('#dtPrice').innerHTML = priceLine(v);
    $('#dtSelected').textContent = v.label;
    $('#dtStock').textContent = '📦 ' + ((v.stock || 0) > 0 ? 'স্টক আছে: ' + bn(v.stock) : 'স্টক শেষ');
    qty = Math.min(qty, Math.max(1, v.stock || 1));
    $('#dtQty').textContent = bn(qty);
    const out = (v.stock || 0) <= 0;
    $('#dtAdd').disabled = out; $('#dtBuy').disabled = out;
    document.querySelectorAll('#dtVariants .variant-chip').forEach(el =>
      el.classList.toggle('active', +el.dataset.vi === vi));
  };
  document.querySelectorAll('#dtVariants .variant-chip').forEach(el => el.onclick = () => { vi = +el.dataset.vi; refresh(); });
  $('#dtClose').onclick = closeModal;
  $('#dtInc').onclick = () => { qty = Math.min(qty + 1, Math.max(1, vars[vi].stock || 1)); $('#dtQty').textContent = bn(qty); };
  $('#dtDec').onclick = () => { qty = Math.max(1, qty - 1); $('#dtQty').textContent = bn(qty); };
  $('#dtAdd').onclick = () => { addToCart(p.id, qty, vi); closeModal(); };
  $('#dtBuy').onclick = () => { addToCart(p.id, qty, vi); closeModal(); openCart(); };
  refresh();
}
function openCart() { $('#cartDrawer').hidden = false; $('#drawerBackdrop').hidden = false; renderCart(); }
function closeCart() { $('#cartDrawer').hidden = true; $('#drawerBackdrop').hidden = true; }
$('#cartBtn').onclick = openCart;
function setBnavActive(id) {
  document.querySelectorAll('.bnav-item').forEach(el => el.classList.toggle('active', el.id === id));
}
const navHome = $('#navHome'), navCart = $('#navCart');
if (navHome) navHome.onclick = () => { setBnavActive('navHome'); window.scrollTo({ top: 0, behavior: 'smooth' }); };
if (navCart) navCart.onclick = () => { setBnavActive('navCart'); openCart(); };
$('#cartClose').onclick = closeCart;
$('#drawerBackdrop').onclick = closeCart;
async function renderCart() {
  const ids = Object.keys(cart).filter(id => cart[id] > 0);
  await ensureAllProducts();
  const box = $('#cartItems'), sum = $('#cartSummary');
  if (!ids.length) {
    box.innerHTML = '<p class="empty">কার্ট খালি। পণ্য যোগ করুন।</p>';
    sum.innerHTML = ''; $('#checkoutBox').style.display = 'none'; return;
  }
  $('#checkoutBox').style.display = '';
  box.innerHTML = ids.map(id => {
    const { id: pid, vi } = parseCartKey(id);
    const p = (allProductsCache || []).find(x => x.id === pid) || products.find(x => x.id === pid) || { name: 'পণ্য #' + pid, unit: '', sale_price: 0 };
    const v = variantsOf(p)[vi] || variantsOf(p)[0];
    const price = varPrice(v);
    return `<div class="cart-line">
      <div class="info"><b>${esc(p.name)} (${esc(v.label)})</b><br><small>${tk(price)} × ${bn(cart[id])} = ${tk(price * cart[id])}</small></div>
      <div class="qty-ctl">
        <button data-dec="${id}">−</button><b>${bn(cart[id])}</b><button data-inc="${id}">+</button>
      </div></div>`;
  }).join('');
  box.querySelectorAll('[data-inc]').forEach(el => el.onclick = () => { cart[el.dataset.inc]++; saveCart(); renderCart(); });
  box.querySelectorAll('[data-dec]').forEach(el => el.onclick = () => {
    const id = el.dataset.dec; cart[id]--; if (cart[id] <= 0) delete cart[id]; saveCart(); renderCart();
  });
  try {
    const q = await api('/api/cart/quote', {
      method: 'POST',
      body: JSON.stringify({ items: ids.map(id => { const k = parseCartKey(id); return { product_id: k.id, variant_index: k.vi, qty: cart[id] }; }), area_id: +$('#coArea').value || undefined }),
    });
    sum.innerHTML = `<div class="summary">
      <div><span>মোট দাম</span><span>${tk(q.subtotal)}</span></div>
      ${q.discount ? `<div><span>ছাড়</span><span>− ${tk(q.discount)}</span></div>` : ''}
      <div><span>ডেলিভারি চার্জ</span><span>${q.delivery_charge ? tk(q.delivery_charge) : 'ফ্রী'}</span></div>
      <div class="total"><span>সর্বমোট</span><span>${tk(q.total)}</span></div>
    </div>`;
  } catch (e) { sum.innerHTML = `<div class="result err">${esc(e.message)}</div>`; }
}
$('#coArea').onchange = renderCart;
$('#coPayment').onchange = e => {
  const v = e.target.value;
  $('#txnBox').hidden = v === 'COD';
  const box = $('#payNumBox');
  if (box) {
    box.hidden = !(v === 'bKash' || v === 'Nagad');
    $('#payNumLabel').textContent = v === 'bKash' ? 'বিকাশ (bKash) নম্বর' : 'নগদ (Nagad) নম্বর';
  }
};
const _copyBtn = $('#copyPayNum');
if (_copyBtn) _copyBtn.onclick = async () => {
  try { await navigator.clipboard.writeText('01921659302'); toast('✅ নম্বর কপি হয়েছে: 01921-659302'); }
  catch (e) { toast('নম্বর: 01921-659302'); }
};
$('#placeOrderBtn').onclick = async () => {
  const ids = Object.keys(cart).filter(id => cart[id] > 0);
  if (!ids.length) return toast('কার্ট খালি');
  const nameV = $('#coName').value.trim(), mobileV = $('#coMobile').value.replace(/\D/g, ''), addressV = $('#coAddress').value.trim();
  const missing = !nameV ? ['#coName', '⚠️ আপনার নাম লিখুন — নাম ছাড়া অর্ডার হবে না']
    : !/^01[3-9]\d{8}$/.test(mobileV) ? ['#coMobile', '⚠️ সঠিক ১১ সংখ্যার মোবাইল নম্বর লিখুন — নম্বর ছাড়া অর্ডার হবে না']
    : addressV.length < 5 ? ['#coAddress', '⚠️ সম্পূর্ণ ঠিকানা লিখুন — ঠিকানা ছাড়া অর্ডার হবে না'] : null;
  ['#coName', '#coMobile', '#coAddress'].forEach(s => { const el = $(s); if (el) el.style.border = ''; });
  if (missing) {
    const el = $(missing[0]);
    if (el) { el.style.border = '3px solid #e53935'; el.focus(); el.scrollIntoView({ behavior: 'smooth', block: 'center' }); }
    return toast(missing[1], 5000);
  }
  const btn = $('#placeOrderBtn'); btn.disabled = true; btn.textContent = 'অর্ডার পাঠানো হচ্ছে…';
  try {
    const r = await api('/api/orders', {
      method: 'POST',
      body: JSON.stringify({
        name: $('#coName').value, mobile: $('#coMobile').value, address: $('#coAddress').value,
        area_id: +$('#coArea').value || undefined, notes: $('#coNotes').value,
        payment_method: $('#coPayment').value, txn_id: $('#coTxn').value,
        items: ids.map(id => { const k = parseCartKey(id); return { product_id: k.id, variant_index: k.vi, qty: cart[id] }; }),
      }),
    });
    cart = {}; saveCart();
    $('#cartItems').innerHTML = ''; $('#cartSummary').innerHTML = '';
    showResult($('#orderResult'), invoiceHtml(r.order, true));
    toast('✅ অর্ডার হয়ে গেছে!');
  } catch (e) { showResult($('#orderResult'), esc(e.message), true); }
  btn.disabled = false; btn.textContent = '✅ অর্ডার নিশ্চিত করুন';
};
function receiptText(o) {
  const lines = [
    '🧾 মুদি বন্ধু ঘর — অর্ডারের মেমো',
    'আনসার রোড, মাওনা, শ্রীপুর, গাজীপুর',
    'কল/WhatsApp: 01641-161446',
    'অর্ডার নম্বর: ' + o.order_no,
    'নাম: ' + o.customer_name + ' • মোবাইল: ' + o.mobile,
    'ঠিকানা: ' + o.address,
    '------------------------------',
    ...(o.items || []).map(i => i.product_name + (i.variant_label || i.unit ? ' (' + (i.variant_label || i.unit) + ')' : '') + ' × ' + i.qty + ' = ৳' + i.line_total),
    '------------------------------',
    'মোট: ৳' + o.subtotal,
    o.discount ? 'ছাড়: − ৳' + o.discount : '',
    'ডেলিভারি: ' + (o.delivery_charge ? '৳' + o.delivery_charge : 'ফ্রী'),
    'সর্বমোট: ৳' + o.total,
    'পেমেন্ট: ' + o.payment_method + ' (' + (o.payment_status === 'Paid' ? 'Paid' : 'যাচাই বাকি') + ')',
    'ধন্যবাদ! আবার অর্ডার করুন: https://mudi-bondhu-ghar.1743manik.workers.dev',
  ].filter(Boolean);
  return lines.join('\n');
}
function invoiceHtml(o, fresh) {
  window.__lastReceipt = receiptText(o);
  window.__lastOrderMobile = o.mobile;
  return `<div class="invoice">
    <h3>${fresh ? '🎉 অর্ডার সফল! আপনার মেমো' : '📦 অর্ডারের মেমো'}</h3>
    <p style="text-align:center"><b>🧾 মুদি বন্ধু ঘর</b><br>আনসার রোড, মাওনা, শ্রীপুর, গাজীপুর<br>কল/WhatsApp: 01641-161446</p>
    <p>অর্ডার নম্বর: <b>${esc(o.order_no)}</b><br>
    অবস্থা: <b>${esc(STATUS_BN[o.status] || o.status)}</b> • পেমেন্ট: <b>${esc(o.payment_status)}</b><br>
    নাম: ${esc(o.customer_name)} • মোবাইল: ${esc(o.mobile)}<br>
    ঠিকানা: ${esc(o.address)}${o.area_name ? ' (' + esc(o.area_name) + ')' : ''}</p>
    ${(o.items || []).map(i => `<div style="display:flex;justify-content:space-between"><span>${esc(i.product_name)}${i.variant_label || i.unit ? ' (' + esc(i.variant_label || i.unit) + ')' : ''} × ${bn(i.qty)}</span><span>${tk(i.line_total)}</span></div>`).join('')}
    <hr>
    <div style="display:flex;justify-content:space-between"><span>মোট</span><span>${tk(o.subtotal)}</span></div>
    ${o.discount ? `<div style="display:flex;justify-content:space-between"><span>ছাড়</span><span>− ${tk(o.discount)}</span></div>` : ''}
    <div style="display:flex;justify-content:space-between"><span>ডেলিভারি</span><span>${o.delivery_charge ? tk(o.delivery_charge) : 'ফ্রী'}</span></div>
    <div style="display:flex;justify-content:space-between;font-weight:700;font-size:19px"><span>সর্বমোট</span><span>${tk(o.total)}</span></div>
    ${fresh ? `<a class="big-btn" style="display:block;text-align:center;background:#25d366;color:#fff;text-decoration:none;margin-top:10px" target="_blank" rel="noopener" href="https://wa.me/8801641161446?text=${encodeURIComponent('আসসালামু আলাইকুম, আমি ওয়েবসাইটে অর্ডার করেছি। অর্ডার নম্বর: ' + o.order_no + ', নাম: ' + o.customer_name + ', মোবাইল: ' + o.mobile + ', ঠিকানা: ' + o.address + ', পণ্য: ' + (o.items || []).map(i => i.product_name + (i.variant_label || i.unit ? ' (' + (i.variant_label || i.unit) + ')' : '') + ' × ' + i.qty).join(', ') + ', মোট: ৳' + o.total)}">💬 WhatsApp-এ দোকানে অর্ডারটা জানান</a>` : ''}
    <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:12px">
      <button type="button" class="small-btn" onclick="shareReceipt()" style="font-size:17px;padding:12px 16px">📤 মেমো পাঠান / সেভ করুন</button>
      <button type="button" class="small-btn" onclick="copyReceipt()" style="font-size:17px;padding:12px 16px">📋 মেমো কপি করুন</button>
      <a class="small-btn" style="font-size:17px;padding:12px 16px;background:#25d366;color:#fff;text-decoration:none;border-radius:10px" target="_blank" rel="noopener" href="https://wa.me/88${esc(o.mobile)}?text=${encodeURIComponent(receiptText(o))}">💬 কাস্টমারের WhatsApp-এ মেমো পাঠান</a>
    </div>
    <p class="hint">অর্ডার নম্বরটা মনে রাখুন। যেকোনো প্রয়োজনে কল/WhatsApp: 01641-161446</p>
  </div>`;
}
window.shareReceipt = async () => {
  const text = window.__lastReceipt || '';
  if (navigator.share) { try { await navigator.share({ title: 'মুদি বন্ধু ঘর — অর্ডারের মেমো', text }); return; } catch (e) {} }
  copyReceipt();
};
window.copyReceipt = async () => {
  try { await navigator.clipboard.writeText(window.__lastReceipt || ''); toast('✅ মেমো কপি হয়েছে'); }
  catch (e) { toast('মেমো কপি করা যায়নি'); }
};

/* ---------- ট্র্যাক / সহকারী / অভিযোগ ---------- */
$('#trackBtn').onclick = async () => {
  try {
    const r = await api(`/api/orders/track?order_no=${encodeURIComponent($('#trackOrderNo').value.trim())}&mobile=${encodeURIComponent($('#trackMobile').value.trim())}`);
    showResult($('#trackResult'), invoiceHtml(r.order, false));
  } catch (e) { showResult($('#trackResult'), esc(e.message), true); }
};
$('#assistantBtn').onclick = async () => {
  try {
    const r = await api('/api/assistant', { method: 'POST', body: JSON.stringify({ message: $('#assistantInput').value }) });
    const greet = window.__greeted ? '' : 'হ্যালো, আসসালামু আলাইকুম। মুদি বন্ধু ঘরে স্বাগতম। '; window.__greeted = true; showResult($('#assistantResult'), '🤖 ' + esc(greet + r.reply));
  } catch (e) { showResult($('#assistantResult'), esc(e.message), true); }
};
$('#cmpBtn').onclick = async () => {
  try {
    const r = await api('/api/complaints', {
      method: 'POST',
      body: JSON.stringify({
        name: $('#cmpName').value, mobile: $('#cmpMobile').value, order_no: $('#cmpOrderNo').value,
        type: $('#cmpType').value, message: $('#cmpMessage').value,
      }),
    });
    showResult($('#cmpResult'), `✅ অভিযোগ জমা হয়েছে। আপনার অভিযোগ নম্বর: <b>${esc(r.complaint_no)}</b> — মালিক দেখে উত্তর দেবেন। নম্বরটা মনে রাখুন।`);
    $('#cmpMessage').value = '';
  } catch (e) { showResult($('#cmpResult'), esc(e.message), true); }
};
$('#cmpTrackBtn').onclick = async () => {
  try {
    const r = await api(`/api/complaints/track?complaint_no=${encodeURIComponent($('#cmpTrackNo').value.trim())}&mobile=${encodeURIComponent($('#cmpTrackMobile').value.trim())}`);
    const c = r.complaint;
    showResult($('#cmpTrackResult'), `<b>${esc(c.complaint_no)}</b> (${esc(c.type)})<br>আপনার অভিযোগ: ${esc(c.message)}<br>অবস্থা: <b>${esc(c.status)}</b>${c.reply ? `<br>মালিকের উত্তর: <b>${esc(c.reply)}</b>` : '<br>এখনো উত্তর দেওয়া হয়নি।'}`);
  } catch (e) { showResult($('#cmpTrackResult'), esc(e.message), true); }
};

/* ---------- হোম ডেলিভারি রিভিউ ---------- */
let reviewStars = 0;
const starText = n => '★'.repeat(n) + '☆'.repeat(5 - n);
function setReviewBadge(total, average) {
  const c = $('#reviewCount'); if (c) c.textContent = bn(total || 0);
  const a = $('#reviewAvg');
  if (a) a.textContent = total ? `(গড় ${bn(Number(average || 0).toFixed(1))} ★)` : '';
}
async function loadReviewBadge() {
  try { const r = await api('/api/reviews'); setReviewBadge(r.total, r.average); } catch (e) {}
}
async function openReviews() {
  reviewStars = 0;
  openModal(`<h2>⭐ হোম ডেলিভারি রিভিউ</h2>
    <p class="hint">ডেলিভারি পেয়ে কেমন লেগেছে, কী উপকার হয়েছে — লিখে যান। সবার রিভিউ এখানে খোলা দেখা যায়।</p>
    <div class="form-grid">
      <input id="revName" maxlength="60" placeholder="আপনার নাম *">
      <div class="star-pick" id="starPick" role="radiogroup" aria-label="কত তারকা দেবেন"></div>
      <textarea id="revMessage" rows="3" maxlength="500" placeholder="ডেলিভারি সেবা কেমন পেলেন লিখুন *"></textarea>
    </div>
    <button class="big-btn green" id="revSubmit">রিভিউ দিন</button>
    <div id="revResult"></div>
    <hr>
    <h3 id="revListTitle">সবার রিভিউ</h3>
    <div id="revList"><p class="hint">লোড হচ্ছে…</p></div>
    <button class="big-btn" id="revClose">বন্ধ করুন</button>`);
  const drawStars = () => {
    $('#starPick').innerHTML = [1,2,3,4,5].map(n =>
      `<button type="button" class="star-btn${n <= reviewStars ? ' on' : ''}" data-star="${n}" aria-label="${bn(n)} তারকা">★</button>`).join('')
      + `<span class="star-label">${reviewStars ? bn(reviewStars) + ' তারকা' : 'তারকায় চাপ দিয়ে বাছুন'}</span>`;
    $('#starPick').querySelectorAll('[data-star]').forEach(b => b.onclick = () => { reviewStars = +b.dataset.star; drawStars(); });
  };
  drawStars();
  $('#revClose').onclick = closeModal;
  const renderList = async () => {
    try {
      const r = await api('/api/reviews');
      setReviewBadge(r.total, r.average);
      $('#revListTitle').textContent = `সবার রিভিউ (${bn(r.total)}টা${r.total ? ', গড় ' + bn(Number(r.average).toFixed(1)) + ' ★' : ''})`;
      $('#revList').innerHTML = r.reviews.length ? r.reviews.map(rv => `
        <div class="review-item">
          <div class="review-head"><b>${esc(rv.name)}</b><span class="review-stars">${starText(rv.stars)}</span></div>
          <p>${esc(rv.message)}</p>
          <small>${esc(String(rv.created_at || '').slice(0, 10))}</small>
          ${(isAdmin && isAdminPage) ? `<button type="button" class="small-btn review-del" data-rev-del="${rv.id}">🗑️ এই রিভিউ ডিলিট করুন</button>` : ''}
        </div>`).join('')
        : '<p class="hint">এখনো কোনো রিভিউ আসেনি। প্রথম রিভিউটা আপনিই দিন!</p>';
      $('#revList').querySelectorAll('[data-rev-del]').forEach(b => b.onclick = async () => {
        if (!confirm('এই রিভিউটা ডিলিট করবেন?')) return;
        try {
          const d = await api('/api/admin/reviews/' + b.dataset.revDel, { method: 'DELETE' });
          setReviewBadge(d.total, d.average); toast('✅ রিভিউ ডিলিট হয়েছে'); renderList();
        } catch (e) { toast(e.message); }
      });
    } catch (e) { $('#revList').innerHTML = `<p class="hint">${esc(e.message)}</p>`; }
  };
  renderList();
  $('#revSubmit').onclick = async () => {
    if (!reviewStars) { showResult($('#revResult'), 'আগে তারকায় চাপ দিয়ে বাছুন — ১ থেকে ৫, যেটা ইচ্ছা', true); return; }
    try {
      const r = await api('/api/reviews', { method: 'POST', body: JSON.stringify({
        name: $('#revName').value, stars: reviewStars, message: $('#revMessage').value }) });
      setReviewBadge(r.total, r.average);
      showResult($('#revResult'), '✅ ধন্যবাদ! আপনার রিভিউ সবার জন্য দেখা যাচ্ছে।');
      $('#revMessage').value = '';
      renderList();
    } catch (e) { showResult($('#revResult'), esc(e.message), true); }
  };
}
const reviewBarEl = $('#reviewBar');
if (reviewBarEl) reviewBarEl.onclick = openReviews;
loadReviewBadge();

/* ---------- মডাল ---------- */
function openModal(html) { $('#modalBox').classList.remove('detail-page','variant-sheet'); $('#modalBox').innerHTML = html; $('#modalBackdrop').hidden = false; $('#modalBox').scrollTop = 0; }
function closeModal() { $('#modalBackdrop').hidden = true; $('#modalBox').classList.remove('detail-page','variant-sheet'); }
$('#modalBackdrop').addEventListener('click', e => { if (e.target.id === 'modalBackdrop') closeModal(); });

/* ---------- অ্যাডমিন ---------- */
async function refreshAdminStatus() {
  try {
    const s = await api('/api/admin/status');
    isAdmin = !!s.logged_in; adminName = s.username || '';
    $('#bannerEditBtn').hidden = true;
    if (products.length) renderProducts();
    
    return s;
  } catch (e) { return { setup_needed: false, logged_in: false }; }
}
/* footer-এর মালিকের লগইন সরাসরি /admin পেজে যায় */
function adminLoginHost(html) {
  if (isAdminPage) {
    const panel = $('#adminPanel'); panel.hidden = false;
    panel.innerHTML = `<div class="admin-head"><h2>👑 মালিকের প্যানেল — মুদি বন্ধু ঘর</h2>
      <p>শুধু মালিকের জন্য। পাসওয়ার্ড দিয়ে ঢুকুন।</p>
      <a class="back-shop" href="/">🏪 দোকানে ফিরে যান</a></div>
      <div class="admin-login-box">${html}</div>`;
  } else openModal(html);
}
function closeAdminLogin() { if (!isAdminPage) closeModal(); }
async function openAdminLogin(known) {
  const s = known || await refreshAdminStatus();
  if (s.setup_needed) {
    adminLoginHost(`
      <h2>🔐 অ্যাডমিন তৈরি করুন</h2>
      <p class="hint">প্রথমবার নিজের ইউজারনেম ও গোপন পাসওয়ার্ড বানান। এরপর আর কেউ অ্যাডমিন বানাতে পারবে না। পাসওয়ার্ড কারো সঙ্গে ভাগ করবেন না।</p>
      <div class="form-grid">
        <input id="admUser" value="admin" placeholder="ইউজারনেম">
        <input id="admPass" type="password" placeholder="গোপন পাসওয়ার্ড (কমপক্ষে ৮ অক্ষর)">
      </div>
      <div class="row-btns">
        <button class="big-btn green" id="admSetupBtn">অ্যাডমিন তৈরি করুন</button>
        <button class="big-btn" id="admCancel" style="background:#ecfdf5;color:var(--emerald-dark)">বন্ধ করুন</button>
      </div><div id="admMsg"></div>`);
    $('#admCancel').onclick = () => { if (isAdminPage) location.href = '/'; else closeModal(); };
    $('#admSetupBtn').onclick = async () => {
      try {
        await api('/api/admin/setup', { method: 'POST', body: JSON.stringify({ username: $('#admUser').value, password: $('#admPass').value }) });
        await api('/api/admin/login', { method: 'POST', body: JSON.stringify({ username: $('#admUser').value, password: $('#admPass').value }) });
        await refreshAdminStatus(); closeAdminLogin(); renderProducts();
        try{sessionStorage.setItem('mbg_unlocked','1');}catch(e){} toast('✅ অ্যাডমিন তৈরি ও লগইন হয়েছে');
        showAdminPanel();
      } catch (e) { showResult($('#admMsg'), esc(e.message), true); }
    };
  } else {
    adminLoginHost(`
      <h2>🔐 মালিকের লগইন</h2>
      <div class="form-grid">
        <input id="admUser" value="admin" placeholder="ইউজারনেম">
        <input id="admPass" type="password" placeholder="পাসওয়ার্ড">
      </div>
      ${s.has_passkey ? '<button class="big-btn green" id="admFingerBtn" style="width:100%;margin-bottom:10px;font-size:19px">👆 ফিঙ্গারপ্রিন্ট দিয়ে ঢুকুন</button>' : ''}
      <div class="row-btns">
        <button class="big-btn green" id="admLoginBtn">লগইন করুন</button>
        <button class="big-btn" id="admCancel" style="background:#ecfdf5;color:var(--emerald-dark)">বন্ধ করুন</button>
      </div><div id="admMsg"></div>`);
    $('#admCancel').onclick = () => { if (isAdminPage) location.href = '/'; else closeModal(); };
    const fsb = document.getElementById('fingerSetupBtn'); if (fsb) fsb.onclick = fingerprintRegister;
    const fb = $('#admFingerBtn'); if (fb) fb.onclick = fingerprintLogin;
    $('#admLoginBtn').onclick = async () => {
      try {
        await api('/api/admin/login', { method: 'POST', body: JSON.stringify({ username: $('#admUser').value.trim(), password: $('#admPass').value }) });
        const st = await refreshAdminStatus();
        if (!st.logged_in) throw new Error('লগইন সেভ হয়নি — আবার চেষ্টা করুন');
        closeAdminLogin(); renderProducts();
        try{sessionStorage.setItem('mbg_unlocked','1');}catch(e){} toast('✅ লগইন হয়েছে');
        showAdminPanel();
      } catch (e) { showResult($('#admMsg'), esc(e.message), true); }
    };
  }
}

/* মালিক প্যানেল থেকে বের হলেই অটো-লক: আবার ঢুকতে পাসওয়ার্ড লাগবে */
function lockAdminNow() {
  try { sessionStorage.removeItem('mbg_unlocked'); } catch (e) {}
  if (!isAdmin && !isAdminPage) return;
  isAdmin = false;
  try { navigator.sendBeacon('/api/admin/logout', new Blob(['{}'], { type: 'application/json' })); } catch (e) {}
  fetch('/api/admin/logout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}', keepalive: true }).catch(() => {});
}
/* পেজ ছাড়লেই অটো-লগআউট বাদ — লগইন করে এডিট করতে গিয়ে লগআউট হয়ে যেত */
document.addEventListener('click', e => {
  if (e.target.id === 'fingerSetupBtn') { fingerprintRegister(); return; }
});

/* ---------- ফিঙ্গারপ্রিন্ট লগইন ---------- */
const b64uBuf = s => { s = s.replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '='; return Uint8Array.from(atob(s), c => c.charCodeAt(0)).buffer; };
const bufB64u = b => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
async function fingerprintRegister() {
  try {
    if (!window.PublicKeyCredential) { toast('এই ব্রাউজারে ফিঙ্গারপ্রিন্ট চলবে না — Chrome দিয়ে খুলুন'); return; }
    const o = await api('/api/admin/passkey/register-options', { method: 'POST', body: '{}' });
    o.challenge = b64uBuf(o.challenge); o.user.id = b64uBuf(o.user.id);
    const cred = await navigator.credentials.create({ publicKey: o });
    await api('/api/admin/passkey/register', { method: 'POST', body: JSON.stringify({
      id: cred.id, attestationObject: bufB64u(cred.response.attestationObject),
      clientDataJSON: bufB64u(cred.response.clientDataJSON) }) });
    toast('✅ ফিঙ্গারপ্রিন্ট চালু হয়েছে! এখন থেকে আঙুল দিয়েই ঢুকতে পারবেন');
  } catch (e) { toast('ফিঙ্গারপ্রিন্ট চালু হয়নি: ' + (e.message || e)); }
}
async function fingerprintLogin() {
  try {
    if (!window.PublicKeyCredential) { toast('এই ব্রাউজারে ফিঙ্গারপ্রিন্ট চলবে না — Chrome দিয়ে খুলুন, অথবা পাসওয়ার্ড দিন'); return; }
    const o = await api('/api/admin/passkey/login-options', { method: 'POST', body: '{}' });
    o.challenge = b64uBuf(o.challenge);
    o.allowCredentials = o.allowCredentials.map(c => ({ ...c, id: b64uBuf(c.id) }));
    const cred = await navigator.credentials.get({ publicKey: o });
    await api('/api/admin/passkey/login', { method: 'POST', body: JSON.stringify({
      id: cred.id, authenticatorData: bufB64u(cred.response.authenticatorData),
      clientDataJSON: bufB64u(cred.response.clientDataJSON),
      signature: bufB64u(cred.response.signature) }) });
    await refreshAdminStatus(); closeAdminLogin(); renderProducts();
    try{sessionStorage.setItem('mbg_unlocked','1');}catch(e){} toast('✅ ফিঙ্গারপ্রিন্টে লগইন হয়েছে');
    showAdminPanel();
  } catch (e) { toast('ফিঙ্গারপ্রিন্ট মেলেনি — পাসওয়ার্ড দিয়ে ঢুকুন'); }
}
async function showAdminPanel() {
  const panel = $('#adminPanel'); panel.hidden = false;
  panel.innerHTML = '<div class="admin-head"><h2>👑 মালিকের প্যানেল — মুদি বন্ধু ঘর</h2><p>লোড হচ্ছে…</p></div>';
  try {
    const d = await api('/api/admin/dashboard'); window._maxDisc = d.max_discount_percent ?? 0;
    const advice = [];
    if (d.sample_products) advice.push(`⚠️ ${bn(d.sample_products)}টি পণ্যে এখনো নমুনা দাম আছে — আসল দাম/স্টক বসিয়ে “নমুনা” চিহ্ন তুলে দিন, তারপর কাস্টমারকে লিংক দিন।`);
    if (d.new_orders) advice.push(`📦 ${bn(d.new_orders)}টি নতুন অর্ডার এসেছে — অর্ডার ট্যাব থেকে নিশ্চিত করুন।`);
    if (d.new_complaints) advice.push(`📝 ${bn(d.new_complaints)}টি নতুন অভিযোগ — AI খসড়া উত্তর দেখে অনুমতি দিয়ে পাঠান।`);
    if (d.pending_payments) advice.push(`💳 ${bn(d.pending_payments)}টি পেমেন্ট যাচাই বাকি — ট্রানজ্যাকশন আইডি মিলিয়ে Paid করুন।`);
    if ((d.low_stock || []).length) advice.push(`📉 স্টক কম: ${d.low_stock.map(p => `${esc(p.name)} (${bn(p.stock)} ${esc(p.unit)})`).join(', ')}`);
    if (!advice.length) advice.push('✅ সব ঠিক আছে। নতুন পণ্যের ছবি ও অফার দিলে বিক্রি বাড়তে পারে।');
    panel.innerHTML = `
      <div class="admin-head"><h2>👑 মালিকের প্যানেল — মুদি বন্ধু ঘর</h2>
      <p>লগইন: ${esc(adminName)} • পণ্য, দাম, ছবি, স্টক, অফার — সব এখান থেকে বদলান। কাস্টমার এই পেজের তথ্য দেখতে পায় না।</p>
      <a class="back-shop" href="/">🏪 দোকান দেখুন</a> <button class="back-shop" id="fingerSetupBtn" style="border:0;cursor:pointer">👆 ফিঙ্গারপ্রিন্ট চালু করুন</button></div>
      <div class="stat-grid">
        <div class="stat"><b>${bn(d.today_orders)}</b>আজকের অর্ডার</div>
        <div class="stat"><b>${tk(d.today_sales)}</b>আজকের বিক্রি</div>
        <div class="stat"><b>${bn(d.new_orders)}</b>নতুন অর্ডার</div>
        <div class="stat"><b>${bn(d.new_complaints)}</b>নতুন অভিযোগ</div>
        <div class="stat"><b>${bn(d.total_products)}</b>মোট পণ্য</div>
        <div class="stat"><b>${bn(d.sample_products)}</b>নমুনা দামের পণ্য</div>
        <div class="stat"><b>${bn(d.pending_payments)}</b>পেমেন্ট যাচাই বাকি</div>
        <div class="stat"><b>${bn((d.low_stock || []).length)}</b>কম স্টকের পণ্য</div>
      </div>
      <div class="ai-card"><h3>🤖 মুদি বন্ধু AI ম্যানেজারের পরামর্শ</h3>
        ${advice.map(a => `<p>${a}</p>`).join('')}
        <p class="hint">AI আপনার অনুমতি ছাড়া দাম, স্টক বা পেমেন্ট বদলাবে না।</p>
      </div>
      <div class="form-grid">
        <label class="fld-label">উপরের ঘোষণা লেখা</label>
        <input id="annInput" value="${esc(shop.announcement || '')}">
      </div>
      <button class="small-btn" id="annSave">ঘোষণা সেভ করুন</button>
      <button class="small-btn amber" id="addProductBtn">➕ নতুন পণ্য যোগ করুন (ছবিসহ)</button>
      <button class="small-btn" id="bannerEditAdminBtn">🎬 ব্যানার ভিডিও/ছবি বদলান</button>
      <button class="small-btn" id="reviewsAdminBtn">⭐ রিভিউ দেখুন / ডিলিট করুন</button>
      <button class="small-btn ghost" id="logoutBtn">লগআউট</button>
      <div class="admin-tabs">
        <button data-tab="orders" class="active">📦 অর্ডার <span id="newOrderBadge" style="background:#e53935;color:#fff;border-radius:999px;padding:1px 9px;font-weight:700" hidden></span></button>
        <button data-tab="complaints">📝 অভিযোগ</button>
        <button data-tab="products">🛍️ পণ্য</button>
        <button data-tab="settings">⚙️ সেটিংস</button>
      </div>
      <div id="newOrderAlert"></div><div id="adminTabBody"></div>`;
    $('#annSave').onclick = async () => {
      try {
        await api('/api/admin/settings', { method: 'PATCH', body: JSON.stringify({ announcement: $('#annInput').value }) });
        shop.announcement = $('#annInput').value; $('#announce').textContent = shop.announcement;
        toast('✅ ঘোষণা সেভ হয়েছে');
      } catch (e) { toast(e.message); }
    };
    $('#addProductBtn').onclick = async () => { try { if (!shop || !shop.categories) await loadShop(); await openProductEditor(null); } catch (e) { toast('❌ ফর্ম খোলেনি: ' + e.message, 7000); } };
    $('#bannerEditAdminBtn').onclick = () => openBannerEditor();
    const rb = $('#reviewsAdminBtn'); if (rb) rb.onclick = () => openReviews();
    $('#logoutBtn').onclick = async () => {
      await api('/api/admin/logout', { method: 'POST', body: '{}' }).catch(() => {});
      isAdmin = false; panel.hidden = true; $('#bannerEditBtn').hidden = true;
      
      renderProducts(); toast('লগআউট হয়েছে');
      if (isAdminPage) location.href = '/';
    };
    panel.querySelectorAll('[data-tab]').forEach(el => el.onclick = () => {
      panel.querySelectorAll('[data-tab]').forEach(x => x.classList.remove('active'));
      el.classList.add('active');
      adminTab(el.dataset.tab);
    });
    adminTab('orders');
    startOrderWatch(d.new_orders || 0);
  } catch (e) {
    panel.innerHTML = `<div class="admin-head"><h2>👑 মালিকের প্যানেল — মুদি বন্ধু ঘর</h2></div><div class="result err">${esc(e.message)}</div>`;
  }
}

let _orderWatchTimer = null, _lastNewOrders = null;
function beepNewOrder() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    [0, 0.35, 0.7].forEach(t => {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.frequency.value = 880; o.type = 'sine';
      g.gain.setValueAtTime(0.25, ctx.currentTime + t);
      g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + t + 0.3);
      o.connect(g); g.connect(ctx.destination);
      o.start(ctx.currentTime + t); o.stop(ctx.currentTime + t + 0.32);
    });
  } catch (e) {}
  if (navigator.vibrate) navigator.vibrate([200, 100, 200]);
}
function showNewOrderAlert(n) {
  const badge = $('#newOrderBadge'), box = $('#newOrderAlert');
  if (badge) { badge.hidden = !n; badge.textContent = bn(n); }
  if (box) box.innerHTML = n ? `<div style="background:#e53935;color:#fff;border-radius:14px;padding:14px;margin:10px 0;font-size:19px;font-weight:700;text-align:center">🔔 ${bn(n)}টি নতুন অর্ডার এসেছে! নিচের অর্ডার তালিকায় নাম, মোবাইল আর ঠিকানা দেখুন।</div>` : '';
  document.title = n ? `(${bn(n)}) নতুন অর্ডার — মুদি বন্ধু ঘর` : 'মুদি বন্ধু ঘর';
}
function startOrderWatch(initial) {
  _lastNewOrders = initial;
  showNewOrderAlert(initial);
  clearInterval(_orderWatchTimer);
  _orderWatchTimer = setInterval(async () => {
    if (!isAdmin) { clearInterval(_orderWatchTimer); return; }
    try {
      const d = await api('/api/admin/dashboard');
      const n = d.new_orders || 0;
      if (_lastNewOrders !== null && n > _lastNewOrders) {
        beepNewOrder();
        toast('🔔 নতুন অর্ডার এসেছে!', 8000);
        adminTab('orders');
      }
      _lastNewOrders = n;
      showNewOrderAlert(n);
    } catch (e) {}
  }, 20000);
}
async function adminTab(tab) {
  const body = $('#adminTabBody'); if (!body) return;
  body.innerHTML = '<p>লোড হচ্ছে…</p>';
  try {
    if (tab === 'orders') {
      const r = await api('/api/admin/orders');
      body.innerHTML = r.orders.length ? r.orders.map(o => `
        <div class="admin-item" style="font-size:19px;line-height:1.55;padding:16px;border:3px solid ${o.status === 'new' ? '#e53935' : '#cfe8d8'};border-radius:16px;margin-bottom:14px;background:${o.status === 'new' ? '#fff5f5' : '#fff'}">
          ${o.status === 'new' ? '<div style="background:#e53935;color:#fff;border-radius:10px;padding:6px 12px;font-weight:800;text-align:center;margin-bottom:10px">🔔 নতুন অর্ডার</div>' : ''}
          <div style="font-size:23px;font-weight:800">👤 ${esc(o.customer_name)}</div>
          <div>📞 <a href="tel:${esc(o.mobile)}" style="font-weight:800;color:#0a7a42">${esc(o.mobile)}</a>
          <a href="https://wa.me/88${esc(o.mobile)}" target="_blank" rel="noopener" style="background:#25d366;color:#fff;border-radius:999px;padding:4px 14px;text-decoration:none;font-weight:700">WhatsApp</a></div>
          <div>🏠 ঠিকানা: <b>${esc(o.address)}</b>${o.area_name ? ' (' + esc(o.area_name) + ')' : ''}</div>
          <div style="background:#f2fbf5;border-radius:12px;padding:10px 12px;margin:10px 0">
            <b>🛒 যা যা অর্ডার করেছে:</b><br>
            ${(o.items || []).map(i => `• ${esc(i.product_name)}${i.variant_label || i.unit ? ' (' + esc(i.variant_label || i.unit) + ')' : ''} — ${bn(i.qty)} = ${tk(i.line_total)}`).join('<br>')}
          </div>
          <div style="font-size:24px;font-weight:800">💰 মোট: ${tk(o.total)}</div>
          <div>পেমেন্ট: <b>${esc(o.payment_method)}</b>${o.txn_id ? ' • Txn: ' + esc(o.txn_id) : ''} • ${o.payment_status === 'Paid' ? '✅ Paid' : '⏳ যাচাই বাকি'}</div>
          <div style="color:#666;font-size:16px">অর্ডার নম্বর: ${esc(o.order_no)}${o.created_at ? ' • ' + esc(o.created_at) : ''}</div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px">
            <button class="small-btn" data-ostatus="${o.id}:accepted" style="font-size:18px;padding:12px 18px">✅ গ্রহণ করলাম</button>
            <button class="small-btn" data-ostatus="${o.id}:out_for_delivery" style="font-size:18px;padding:12px 18px">🚚 ডেলিভারিতে পাঠালাম</button>
            <button class="small-btn" data-ostatus="${o.id}:delivered" style="font-size:18px;padding:12px 18px">🎉 পৌঁছে গেছে</button>
            <button class="small-btn ghost" data-ostatus="${o.id}:cancelled" style="font-size:18px;padding:12px 18px">❌ বাতিল</button>
          </div>
          <div style="margin-top:10px">
            <select id="ost-${o.id}">${Object.keys(STATUS_BN).map(s => `<option value="${s}"${o.status === s ? ' selected' : ''}>${STATUS_BN[s]}</option>`).join('')}</select>
            <select id="opay-${o.id}">${['Pending', 'Paid', 'Failed', 'Refunded'].map(s => `<option${o.payment_status === s ? ' selected' : ''}>${s}</option>`).join('')}</select>
            <button class="small-btn" data-osave="${o.id}">সেভ করুন</button>
          </div>
        </div>`).join('') : '<p>এখনো কোনো অর্ডার নেই।</p>';
      body.querySelectorAll('[data-ostatus]').forEach(el => el.onclick = async () => {
        const [id, st] = el.dataset.ostatus.split(':');
        try {
          await api(`/api/admin/orders/${id}`, { method: 'PATCH', body: JSON.stringify({ status: st }) });
          toast('✅ অর্ডারের অবস্থা বদলেছে'); adminTab('orders');
        } catch (e) { toast(e.message); }
      });
      body.querySelectorAll('[data-osave]').forEach(el => el.onclick = async () => {
        try {
          await api(`/api/admin/orders/${el.dataset.osave}`, {
            method: 'PATCH',
            body: JSON.stringify({ status: $('#ost-' + el.dataset.osave).value, payment_status: $('#opay-' + el.dataset.osave).value }),
          });
          toast('✅ অর্ডার আপডেট হয়েছে'); loadProducts();
        } catch (e) { toast(e.message); }
      });
    } else if (tab === 'complaints') {
      const r = await api('/api/admin/complaints');
      body.innerHTML = r.complaints.length ? r.complaints.map(c => `
        <div class="admin-item">
          <b>${esc(c.complaint_no)}</b> — ${esc(c.name)} (${esc(c.mobile)}) • ${esc(c.type)}<br>
          ${esc(c.message)}<br><small>অবস্থা: ${esc(c.status)}${c.reply ? ' • উত্তর: ' + esc(c.reply) : ''}</small>
          <div class="draft-box">
            <b>🤖 AI খসড়া উত্তর</b>
            <p id="draft-${c.id}">${esc(aiDraft(c))}</p>
            <button class="small-btn amber" data-approve="${c.id}">✅ অনুমতি দিলাম, এই উত্তর বসাও</button>
            <button class="small-btn ghost" data-reject="${c.id}">❌ বাদ দিন</button>
          </div>
          <div class="form-grid"><textarea id="creply-${c.id}" rows="2" placeholder="আপনার উত্তর লিখুন">${esc(c.reply || '')}</textarea></div>
          <select id="cstatus-${c.id}">${['new', 'in_progress', 'replied', 'resolved', 'closed'].map(s => `<option${c.status === s ? ' selected' : ''}>${s}</option>`).join('')}</select>
          <button class="small-btn" data-csave="${c.id}">উত্তর পাঠান / সেভ করুন</button>
        </div>`).join('') : '<p>কোনো অভিযোগ নেই।</p>';
      body.querySelectorAll('[data-approve]').forEach(el => el.onclick = () => {
        $('#creply-' + el.dataset.approve).value = $('#draft-' + el.dataset.approve).textContent;
        $('#cstatus-' + el.dataset.approve).value = 'replied';
        toast('খসড়া বসানো হয়েছে — “উত্তর পাঠান” চাপলেই যাবে');
      });
      body.querySelectorAll('[data-reject]').forEach(el => el.onclick = () => {
        el.closest('.draft-box').style.display = 'none'; toast('খসড়া বাদ দেওয়া হয়েছে');
      });
      body.querySelectorAll('[data-csave]').forEach(el => el.onclick = async () => {
        try {
          await api(`/api/admin/complaints/${el.dataset.csave}`, {
            method: 'PATCH',
            body: JSON.stringify({ reply: $('#creply-' + el.dataset.csave).value, status: $('#cstatus-' + el.dataset.csave).value }),
          });
          toast('✅ উত্তর সেভ হয়েছে');
        } catch (e) { toast(e.message); }
      });
    } else if (tab === 'products') {
      const r = await api('/api/admin/products');
      body.innerHTML = r.items.map(p => `
        <div class="admin-item">
          <b>${esc(p.name)}</b> — ${variantsOf(p).map(v => esc(v.label) + ' ' + tk(varPrice(v))).join(' • ')} • স্টক ${bn(p.stock)}${p.is_sample ? ' • <b>নমুনা দাম</b>' : ''}${p.active ? '' : ' • বন্ধ'}
          <div><button class="big-btn green" style="width:100%;margin-top:8px" data-pedit="${p.id}">✏️ এডিট করুন</button></div>
        </div>`).join('') || '<p>কোনো পণ্য নেই।</p>';
      body.querySelectorAll('[data-pedit]').forEach(el => el.onclick = () =>
        openProductEditor(r.items.find(p => p.id === +el.dataset.pedit)));
    } else if (tab === 'settings') {
      body.innerHTML = `
        <div class="admin-item"><b>🎬 ব্যানার</b><br>দোকানের ওপরের ভিডিও/ছবি আর নিচের স্লাইড লেখা বদলান।
          <div><button class="small-btn amber" id="setBannerBtn">ব্যানার বদলান</button></div></div>
        <div class="admin-item"><b>💾 ব্যাকআপ</b><br>পণ্য, অর্ডারসহ সব তথ্যের কপি ডাউনলোড করে রাখুন।
          <div><button class="small-btn" id="setBackupBtn">ব্যাকআপ ডাউনলোড করুন</button></div></div>
        <div class="admin-item"><b>🤝 AI সর্বোচ্চ ছাড় (%)</b><br>কাস্টমার দামাদামি করলে AI সর্বোচ্চ এই % পর্যন্ত ছাড় বলতে পারবে। ০ রাখলে AI কোনো ছাড় দেবে না, দাম নির্ধারিত বলবে।
          <div class="form-grid"><input id="maxDiscInput" type="number" min="0" max="90" value="${esc(String(window._maxDisc ?? 0))}"></div>
          <div><button class="small-btn amber" id="maxDiscSave">ছাড়ের সীমা সেভ করুন</button></div></div>
        <div class="admin-item"><b>🏪 দোকান</b><br>কাস্টমার যেভাবে দেখে সেভাবে দোকান খুলুন।
          <div><a class="small-btn ghost" href="/" style="display:inline-block;text-decoration:none">দোকান দেখুন</a></div></div>`;
      $('#setBannerBtn').onclick = () => openBannerEditor();
      const mdSave = $('#maxDiscSave');
      if (mdSave) mdSave.onclick = async () => {
        try {
          const v = Math.min(90, Math.max(0, parseInt($('#maxDiscInput').value, 10) || 0));
          await api('/api/admin/settings', { method: 'PATCH', body: JSON.stringify({ max_discount_percent: v }) });
          window._maxDisc = v; toast('✅ AI ছাড়ের সীমা সেভ হয়েছে: ' + v + '%');
        } catch (e) { toast(e.message); }
      };
      $('#setBackupBtn').onclick = async () => {
        try {
          const data = await api('/api/admin/backup');
          const a = document.createElement('a');
          a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
          a.download = 'mudi-bondhu-ghar-backup.json'; a.click();
          URL.revokeObjectURL(a.href); toast('✅ ব্যাকআপ ডাউনলোড হয়েছে');
        } catch (e) { toast(e.message); }
      };
    }
  } catch (e) { body.innerHTML = `<div class="result err">${esc(e.message)}</div>`; }
}
function aiDraft(c) {
  return `আসসালামু আলাইকুম ${c.name}, আপনার অভিযোগের জন্য দুঃখিত। বিষয়টা আমরা দেখছি (${c.type})। অনুগ্রহ করে একটু সময় দিন, আমরা যাচাই করে জানাচ্ছি। জরুরি প্রয়োজনে কল করুন 01641-161446। — মুদি বন্ধু ঘর`;
}
async function openProductEditor(p) {
  const isNew = !p;
  // কার্ডের তথ্যে active/cost_price থাকে না — অ্যাডমিন থেকে পুরো তথ্য এনে মেলানো হয়,
  // নইলে "চালু আছে" টিক উঠে গিয়ে সেভ করলেই পণ্য লুকিয়ে যেত (আসল বাগ)।
  if (p && p.id && isAdmin) {
    try {
      const r = await api('/api/admin/products/' + p.id);
      if (r.item) p = { ...p, ...r.item };
    } catch (e) { /* পুরো তথ্য না এলেও নিচের সুরক্ষা আছে */ }
  }
  p = p || { name: '', category_id: (shop.categories[0] || {}).id, description: '', sale_price: '', cost_price: '', offer_price: '', stock: '', unit: 'টি', image_url: '', active: 1, is_sample: 0 };
  if (p.active === undefined || p.active === null) p = { ...p, active: 1 };
  const orig = { ...p };
  const catKnown = (shop.categories || []).some(c => c.id === p.category_id);
  openModal(`
    <h2>${isNew ? '➕ নতুন পণ্য যোগ করুন' : '✏️ পণ্য Edit করুন'} <small>(শুধু অ্যাডমিন)</small></h2>
    <div class="form-grid">
      <label class="fld-label">পণ্যের নাম *</label>
      <input id="peName" placeholder="পণ্যের নাম *" value="${esc(p.name)}">
      <label class="fld-label">ক্যাটাগরি *</label>
      <select id="peCat">${catKnown ? '' : '<option value="" selected>ক্যাটাগরি বেছে নিন</option>'}${(shop.categories || []).map(c => `<option value="${c.id}"${p.category_id === c.id ? ' selected' : ''}>${esc(c.name)}</option>`).join('')}</select>
      <label class="fld-label">ছোট বিবরণ</label>
      <textarea id="peDesc" rows="2" placeholder="ছোট বিবরণ">${esc(p.description || '')}</textarea>
      <label class="fld-label">বিক্রয়মূল্য (৳) *</label>
      <input id="peSale" type="number" min="1" placeholder="বিক্রয়মূল্য (৳) *" value="${p.sale_price ?? ''}">
      <label class="fld-label">অফার দাম (ঐচ্ছিক)</label>
      <input id="peOffer" type="number" placeholder="অফার দাম (ঐচ্ছিক)" value="${p.offer_price ?? ''}">
      <label class="fld-label">ক্রয়মূল্য (কাস্টমার দেখবে না)</label>
      <input id="peCost" type="number" placeholder="ক্রয়মূল্য (কাস্টমার দেখবে না)" value="${p.cost_price ?? ''}">
      <label class="fld-label">স্টক</label>
      <input id="peStock" type="number" placeholder="স্টক" value="${p.stock ?? ''}">
      <label class="fld-label">একক</label>
      <input id="peUnit" placeholder="একক (কেজি/প্যাকেট/টি)" value="${esc(p.unit || 'টি')}">
      <label class="fld-label">সাইজ / ওজন ও দাম (যেমন: ১০০ গ্রাম, ৫০০ গ্রাম, ১ কেজি)</label>
      <div id="peVariants"></div>
      <button type="button" class="big-btn" id="peAddVariant" style="background:#ecfdf5;color:var(--emerald-dark)">＋ আরেকটা সাইজ যোগ করুন</button>
      <p class="hint">প্রতিটা সাইজের নাম, দাম আর স্টক দিন। একটাই সাইজ হলে একটাই রাখুন। উপরের বিক্রয়মূল্য/স্টক প্রথম সাইজ থেকে নিজে বসে যাবে।</p>
      <label class="fld-label">পণ্যের ছবি</label>
      <label class="big-btn amber-btn upload-label" for="pePhoto">📷 ছবি বাছুন / তুলুন</label>
      <input id="pePhoto" type="file" accept="image/*" class="file-input-hidden">
      <div id="pePhotoPrev">${p.image_url ? `<img src="${esc(p.image_url)}" style="max-width:160px;border-radius:12px">` : ''}</div>
      <label><input type="checkbox" id="peActive" ${p.active ? 'checked' : ''}> ✅ পণ্য চালু আছে (কাস্টমার দেখতে পাবে)</label>
      <p class="hint">টিক তুলে দিলে পণ্যটা কাস্টমারের কাছে লুকিয়ে যাবে। সাধারণত টিক রাখুন।</p>
      <label><input type="checkbox" id="peSample" ${p.is_sample ? 'checked' : ''}> নমুনা দাম (আসল দাম বসালে টিক তুলে দিন)</label>
    </div>
    <div class="row-btns">
      <button class="big-btn green" id="peSave">✅ সেভ করুন</button>
      <button class="big-btn" id="peCancel" style="background:#ecfdf5;color:var(--emerald-dark)">বন্ধ করুন</button>
    </div><div id="peMsg"></div>`);
  const variantRow = v => {
    const row = document.createElement('div');
    row.className = 'variant-edit-row';
    row.innerHTML = `<input class="ve-label" placeholder="সাইজ (১০০ গ্রাম)" value="${esc(v.label || '')}">
      <input class="ve-price" type="number" min="1" placeholder="দাম ৳" value="${v.sale_price ?? ''}">
      <input class="ve-offer" type="number" placeholder="অফার ৳" value="${v.offer_price ?? ''}">
      <input class="ve-stock" type="number" placeholder="স্টক" value="${v.stock ?? ''}">
      <button type="button" class="ve-del" aria-label="এই সাইজ বাদ দিন">✕</button>`;
    row.querySelector('.ve-del').onclick = () => {
      if (document.querySelectorAll('#peVariants .variant-edit-row').length <= 1) { toast('অন্তত একটা সাইজ রাখুন'); return; }
      row.remove();
    };
    $('#peVariants').appendChild(row);
  };
  variantsOf(p).forEach(variantRow);
  $('#peAddVariant').onclick = () => variantRow({ label: '', sale_price: '', offer_price: '', stock: '' });
  let photoData = p.image_url || '';   // আগের ছবির লিংক (থাকলে)
  let newPhoto = null;                  // নতুন বাছা ছবি (data URL), সেভের সময় আপলোড হবে
  $('#peCancel').onclick = closeModal;
  $('#pePhoto').onchange = async e => {
    const f = e.target.files[0]; e.target.value = ''; if (!f) return;
    if (!f.type.startsWith('image/')) return toast('শুধু ছবি বাছুন', 5000);
    try {
      toast('⏳ ছবি তৈরি হচ্ছে…', 8000);
      newPhoto = await compressImage(f, 800, 0.75);
      if (newPhoto.length > 350000) newPhoto = await compressImage(f, 600, 0.6);
      $('#pePhotoPrev').innerHTML = `<img src="${newPhoto}" style="max-width:160px;border-radius:12px">`;
      toast('✅ ছবি বাছা হয়েছে — এখন “সেভ করুন” চাপুন', 5000);
    } catch (err) { newPhoto = null; toast('❌ ছবি পড়া যায়নি — অন্য ছবি বাছুন', 6000); }
  };
  $('#peSave').onclick = async () => {
    const saveBtn = $('#peSave');
    // আগে যাচাই — ভুল থাকলে আপলোড/সেভ কিছুই হবে না, এডিটর খোলা থাকবে
    const name = $('#peName').value.trim() || (orig.name || '').trim();
    const editVariants = [...document.querySelectorAll('#peVariants .variant-edit-row')].map(row => ({
      label: row.querySelector('.ve-label').value.trim(),
      sale_price: +row.querySelector('.ve-price').value || 0,
      offer_price: +row.querySelector('.ve-offer').value || null,
      stock: Math.max(0, +row.querySelector('.ve-stock').value || 0),
    })).filter(v => v.label && v.sale_price > 0);
    const salePrice = editVariants.length ? editVariants[0].sale_price
      : (+$('#peSale').value || (orig.sale_price > 0 ? orig.sale_price : 0));
    const categoryId = +$('#peCat').value || 0;
    const fail = msg => { showResult($('#peMsg'), '❌ ' + esc(msg), true); toast('❌ ' + msg, 6000); };
    if (!name) { fail('পণ্যের নাম লিখুন'); $('#peName').focus(); return; }
    if (!editVariants.length) { fail('অন্তত একটা সাইজের নাম ও দাম দিন (যেমন ১০০ গ্রাম — ৫০)'); return; }
    if (!(salePrice > 0)) { fail('বিক্রয়মূল্য ০-এর বেশি দিন'); $('#peSale').focus(); return; }
    if (!categoryId || !(shop.categories || []).some(c => c.id === categoryId)) { fail('সঠিক ক্যাটাগরি বেছে নিন'); $('#peCat').focus(); return; }
    const wantActive = $('#peActive').checked ? 1 : 0;
    if (!wantActive && orig.active
        && !confirm(`“${name}” পণ্যটা কাস্টমারের কাছে লুকিয়ে যাবে। তবুও বন্ধ করবেন?`)) {
      $('#peActive').checked = true;
      return;
    }
    saveBtn.disabled = true;
    try {
      if (newPhoto) {
        photoData = await uploadMedia(newPhoto, 'image/jpeg', pct => {
          saveBtn.textContent = `⏳ ছবি আপলোড হচ্ছে… ${bn(pct)}%`;
          showResult($('#peMsg'), `ছবি আপলোড হচ্ছে… ${bn(pct)}% — পেজ বন্ধ করবেন না`);
        });
        newPhoto = null;
      }
    } catch (e) {
      // ছবি আপলোড ব্যর্থ হলে পণ্য সেভ/লুকানো হবে না, এডিটর খোলা থাকবে
      saveBtn.disabled = false; saveBtn.textContent = '✅ সেভ করুন';
      showResult($('#peMsg'), '❌ ছবি আপলোড হয়নি, পণ্য আগের মতোই আছে: ' + esc(e.message), true);
      toast('❌ ছবি আপলোড হয়নি: ' + e.message, 7000);
      return;
    }
    saveBtn.textContent = '⏳ সেভ হচ্ছে…';
    // আগের তথ্যের ওপর নতুন লেখা বসানো — খালি ঘরে আগের মানই থাকবে
    const payload = {
      name,
      category_id: categoryId,
      description: $('#peDesc').value.trim() || orig.description || '',
      sale_price: salePrice,
      offer_price: editVariants[0].offer_price,
      cost_price: $('#peCost').value === '' ? (orig.cost_price || 0) : (+$('#peCost').value || 0),
      stock: editVariants.reduce((a, v) => a + v.stock, 0),
      unit: editVariants[0].label,
      variants: editVariants,
      image_url: photoData,
      active: wantActive,
      is_sample: $('#peSample').checked ? 1 : 0,
    };
    try {
      const r = isNew
        ? await api('/api/admin/products', { method: 'POST', body: JSON.stringify(payload) })
        : await api(`/api/admin/products/${orig.id}`, { method: 'PATCH', body: JSON.stringify(payload) });
      const saved = (r && r.item) || { ...payload, id: orig.id };
      closeModal();
      // ফিল্টার/খোঁজা সরিয়ে সব পণ্যে ফিরে সেভ করা পণ্যটাই দেখানো হবে
      activeCat = 0; searchQ = '';
      const si = $('#searchInput'); if (si) si.value = '';
      renderPills();
      await loadProducts();
      if (isAdminPage) {
        await showAdminPanel();
        const pt = document.querySelector('[data-tab="products"]');
        if (pt) pt.click();
      } else if (!$('#adminPanel').hidden) showAdminPanel();
      if (saved.active) {
        toast(`✅ সেভ হয়েছে: ${saved.name || name}`, 6000);
        const card = isAdminPage ? null : document.getElementById('pcard-' + saved.id);
        if (card) {
          card.scrollIntoView({ behavior: 'smooth', block: 'center' });
          const oldOutline = card.style.outline, oldShadow = card.style.boxShadow;
          card.style.outline = '4px solid #f59e0b';
          card.style.boxShadow = '0 0 0 6px rgba(245,158,11,.35)';
          setTimeout(() => { card.style.outline = oldOutline; card.style.boxShadow = oldShadow; }, 3500);
        }
      } else {
        toast(`⚠️ সেভ হয়েছে, কিন্তু “${saved.name || name}” এখন বন্ধ — কাস্টমার দেখতে পাবে না। চালু করতে অ্যাডমিন প্যানেলের পণ্য তালিকা থেকে Edit করুন।`, 8000);
      }
    } catch (e) {
      saveBtn.disabled = false; saveBtn.textContent = '✅ সেভ করুন';
      showResult($('#peMsg'), '❌ সেভ হয়নি, পণ্য আগের মতোই আছে: ' + esc(e.message), true);
      toast('❌ সেভ হয়নি: ' + e.message, 7000);
    }
  };
}

/* ---------- PWA: install + auto-update ---------- */
// ওয়েবসাইট আপডেট হলে: sw.js-এর CACHE আর এই APP_VERSION একসঙ্গে বাড়াতে হবে (v6, v7…)
const APP_VERSION = 'v71';
let deferredInstall = null;
const installBtn = $('#installBtn');
const updateBtn = $('#updateBtn');
const updateBar = $('#updateBar');
const appStatus = $('#appStatus');
const isStandalone = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
function setAppStatus(extra) {
  const base = isStandalone ? '✅ অ্যাপ ইনস্টল করা আছে' : '📱 অ্যাপ হিসেবে ইনস্টল করা যাবে';
  if (appStatus) appStatus.textContent = base + ' • সংস্করণ ' + APP_VERSION + (extra ? ' • ' + extra : '');
  const fv = $('#footerVersion');
  if (fv) fv.textContent = 'সংস্করণ ' + APP_VERSION;
}
if (installBtn && isStandalone) installBtn.hidden = true;
setAppStatus();
window.addEventListener('beforeinstallprompt', e => {
  e.preventDefault();
  deferredInstall = e;
  if (installBtn && !isStandalone) installBtn.hidden = false;
});
window.addEventListener('appinstalled', () => {
  deferredInstall = null;
  if (installBtn) installBtn.hidden = true;
  setAppStatus();
  toast('✅ অ্যাপ ইনস্টল হয়েছে! হোম স্ক্রিন থেকে খুলুন।', 5000);
});
if (installBtn) installBtn.onclick = async () => {
  if (deferredInstall) {
    deferredInstall.prompt();
    const choice = await deferredInstall.userChoice.catch(() => null);
    deferredInstall = null;
    if (choice && choice.outcome === 'accepted') installBtn.hidden = true;
  } else {
    openModal(`
      <h2>📱 অ্যাপ ইনস্টল করুন</h2>
      <p>Chrome ব্রাউজারে এই পেজ খুলে:</p>
      <p>১. উপরের ডানদিকের <strong>⋮</strong> মেনুতে চাপ দিন<br>
      ২. <strong>“Install app / অ্যাপ ইনস্টল করুন”</strong> অথবা <strong>“Add to Home screen / হোম স্ক্রিনে যোগ করুন”</strong> বাছুন<br>
      ৩. <strong>Install / যোগ করুন</strong> চাপ দিন</p>
      <p>হোম স্ক্রিনে “মুদি বন্ধু” আইকন আসবে। ওয়েবসাইট আপডেট হলে অ্যাপ নিজে নিজে আপডেট হবে।</p>
      <button class="big-btn green" id="installHelpClose" type="button">বুঝেছি</button>`);
    $('#installHelpClose').onclick = closeModal;
  }
};

/* আপডেট: নতুন service worker waiting থাকলে বাটন দেখাও;
   পেজ খোলার ৫ সেকেন্ডের মধ্যে এলে আর ব্যবহারকারী কিছু না ছুঁলে নিজে নিজে আপডেট। */
let swReg = null, waitingWorker = null, updateRequested = false, reloading = false;
const pageOpenedAt = Date.now();
let userTouched = false;
['pointerdown', 'keydown'].forEach(ev =>
  window.addEventListener(ev, () => { userTouched = true; }, { once: true, passive: true }));

function applyUpdate() {
  const w = waitingWorker || (swReg && swReg.waiting);
  if (!w) { location.reload(); return; }
  updateRequested = true;
  toast('⏳ আপডেট হচ্ছে…', 4000);
  w.postMessage({ type: 'SKIP_WAITING' });
  // controllerchange না এলে ৩ সেকেন্ড পর নিজে reload
  setTimeout(() => { if (!reloading) { reloading = true; location.reload(); } }, 3000);
}
function showUpdate(worker) {
  waitingWorker = worker;
  if (updateBtn) updateBtn.hidden = false;
  if (updateBar) updateBar.hidden = false;
  setAppStatus('🔄 নতুন আপডেট এসেছে');
  if (!window.__updatePopupShown) {
    window.__updatePopupShown = true;
    openModal(`
      <div style="text-align:center">
        <div style="font-size:56px">🔄</div>
        <h2>নতুন আপডেট এসেছে!</h2>
        <p>অ্যাপের নতুন সংস্করণ তৈরি। এখনই আপডেট করলে সব নতুন সুবিধা পাবেন।</p>
        <button class="big-btn amber-btn" id="updateNowBtn" type="button">✅ এখনই আপডেট করুন</button>
        <button class="big-btn" id="updateLaterBtn" type="button" style="background:#ecfdf5;color:var(--emerald-dark)">পরে করব</button>
      </div>`);
    const nb = $('#updateNowBtn'); if (nb) nb.onclick = applyUpdate;
    const lb = $('#updateLaterBtn'); if (lb) lb.onclick = closeModal;
  }
}
if (updateBtn) updateBtn.onclick = applyUpdate;
const updateBarBtn = $('#updateBarBtn');
if (updateBarBtn) updateBarBtn.onclick = applyUpdate;

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!updateRequested || reloading) return;
    reloading = true;
    location.reload();
  });
  const checkForUpdate = () => {
    if (!swReg) return;
    if (swReg.waiting && navigator.serviceWorker.controller) showUpdate(swReg.waiting);
    swReg.update().catch(() => {});
  };
  navigator.serviceWorker.register('/sw.js').then(reg => {
    swReg = reg;
    if (reg.waiting && navigator.serviceWorker.controller) showUpdate(reg.waiting);
    reg.addEventListener('updatefound', () => {
      const nw = reg.installing;
      if (!nw) return;
      nw.addEventListener('statechange', () => {
        if (nw.state === 'installed' && navigator.serviceWorker.controller) showUpdate(nw);
      });
    });
    checkForUpdate();                                    // খোলার সময়ই খোঁজ
    setInterval(checkForUpdate, 5 * 60 * 1000);         // প্রতি ৩০ মিনিটে
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') checkForUpdate();
    });
    window.addEventListener('focus', checkForUpdate);
  }).catch(() => {});
}

/* ---------- শুরু ---------- */
(async () => {
  updateCartCount();
  if (isAdminPage) {
    document.body.classList.add('admin-mode');
    document.title = 'মালিকের প্যানেল — মুদি বন্ধু ঘর';
  }
  try {
    await loadShop();
    let s = await refreshAdminStatus();
    if (isAdminPage) {
      if (isAdmin) showAdminPanel(); else openAdminLogin(s);
    } else {
      await loadProducts();
    }
  } catch (e) {
    const errHtml = `<div class="result err">ওয়েবসাইট লোড হতে সমস্যা হচ্ছে। ইন্টারনেট দেখে আবার চেষ্টা করুন, অথবা কল করুন 01641-161446।</div>`;
    if (isAdminPage) { const panel = $('#adminPanel'); panel.hidden = false; panel.innerHTML = errHtml; }
    else $('#products').innerHTML = errHtml;
  }
})();

const na=$('#navAccount'); if(na) na.onclick=()=>{const t=$('#trackOrderNo'); if(t){t.scrollIntoView({behavior:'smooth',block:'center'}); setTimeout(()=>t.focus(),400);}};

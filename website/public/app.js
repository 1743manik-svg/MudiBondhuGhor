// মুদি বন্ধু ঘর — customer + admin frontend (vanilla JS)
const $=s=>document.querySelector(s);
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const taka=n=>'৳'+Number(n||0).toLocaleString('bn-BD');
let shopData=null, activeCat=0, isAdmin=false, cart=JSON.parse(localStorage.getItem('mbg_cart')||'{}');
const STATUS_BN={new:'নতুন অর্ডার',accepted:'গ্রহণ করা হয়েছে',confirmed:'নিশ্চিত হয়েছে',packaging:'প্যাকেজিং চলছে',out_for_delivery:'ডেলিভারির জন্য পাঠানো হয়েছে',delivered:'ডেলিভারি সম্পন্ন',cancelled:'বাতিল'};
const PAY_BN={Pending:'বাকি/যাচাই বাকি',Paid:'পরিশোধিত ✅',Failed:'ব্যর্থ',Refunded:'ফেরত দেওয়া হয়েছে'};

async function api(path,opts={}){
  const r=await fetch(path,{headers:{'Content-Type':'application/json'},...opts});
  const d=await r.json().catch(()=>({}));
  if(!r.ok) throw new Error(d.error||'সমস্যা হয়েছে');
  return d;
}
function toast(msg){ const t=$('#toast'); t.textContent=msg; t.classList.remove('hidden'); setTimeout(()=>t.classList.add('hidden'),2600); }
function show(view){
  document.querySelectorAll('.view').forEach(v=>v.classList.add('hidden'));
  $('#view-'+view).classList.remove('hidden');
  window.scrollTo(0,0);
  if(view==='cart') renderCart();
  if(view==='admin') renderAdmin();
}
function cartCount(){ return Object.values(cart).reduce((a,b)=>a+b,0); }
function saveCart(){ localStorage.setItem('mbg_cart',JSON.stringify(cart)); $('#cartCount').textContent=cartCount(); }
function addToCart(id){ cart[id]=(cart[id]||0)+1; saveCart(); toast('কার্টে যোগ হয়েছে 🧺'); }
function setQty(id,q){ if(q<=0) delete cart[id]; else cart[id]=q; saveCart(); renderCart(); }

async function init(){
  shopData=await api('/api/shop');
  $('#announce').textContent=shopData.announcement||'';
  $('#banners').innerHTML=shopData.banners.map(b=>`<div class="banner">${b.image_url?`<img src="${esc(b.image_url)}" alt="">`:''}<h2>${esc(b.title)}</h2><p>${esc(b.subtitle)}</p></div>`).join('');
  $('#cats').innerHTML=`<button class="on" onclick="setCat(0,this)">সব পণ্য</button>`+
    shopData.categories.map(c=>`<button onclick="setCat(${c.id},this)">${esc(c.name)}</button>`).join('');
  $('#areaSelect').innerHTML=shopData.delivery_areas.map(a=>`<option value="${a.id}">${esc(a.name)} — ডেলিভারি ${a.charge===0?'ফ্রী':taka(a.charge)}</option>`).join('');
  try{ isAdmin=!!(await api('/api/admin/status')).logged_in; }catch(e){ isAdmin=false; }
  saveCart(); loadProducts();
}
function setCat(id,btn){ activeCat=id; document.querySelectorAll('#cats button').forEach(b=>b.classList.remove('on')); btn.classList.add('on'); loadProducts(); }
const EMOJI={'চাল ও আটা':'🍚','ডাল ও মসলা':'🫘','তেল ও ঘি':'🫙','চিনি ও লবণ':'🧂','গ্যাস সিলিন্ডার':'🔥','নিত্যপ্রয়োজনীয়':'🧺'};
async function loadProducts(){
  const q=encodeURIComponent($('#search').value.trim());
  const {products}=await api(`/api/products?q=${q}&category=${activeCat}`);
  $('#products').innerHTML=(isAdmin?`<button class="bigbtn primary" onclick="goAddProduct()">➕ নতুন পণ্য যোগ করুন (ছবিসহ)</button>`:'')+(products.length?products.map(p=>{
    const price=(p.offer_price&&p.offer_price<p.sale_price)?p.offer_price:p.sale_price;
    return `<div class="pcard">
      ${p.image_url?`<img src="${esc(p.image_url)}" alt="${esc(p.name)}">`:`<div class="emoji">${EMOJI[p.category_name]||'🛒'}</div>`}
      ${p.is_sample?'<span class="sampletag">নমুনা দাম</span>':''}
      <h3>${esc(p.name)}</h3>
      ${p.description?`<div class="stock">${esc(p.description)}</div>`:''}
      <div><span class="price">${taka(price)}</span> ${price<p.sale_price?`<span class="oldprice">${taka(p.sale_price)}</span>`:''} <span class="stock">/ ${esc(p.unit)}</span></div>
      <div class="stock">${p.stock>0?`স্টকে আছে: ${p.stock} ${esc(p.unit)}`:'স্টক শেষ'}</div>
      <button class="bigbtn" onclick="productDetail(${p.id})">বিস্তারিত</button>
      <button class="bigbtn primary" ${p.stock<=0?'disabled style="opacity:.4"':''} onclick="addToCart(${p.id})">🧺 কার্টে যোগ করুন</button>
      ${isAdmin?`<button class="bigbtn" onclick="goEditProduct(${p.id})">✏️ Edit (শুধু অ্যাডমিন)</button>`:''}
    </div>`;}).join(''):'<p>কোনো পণ্য পাওয়া যায়নি। অন্য নামে খুঁজুন বা কল করুন 01641-161446</p>');
}
async function productDetail(id){
  const {product:p}=await api('/api/products/'+id);
  const price=(p.offer_price&&p.offer_price<p.sale_price)?p.offer_price:p.sale_price;
  $('#view-product').innerHTML=`<button class="smallbtn" onclick="show('home')">← ফিরে যান</button>
    <div class="card">${p.image_url?`<img src="${esc(p.image_url)}" style="width:100%;border-radius:16px">`:`<div style="font-size:80px;text-align:center">${EMOJI[p.category_name]||'🛒'}</div>`}
    ${p.is_sample?'<span class="sampletag">নমুনা দাম — আসল দাম শীঘ্রই বসানো হবে</span>':''}
    <h2>${esc(p.name)}</h2><p>${esc(p.description||'')}</p>
    <p><span class="price">${taka(price)}</span> ${price<p.sale_price?`<span class="oldprice">${taka(p.sale_price)}</span>`:''} / ${esc(p.unit)}</p>
    <p class="stock">স্টকে আছে: ${p.stock} ${esc(p.unit)} · ক্যাটাগরি: ${esc(p.category_name)}</p>
    <button class="bigbtn primary" ${p.stock<=0?'disabled style="opacity:.4"':''} onclick="addToCart(${p.id});show('cart')">🧺 কার্টে যোগ করে অর্ডার করুন</button></div>`;
  show('product');
}
async function renderCart(){
  const items=Object.entries(cart).map(([id,qty])=>({product_id:+id,qty}));
  if(!items.length){ $('#cartItems').innerHTML='<div class="card">কার্ট খালি। হোম থেকে পণ্য যোগ করুন।</div>'; $('#cartTotals').innerHTML=''; return; }
  try{
    const r=await api('/api/cart/quote',{method:'POST',body:JSON.stringify({items,area_id:+($('#areaSelect').value||0)})});
    $('#cartItems').innerHTML=r.items.map(l=>`<div class="cartline">
      <div><b>${esc(l.product_name)}</b><br>${taka(l.unit_price)} × ${l.qty} = <b>${taka(l.line_total)}</b></div>
      <div class="qty"><button onclick="setQty(${l.product_id},${l.qty-1})">−</button><b>${l.qty}</b><button onclick="setQty(${l.product_id},${l.qty+1})">+</button></div>
    </div>`).join('');
    $('#cartTotals').innerHTML=`
      <div class="totrow"><span>সাবটোটাল</span><span>${taka(r.subtotal)}</span></div>
      <div class="totrow"><span>ডিসকাউন্ট</span><span>− ${taka(r.discount)}</span></div>
      <div class="totrow"><span>ডেলিভারি চার্জ (${esc(r.area?r.area.name:'')})</span><span>${r.delivery_charge===0?'ফ্রী':taka(r.delivery_charge)}</span></div>
      <div class="totrow grand"><span>সর্বমোট</span><span>${taka(r.total)}</span></div>
      ${r.below_minimum?`<p class="warn">সর্বনিম্ন অর্ডার ${taka(r.min_order)}</p>`:''}`;
  }catch(e){ $('#cartTotals').innerHTML=`<p class="warn">${esc(e.message)}</p>`; }
}
function invoiceHtml(o){
  return `<div class="card">
    <h2 style="text-align:center;margin:4px">🛒 মুদি বন্ধু ঘর</h2>
    <p style="text-align:center;margin:2px">মাওনা, আনসার রোড, শ্রীপুর, গাজীপুর · 01641-161446</p>
    <p><b>অর্ডার নম্বর:</b> ${esc(o.order_no)}<br><b>নাম:</b> ${esc(o.customer_name)} · <b>মোবাইল:</b> ${esc(o.mobile)}<br>
    <b>ঠিকানা:</b> ${esc(o.address)} (${esc(o.area_name)})<br>
    <b>অবস্থা:</b> <span class="status">${STATUS_BN[o.status]||o.status}</span>
    <b>পেমেন্ট:</b> ${esc(o.payment_method)} — ${PAY_BN[o.payment_status]||o.payment_status}${o.txn_id?` (Txn: ${esc(o.txn_id)})`:''}</p>
    <div class="tablewrap"><table><tr><th>পণ্য</th><th>পরিমাণ</th><th>দাম</th><th>মোট</th></tr>
    ${o.items.map(i=>`<tr><td>${esc(i.product_name)}</td><td>${i.qty} ${esc(i.unit)}</td><td>${taka(i.unit_price)}</td><td>${taka(i.line_total)}</td></tr>`).join('')}
    </table></div>
    <div class="totrow"><span>সাবটোটাল</span><span>${taka(o.subtotal)}</span></div>
    <div class="totrow"><span>ডিসকাউন্ট</span><span>− ${taka(o.discount)}</span></div>
    <div class="totrow"><span>ডেলিভারি</span><span>${o.delivery_charge===0?'ফ্রী':taka(o.delivery_charge)}</span></div>
    <div class="totrow grand"><span>সর্বমোট</span><span>${taka(o.total)}</span></div>
    <div class="btnrow noprint">
      <button class="bigbtn" onclick="window.print()">🖨️ প্রিন্ট / PDF</button>
      <a class="bigbtn wa" target="_blank" rel="noopener" href="https://wa.me/8801641161446?text=${encodeURIComponent('আমার অর্ডার নম্বর: '+o.order_no+', মোট: ৳'+o.total)}">WhatsApp-এ পাঠান</a>
    </div></div>`;
}
$('#checkoutForm').addEventListener('submit',async e=>{
  e.preventDefault();
  const f=new FormData(e.target);
  const items=Object.entries(cart).map(([id,qty])=>({product_id:+id,qty}));
  if(!items.length){ $('#checkoutMsg').textContent='কার্ট খালি'; return; }
  try{
    const {order}=await api('/api/orders',{method:'POST',body:JSON.stringify({
      name:f.get('name'),mobile:f.get('mobile'),address:f.get('address'),area_id:+f.get('area_id'),
      notes:f.get('notes'),payment_method:f.get('payment_method'),txn_id:f.get('txn_id'),items})});
    cart={}; saveCart();
    $('#view-invoice').innerHTML=`<div class="alert">✅ ধন্যবাদ! আপনার অর্ডার পেয়েছি। অর্ডার নম্বরটি সংরক্ষণ করুন: <b>${esc(order.order_no)}</b></div>`+invoiceHtml(order);
    show('invoice');
  }catch(err){ $('#checkoutMsg').textContent=err.message; }
});
$('#trackForm').addEventListener('submit',async e=>{
  e.preventDefault(); const f=new FormData(e.target);
  try{
    const {order}=await api(`/api/orders/track?order_no=${encodeURIComponent(f.get('order_no'))}&mobile=${encodeURIComponent(f.get('mobile'))}`);
    $('#trackMsg').textContent=''; $('#trackResult').innerHTML=invoiceHtml(order);
  }catch(err){ $('#trackMsg').textContent=err.message; $('#trackResult').innerHTML=''; }
});
$('#complaintForm').addEventListener('submit',async e=>{
  e.preventDefault(); const f=new FormData(e.target);
  try{
    const r=await api('/api/complaints',{method:'POST',body:JSON.stringify(Object.fromEntries(f))});
    $('#complaintMsg').innerHTML=`✅ অভিযোগ জমা হয়েছে। অভিযোগ নম্বর: <b>${esc(r.complaint_no)}</b> — সংরক্ষণ করুন, মালিক উত্তর দিলে এখানে দেখতে পাবেন।`;
    e.target.reset();
  }catch(err){ $('#complaintMsg').textContent=err.message; }
});
$('#complaintTrackForm').addEventListener('submit',async e=>{
  e.preventDefault(); const f=new FormData(e.target);
  try{
    const {complaint:c}=await api(`/api/complaints/track?complaint_no=${encodeURIComponent(f.get('complaint_no'))}&mobile=${encodeURIComponent(f.get('mobile'))}`);
    const st={new:'নতুন',in_progress:'দেখা হচ্ছে',replied:'উত্তর দেওয়া হয়েছে',resolved:'সমাধান হয়েছে',closed:'বন্ধ'}[c.status]||c.status;
    $('#complaintResult').innerHTML=`<div class="card"><b>${esc(c.complaint_no)}</b> · ${esc(c.type)} · অবস্থা: <span class="status">${st}</span><p>${esc(c.message)}</p>${c.reply?`<p><b>দোকানের উত্তর:</b> ${esc(c.reply)}</p>`:'<p>এখনো উত্তর দেওয়া হয়নি।</p>'}</div>`;
  }catch(err){ $('#complaintResult').innerHTML=`<p class="warn">${esc(err.message)}</p>`; }
});
function toggleChat(){ $('#chatBox').classList.toggle('hidden'); }
$('#chatForm').addEventListener('submit',async e=>{
  e.preventDefault(); const inp=$('#chatInput'), msg=inp.value.trim(); if(!msg) return;
  $('#chatMsgs').insertAdjacentHTML('beforeend',`<div class="cmsg me">${esc(msg)}</div>`); inp.value='';
  try{ const r=await api('/api/assistant',{method:'POST',body:JSON.stringify({message:msg})});
    $('#chatMsgs').insertAdjacentHTML('beforeend',`<div class="cmsg bot">${esc(r.reply)}</div>`);
  }catch(err){ $('#chatMsgs').insertAdjacentHTML('beforeend',`<div class="cmsg bot">${esc(err.message)}</div>`); }
  $('#chatMsgs').scrollTop=1e9;
});

let adminTab='dashboard';
async function goEditProduct(id){ adminTab='products'; document.querySelectorAll('.view').forEach(v=>v.classList.add('hidden')); $('#view-admin').classList.remove('hidden'); await renderAdmin();
  const {item}=await api('/api/admin/products/'+id); editProduct(item); }
async function goAddProduct(){ adminTab='products'; document.querySelectorAll('.view').forEach(v=>v.classList.add('hidden')); $('#view-admin').classList.remove('hidden'); await renderAdmin();
  window.scrollTo(0,0); toast('নতুন পণ্যের নাম, দাম ও ছবি দিন'); }
/* ---------------- ADMIN ---------------- */
async function renderAdmin(){
  const el=$('#view-admin');
  const st=await api('/api/admin/status');
  if(st.setup_needed){
    el.innerHTML=`<h2 class="secttl">🔐 প্রথমবার অ্যাডমিন তৈরি করুন</h2>
    <form id="setupForm" class="card"><p>মালিকের জন্য পাসওয়ার্ড বসান। এটা কারো সঙ্গে শেয়ার করবেন না।</p>
    <label>ইউজারনেম<input name="username" value="admin" required></label>
    <label>নতুন পাসওয়ার্ড (কমপক্ষে ৮ অক্ষর)<input name="password" type="password" required></label>
    <button class="bigbtn primary">অ্যাডমিন তৈরি করুন</button><p class="msg" id="setupMsg"></p></form>`;
    $('#setupForm').onsubmit=async e=>{e.preventDefault();
      try{ await api('/api/admin/setup',{method:'POST',body:JSON.stringify(Object.fromEntries(new FormData(e.target)))}); renderAdmin(); }
      catch(err){ $('#setupMsg').textContent=err.message; }};
    return;
  }
  if(!st.logged_in){
    el.innerHTML=`<h2 class="secttl">🔐 মালিকের লগইন</h2>
    <form id="loginForm" class="card">
    <label>ইউজারনেম<input name="username" value="admin" required></label>
    <label>পাসওয়ার্ড<input name="password" type="password" required></label>
    <button class="bigbtn primary">লগইন করুন</button><p class="msg" id="loginMsg"></p></form>`;
    $('#loginForm').onsubmit=async e=>{e.preventDefault();
      try{ await api('/api/admin/login',{method:'POST',body:JSON.stringify(Object.fromEntries(new FormData(e.target)))}); renderAdmin(); }
      catch(err){ $('#loginMsg').textContent=err.message; }};
    return;
  }
  const tabs=[['dashboard','📊 ড্যাশবোর্ড'],['orders','📦 অর্ডার'],['products','🛒 পণ্য'],['categories','🗂️ ক্যাটাগরি'],
    ['complaints','📝 অভিযোগ'],['customers','👥 কাস্টমার'],['suppliers','🏭 সাপ্লায়ার'],['delivery','🚚 ডেলিভারি'],
    ['banners','📣 ব্যানার'],['reports','📈 রিপোর্ট'],['backup','💾 ব্যাকআপ'],['audit','🧾 ইতিহাস']];
  el.innerHTML=`<h2 class="secttl">👑 অ্যাডমিন প্যানেল (${esc(st.username)})</h2>
    <div class="admintabs">${tabs.map(([k,l])=>`<button class="${adminTab===k?'on':''}" onclick="adminTab='${k}';renderAdmin()">${l}</button>`).join('')}
    <button onclick="adminLogout()">🚪 লগআউট</button></div><div id="adminBody">লোড হচ্ছে…</div>`;
  try{ await ADMIN[adminTab]($('#adminBody')); }
  catch(e){ $('#adminBody').innerHTML=`<p class="warn">${esc(e.message)}</p>`; }
}
async function adminLogout(){ await api('/api/admin/logout',{method:'POST',body:'{}'}); renderAdmin(); }
const field=(label,name,val='',type='text',extra='')=>`<label>${label}<input name="${name}" type="${type}" value="${esc(val??'')}" ${extra}></label>`;

const ADMIN={
  async dashboard(el){
    const d=await api('/api/admin/dashboard');
    el.innerHTML=`${d.sample_products?`<div class="alert">⚠️ ${d.sample_products}টি পণ্যে এখনো <b>নমুনা দাম</b> আছে। লাইভ করার আগে “পণ্য” ট্যাব থেকে আসল দাম ও স্টক বসান।</div>`:''}
    <div class="statgrid">
      <div class="stat"><b>${d.today_orders}</b>আজকের অর্ডার</div>
      <div class="stat"><b>${taka(d.today_sales)}</b>আজকের বিক্রি</div>
      <div class="stat"><b>${d.new_orders}</b>নতুন অর্ডার</div>
      <div class="stat"><b>${d.new_complaints}</b>নতুন অভিযোগ</div>
      <div class="stat"><b>${d.pending_payments}</b>পেমেন্ট যাচাই বাকি</div>
      <div class="stat"><b>${d.total_products}</b>মোট পণ্য</div>
    </div>
    <div class="card"><h3>🤖 মুদি বন্ধু AI ম্যানেজার — পরামর্শ</h3>
      ${d.sample_products?`<p>• ${d.sample_products}টি পণ্যে নমুনা দাম আছে — আসল দাম বসালে কাস্টমার বিশ্বাস করে অর্ডার করবে।</p>`:''}
      ${d.low_stock.length?`<p>• ${d.low_stock.length}টি পণ্যের স্টক কম — আগে এগুলো তুলুন, নাহলে অর্ডার বাতিল হতে পারে।</p>`:'<p>• স্টক ঠিক আছে।</p>'}
      ${d.new_complaints?`<p>• ${d.new_complaints}টি নতুন অভিযোগ আছে — অভিযোগ ট্যাবে AI-র খসড়া উত্তর দেখে অনুমতি দিয়ে রিপ্লাই দিন।</p>`:''}
      ${d.pending_payments?`<p>• ${d.pending_payments}টি পেমেন্ট যাচাই বাকি — যাচাই করে Paid করুন।</p>`:''}
      <p>• বেশি বিক্রির পণ্যে ছবি ও অফার দিলে অর্ডার বাড়তে পারে। AI শুধু পরামর্শ দেবে; দাম/স্টক/পেমেন্ট বদলাবে না আপনার অনুমতি ছাড়া।</p></div>
    <div class="card"><h3>⚠️ কম স্টক (৫ বা তার কম)</h3>${d.low_stock.length?d.low_stock.map(p=>`<p>${esc(p.name)} — ${p.stock} ${esc(p.unit)}</p>`).join(''):'<p>সব পণ্যের স্টক ঠিক আছে।</p>'}</div>
    <form id="annForm" class="card"><h3>📣 হোমপেজের ঘোষণা</h3>${field('ঘোষণা','announcement',shopData?shopData.announcement:'')}
    <button class="bigbtn primary">সংরক্ষণ করুন</button></form>`;
    $('#annForm').onsubmit=async e=>{e.preventDefault();
      await api('/api/admin/settings',{method:'PATCH',body:JSON.stringify(Object.fromEntries(new FormData(e.target)))});
      toast('ঘোষণা সংরক্ষণ হয়েছে'); init();};
  },
  async orders(el){
    const {orders}=await api('/api/admin/orders');
    el.innerHTML=orders.length?orders.map(o=>`<div class="card">
      <b>${esc(o.order_no)}</b> · ${esc(o.customer_name)} · <a href="tel:${esc(o.mobile)}">${esc(o.mobile)}</a><br>
      ${esc(o.address)} (${esc(o.area_name)}) ${o.notes?'· '+esc(o.notes):''}<br>
      ${o.items.map(i=>`${esc(i.product_name)} ×${i.qty}`).join(', ')}<br>
      মোট <b>${taka(o.total)}</b> · ${esc(o.payment_method)}${o.txn_id?' · Txn: '+esc(o.txn_id):''}
      <label>অর্ডারের অবস্থা<select id="st-${o.id}">${Object.entries(STATUS_BN).map(([k,v])=>`<option value="${k}" ${o.status===k?'selected':''}>${v}</option>`).join('')}</select></label>
      <label>পেমেন্টের অবস্থা (যাচাই করে Paid করুন)<select id="pay-${o.id}">${Object.entries(PAY_BN).map(([k,v])=>`<option value="${k}" ${o.payment_status===k?'selected':''}>${v}</option>`).join('')}</select></label>
      <div class="btnrow"><button class="bigbtn primary" onclick="saveOrder(${o.id})">সংরক্ষণ করুন</button>
      <a class="bigbtn wa" target="_blank" rel="noopener" href="https://wa.me/88${esc(o.mobile)}?text=${encodeURIComponent('আসসালামু আলাইকুম, মুদি বন্ধু ঘর থেকে বলছি। আপনার অর্ডার '+o.order_no+' সম্পর্কে…')}">WhatsApp করুন</a></div>
    </div>`).join(''):'<div class="card">এখনো কোনো অর্ডার আসেনি।</div>';
  },
  async products(el){
    const [{items},{items:cats}]=await Promise.all([api('/api/admin/products'),api('/api/admin/categories')]);
    const catOpts=sel=>cats.map(c=>`<option value="${c.id}" ${sel===c.id?'selected':''}>${esc(c.name)}</option>`).join('');
    el.innerHTML=`<form id="prodForm" class="card"><h3>➕ নতুন পণ্য / সম্পাদনা</h3>
      <input type="hidden" name="id">
      ${field('পণ্যের নাম *','name')}<label>ক্যাটাগরি<select name="category_id">${catOpts()}</select></label>
      ${field('বিবরণ','description')}${field('বিক্রয়মূল্য (৳) *','sale_price','','number')}
      ${field('ক্রয়মূল্য (৳) — কাস্টমার দেখবে না','cost_price','','number')}
      ${field('অফার মূল্য (৳, না থাকলে খালি)','offer_price','','number')}
      ${field('স্টক','stock','0','number')}${field('একক (কেজি/টি/বোতল…)','unit','টি')}
      <label>পণ্যের ছবি (ফোন থেকে বেছে নিন)<input type="file" id="prodPhoto" accept="image/*"></label>
      <img id="prodPhotoPrev" alt="" style="max-width:180px;border-radius:14px;display:none">
      ${field('অথবা ছবির লিংক (URL, ঐচ্ছিক)','image_url')}
      <label>অবস্থা<select name="active"><option value="1">চালু</option><option value="0">বন্ধ</option></select></label>
      <label>নমুনা দাম?<select name="is_sample"><option value="0">না, আসল দাম</option><option value="1">হ্যাঁ, নমুনা</option></select></label>
      <button class="bigbtn primary">সংরক্ষণ করুন</button><p class="msg" id="prodMsg"></p></form>
      <div class="tablewrap card"><table><tr><th>পণ্য</th><th>দাম</th><th>ক্রয়</th><th>স্টক</th><th>অবস্থা</th><th></th></tr>
      ${items.map(p=>`<tr><td>${esc(p.name)} ${p.is_sample?'<span class="sampletag">নমুনা</span>':''}</td><td>${taka(p.offer_price&&p.offer_price<p.sale_price?p.offer_price:p.sale_price)}</td>
        <td>${taka(p.cost_price)}</td><td>${p.stock} ${esc(p.unit)}</td><td>${p.active?'চালু':'বন্ধ'}</td>
        <td><button class="smallbtn" onclick='editProduct(${JSON.stringify(p)})'>সম্পাদনা</button>
        <button class="smallbtn" onclick="delItem('products',${p.id})">বন্ধ করুন</button></td></tr>`).join('')}
      </table></div>`;
    $('#prodPhoto').onchange=e=>{const f=e.target.files[0]; if(!f)return;
      const img=new Image(); img.onload=()=>{const c=document.createElement('canvas');
        const sc=Math.min(1,800/Math.max(img.width,img.height));
        c.width=Math.round(img.width*sc); c.height=Math.round(img.height*sc);
        c.getContext('2d').drawImage(img,0,0,c.width,c.height);
        const url=c.toDataURL('image/jpeg',0.82);
        document.querySelector('[name=image_url]').value=url;
        const pv=$('#prodPhotoPrev'); pv.src=url; pv.style.display='block';};
      img.src=URL.createObjectURL(f);};
    $('#prodForm').onsubmit=async e=>{e.preventDefault();
      const d=Object.fromEntries(new FormData(e.target)); const id=d.id; delete d.id;
      try{ await api('/api/admin/products'+(id?'/'+id:''),{method:id?'PATCH':'POST',body:JSON.stringify(d)}); toast('পণ্য সংরক্ষণ হয়েছে'); renderAdmin(); init(); }
      catch(err){ $('#prodMsg').textContent=err.message; }};
  },
  async categories(el){ el.innerHTML=await simpleCrud('categories','ক্যাটাগরি',[['name','নাম'],['sort','ক্রম','number']]); bindCrud('categories'); },
  async suppliers(el){ el.innerHTML=await simpleCrud('suppliers','সাপ্লায়ার',[['name','নাম'],['mobile','মোবাইল'],['address','ঠিকানা'],['due','পাওনা/বাকি (৳)','number'],['note','নোট']]); bindCrud('suppliers'); },
  async delivery(el){ el.innerHTML=await simpleCrud('delivery-areas','ডেলিভারি এলাকা',[['name','এলাকার নাম'],['charge','ডেলিভারি চার্জ (৳)','number'],['min_order','সর্বনিম্ন অর্ডার (৳)','number']]); bindCrud('delivery-areas'); },
  async banners(el){ el.innerHTML=await simpleCrud('banners','বিজ্ঞাপন ব্যানার',[['title','শিরোনাম'],['subtitle','বিবরণ'],['image_url','ছবির লিংক (URL)'],['link','লিংক'],['sort','ক্রম','number']]); bindCrud('banners'); },
  async complaints(el){
    const {complaints}=await api('/api/admin/complaints');
    el.innerHTML=complaints.length?complaints.map(c=>`<div class="card">
      <b>${esc(c.complaint_no)}</b> · ${esc(c.name)} · <a href="tel:${esc(c.mobile)}">${esc(c.mobile)}</a><br>
      ${esc(c.type)}${c.order_no?' · অর্ডার: '+esc(c.order_no):''}<p>${esc(c.message)}</p>
      <label>অবস্থা<select id="cst-${c.id}">
        ${[['new','নতুন'],['in_progress','দেখা হচ্ছে'],['replied','উত্তর দেওয়া হয়েছে'],['resolved','সমাধান হয়েছে'],['closed','বন্ধ']]
          .map(([k,v])=>`<option value="${k}" ${c.status===k?'selected':''}>${v}</option>`).join('')}</select></label>
      <div class="card"><b>🤖 AI-র খসড়া উত্তর</b><p id="aidraft-${c.id}">আসসালামু আলাইকুম ${esc(c.name)}, অভিযোগের জন্য দুঃখিত। আপনার বিষয়টি (${esc(c.type)}) আমরা দেখছি, খুব শীঘ্রই জানাচ্ছি। — মুদি বন্ধু ঘর, 01641-161446</p>
      <button class="bigbtn" onclick="approveDraft(${c.id})">✅ অনুমতি দিলাম, এই উত্তর বসাও</button>
      <p class="stock">আপনার অনুমতি ছাড়া AI কোনো রিপ্লাই পাঠাবে না।</p></div>
      <label>আপনার উত্তর<textarea id="creply-${c.id}" rows="3">${esc(c.reply)}</textarea></label>
      <button class="bigbtn primary" onclick="saveComplaint(${c.id})">উত্তর সংরক্ষণ করুন</button></div>`).join('')
      :'<div class="card">কোনো অভিযোগ নেই।</div>';
  },
  async customers(el){
    const {customers}=await api('/api/admin/customers');
    el.innerHTML=`<div class="tablewrap card"><table><tr><th>নাম</th><th>মোবাইল</th><th>অর্ডার</th><th>মোট কেনাকাটা</th><th></th></tr>
    ${customers.map(c=>`<tr><td>${esc(c.name)}</td><td>${esc(c.mobile)}</td><td>${c.orders}</td><td>${taka(c.total_spent)}</td>
      <td><a class="smallbtn" href="tel:${esc(c.mobile)}">কল</a> <a class="smallbtn" target="_blank" rel="noopener" href="https://wa.me/88${esc(c.mobile)}">WhatsApp</a></td></tr>`).join('')}
    </table></div>`;
  },
  async reports(el){
    const r=await api('/api/admin/reports');
    el.innerHTML=`<div class="statgrid">
      <div class="stat"><b>${taka(r.confirmed_sales)}</b>নিশ্চিত বিক্রি</div>
      <div class="stat"><b>${taka(r.profit)}</b>মোট লাভ (ক্রয়মূল্য বাদে)</div></div>
      <div class="card"><h3>📅 দৈনিক বিক্রি (শেষ ১৪ দিন)</h3>
      ${r.daily.length?r.daily.map(d=>`<div class="totrow"><span>${esc(d.day)} · ${d.orders} অর্ডার</span><span>${taka(d.sales)}</span></div>`).join(''):'<p>এখনো বিক্রি নেই।</p>'}</div>
      <div class="card"><h3>🏆 বেশি বিক্রি হওয়া পণ্য</h3>
      ${r.top_products.length?r.top_products.map(p=>`<div class="totrow"><span>${esc(p.product_name)} ×${p.qty}</span><span>${taka(p.sales)}</span></div>`).join(''):'<p>এখনো তথ্য নেই।</p>'}</div>
      <div class="tablewrap card"><h3>📦 স্টক রিপোর্ট</h3><table><tr><th>পণ্য</th><th>স্টক</th><th>বিক্রয়মূল্য</th><th>ক্রয়মূল্য</th></tr>
      ${r.stock.map(p=>`<tr><td>${esc(p.name)}</td><td>${p.stock} ${esc(p.unit)}</td><td>${taka(p.sale_price)}</td><td>${taka(p.cost_price)}</td></tr>`).join('')}</table></div>`;
  },
  async backup(el){
    el.innerHTML=`<div class="card"><h3>💾 ব্যাকআপ</h3>
      <p>সব পণ্য, অর্ডার, কাস্টমার ও অভিযোগের তথ্য একটি ফাইলে ডাউনলোড করুন। নিয়মিত ব্যাকআপ নিয়ে নিরাপদ জায়গায় রাখুন।</p>
      <a class="bigbtn primary" href="/api/admin/backup" download>⬇️ ব্যাকআপ ডাউনলোড করুন</a>
      <h3 style="margin-top:24px">ব্যাকআপ ফেরত আনুন</h3>
      <p class="warn">⚠️ এতে বর্তমান তথ্য বদলে ব্যাকআপের তথ্য বসবে।</p>
      <input type="file" id="backupFile" accept=".json">
      <button class="bigbtn" onclick="importBackup()">⬆️ ব্যাকআপ ফেরত আনুন</button>
      <p class="msg" id="backupMsg"></p></div>`;
  },
  async audit(el){
    const {log}=await api('/api/admin/audit');
    el.innerHTML=`<div class="tablewrap card"><table><tr><th>সময়</th><th>কে</th><th>কাজ</th><th>বিবরণ</th></tr>
    ${log.map(l=>`<tr><td>${esc(l.created_at)}</td><td>${esc(l.admin)}</td><td>${esc(l.action)}</td><td>${esc(l.detail)}</td></tr>`).join('')}</table></div>`;
  },
};
async function saveOrder(id){
  try{ await api('/api/admin/orders/'+id,{method:'PATCH',body:JSON.stringify({status:$('#st-'+id).value,payment_status:$('#pay-'+id).value})});
    toast('অর্ডার হালনাগাদ হয়েছে'); renderAdmin(); }
  catch(e){ toast(e.message); }
}
function approveDraft(id){ $('#creply-'+id).value=$('#aidraft-'+id).textContent.trim();
  $('#cst-'+id).value='replied'; toast('খসড়া বসানো হয়েছে — সংরক্ষণ চাপলেই রিপ্লাই যাবে'); }
async function saveComplaint(id){
  try{ await api('/api/admin/complaints/'+id,{method:'PATCH',body:JSON.stringify({status:$('#cst-'+id).value,reply:$('#creply-'+id).value})});
    toast('উত্তর সংরক্ষণ হয়েছে'); renderAdmin(); }
  catch(e){ toast(e.message); }
}
function editProduct(p){
  const f=$('#prodForm');
  for(const k of ['id','name','category_id','description','sale_price','cost_price','offer_price','stock','unit','image_url','active','is_sample'])
    if(f.elements[k]) f.elements[k].value=p[k]??'';
  window.scrollTo(0,0); toast('সম্পাদনার জন্য তথ্য বসানো হয়েছে');
}
async function delItem(table,id){
  if(!confirm('বন্ধ/মুছে ফেলতে চান?')) return;
  await api(`/api/admin/${table}/${id}`,{method:'DELETE'}); toast('হয়ে গেছে'); renderAdmin(); init();
}
async function simpleCrud(table,title,fields){
  const {items}=await api('/api/admin/'+table);
  return `<form id="crudForm" class="card"><h3>➕ নতুন ${title}</h3><input type="hidden" name="id">
    ${fields.map(([n,l,t])=>field(l,n,'',t||'text')).join('')}
    <label>অবস্থা<select name="active"><option value="1">চালু</option><option value="0">বন্ধ</option></select></label>
    <button class="bigbtn primary">সংরক্ষণ করুন</button><p class="msg" id="crudMsg"></p></form>
    <div class="tablewrap card"><table><tr>${fields.map(([,l])=>`<th>${l}</th>`).join('')}<th>অবস্থা</th><th></th></tr>
    ${items.map(it=>`<tr>${fields.map(([n])=>`<td>${esc(it[n]??'')}</td>`).join('')}<td>${it.active===undefined?'—':it.active?'চালু':'বন্ধ'}</td>
      <td><button class="smallbtn" onclick='editCrud(${JSON.stringify(it)})'>সম্পাদনা</button>
      <button class="smallbtn" onclick="delItem('${table}',${it.id})">বন্ধ/মুছুন</button></td></tr>`).join('')}
    </table></div>`;
}
function editCrud(it){
  const f=$('#crudForm');
  for(const k of Object.keys(it)) if(f.elements[k]) f.elements[k].value=it[k]??'';
  window.scrollTo(0,0);
}
function bindCrud(table){
  $('#crudForm').onsubmit=async e=>{e.preventDefault();
    const d=Object.fromEntries(new FormData(e.target)); const id=d.id; delete d.id;
    try{ await api('/api/admin/'+table+(id?'/'+id:''),{method:id?'PATCH':'POST',body:JSON.stringify(d)});
      toast('সংরক্ষণ হয়েছে'); renderAdmin(); init(); }
    catch(err){ $('#crudMsg').textContent=err.message; }};
}
async function importBackup(){
  const file=$('#backupFile').files[0];
  if(!file){ $('#backupMsg').textContent='আগে ব্যাকআপ ফাইল বেছে নিন'; return; }
  if(!confirm('বর্তমান তথ্য বদলে যাবে। নিশ্চিত?')) return;
  try{ const data=JSON.parse(await file.text());
    await api('/api/admin/backup',{method:'POST',body:JSON.stringify(data)});
    $('#backupMsg').textContent='✅ ব্যাকআপ ফেরত আনা হয়েছে'; init();
  }catch(e){ $('#backupMsg').textContent=e.message; }
}
init().catch(e=>toast(e.message));

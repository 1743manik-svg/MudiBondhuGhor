// মুদি বন্ধু ঘর — Phase 1 e-commerce server
// Node.js built-ins only (http + node:sqlite). No npm install needed. Node >= 22.5
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const PORT = process.env.PORT || 8080;
const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'data.sqlite');
const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;');

db.exec(`
CREATE TABLE IF NOT EXISTS categories(id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT NOT NULL,sort INTEGER DEFAULT 0,active INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS products(id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT NOT NULL,category_id INTEGER,description TEXT DEFAULT '',sale_price INTEGER NOT NULL,cost_price INTEGER DEFAULT 0,offer_price INTEGER,stock INTEGER DEFAULT 0,unit TEXT DEFAULT 'টি',image_url TEXT DEFAULT '',active INTEGER DEFAULT 1,is_sample INTEGER DEFAULT 0,created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS delivery_areas(id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT NOT NULL,charge INTEGER DEFAULT 0,min_order INTEGER DEFAULT 0,active INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS banners(id INTEGER PRIMARY KEY AUTOINCREMENT,title TEXT NOT NULL,subtitle TEXT DEFAULT '',image_url TEXT DEFAULT '',link TEXT DEFAULT '',sort INTEGER DEFAULT 0,active INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS suppliers(id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT NOT NULL,mobile TEXT DEFAULT '',address TEXT DEFAULT '',note TEXT DEFAULT '',due INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS orders(id INTEGER PRIMARY KEY AUTOINCREMENT,order_no TEXT UNIQUE NOT NULL,customer_name TEXT NOT NULL,mobile TEXT NOT NULL,address TEXT NOT NULL,area_id INTEGER,area_name TEXT DEFAULT '',notes TEXT DEFAULT '',payment_method TEXT NOT NULL,txn_id TEXT DEFAULT '',subtotal INTEGER NOT NULL,discount INTEGER NOT NULL,delivery_charge INTEGER NOT NULL,total INTEGER NOT NULL,status TEXT DEFAULT 'new',payment_status TEXT DEFAULT 'Pending',stock_deducted INTEGER DEFAULT 0,created_at TEXT DEFAULT CURRENT_TIMESTAMP,updated_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS order_items(id INTEGER PRIMARY KEY AUTOINCREMENT,order_id INTEGER NOT NULL,product_id INTEGER,product_name TEXT NOT NULL,unit TEXT DEFAULT '',qty INTEGER NOT NULL,unit_price INTEGER NOT NULL,cost_price INTEGER DEFAULT 0,line_total INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS complaints(id INTEGER PRIMARY KEY AUTOINCREMENT,complaint_no TEXT UNIQUE NOT NULL,name TEXT NOT NULL,mobile TEXT NOT NULL,order_no TEXT DEFAULT '',type TEXT DEFAULT 'অন্যান্য',message TEXT NOT NULL,status TEXT DEFAULT 'new',reply TEXT DEFAULT '',created_at TEXT DEFAULT CURRENT_TIMESTAMP,updated_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT);
CREATE TABLE IF NOT EXISTS admin_users(id INTEGER PRIMARY KEY AUTOINCREMENT,username TEXT UNIQUE NOT NULL,password_hash TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY,admin_id INTEGER NOT NULL,expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS audit_log(id INTEGER PRIMARY KEY AUTOINCREMENT,admin TEXT DEFAULT '',action TEXT NOT NULL,detail TEXT DEFAULT '',created_at TEXT DEFAULT CURRENT_TIMESTAMP);
`);

const SHOP = { name:'মুদি বন্ধু ঘর', address:'মাওনা, আনসার রোড, শ্রীপুর, গাজীপুর', phone:'01641161446', whatsapp:'8801641161446' };
const ORDER_STATUSES = ['new','accepted','confirmed','packaging','out_for_delivery','delivered','cancelled'];
const PAYMENT_STATUSES = ['Pending','Paid','Failed','Refunded'];
const PAYMENT_METHODS = ['COD','bKash','Nagad','Rocket','DBBL'];

// ---------- helpers ----------
const q = (sql,...p)=>db.prepare(sql).all(...p);
const one = (sql,...p)=>db.prepare(sql).get(...p);
const run = (sql,...p)=>db.prepare(sql).run(...p);
function audit(admin,action,detail=''){ try{run('INSERT INTO audit_log(admin,action,detail) VALUES(?,?,?)',admin||'',action,String(detail).slice(0,500));}catch(e){} }
function hashPassword(pw){ const salt=crypto.randomBytes(16).toString('hex'); const h=crypto.scryptSync(pw,salt,64).toString('hex'); return salt+':'+h; }
function verifyPassword(pw,stored){ try{ const [salt,h]=stored.split(':'); const c=crypto.scryptSync(pw,salt,64); return crypto.timingSafeEqual(c,Buffer.from(h,'hex')); }catch(e){ return false; } }
function setAdminPassword(username,pw){
  const ex=one('SELECT id FROM admin_users WHERE username=?',username);
  if(ex) run('UPDATE admin_users SET password_hash=? WHERE id=?',hashPassword(pw),ex.id);
  else run('INSERT INTO admin_users(username,password_hash) VALUES(?,?)',username,hashPassword(pw));
}
if(process.env.ADMIN_PASSWORD){ setAdminPassword(process.env.ADMIN_USERNAME||'admin', process.env.ADMIN_PASSWORD); console.log('Admin password set from ADMIN_PASSWORD environment variable.'); }

function seed(){
  if(one('SELECT COUNT(*) c FROM categories').c>0) return;
  const cats=['চাল ও আটা','ডাল ও মসলা','তেল ও ঘি','চিনি ও লবণ','গ্যাস সিলিন্ডার','নিত্যপ্রয়োজনীয়'];
  cats.forEach((c,i)=>run('INSERT INTO categories(name,sort) VALUES(?,?)',c,i+1));
  const catId=n=>one('SELECT id FROM categories WHERE name=?',n).id;
  // নমুনা পণ্য — দাম/স্টক নমুনা, লাইভ করার আগে আসল দাম বসাতে হবে (is_sample=1)
  const P=[
    ['মিনিকেট চাল ৫ কেজি','চাল ও আটা',380,340,null,50,'বস্তা'],
    ['আটা ২ কেজি','চাল ও আটা',120,100,110,60,'প্যাকেট'],
    ['মসুর ডাল ১ কেজি','ডাল ও মসলা',140,115,null,40,'কেজি'],
    ['হলুদ গুঁড়া ২০০ গ্রাম','ডাল ও মসলা',90,65,null,80,'প্যাকেট'],
    ['সয়াবিন তেল ১ লিটার','তেল ও ঘি',195,175,185,45,'বোতল'],
    ['সরিষার তেল ৫০০ মিলি','তেল ও ঘি',160,130,null,30,'বোতল'],
    ['চিনি ১ কেজি','চিনি ও লবণ',125,105,null,70,'কেজি'],
    ['লবণ ১ কেজি','চিনি ও লবণ',45,32,null,100,'প্যাকেট'],
    ['গ্যাস সিলিন্ডার ১২ কেজি (রিফিল)','গ্যাস সিলিন্ডার',1450,1320,null,15,'টি'],
    ['ডিম ১ ডজন','নিত্যপ্রয়োজনীয়',150,125,null,35,'ডজন'],
    ['গুঁড়া দুধ ৫০০ গ্রাম','নিত্যপ্রয়োজনীয়',420,370,399,25,'প্যাকেট'],
    ['সাবান (গোসলের)','নিত্যপ্রয়োজনীয়',65,48,null,90,'টি'],
  ];
  for(const [name,cat,sale,cost,offer,stock,unit] of P)
    run('INSERT INTO products(name,category_id,description,sale_price,cost_price,offer_price,stock,unit,is_sample) VALUES(?,?,?,?,?,?,?,?,1)',
      name,catId(cat),'নমুনা পণ্য — আসল তথ্য অ্যাডমিন প্যানেল থেকে বসান।',sale,cost,offer,stock,unit);
  run('INSERT INTO delivery_areas(name,charge,min_order) VALUES(?,?,?)','আনসার রোড',0,0);
  run('INSERT INTO banners(title,subtitle,sort) VALUES(?,?,1)','ঘরে বসেই বাজার করুন!','মুদি জিনিস ও গ্যাস সিলিন্ডার — ফ্রী হোম ডেলিভারি (আনসার রোড)');
  run('INSERT INTO banners(title,subtitle,sort) VALUES(?,?,2)','আজকের অফার দেখুন','নির্বাচিত পণ্যে ছাড় — স্টক থাকা পর্যন্ত');
  run("INSERT OR IGNORE INTO settings(key,value) VALUES('announcement','ফ্রী হোম ডেলিভারি — আনসার রোড এলাকায়')");
  console.log('Seed data inserted (sample products flagged is_sample=1).');
}
seed();

// ---------- http plumbing ----------
function send(res,code,obj,headers={}){
  const body=typeof obj==='string'?obj:JSON.stringify(obj);
  res.writeHead(code,{'Content-Type':typeof obj==='string'?'text/html; charset=utf-8':'application/json; charset=utf-8',...headers});
  res.end(body);
}
function readBody(req){ return new Promise((resolve,reject)=>{
  let s='',size=0;
  req.on('data',c=>{size+=c.length; if(size>5*1024*1024){reject(new Error('too large'));req.destroy();} s+=c;});
  req.on('end',()=>{ if(!s) return resolve({}); try{resolve(JSON.parse(s));}catch(e){reject(new Error('bad json'));} });
  req.on('error',reject);
});}
function cookies(req){ const o={}; (req.headers.cookie||'').split(';').forEach(p=>{const i=p.indexOf('='); if(i>0)o[p.slice(0,i).trim()]=decodeURIComponent(p.slice(i+1).trim());}); return o; }
function currentAdmin(req){
  const t=cookies(req).session; if(!t) return null;
  const s=one('SELECT * FROM sessions WHERE token=? AND expires>?',t,Date.now());
  if(!s) return null;
  return one('SELECT id,username FROM admin_users WHERE id=?',s.admin_id)||null;
}
const int=(v,d=0)=>{const n=parseInt(v,10);return Number.isFinite(n)?n:d;};
const str=(v,max=500)=>String(v??'').trim().slice(0,max);
const validMobile=m=>/^01[3-9]\d{8}$/.test(String(m||'').replace(/[\s-]/g,''));
const cleanMobile=m=>String(m||'').replace(/[\s-]/g,'');
function uid(prefix){ const d=new Date(); const ymd=`${d.getFullYear()}${String(d.getMonth()+1).padStart(2,'0')}${String(d.getDate()).padStart(2,'0')}`;
  return `${prefix}-${ymd}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`; }

// server-side cart calculation — the only place totals are computed
function quote(items,areaId){
  if(!Array.isArray(items)||!items.length) throw new Error('কার্ট খালি');
  let subtotal=0,discount=0; const lines=[];
  for(const it of items){
    const qty=int(it.qty); if(qty<1||qty>999) throw new Error('পরিমাণ ঠিক নয়');
    const p=one('SELECT * FROM products WHERE id=? AND active=1',int(it.product_id));
    if(!p) throw new Error('পণ্য পাওয়া যায়নি');
    if(qty>p.stock) throw new Error(`“${p.name}” স্টকে আছে মাত্র ${p.stock} ${p.unit}`);
    const price=(p.offer_price&&p.offer_price>0&&p.offer_price<p.sale_price)?p.offer_price:p.sale_price;
    subtotal+=p.sale_price*qty; discount+=(p.sale_price-price)*qty;
    lines.push({product_id:p.id,product_name:p.name,unit:p.unit,qty,unit_price:price,cost_price:p.cost_price,line_total:price*qty});
  }
  let area=areaId?one('SELECT * FROM delivery_areas WHERE id=? AND active=1',int(areaId)):one('SELECT * FROM delivery_areas WHERE active=1 ORDER BY id LIMIT 1');
  const delivery=area?area.charge:0, minOrder=area?area.min_order:0;
  const goods=subtotal-discount;
  return {lines,subtotal,discount,delivery_charge:delivery,total:goods+delivery,area:area?{id:area.id,name:area.name,charge:area.charge,min_order:area.min_order}:null,
    min_order:minOrder,below_minimum:goods<minOrder};
}
const pubProduct=p=>({id:p.id,name:p.name,category_id:p.category_id,category_name:p.category_name||'',description:p.description,
  sale_price:p.sale_price,offer_price:p.offer_price,stock:p.stock,unit:p.unit,image_url:p.image_url,is_sample:!!p.is_sample});
function pubOrder(o){
  const items=q('SELECT product_name,unit,qty,unit_price,line_total FROM order_items WHERE order_id=?',o.id);
  return {order_no:o.order_no,customer_name:o.customer_name,mobile:o.mobile,address:o.address,area_name:o.area_name,notes:o.notes,
    payment_method:o.payment_method,txn_id:o.txn_id,subtotal:o.subtotal,discount:o.discount,delivery_charge:o.delivery_charge,total:o.total,
    status:o.status,payment_status:o.payment_status,created_at:o.created_at,items};
}

// ---------- assistant (database only) ----------
function assistant(message){
  const m=str(message,500); const low=m.toLowerCase();
  const orderMatch=m.match(/MBG-\d{8}-[A-F0-9]{4}/i);
  const mobileMatch=m.match(/01[3-9]\d{8}/);
  if(orderMatch){
    if(!mobileMatch) return 'অর্ডারের অবস্থা জানতে অর্ডার নম্বরের সঙ্গে আপনার মোবাইল নম্বরটাও লিখুন। যেমন: '+orderMatch[0].toUpperCase()+' 01XXXXXXXXX';
    const o=one('SELECT * FROM orders WHERE order_no=? AND mobile=?',orderMatch[0].toUpperCase(),mobileMatch[0]);
    if(!o) return 'দুঃখিত, এই অর্ডার নম্বর ও মোবাইল নম্বরে কোনো অর্ডার পাইনি। নম্বর দুটি আবার দেখে লিখুন, অথবা কল করুন '+SHOP.phone;
    const st={new:'নতুন অর্ডার পেয়েছি',accepted:'অর্ডার গ্রহণ করা হয়েছে',confirmed:'অর্ডার নিশ্চিত হয়েছে',packaging:'প্যাকেজিং চলছে',out_for_delivery:'ডেলিভারির জন্য পাঠানো হয়েছে',delivered:'ডেলিভারি সম্পন্ন হয়েছে',cancelled:'অর্ডার বাতিল হয়েছে'}[o.status];
    return `আপনার অর্ডার ${o.order_no}: ${st}। মোট বিল ৳${o.total}, পেমেন্টের অবস্থা: ${o.payment_status==='Paid'?'পরিশোধিত':o.payment_status==='Pending'?'বাকি/যাচাই বাকি':o.payment_status}।`;
  }
  if(/অভিযোগ|সমস্যা|ভুল|নষ্ট|দেরি|complaint/.test(low))
    return 'দুঃখিত, সমস্যার জন্য। নিচের “অভিযোগ” অংশ থেকে অভিযোগ জমা দিন — একটি অভিযোগ নম্বর পাবেন, মালিক নিজে দেখে উত্তর দেবেন। টাকা ফেরত বা অর্ডার বাতিলের সিদ্ধান্ত মালিকই নেবেন। জরুরি হলে কল করুন '+SHOP.phone;
  if(/ডেলিভারি|delivery|চার্জ/.test(low)){
    const areas=q('SELECT * FROM delivery_areas WHERE active=1');
    return 'ডেলিভারি এলাকা: '+areas.map(a=>`${a.name} (চার্জ ৳${a.charge}${a.min_order?`, সর্বনিম্ন অর্ডার ৳${a.min_order}`:''})`).join(', ')+'।';
  }
  if(/ফোন|কল|যোগাযোগ|ঠিকানা|কোথায়/.test(low))
    return `${SHOP.name}, ${SHOP.address}। কল/WhatsApp: ${SHOP.phone}`;
  if(/পেমেন্ট|বিকাশ|নগদ|রকেট|টাকা/.test(low))
    return 'পেমেন্ট করা যায়: ক্যাশ অন ডেলিভারি, বিকাশ, নগদ, রকেট ও ডাচ্-বাংলা ব্যাংক। অনলাইনে পাঠালে অর্ডারের সময় ট্রানজ্যাকশন আইডি দিতে হবে, মালিক যাচাই করলে তবেই Paid দেখাবে। কখনো PIN/OTP দেবেন না — আমরা চাই না।';
  // product price/stock from DB: match words of product names
  const products=q('SELECT * FROM products WHERE active=1');
  const words=low.split(/[\s,।?]+/).filter(w=>w.length>1);
  let best=null,bestScore=0;
  for(const p of products){
    const name=p.name.toLowerCase(); let score=0;
    for(const w of words) if(name.includes(w)) score+=w.length;
    if(score>bestScore){bestScore=score;best=p;}
  }
  if(best&&bestScore>=2){
    const price=(best.offer_price&&best.offer_price<best.sale_price)?best.offer_price:best.sale_price;
    return `“${best.name}” — দাম ৳${price} (${best.unit})${best.offer_price&&best.offer_price<best.sale_price?`, আগের দাম ৳${best.sale_price}`:''}। স্টকে আছে ${best.stock} ${best.unit}।${best.is_sample?' (নমুনা দাম — আসল দাম শীঘ্রই বসানো হবে)':''} অর্ডার করতে পণ্যটি কার্টে যোগ করুন।`;
  }
  return 'দুঃখিত, এটা আমি নিশ্চিতভাবে জানি না — ভুল তথ্য দিতে চাই না। পণ্যের নাম লিখলে দাম ও স্টক জানাতে পারব, অর্ডার নম্বর + মোবাইল নম্বর লিখলে অর্ডারের অবস্থা জানাতে পারব। সরাসরি কথা বলতে কল করুন '+SHOP.phone;
}

// ---------- routes ----------
const server=http.createServer(async(req,res)=>{
  try{
    const url=new URL(req.url,'http://x'); const p=url.pathname; const method=req.method;
    // static
    if(method==='GET'&&!p.startsWith('/api/')){
      const file=p==='/'?'index.html':p.slice(1);
      const fp=path.join(__dirname,'public',path.normalize(file));
      if(!fp.startsWith(path.join(__dirname,'public'))||!fs.existsSync(fp)||fs.statSync(fp).isDirectory())
        return send(res,404,'<h1>পাওয়া যায়নি</h1>');
      const types={'.html':'text/html','.css':'text/css','.js':'text/javascript','.png':'image/png','.jpg':'image/jpeg','.svg':'image/svg+xml'};
      res.writeHead(200,{'Content-Type':(types[path.extname(fp)]||'application/octet-stream')+'; charset=utf-8'});
      return res.end(fs.readFileSync(fp));
    }
    const body=(method==='POST'||method==='PATCH'||method==='PUT')?await readBody(req):{};
    const admin=currentAdmin(req);
    const needAdmin=()=>{ if(!admin){send(res,401,{error:'লগইন প্রয়োজন'});return true;} return false; };

    // ---- public API ----
    if(p==='/api/shop'&&method==='GET'){
      const ann=one("SELECT value FROM settings WHERE key='announcement'");
      return send(res,200,{shop:SHOP,announcement:ann?ann.value:'',
        categories:q('SELECT * FROM categories WHERE active=1 ORDER BY sort,id'),
        banners:q('SELECT * FROM banners WHERE active=1 ORDER BY sort,id'),
        delivery_areas:q('SELECT * FROM delivery_areas WHERE active=1 ORDER BY id')});
    }
    if(p==='/api/products'&&method==='GET'){
      const search=str(url.searchParams.get('q')||'',100), cat=int(url.searchParams.get('category'));
      let sql=`SELECT p.*,c.name category_name FROM products p LEFT JOIN categories c ON c.id=p.category_id WHERE p.active=1`;
      const args=[];
      if(cat){sql+=' AND p.category_id=?';args.push(cat);}
      if(search){sql+=' AND (p.name LIKE ? OR p.description LIKE ?)';args.push('%'+search+'%','%'+search+'%');}
      sql+=' ORDER BY p.id';
      return send(res,200,{products:q(sql,...args).map(pubProduct)});
    }
    let m=p.match(/^\/api\/products\/(\d+)$/);
    if(m&&method==='GET'){
      const prod=one('SELECT p.*,c.name category_name FROM products p LEFT JOIN categories c ON c.id=p.category_id WHERE p.id=? AND p.active=1',int(m[1]));
      if(!prod) return send(res,404,{error:'পণ্য পাওয়া যায়নি'});
      return send(res,200,{product:pubProduct(prod)});
    }
    if(p==='/api/cart/quote'&&method==='POST'){
      try{ const r=quote(body.items,body.area_id); const {lines,...rest}=r;
        return send(res,200,{...rest,items:lines.map(({cost_price,...l})=>l)}); }
      catch(e){ return send(res,400,{error:e.message}); }
    }
    if(p==='/api/orders'&&method==='POST'){
      const name=str(body.name,100), mobile=cleanMobile(body.mobile), address=str(body.address,300);
      if(!name) return send(res,400,{error:'নাম লিখুন'});
      if(!validMobile(mobile)) return send(res,400,{error:'সঠিক ১১ সংখ্যার মোবাইল নম্বর লিখুন'});
      if(!address) return send(res,400,{error:'সম্পূর্ণ ঠিকানা লিখুন'});
      if(!PAYMENT_METHODS.includes(body.payment_method)) return send(res,400,{error:'পেমেন্ট পদ্ধতি বেছে নিন'});
      const txn=str(body.txn_id,60);
      if(body.payment_method!=='COD'&&!txn) return send(res,400,{error:'ট্রানজ্যাকশন আইডি লিখুন (PIN/OTP নয়)'});
      let r; try{ r=quote(body.items,body.area_id); }catch(e){ return send(res,400,{error:e.message}); }
      if(r.below_minimum) return send(res,400,{error:`সর্বনিম্ন অর্ডার ৳${r.min_order}`});
      const orderNo=uid('MBG');
      db.exec('BEGIN');
      try{
        const info=run(`INSERT INTO orders(order_no,customer_name,mobile,address,area_id,area_name,notes,payment_method,txn_id,subtotal,discount,delivery_charge,total)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,orderNo,name,mobile,address,r.area?r.area.id:null,r.area?r.area.name:'',str(body.notes,300),
          body.payment_method,txn,r.subtotal,r.discount,r.delivery_charge,r.total);
        for(const l of r.lines) run('INSERT INTO order_items(order_id,product_id,product_name,unit,qty,unit_price,cost_price,line_total) VALUES(?,?,?,?,?,?,?,?)',
          info.lastInsertRowid,l.product_id,l.product_name,l.unit,l.qty,l.unit_price,l.cost_price,l.line_total);
        db.exec('COMMIT');
      }catch(e){ db.exec('ROLLBACK'); throw e; }
      const o=one('SELECT * FROM orders WHERE order_no=?',orderNo);
      return send(res,201,{order:pubOrder(o)});
    }
    if(p==='/api/orders/track'&&method==='GET'){
      const o=one('SELECT * FROM orders WHERE order_no=? AND mobile=?',str(url.searchParams.get('order_no'),40).toUpperCase(),cleanMobile(url.searchParams.get('mobile')));
      if(!o) return send(res,404,{error:'অর্ডার পাওয়া যায়নি — নম্বর দুটি মিলিয়ে দেখুন'});
      return send(res,200,{order:pubOrder(o)});
    }
    if(p==='/api/complaints'&&method==='POST'){
      const name=str(body.name,100),mobile=cleanMobile(body.mobile),msg=str(body.message,1000);
      if(!name||!validMobile(mobile)||!msg) return send(res,400,{error:'নাম, সঠিক মোবাইল নম্বর ও অভিযোগের বিবরণ লিখুন'});
      const no=uid('CMP');
      run('INSERT INTO complaints(complaint_no,name,mobile,order_no,type,message) VALUES(?,?,?,?,?,?)',no,name,mobile,str(body.order_no,40),str(body.type,60)||'অন্যান্য',msg);
      return send(res,201,{complaint_no:no});
    }
    if(p==='/api/complaints/track'&&method==='GET'){
      const c=one('SELECT complaint_no,type,message,status,reply,created_at FROM complaints WHERE complaint_no=? AND mobile=?',
        str(url.searchParams.get('complaint_no'),40).toUpperCase(),cleanMobile(url.searchParams.get('mobile')));
      if(!c) return send(res,404,{error:'অভিযোগ পাওয়া যায়নি'});
      return send(res,200,{complaint:c});
    }
    if(p==='/api/assistant'&&method==='POST'){
      if(!str(body.message)) return send(res,400,{error:'প্রশ্ন লিখুন'});
      return send(res,200,{reply:assistant(body.message)});
    }

    // ---- admin auth ----
    if(p==='/api/admin/status'&&method==='GET')
      return send(res,200,{setup_needed:!one('SELECT id FROM admin_users LIMIT 1'),logged_in:!!admin,username:admin?admin.username:null});
    if(p==='/api/admin/setup'&&method==='POST'){
      if(one('SELECT id FROM admin_users LIMIT 1')) return send(res,400,{error:'অ্যাডমিন ইতিমধ্যে তৈরি — লগইন করুন'});
      if(str(body.password).length<8) return send(res,400,{error:'পাসওয়ার্ড কমপক্ষে ৮ অক্ষরের দিন'});
      setAdminPassword(str(body.username,50)||'admin',body.password);
      audit(str(body.username,50)||'admin','admin_setup','first-run setup');
      return send(res,201,{ok:true});
    }
    if(p==='/api/admin/login'&&method==='POST'){
      const u=one('SELECT * FROM admin_users WHERE username=?',str(body.username,50)||'admin');
      if(!u||!verifyPassword(String(body.password||''),u.password_hash)) return send(res,401,{error:'ভুল ইউজারনেম বা পাসওয়ার্ড'});
      const token=crypto.randomBytes(32).toString('hex');
      run('INSERT INTO sessions(token,admin_id,expires) VALUES(?,?,?)',token,u.id,Date.now()+7*24*3600*1000);
      audit(u.username,'login','');
      return send(res,200,{ok:true,username:u.username},{'Set-Cookie':`session=${token}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${7*24*3600}`});
    }
    if(p==='/api/admin/logout'&&method==='POST'){
      const t=cookies(req).session; if(t) run('DELETE FROM sessions WHERE token=?',t);
      return send(res,200,{ok:true},{'Set-Cookie':'session=; HttpOnly; Path=/; Max-Age=0'});
    }

    // ---- admin API (login required) ----
    if(p.startsWith('/api/admin/')){
      if(needAdmin()) return;
      if(p==='/api/admin/dashboard'&&method==='GET'){
        const today=one(`SELECT COUNT(*) orders,COALESCE(SUM(total),0) sales FROM orders WHERE date(created_at,'localtime')=date('now','localtime') AND status!='cancelled'`);
        return send(res,200,{today_orders:today.orders,today_sales:today.sales,
          new_orders:one("SELECT COUNT(*) c FROM orders WHERE status='new'").c,
          new_complaints:one("SELECT COUNT(*) c FROM complaints WHERE status='new'").c,
          low_stock:q('SELECT id,name,stock,unit FROM products WHERE active=1 AND stock<=5 ORDER BY stock'),
          sample_products:one('SELECT COUNT(*) c FROM products WHERE is_sample=1 AND active=1').c,
          total_products:one('SELECT COUNT(*) c FROM products WHERE active=1').c,
          pending_payments:one("SELECT COUNT(*) c FROM orders WHERE payment_status='Pending' AND payment_method!='COD' AND status!='cancelled'").c});
      }
      // generic CRUD
      const TABLES={
        products:{cols:['name','category_id','description','sale_price','cost_price','offer_price','stock','unit','image_url','active','is_sample'],
          num:['category_id','sale_price','cost_price','offer_price','stock','active','is_sample']},
        categories:{cols:['name','sort','active'],num:['sort','active']},
        suppliers:{cols:['name','mobile','address','note','due'],num:['due']},
        banners:{cols:['title','subtitle','image_url','link','sort','active'],num:['sort','active']},
        'delivery-areas':{table:'delivery_areas',cols:['name','charge','min_order','active'],num:['charge','min_order','active']},
      };
      m=p.match(/^\/api\/admin\/(products|categories|suppliers|banners|delivery-areas)(?:\/(\d+))?$/);
      if(m){
        const cfg=TABLES[m[1]], table=cfg.table||m[1], id=m[2]?int(m[2]):null;
        if(method==='GET'&&!id) return send(res,200,{items:q(`SELECT * FROM ${table} ORDER BY id`)});
        if(method==='GET'&&id){ const r=one(`SELECT * FROM ${table} WHERE id=?`,id); return r?send(res,200,{item:r}):send(res,404,{error:'পাওয়া যায়নি'}); }
        if(method==='POST'||method==='PATCH'){
          const vals={};
          for(const c of cfg.cols){ if(body[c]!==undefined) vals[c]=cfg.num.includes(c)?(body[c]===''||body[c]===null?null:int(body[c])):str(body[c],c==='image_url'?2000000:1000); }
          if(m[1]==='products'){
            if(!id&&(!vals.name||!(vals.sale_price>0))) return send(res,400,{error:'পণ্যের নাম ও বিক্রয়মূল্য আবশ্যক'});
            if(vals.offer_price!==undefined&&vals.offer_price!==null&&vals.offer_price<=0) vals.offer_price=null;
          }
          if(id){
            const keys=Object.keys(vals); if(!keys.length) return send(res,400,{error:'কিছু বদলানো হয়নি'});
            run(`UPDATE ${table} SET ${keys.map(k=>k+'=?').join(',')} WHERE id=?`,...keys.map(k=>vals[k]),id);
            audit(admin.username,'update_'+table,`id=${id} ${keys.join(',')}`);
            return send(res,200,{item:one(`SELECT * FROM ${table} WHERE id=?`,id)});
          }
          const keys=Object.keys(vals);
          const info=run(`INSERT INTO ${table}(${keys.join(',')}) VALUES(${keys.map(()=>'?').join(',')})`,...keys.map(k=>vals[k]));
          audit(admin.username,'create_'+table,`id=${info.lastInsertRowid} ${vals.name||vals.title||''}`);
          return send(res,201,{item:one(`SELECT * FROM ${table} WHERE id=?`,info.lastInsertRowid)});
        }
        if(method==='DELETE'&&id){
          if(m[1]==='products'||m[1]==='categories'||m[1]==='banners'||m[1]==='delivery-areas')
            run(`UPDATE ${table} SET active=0 WHERE id=?`,id); // soft delete keeps history
          else run(`DELETE FROM ${table} WHERE id=?`,id);
          audit(admin.username,'delete_'+table,'id='+id);
          return send(res,200,{ok:true});
        }
      }
      if(p==='/api/admin/orders'&&method==='GET'){
        const st=str(url.searchParams.get('status'),30);
        const rows=st?q('SELECT * FROM orders WHERE status=? ORDER BY id DESC',st):q('SELECT * FROM orders ORDER BY id DESC');
        return send(res,200,{orders:rows.map(o=>({...pubOrder(o),id:o.id,stock_deducted:!!o.stock_deducted}))});
      }
      m=p.match(/^\/api\/admin\/orders\/(\d+)$/);
      if(m&&method==='PATCH'){
        const o=one('SELECT * FROM orders WHERE id=?',int(m[1]));
        if(!o) return send(res,404,{error:'অর্ডার পাওয়া যায়নি'});
        const newStatus=body.status!==undefined?str(body.status,30):o.status;
        const newPay=body.payment_status!==undefined?str(body.payment_status,20):o.payment_status;
        if(!ORDER_STATUSES.includes(newStatus)) return send(res,400,{error:'ভুল অর্ডার অবস্থা'});
        if(!PAYMENT_STATUSES.includes(newPay)) return send(res,400,{error:'ভুল পেমেন্ট অবস্থা'});
        db.exec('BEGIN');
        try{
          const items=q('SELECT * FROM order_items WHERE order_id=?',o.id);
          const shouldDeduct=['confirmed','packaging','out_for_delivery','delivered'].includes(newStatus);
          if(shouldDeduct&&!o.stock_deducted){
            for(const it of items){ if(it.product_id) run('UPDATE products SET stock=stock-? WHERE id=?',it.qty,it.product_id); }
            run('UPDATE orders SET stock_deducted=1 WHERE id=?',o.id);
          }
          if(newStatus==='cancelled'&&o.stock_deducted){
            for(const it of items){ if(it.product_id) run('UPDATE products SET stock=stock+? WHERE id=?',it.qty,it.product_id); }
            run('UPDATE orders SET stock_deducted=0 WHERE id=?',o.id);
          }
          run("UPDATE orders SET status=?,payment_status=?,updated_at=CURRENT_TIMESTAMP WHERE id=?",newStatus,newPay,o.id);
          db.exec('COMMIT');
        }catch(e){ db.exec('ROLLBACK'); throw e; }
        audit(admin.username,'order_update',`${o.order_no} status=${newStatus} payment=${newPay}`);
        const up=one('SELECT * FROM orders WHERE id=?',o.id);
        return send(res,200,{order:{...pubOrder(up),id:up.id,stock_deducted:!!up.stock_deducted}});
      }
      if(p==='/api/admin/customers'&&method==='GET')
        return send(res,200,{customers:q(`SELECT customer_name name,mobile,COUNT(*) orders,SUM(total) total_spent,MAX(created_at) last_order
          FROM orders WHERE status!='cancelled' GROUP BY mobile ORDER BY total_spent DESC`)});
      if(p==='/api/admin/complaints'&&method==='GET')
        return send(res,200,{complaints:q('SELECT * FROM complaints ORDER BY id DESC')});
      m=p.match(/^\/api\/admin\/complaints\/(\d+)$/);
      if(m&&method==='PATCH'){
        const c=one('SELECT * FROM complaints WHERE id=?',int(m[1])); if(!c) return send(res,404,{error:'পাওয়া যায়নি'});
        const st=['new','in_progress','replied','resolved','closed'].includes(body.status)?body.status:c.status;
        run("UPDATE complaints SET status=?,reply=?,updated_at=CURRENT_TIMESTAMP WHERE id=?",st,body.reply!==undefined?str(body.reply,1000):c.reply,c.id);
        audit(admin.username,'complaint_update',`${c.complaint_no} status=${st}`);
        return send(res,200,{complaint:one('SELECT * FROM complaints WHERE id=?',c.id)});
      }
      if(p==='/api/admin/reports'&&method==='GET'){
        const daily=q(`SELECT date(created_at,'localtime') day,COUNT(*) orders,SUM(total) sales FROM orders
          WHERE status!='cancelled' AND created_at>=date('now','-13 days') GROUP BY day ORDER BY day`);
        const profit=one(`SELECT COALESCE(SUM((oi.unit_price-oi.cost_price)*oi.qty),0) profit,COALESCE(SUM(oi.line_total),0) sales
          FROM order_items oi JOIN orders o ON o.id=oi.order_id WHERE o.status IN ('confirmed','packaging','out_for_delivery','delivered')`);
        const top=q(`SELECT oi.product_name,SUM(oi.qty) qty,SUM(oi.line_total) sales FROM order_items oi JOIN orders o ON o.id=oi.order_id
          WHERE o.status!='cancelled' GROUP BY oi.product_name ORDER BY qty DESC LIMIT 10`);
        return send(res,200,{daily,profit:profit.profit,confirmed_sales:profit.sales,top_products:top,
          stock:q('SELECT name,stock,unit,sale_price,cost_price FROM products WHERE active=1 ORDER BY stock')});
      }
      if(p==='/api/admin/audit'&&method==='GET')
        return send(res,200,{log:q('SELECT * FROM audit_log ORDER BY id DESC LIMIT 200')});
      if(p==='/api/admin/settings'&&method==='PATCH'){
        if(body.announcement!==undefined) run("INSERT INTO settings(key,value) VALUES('announcement',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",str(body.announcement,300));
        audit(admin.username,'settings_update','announcement');
        return send(res,200,{ok:true});
      }
      if(p==='/api/admin/backup'&&method==='GET'){
        const tables=['categories','products','delivery_areas','banners','suppliers','orders','order_items','complaints','settings','audit_log'];
        const data={app:'mudi-bondhu-ghar-website',version:1,exported_at:new Date().toISOString(),tables:{}};
        for(const t of tables) data.tables[t]=q(`SELECT * FROM ${t}`);
        audit(admin.username,'backup_export','');
        return send(res,200,data,{'Content-Disposition':'attachment; filename="mudi-bondhu-ghar-backup.json"'});
      }
      if(p==='/api/admin/backup'&&method==='POST'){
        const tables=['categories','products','delivery_areas','banners','suppliers','orders','order_items','complaints','settings'];
        if(!body.tables) return send(res,400,{error:'সঠিক ব্যাকআপ ফাইল নয়'});
        db.exec('BEGIN');
        try{
          for(const t of [...tables].reverse()) run(`DELETE FROM ${t}`);
          for(const t of tables){
            for(const row of (body.tables[t]||[])){
              const cols=Object.keys(row);
              run(`INSERT INTO ${t}(${cols.join(',')}) VALUES(${cols.map(()=>'?').join(',')})`,...cols.map(c=>row[c]));
            }
          }
          db.exec('COMMIT');
        }catch(e){ db.exec('ROLLBACK'); return send(res,400,{error:'ব্যাকআপ ফেরত আনা যায়নি: '+e.message}); }
        audit(admin.username,'backup_import','');
        return send(res,200,{ok:true});
      }
      return send(res,404,{error:'পাওয়া যায়নি'});
    }
    return send(res,404,{error:'পাওয়া যায়নি'});
  }catch(e){
    console.error(e);
    return send(res,500,{error:'সার্ভারে সমস্যা হয়েছে'});
  }
});
server.listen(PORT,()=>console.log(`মুদি বন্ধু ঘর ওয়েবসাইট চলছে: http://localhost:${PORT}  (DB: ${DB_PATH})`));

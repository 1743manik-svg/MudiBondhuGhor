-- মুদি বন্ধু ঘর — D1 schema + seed
-- চালান: wrangler d1 execute mudi-bondhu-ghar --remote --file=./schema.sql
-- আবার চালালে নমুনা ডেটা দ্বিগুণ হবে না (INSERT OR IGNORE / শর্তসাপেক্ষ)।

CREATE TABLE IF NOT EXISTS categories(id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT NOT NULL,sort INTEGER DEFAULT 0,active INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS products(id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT NOT NULL,category_id INTEGER,description TEXT DEFAULT '',sale_price INTEGER NOT NULL,cost_price INTEGER DEFAULT 0,offer_price INTEGER,stock INTEGER DEFAULT 0,unit TEXT DEFAULT 'টি',image_url TEXT DEFAULT '',active INTEGER DEFAULT 1,is_sample INTEGER DEFAULT 0,variants TEXT DEFAULT '',created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS delivery_areas(id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT NOT NULL,charge INTEGER DEFAULT 0,min_order INTEGER DEFAULT 0,active INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS banners(id INTEGER PRIMARY KEY AUTOINCREMENT,title TEXT NOT NULL,subtitle TEXT DEFAULT '',image_url TEXT DEFAULT '',link TEXT DEFAULT '',sort INTEGER DEFAULT 0,active INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS suppliers(id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT NOT NULL,mobile TEXT DEFAULT '',address TEXT DEFAULT '',note TEXT DEFAULT '',due INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS orders(id INTEGER PRIMARY KEY AUTOINCREMENT,order_no TEXT UNIQUE NOT NULL,customer_name TEXT NOT NULL,mobile TEXT NOT NULL,address TEXT NOT NULL,area_id INTEGER,area_name TEXT DEFAULT '',notes TEXT DEFAULT '',payment_method TEXT NOT NULL,txn_id TEXT DEFAULT '',subtotal INTEGER NOT NULL,discount INTEGER NOT NULL,delivery_charge INTEGER NOT NULL,total INTEGER NOT NULL,status TEXT DEFAULT 'new',payment_status TEXT DEFAULT 'Pending',stock_deducted INTEGER DEFAULT 0,created_at TEXT DEFAULT CURRENT_TIMESTAMP,updated_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS order_items(id INTEGER PRIMARY KEY AUTOINCREMENT,order_id INTEGER NOT NULL,product_id INTEGER,product_name TEXT NOT NULL,unit TEXT DEFAULT '',variant_label TEXT DEFAULT '',qty INTEGER NOT NULL,unit_price INTEGER NOT NULL,cost_price INTEGER DEFAULT 0,line_total INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS complaints(id INTEGER PRIMARY KEY AUTOINCREMENT,complaint_no TEXT UNIQUE NOT NULL,name TEXT NOT NULL,mobile TEXT NOT NULL,order_no TEXT DEFAULT '',type TEXT DEFAULT 'অন্যান্য',message TEXT NOT NULL,status TEXT DEFAULT 'new',reply TEXT DEFAULT '',created_at TEXT DEFAULT CURRENT_TIMESTAMP,updated_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT);
CREATE TABLE IF NOT EXISTS admin_users(id INTEGER PRIMARY KEY AUTOINCREMENT,username TEXT UNIQUE NOT NULL,password_hash TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY,admin_id INTEGER NOT NULL,expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS audit_log(id INTEGER PRIMARY KEY AUTOINCREMENT,admin TEXT DEFAULT '',action TEXT NOT NULL,detail TEXT DEFAULT '',created_at TEXT DEFAULT CURRENT_TIMESTAMP);

-- ক্যাটাগরি (শুধু প্রথমবার)
INSERT INTO categories(name,sort) SELECT 'চাল ও আটা',1 WHERE NOT EXISTS(SELECT 1 FROM categories);
INSERT INTO categories(name,sort) SELECT 'ডাল ও মসলা',2 WHERE (SELECT COUNT(*) FROM categories)=1;
INSERT INTO categories(name,sort) SELECT 'তেল ও ঘি',3 WHERE (SELECT COUNT(*) FROM categories)=2;
INSERT INTO categories(name,sort) SELECT 'চিনি ও লবণ',4 WHERE (SELECT COUNT(*) FROM categories)=3;
INSERT INTO categories(name,sort) SELECT 'গ্যাস সিলিন্ডার',5 WHERE (SELECT COUNT(*) FROM categories)=4;
INSERT INTO categories(name,sort) SELECT 'নিত্যপ্রয়োজনীয়',6 WHERE (SELECT COUNT(*) FROM categories)=5;

-- ১২টি নমুনা পণ্য — দাম/স্টক নমুনা (is_sample=1), লাইভের আগে অ্যাডমিন প্যানেল থেকে আসল দাম বসাতে হবে।
-- শুধু products খালি থাকলেই বসবে।
INSERT INTO products(name,category_id,description,sale_price,cost_price,offer_price,stock,unit,is_sample)
SELECT 'মিনিকেট চাল ৫ কেজি',(SELECT id FROM categories WHERE name='চাল ও আটা'),'নমুনা পণ্য — আসল তথ্য অ্যাডমিন প্যানেল থেকে বসান।',380,340,NULL,50,'বস্তা',1
WHERE NOT EXISTS(SELECT 1 FROM products);
INSERT INTO products(name,category_id,description,sale_price,cost_price,offer_price,stock,unit,is_sample)
SELECT 'আটা ২ কেজি',(SELECT id FROM categories WHERE name='চাল ও আটা'),'নমুনা পণ্য — আসল তথ্য অ্যাডমিন প্যানেল থেকে বসান।',120,100,110,60,'প্যাকেট',1
WHERE (SELECT COUNT(*) FROM products)=1;
INSERT INTO products(name,category_id,description,sale_price,cost_price,offer_price,stock,unit,is_sample)
SELECT 'মসুর ডাল ১ কেজি',(SELECT id FROM categories WHERE name='ডাল ও মসলা'),'নমুনা পণ্য — আসল তথ্য অ্যাডমিন প্যানেল থেকে বসান।',140,115,NULL,40,'কেজি',1
WHERE (SELECT COUNT(*) FROM products)=2;
INSERT INTO products(name,category_id,description,sale_price,cost_price,offer_price,stock,unit,is_sample)
SELECT 'হলুদ গুঁড়া ২০০ গ্রাম',(SELECT id FROM categories WHERE name='ডাল ও মসলা'),'নমুনা পণ্য — আসল তথ্য অ্যাডমিন প্যানেল থেকে বসান।',90,65,NULL,80,'প্যাকেট',1
WHERE (SELECT COUNT(*) FROM products)=3;
INSERT INTO products(name,category_id,description,sale_price,cost_price,offer_price,stock,unit,is_sample)
SELECT 'সয়াবিন তেল ১ লিটার',(SELECT id FROM categories WHERE name='তেল ও ঘি'),'নমুনা পণ্য — আসল তথ্য অ্যাডমিন প্যানেল থেকে বসান।',195,175,185,45,'বোতল',1
WHERE (SELECT COUNT(*) FROM products)=4;
INSERT INTO products(name,category_id,description,sale_price,cost_price,offer_price,stock,unit,is_sample)
SELECT 'সরিষার তেল ৫০০ মিলি',(SELECT id FROM categories WHERE name='তেল ও ঘি'),'নমুনা পণ্য — আসল তথ্য অ্যাডমিন প্যানেল থেকে বসান।',160,130,NULL,30,'বোতল',1
WHERE (SELECT COUNT(*) FROM products)=5;
INSERT INTO products(name,category_id,description,sale_price,cost_price,offer_price,stock,unit,is_sample)
SELECT 'চিনি ১ কেজি',(SELECT id FROM categories WHERE name='চিনি ও লবণ'),'নমুনা পণ্য — আসল তথ্য অ্যাডমিন প্যানেল থেকে বসান।',125,105,NULL,70,'কেজি',1
WHERE (SELECT COUNT(*) FROM products)=6;
INSERT INTO products(name,category_id,description,sale_price,cost_price,offer_price,stock,unit,is_sample)
SELECT 'লবণ ১ কেজি',(SELECT id FROM categories WHERE name='চিনি ও লবণ'),'নমুনা পণ্য — আসল তথ্য অ্যাডমিন প্যানেল থেকে বসান।',45,32,NULL,100,'প্যাকেট',1
WHERE (SELECT COUNT(*) FROM products)=7;
INSERT INTO products(name,category_id,description,sale_price,cost_price,offer_price,stock,unit,is_sample)
SELECT 'গ্যাস সিলিন্ডার ১২ কেজি (রিফিল)',(SELECT id FROM categories WHERE name='গ্যাস সিলিন্ডার'),'নমুনা পণ্য — আসল তথ্য অ্যাডমিন প্যানেল থেকে বসান।',1450,1320,NULL,15,'টি',1
WHERE (SELECT COUNT(*) FROM products)=8;
INSERT INTO products(name,category_id,description,sale_price,cost_price,offer_price,stock,unit,is_sample)
SELECT 'ডিম ১ ডজন',(SELECT id FROM categories WHERE name='নিত্যপ্রয়োজনীয়'),'নমুনা পণ্য — আসল তথ্য অ্যাডমিন প্যানেল থেকে বসান।',150,125,NULL,35,'ডজন',1
WHERE (SELECT COUNT(*) FROM products)=9;
INSERT INTO products(name,category_id,description,sale_price,cost_price,offer_price,stock,unit,is_sample)
SELECT 'গুঁড়া দুধ ৫০০ গ্রাম',(SELECT id FROM categories WHERE name='নিত্যপ্রয়োজনীয়'),'নমুনা পণ্য — আসল তথ্য অ্যাডমিন প্যানেল থেকে বসান।',420,370,399,25,'প্যাকেট',1
WHERE (SELECT COUNT(*) FROM products)=10;
INSERT INTO products(name,category_id,description,sale_price,cost_price,offer_price,stock,unit,is_sample)
SELECT 'সাবান (গোসলের)',(SELECT id FROM categories WHERE name='নিত্যপ্রয়োজনীয়'),'নমুনা পণ্য — আসল তথ্য অ্যাডমিন প্যানেল থেকে বসান।',65,48,NULL,90,'টি',1
WHERE (SELECT COUNT(*) FROM products)=11;

INSERT INTO delivery_areas(name,charge,min_order)
SELECT 'আনসার রোড',0,0 WHERE NOT EXISTS(SELECT 1 FROM delivery_areas);

INSERT INTO banners(title,subtitle,sort)
SELECT 'ঘরে বসেই বাজার করুন!','মুদি জিনিস ও গ্যাস সিলিন্ডার — ফ্রী হোম ডেলিভারি (আনসার রোড)',1
WHERE NOT EXISTS(SELECT 1 FROM banners);
INSERT INTO banners(title,subtitle,sort)
SELECT 'আজকের অফার দেখুন','নির্বাচিত পণ্যে ছাড় — স্টক থাকা পর্যন্ত',2
WHERE (SELECT COUNT(*) FROM banners)=1;

INSERT OR IGNORE INTO settings(key,value) VALUES('announcement','ফ্রী হোম ডেলিভারি — আনসার রোড এলাকায়');

CREATE TABLE IF NOT EXISTS reviews(id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT NOT NULL,stars INTEGER NOT NULL,message TEXT NOT NULL,ip_hash TEXT DEFAULT '',created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS media_chunks(id TEXT NOT NULL,seq INTEGER NOT NULL,data TEXT NOT NULL,mime TEXT NOT NULL,total INTEGER NOT NULL,PRIMARY KEY(id,seq));

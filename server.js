const express = require('express');
const path = require('path');
const crypto = require('crypto');
const { Pool } = require('pg');

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '20kb' }));

const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const PORT = process.env.PORT || 3000;

/* ---------- Storage: Postgres when DATABASE_URL is set, memory otherwise (local testing) ---------- */
let pool = null;
const memory = [];
if (process.env.DATABASE_URL) {
  pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: process.env.PGSSL === 'off' ? false : { rejectUnauthorized: false } });
}
async function init() {
  if (!pool) return;
  await pool.query(`CREATE TABLE IF NOT EXISTS orders (
    id SERIAL PRIMARY KEY,
    ref TEXT UNIQUE NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    item_id TEXT NOT NULL,
    item_name TEXT NOT NULL,
    category TEXT,
    period TEXT NOT NULL,
    pickup DATE NOT NULL,
    return_by DATE NOT NULL,
    hub TEXT,
    name TEXT NOT NULL,
    email TEXT NOT NULL,
    faculty TEXT,
    year TEXT,
    note TEXT,
    rental INTEGER NOT NULL DEFAULT 0,
    deposit INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'new'
  )`);
}

const STATUSES = ['new', 'confirmed', 'picked up', 'returned', 'cancelled'];
const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const int = v => (Number.isFinite(+v) ? Math.max(0, Math.min(1e6, Math.round(+v))) : 0);
const isDate = v => /^\d{4}-\d{2}-\d{2}$/.test(v || '');

/* ---------- Simple rate limit for order submissions ---------- */
const hits = new Map();
function limited(ip) {
  const now = Date.now(), win = 10 * 60 * 1000;
  const list = (hits.get(ip) || []).filter(t => now - t < win);
  list.push(now); hits.set(ip, list);
  return list.length > 20;
}

/* ---------- Public: place an order ---------- */
app.post('/api/orders', async (req, res) => {
  try {
    if (limited(req.ip)) return res.status(429).json({ error: 'Too many requests. Please try again later.' });
    const b = req.body || {};
    const o = {
      item_id: str(b.item_id, 40), item_name: str(b.item_name, 120), category: str(b.category, 30),
      period: str(b.period, 30), pickup: str(b.pickup, 10), return_by: str(b.return_by, 10),
      hub: str(b.hub, 120), name: str(b.name, 100), email: str(b.email, 160),
      faculty: str(b.faculty, 60), year: str(b.year, 30), note: str(b.note, 1000),
      rental: int(b.rental), deposit: int(b.deposit)
    };
    if (!o.item_id || !o.item_name || !o.period || !isDate(o.pickup) || !isDate(o.return_by) || o.name.length < 2 || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(o.email)) {
      return res.status(400).json({ error: 'Some order details are missing or invalid.' });
    }
    o.ref = 'CK-' + crypto.randomBytes(3).toString('hex').toUpperCase();
    if (pool) {
      const cols = Object.keys(o);
      await pool.query(`INSERT INTO orders (${cols.join(',')}) VALUES (${cols.map((_, i) => '$' + (i + 1)).join(',')})`, cols.map(c => o[c]));
    } else {
      memory.unshift({ id: memory.length + 1, created_at: new Date().toISOString(), status: 'new', ...o });
    }
    res.json({ ref: o.ref });
  } catch (e) {
    console.error('order failed', e);
    res.status(500).json({ error: 'The order could not be saved. Please try again.' });
  }
});

/* ---------- Owner: password-protected ---------- */
function owner(req, res, next) {
  const key = req.get('x-owner-key') || '';
  if (!ADMIN_PASSWORD) return res.status(503).json({ error: 'Owner password is not set on the server.' });
  const a = Buffer.from(key), b = Buffer.from(ADMIN_PASSWORD);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return res.status(401).json({ error: 'Wrong password.' });
  next();
}
app.get('/api/owner/orders', owner, async (req, res) => {
  try {
    const rows = pool ? (await pool.query('SELECT * FROM orders ORDER BY created_at DESC LIMIT 2000')).rows : memory;
    res.json({ orders: rows });
  } catch (e) { console.error(e); res.status(500).json({ error: 'Could not load orders.' }); }
});
app.patch('/api/owner/orders/:ref', owner, async (req, res) => {
  const status = str((req.body || {}).status, 20);
  if (!STATUSES.includes(status)) return res.status(400).json({ error: 'Unknown status.' });
  try {
    if (pool) await pool.query('UPDATE orders SET status=$1 WHERE ref=$2', [status, req.params.ref]);
    else { const o = memory.find(x => x.ref === req.params.ref); if (o) o.status = status; }
    res.json({ ok: true });
  } catch (e) { console.error(e); res.status(500).json({ error: 'Could not update the order.' }); }
});

app.get('/owner', (req, res) => res.sendFile(path.join(__dirname, 'public', 'owner.html')));
app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'] }));

init().then(() => app.listen(PORT, () => console.log('CampusKit on port ' + PORT)))
  .catch(e => { console.error('database setup failed', e); process.exit(1); });

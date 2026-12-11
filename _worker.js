// CampusKit on Cloudflare Pages (advanced mode).
// Needs: a D1 database bound as DB, and a secret ADMIN_PASSWORD.
const STATUSES = ['new', 'confirmed', 'picked up', 'returned', 'cancelled'];
const COLS = ['ref', 'created_at', 'item_id', 'item_name', 'category', 'period', 'pickup', 'return_by', 'hub', 'name', 'email', 'faculty', 'year', 'note', 'rental', 'deposit', 'status'];

const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }
});
const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const int = v => (Number.isFinite(+v) ? Math.max(0, Math.min(1e6, Math.round(+v))) : 0);
const isDate = v => /^\d{4}-\d{2}-\d{2}$/.test(v || '');

let ready = false;
async function setup(db) {
  if (ready) return;
  await db.prepare(`CREATE TABLE IF NOT EXISTS orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ref TEXT UNIQUE NOT NULL, created_at TEXT NOT NULL,
    item_id TEXT NOT NULL, item_name TEXT NOT NULL, category TEXT,
    period TEXT NOT NULL, pickup TEXT NOT NULL, return_by TEXT NOT NULL, hub TEXT,
    name TEXT NOT NULL, email TEXT NOT NULL, faculty TEXT, year TEXT, note TEXT,
    rental INTEGER NOT NULL DEFAULT 0, deposit INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'new')`).run();
  ready = true;
}

function sameText(a, b) {
  const x = new TextEncoder().encode(a), y = new TextEncoder().encode(b);
  if (x.length !== y.length) return false;
  let d = 0; for (let i = 0; i < x.length; i++) d |= x[i] ^ y[i];
  return d === 0;
}

async function placeOrder(request, env) {
  let b; try { b = await request.json(); } catch { return json({ error: 'Invalid request.' }, 400); }
  const o = {
    item_id: str(b.item_id, 40), item_name: str(b.item_name, 120), category: str(b.category, 30),
    period: str(b.period, 30), pickup: str(b.pickup, 10), return_by: str(b.return_by, 10),
    hub: str(b.hub, 120), name: str(b.name, 100), email: str(b.email, 160),
    faculty: str(b.faculty, 60), year: str(b.year, 30), note: str(b.note, 1000),
    rental: int(b.rental), deposit: int(b.deposit)
  };
  if (!o.item_id || !o.item_name || !o.period || !isDate(o.pickup) || !isDate(o.return_by) || o.name.length < 2 || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(o.email)) {
    return json({ error: 'Some order details are missing or invalid.' }, 400);
  }
  const bytes = crypto.getRandomValues(new Uint8Array(3));
  o.ref = 'CK-' + [...bytes].map(x => x.toString(16).padStart(2, '0')).join('').toUpperCase();
  o.created_at = new Date().toISOString();
  o.status = 'new';
  await env.DB.prepare(`INSERT INTO orders (${COLS.join(',')}) VALUES (${COLS.map(() => '?').join(',')})`)
    .bind(...COLS.map(c => o[c])).run();
  return json({ ref: o.ref });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const p = url.pathname;
    if (!p.startsWith('/api/')) return env.ASSETS.fetch(request);
    if (!env.DB) return json({ error: 'The database is not connected yet.' }, 503);
    try {
      await setup(env.DB);
      if (p === '/api/orders' && request.method === 'POST') return await placeOrder(request, env);

      if (p.startsWith('/api/owner/')) {
        const pw = env.ADMIN_PASSWORD || '';
        if (!pw) return json({ error: 'Owner password is not set on the server.' }, 503);
        if (!sameText(request.headers.get('x-owner-key') || '', pw)) return json({ error: 'Wrong password.' }, 401);

        if (p === '/api/owner/orders' && request.method === 'GET') {
          const { results } = await env.DB.prepare('SELECT * FROM orders ORDER BY created_at DESC LIMIT 2000').all();
          return json({ orders: results });
        }
        const m = p.match(/^\/api\/owner\/orders\/([A-Za-z0-9-]+)$/);
        if (m && request.method === 'PATCH') {
          let b; try { b = await request.json(); } catch { b = {}; }
          const status = str(b.status, 20);
          if (!STATUSES.includes(status)) return json({ error: 'Unknown status.' }, 400);
          await env.DB.prepare('UPDATE orders SET status=? WHERE ref=?').bind(status, m[1]).run();
          return json({ ok: true });
        }
      }
      return json({ error: 'Not found.' }, 404);
    } catch (e) {
      console.error(e);
      return json({ error: 'Something went wrong. Please try again.' }, 500);
    }
  }
};

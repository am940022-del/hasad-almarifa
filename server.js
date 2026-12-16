'use strict';
// Hasad Al-Marifa competition server — no dependencies, Node 12+.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');

const ROOT = __dirname;
const DATA = process.env.HM_DATA || path.join(ROOT, 'data');
const PORT = +(process.env.PORT || 80);
fs.mkdirSync(DATA, { recursive: true });

// ---------- keys ----------
const KEYS_FILE = path.join(DATA, 'keys.json');
let keys;
try { keys = JSON.parse(fs.readFileSync(KEYS_FILE, 'utf8')); } catch (e) { keys = null; }
if (!keys || !keys.admin || !keys.grader) {
  const rnd = n => crypto.randomBytes(n).toString('base64').replace(/[^a-zA-Z0-9]/g, '').slice(0, n);
  keys = { admin: process.env.HM_ADMIN_PASS || rnd(10), grader: rnd(16) };
  fs.writeFileSync(KEYS_FILE, JSON.stringify(keys, null, 2), { mode: 0o600 });
}

// ---------- store ----------
const DB_FILE = path.join(DATA, 'db.json');
let db = {};
try { db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8')); } catch (e) { db = {}; }
let saveT = null;
function persist() {
  clearTimeout(saveT);
  saveT = setTimeout(() => {
    const tmp = DB_FILE + '.tmp';
    fs.writeFile(tmp, JSON.stringify(db), err => { if (!err) fs.rename(tmp, DB_FILE, () => {}); });
  }, 300);
}

const DEFAULT_Q = JSON.parse(fs.readFileSync(path.join(ROOT, 'questions.json'), 'utf8'));
// seed the staff roster once from the decrypted staff.json, if present
try {
  if (!db['config/staff']) {
    const list = JSON.parse(fs.readFileSync(path.join(ROOT, 'staff.json'), 'utf8'));
    if (Array.isArray(list) && list.length) { db['config/staff'] = { mode: 'names', list }; persist(); }
  }
} catch (e) { /* no roster file */ }
const PAGE = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
const STUB_Q = DEFAULT_Q.map((q, i) => ({ n: i + 1, q: '', o: ['', '', '', ''], a: 0, ref: '', sec: '' }));

// ---------- auth ----------
function cookies(req) {
  const out = {};
  (req.headers.cookie || '').split(';').forEach(c => { const i = c.indexOf('='); if (i > 0) out[c.slice(0, i).trim()] = decodeURIComponent(c.slice(i + 1).trim()); });
  return out;
}
const eq = (a, b) => { a = Buffer.from(String(a)); b = Buffer.from(String(b)); return a.length === b.length && crypto.timingSafeEqual(a, b); };
function roleOf(req) {
  const k = cookies(req).hk || '';
  if (k && eq(k, keys.admin)) return 'admin';
  if (k && eq(k, keys.grader)) return 'grader';
  return 'none';
}
const setKey = (res, k) => res.setHeader('Set-Cookie', 'hk=' + encodeURIComponent(k) + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + 60 * 60 * 24 * 60);

const validPath = p => typeof p === 'string' && /^(config\/(main|logo|draw|staff)|bank\/main|session\/(main|cmd)|results\/g\d{1,2})$/.test(p);
const canRead = (role, p) => role !== 'none' || !(p.startsWith('bank/') || p === 'config/draw' || p === 'config/staff');
const canWrite = (role, p) => role === 'admin' || (role === 'grader' && p.startsWith('results/'));

// ---------- live events ----------
const clients = new Set();
function broadcast(p, d) {
  for (const c of clients) {
    if (!canRead(c.role, p)) continue;
    c.res.write('data: ' + JSON.stringify({ p, d }) + '\n\n');
  }
}
setInterval(() => { for (const c of clients) c.res.write(': ping\n\n'); }, 25000);

// ---------- http ----------
function send(res, code, body, type, req) {
  let buf = Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
  const h = { 'Content-Type': type || 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
  if (req && buf.length > 1024 && /\bgzip\b/.test(req.headers['accept-encoding'] || '')) { buf = zlib.gzipSync(buf); h['Content-Encoding'] = 'gzip'; h.Vary = 'Accept-Encoding'; }
  res.writeHead(code, h);
  res.end(buf);
}
const STATIC = {};
[['/logo.webp', 'public/logo.webp', 'image/webp'], ['/vendor/jspdf.umd.min.js', 'public/vendor/jspdf.umd.min.js', 'application/javascript; charset=utf-8'], ['/vendor/qrcode.js', 'public/vendor/qrcode.js', 'application/javascript; charset=utf-8'], ['/vendor/xlsx.full.min.js', 'public/vendor/xlsx.full.min.js', 'application/javascript; charset=utf-8']].forEach(([u, f, ty]) => {
  const raw = fs.readFileSync(path.join(ROOT, f));
  STATIC[u] = { raw, gz: ty.startsWith('image') ? null : zlib.gzipSync(raw), ty };
});
fs.readdirSync(path.join(ROOT, 'public', 'fonts')).forEach(f => {
  if (/\.woff2$/.test(f)) STATIC['/fonts/' + f] = { raw: fs.readFileSync(path.join(ROOT, 'public', 'fonts', f)), gz: null, ty: 'font/woff2' };
});
function readBody(req, cb) {
  let n = 0; const parts = [];
  req.on('data', ch => { n += ch.length; if (n > 3e6) { req.destroy(); return; } parts.push(ch); });
  req.on('end', () => { try { cb(JSON.parse(Buffer.concat(parts).toString('utf8') || '{}')); } catch (e) { cb(null); } });
}
const page = role => PAGE.replace('"__HM_BANK__"', JSON.stringify(role === 'none' ? STUB_Q : DEFAULT_Q).replace(/</g, '\\u003c'));
const loginTries = new Map();

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  const role = roleOf(req);

  if (req.method === 'GET' && STATIC[p]) {
    const s = STATIC[p], gz = s.gz && /\bgzip\b/.test(req.headers['accept-encoding'] || '');
    const h = { 'Content-Type': s.ty, 'Cache-Control': 'public, max-age=86400' };
    if (gz) { h['Content-Encoding'] = 'gzip'; h.Vary = 'Accept-Encoding'; }
    res.writeHead(200, h); return res.end(gz ? s.gz : s.raw);
  }
  if (req.method === 'GET' && (p === '/solo' || p === '/solo/')) {
    const b = db['bank/main'] && Array.isArray(db['bank/main'].qs) && db['bank/main'].qs.length ? db['bank/main'].qs : DEFAULT_Q;
    return send(res, 200, PAGE.replace('"__HM_BANK__"', JSON.stringify(b).replace(/</g, '\\u003c')), 'text/html; charset=utf-8', req);
  }
  if (req.method === 'GET' && (p === '/' || p === '/index.html')) return send(res, 200, page(role), 'text/html; charset=utf-8', req);

  if (req.method === 'GET' && p.startsWith('/g/')) {
    const k = decodeURIComponent(p.slice(3));
    if (eq(k, keys.grader)) { if (role !== 'admin') setKey(res, k); res.writeHead(302, { Location: '/#grade' }); return res.end(); }
    return send(res, 404, '<meta charset="utf-8"><p style="font:20px sans-serif;text-align:center;margin-top:20vh">رابط التصحيح غير صحيح. اطلب الرابط من إدارة المسابقة.</p>', 'text/html; charset=utf-8');
  }

  if (req.method === 'GET' && p === '/api/me') {
    const out = { role };
    if (role === 'admin') out.grade = '/g/' + keys.grader;
    return send(res, 200, out);
  }

  if (req.method === 'POST' && p === '/api/login') {
    const ip = req.socket.remoteAddress || '';
    const t = loginTries.get(ip) || { n: 0, at: Date.now() };
    if (Date.now() - t.at > 10 * 60e3) { t.n = 0; t.at = Date.now(); }
    if (t.n >= 10) return send(res, 429, { error: 'too_many' });
    return readBody(req, b => {
      if (b && eq(b.pass || '', keys.admin)) { loginTries.delete(ip); setKey(res, keys.admin); return send(res, 200, { ok: true }); }
      t.n++; loginTries.set(ip, t); send(res, 401, { error: 'wrong' });
    });
  }

  if (req.method === 'POST' && p === '/api/logout') { res.setHeader('Set-Cookie', 'hk=; Path=/; Max-Age=0'); return send(res, 200, { ok: true }); }

  if (req.method === 'GET' && p === '/api/all') {
    const out = {};
    Object.keys(db).forEach(k => { if (canRead(role, k)) out[k] = db[k]; });
    return send(res, 200, out, null, req);
  }

  if (req.method === 'GET' && p === '/api/events') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.write('retry: 2000\n\n');
    const c = { res, role }; clients.add(c);
    req.on('close', () => clients.delete(c));
    return;
  }

  if (req.method === 'POST' && (p === '/api/set' || p === '/api/delete')) {
    return readBody(req, b => {
      if (!b || !validPath(b.path)) return send(res, 400, { error: 'bad_path' });
      if (!canWrite(role, b.path)) return send(res, 403, { error: 'forbidden' });
      if (p === '/api/set') {
        if (!b.data || typeof b.data !== 'object') return send(res, 400, { error: 'bad_data' });
        db[b.path] = b.data;
      } else delete db[b.path];
      persist();
      broadcast(b.path, p === '/api/set' ? b.data : null);
      send(res, 200, { ok: true });
    });
  }

  send(res, 404, { error: 'not_found' });
});

server.listen(PORT, () => {
  console.log('Hasad Al-Marifa running on port ' + PORT);
  console.log('Admin password: ' + keys.admin);
  console.log('Grader link path: /g/' + keys.grader);
});

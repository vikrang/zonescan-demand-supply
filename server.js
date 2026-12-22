// Zero-dependency server: static files + CORS-free proxy to Upstox API v2.
const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 5055;
const PUB = path.join(__dirname, 'public');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };

// Public Upstox instrument master (no token needed); cached on disk for a day.
const zlib = require('zlib');
const CACHE = path.join(__dirname, 'universe.json');
let universe = null;
async function loadUniverse() {
  if (fs.existsSync(CACHE) && Date.now() - fs.statSync(CACHE).mtimeMs < 864e5) return JSON.parse(fs.readFileSync(CACHE, 'utf8'));
  const r = await fetch('https://assets.upstox.com/market-quote/instruments/exchange/NSE.json.gz');
  if (!r.ok) throw new Error('Instrument master HTTP ' + r.status);
  const all = JSON.parse(zlib.gunzipSync(Buffer.from(await r.arrayBuffer())).toString());
  const list = all.filter(i => i.segment === 'NSE_EQ' && i.instrument_type === 'EQ')
    .map(i => ({ s: i.trading_symbol, n: i.name, k: i.instrument_key })).sort((a, b) => a.s.localeCompare(b.s));
  fs.writeFileSync(CACHE, JSON.stringify(list));
  return list;
}

const INDEX_FILES = ['nifty50', 'niftynext50', 'nifty100', 'nifty200', 'nifty500', 'niftymidcap100', 'niftymidcap150', 'niftysmallcap100', 'niftysmallcap250',
  'niftybank', 'niftyit', 'niftyfinance', 'niftyauto', 'niftypharma', 'niftyfmcg', 'niftymetal', 'niftyenergy', 'niftyrealty'];
const consCache = {};
async function loadConstituents(name) {
  if (!INDEX_FILES.includes(name)) throw new Error('Unknown index');
  const c = consCache[name]; if (c && Date.now() - c.t < 864e5) return c.v;
  const r = await fetch(`https://archives.nseindia.com/content/indices/ind_${name}list.csv`, { headers: { 'User-Agent': 'Mozilla/5.0' } });
  if (!r.ok) throw new Error('NSE constituents HTTP ' + r.status);
  const v = (await r.text()).split(/\r?\n/).slice(1).filter(Boolean).map(l => l.split(','))
    .filter(f => f.length >= 5).map(f => ({ s: f[2].trim(), n: f[0].trim(), k: 'NSE_EQ|' + f[4].trim() }));
  consCache[name] = { t: Date.now(), v }; return v;
}
http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/constituents') {
    try {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(await loadConstituents(url.searchParams.get('index'))));
    } catch (e) {
      res.writeHead(502, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: String(e) }));
    }
    return;
  }
  if (url.pathname === '/catalog') {
    try {
      const meta = JSON.parse(fs.readFileSync(path.join(__dirname, 'universe_meta.json'), 'utf8'));
      const eq = await loadUniverse();
      const bySym = new Map(eq.map(x => [x.s, x]));
      const indices = (meta.indices || []).map(it => ({
        s: it.label, n: 'Index · ' + (it.label || it.name), k: it.upstoxKey || ('NSE_INDEX|' + (it.name || it.label)), grp: 'Nifty 50 & Sub-Indices',
      }));
      const fno = (meta.fno || []).map(sym => {
        const hit = bySym.get(sym);
        return { s: sym, n: (hit ? hit.n : sym) + ' · F&O', k: hit ? hit.k : null, grp: 'F&O Stocks' };
      }).filter(x => x.k);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ indices, fno }));
    } catch (e) {
      res.writeHead(502, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: String(e) }));
    }
    return;
  }
  if (url.pathname === '/universe') {
    try {
      if (!universe) universe = await loadUniverse();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(universe));
    } catch (e) {
      res.writeHead(502, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: String(e) }));
    }
    return;
  }
  if (url.pathname.startsWith('/api/')) {
    const target = 'https://api.upstox.com/v2/' + url.pathname.slice(5) + url.search;
    try {
      const r = await fetch(target, {
        headers: { Accept: 'application/json', Authorization: 'Bearer ' + (req.headers['x-upstox-token'] || '') },
      });
      res.writeHead(r.status, { 'Content-Type': 'application/json' });
      res.end(await r.text());
    } catch (e) {
      res.writeHead(502, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'error', errors: [{ message: String(e) }] }));
    }
    return;
  }
  const file = path.join(PUB, url.pathname === '/' ? 'index.html' : path.normalize(url.pathname));
  if (!file.startsWith(PUB) || !fs.existsSync(file)) { res.writeHead(404); return res.end('Not found'); }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
  fs.createReadStream(file).pipe(res);
}).listen(PORT, () => console.log(`Demand/Supply Scanner -> http://localhost:${PORT}`));

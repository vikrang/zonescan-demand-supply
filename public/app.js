const { IST, TFS, TF_CODE, TF_NAME, ALL_TFS, DRAW_ORDER, MODES, aggregate, isLastForming, atrArr, detect, buildSeries, buildLadder, demoRaw, tickDemo, demoScanCandles } = DSEngine;
const $ = id => document.getElementById(id);
const INDEX0 = ['NIFTY 50', 'NSE_INDEX|Nifty 50'];

const CHART_SMALL_TFS = new Set(['1m', '5m', '15m', '30m', '75m']);
const CHART_NEAR_PCT = { '1m': 1.0, '5m': 1.5, '15m': 2.5, '30m': 3.0, '75m': 4.0 };
const CHART_MAX_SMALL_ZONES = 3;
function chartZoneBounds(z) {
  const vals = [z.low, z.high, z.bottom, z.top, z.proximal, z.distal].map(Number).filter(Number.isFinite);
  if (!vals.length) return null;
  return [Math.min(...vals), Math.max(...vals)];
}
function chartZoneDistPct(z, price) {
  const b = chartZoneBounds(z);
  if (!b || !(price > 0)) return Infinity;
  const d = price < b[0] ? b[0] - price : price > b[1] ? price - b[1] : 0;
  return d / price * 100;
}
function chartZoneTf(z) { return String(z.tf || z.zoneTf || z.timeframe || z.tfCode || ''); }
function chartZoneSide(z) {
  const s = String(z.kind || z.type || z.direction || 'demand').toLowerCase();
  return (s === 'demand' || s === 'd' || s.startsWith('dem')) ? 'demand' : 'supply';
}
// Per timeframe + side keep the nearest untested zone to price. Higher
// timeframes show only that nearest zone; intraday timeframes can show up to
// 3 zones when the extra zones are also near price.
function selectChartZones(zones, price, keepFn) {
  const list = (zones || []).filter(Boolean);
  if (!list.length) return [];
  const p = Number(price);
  if (!(p > 0)) return list;
  const groups = new Map();
  for (const z of list) {
    const key = chartZoneTf(z) + '|' + chartZoneSide(z);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(z);
  }
  const picked = [];
  for (const [key, arr] of groups) {
    const tf = key.slice(0, key.indexOf('|'));
    const sorted = arr.slice().sort((a, b) => chartZoneDistPct(a, p) - chartZoneDistPct(b, p));
    if (!CHART_SMALL_TFS.has(tf)) {
      picked.push(sorted[0]);
      continue;
    }
    const nearPct = CHART_NEAR_PCT[tf] ?? 2.5;
    const keep = [sorted[0]];
    for (let i = 1; i < sorted.length && keep.length < CHART_MAX_SMALL_ZONES; i++) {
      if (chartZoneDistPct(sorted[i], p) <= nearPct) keep.push(sorted[i]);
    }
    picked.push(...keep);
  }
  if (keepFn) for (const z of list) if (keepFn(z) && !picked.includes(z)) picked.push(z);
  return picked;
}
const st = { demo: true, tf: '15m', key: INDEX0[1], name: INDEX0[0], candles: [], zones: [], zonesByTf: {}, allZones: [], ladder: null, _times: [], timer: null, sel: null, pending: null, busy: false, lastLtp: null };

// ---------- chart ----------
const chart = LightweightCharts.createChart($('chart'), {
  layout: { background: { color: '#121826' }, textColor: '#9aa7c0' },
  grid: { vertLines: { color: '#1b2336' }, horzLines: { color: '#1b2336' } },
  rightPriceScale: { borderColor: '#232c40' },
  timeScale: { borderColor: '#232c40', timeVisible: true, secondsVisible: false },
  crosshair: { mode: 0 },
});
const series = chart.addCandlestickSeries({ upColor: '#22c55e', downColor: '#ef4444', borderVisible: false, wickUpColor: '#22c55e', wickDownColor: '#ef4444' });
const ov = $('ov'), octx = ov.getContext('2d');
function resize() {
  const w = $('chartwrap'); chart.resize(w.clientWidth, w.clientHeight);
  ov.width = w.clientWidth * devicePixelRatio; ov.height = w.clientHeight * devicePixelRatio; drawZones();
}
new ResizeObserver(resize).observe($('chartwrap'));
chart.timeScale().subscribeVisibleTimeRangeChange(drawZones);
chart.subscribeCrosshairMove(drawZones);

// Map any shifted epoch time to an x-coordinate on the active series.
function xOfTime(t) {
  const times = st._times || [];
  if (!times.length) return 0;
  const ts = chart.timeScale();
  if (t <= times[0]) { const x = ts.timeToCoordinate(times[0]); return x == null ? 0 : x; }
  const lastI = times.length - 1;
  if (t >= times[lastI]) { const x = ts.timeToCoordinate(times[lastI]); return x == null ? ($('chartwrap').clientWidth - 60) : x; }
  let lo = 0, hi = lastI;
  while (lo < hi - 1) { const mid = (lo + hi) >> 1; if (times[mid] <= t) lo = mid; else hi = mid; }
  const x1 = ts.timeToCoordinate(times[lo]), x2 = ts.timeToCoordinate(times[hi]);
  if (x1 == null || x2 == null) return 0;
  return x1 + (x2 - x1) * ((t - times[lo]) / ((times[hi] - times[lo]) || 1));
}

function drawZones() {
  const dpr = devicePixelRatio; octx.setTransform(dpr, 0, 0, dpr, 0, 0);
  octx.clearRect(0, 0, ov.width, ov.height);
  const W = $('chartwrap').clientWidth - 60;
  // Draw coarse HTF zones first (faint), then active TF zones on top, all serially labelled.
  const allCandidates = [];
  for (const tf of DRAW_ORDER) for (const z of (st.zonesByTf[tf] || [])) allCandidates.push(z);
  const cmp = Number(st.lastLtp || (st.candles.length ? st.candles[st.candles.length - 1].close : 0));
  const lpForKeep = st.ladder;
  const list = selectChartZones(
    allCandidates,
    cmp,
    (z) => Boolean((st.sel && st.sel.code === z.code && st.sel.tf === z.tf) ||
      (lpForKeep && lpForKeep.valid && lpForKeep.code === z.code && lpForKeep.zoneTf === z.tf))
  ).sort((a, b) => (a.tf === st.tf ? 1 : 0) - (b.tf === st.tf ? 1 : 0));
  for (const z of list) {
    const y1 = series.priceToCoordinate(z.proximal), y2 = series.priceToCoordinate(z.distal);
    if (y1 == null || y2 == null) continue;
    const active = z.tf === st.tf;
    let x1 = xOfTime(z.t0);
    if (x1 == null) x1 = 0;
    x1 = Math.max(0, x1);
    if (x1 > W) continue;
    const col = z.type === 'D' ? '34,197,94' : '239,68,68';
    const sel = st.sel && st.sel.code === z.code && st.sel.tf === z.tf;
    const a = active ? (sel ? .32 : z.pending ? .2 : .16) : (sel ? .16 : .085);
    octx.fillStyle = `rgba(${col},${a})`;
    const top = Math.min(y1, y2), h = Math.max(Math.abs(y2 - y1), 6);
    octx.fillRect(x1, top, Math.max(0, W - x1), h);
    octx.strokeStyle = `rgba(${col},${active ? .9 : .55})`;
    octx.lineWidth = sel ? 2 : (active ? 1 : .8);
    if (active && z.pending) octx.setLineDash([5, 3]); else if (!active) octx.setLineDash([4, 4]); else octx.setLineDash([]);
    octx.beginPath(); octx.moveTo(x1, y1); octx.lineTo(W, y1); octx.stroke();
    octx.beginPath(); octx.moveTo(x1, y2); octx.lineTo(W, y2); octx.stroke();
    octx.setLineDash([]);
    octx.fillStyle = `rgba(${col},${active ? 1 : .85})`;
    octx.font = active ? 'bold 10px Segoe UI' : 'bold 9px Segoe UI';
    const tag = active
      ? `${z.type === 'D' ? 'DEMAND' : 'SUPPLY'} ${z.code} ${z.pattern} · ${z.score}${z.pending ? ' · TESTING' : ''}`
      : `${z.code}${z.pending ? '·T' : ''}`;
    octx.fillText(tag, Math.max(x1, 0) + 4, active ? (z.type === 'D' ? top + h + 11 : top - 4) : (z.type === 'D' ? top + h + 9 : top - 3));
  }
  // Trade ladder levels: ENTRY / SL / T1 / T2
  const lp = st.ladder;
  if (lp && lp.valid) {
    const lines = [
      [lp.entry, `ENTRY ${lp.side} ${lp.code}`, '#3b82f6', false],
      [lp.stopLoss, 'SL', '#ef4444', false],
      [lp.target1, 'T1', '#22c55e', true],
      [lp.target2, 'T2', '#14b8a6', true],
    ];
    for (const [price, label, color, dash] of lines) {
      const y = series.priceToCoordinate(price);
      if (y == null) continue;
      octx.strokeStyle = color; octx.lineWidth = 1.4; octx.setLineDash(dash ? [6, 4] : []);
      octx.beginPath(); octx.moveTo(0, y); octx.lineTo(W, y); octx.stroke();
      octx.setLineDash([]);
      octx.font = 'bold 10px Segoe UI';
      const tw = octx.measureText(label).width;
      octx.fillStyle = 'rgba(10,14,22,.82)';
      octx.fillRect(W - tw - 42, y - 13, tw + 8, 12);
      octx.fillStyle = color;
      octx.fillText(label, W - tw - 38, y - 3);
    }
  }
}

// ---------- data ----------
async function api(path) {
  const r = await fetch('/api/' + path, { headers: { 'X-Upstox-Token': localStorage.upstoxToken || '' } });
  const j = await r.json();
  if (!r.ok || j.status === 'error') throw new Error(j.errors?.[0]?.message || ('HTTP ' + r.status));
  return j.data;
}
const toC = a => ({ time: Math.floor(Date.parse(a[0]) / 1000) + IST, open: a[1], high: a[2], low: a[3], close: a[4] });
const ymd = d => d.toISOString().slice(0, 10);

async function fetchDayChunk(key, from, to) {
  const d = await api(`historical-candle/${encodeURIComponent(key)}/day/${ymd(to)}/${ymd(from)}`);
  return (d.candles || []).map(toC).filter(x => Number.isFinite(x.time)).sort((a, b) => a.time - b.time);
}
async function loadDailyFull(key) {
  const now = new Date(), out = []; let stop = false;
  for (let back = 0; back < 26 && !stop; back += 5) {
    const endY = now.getUTCFullYear() - back, startY = endY - 4;
    const to = back === 0 ? now : new Date(Date.UTC(endY, 11, 31));
    const from = new Date(Date.UTC(Math.max(1997, startY), 0, 1));
    let c = [];
    try { c = await fetchDayChunk(key, from, to); } catch (e) { if (/401|token|unauthor/i.test(e.message)) throw e; }
    if (!c.length) { if (back >= 4) stop = true; else continue; }
    out.push(...c);
  }
  const m = new Map(); out.forEach(c => m.set(c.time, c));
  return [...m.values()].sort((a, b) => a.time - b.time);
}
async function fetchIntraday1m(key, days = 20) {
  const now = new Date(), from = new Date(now - days * 864e5);
  const [h, i] = await Promise.all([
    api(`historical-candle/${encodeURIComponent(key)}/1minute/${ymd(now)}/${ymd(from)}`).catch(() => ({ candles: [] })),
    api(`historical-candle/${encodeURIComponent(key)}/1minute/intraday`).catch(() => ({ candles: [] })),
  ]);
  const m = new Map();
  [...(h.candles || []), ...(i.candles || [])].map(toC).forEach(c => { if (Number.isFinite(c.time)) m.set(c.time, c); });
  return [...m.values()].sort((a, b) => a.time - b.time);
}
const rawCache = {};
async function loadLiveRaw(key) {
  const now = Date.now();
  const ent = rawCache[key] || (rawCache[key] = {});
  if (!ent.intraday || now - ent.intradayAt > 1200) { ent.intraday = await fetchIntraday1m(key, 20); ent.intradayAt = now; }
  if (!ent.daily || now - ent.dailyAt > 300000) {
    if (!ent.daily) ent.daily = await loadDailyFull(key);
    else {
      const recent = await fetchDayChunk(key, new Date(now - 10 * 864e5), new Date(now));
      if (recent.length) { const m = new Map(); ent.daily.forEach(c => m.set(c.time, c)); recent.forEach(c => m.set(c.time, c)); ent.daily = [...m.values()].sort((a, b) => a.time - b.time); }
    }
    ent.dailyAt = now;
  }
  return ent;
}
const demoCache = {};

// Keep today's daily/HTF bar live by folding intraday 1m candles into the daily series.
function withTodayDaily(raw) {
  const daily = raw.daily || [], intr = raw.intraday || [];
  if (!intr.length || !daily.length) return daily;
  const last = intr[intr.length - 1];
  const d = new Date(last.time * 1000);
  const dayStart = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) / 1000;
  let o = null, h = -Infinity, l = Infinity, c = null, n = 0;
  for (let i = intr.length - 1; i >= 0; i--) {
    const x = intr[i];
    const xd = new Date(x.time * 1000);
    const xDay = Date.UTC(xd.getUTCFullYear(), xd.getUTCMonth(), xd.getUTCDate()) / 1000;
    if (xDay !== dayStart) break;
    if (o == null || x.open < o) o = x.open;
    h = Math.max(h, x.high); l = Math.min(l, x.low); c = x.close; n++;
  }
  if (!n) return daily;
  const liveBar = { time: dayStart, open: o, high: h, low: l, close: c };
  const out = daily.slice();
  const lastD = out[out.length - 1];
  if (lastD && lastD.time === dayStart) out[out.length - 1] = liveBar;
  else if (!lastD || lastD.time < dayStart) out.push(liveBar);
  return out;
}

function applyLtp(dataByTf, ltp) {
  if (!(ltp > 0)) return;
  for (const tf of ALL_TFS) {
    const arr = dataByTf[tf];
    if (!arr || !arr.length) continue;
    if (!isLastForming(arr, tf)) continue;
    const l = arr[arr.length - 1];
    l.close = ltp; l.high = Math.max(l.high, ltp); l.low = Math.min(l.low, ltp);
  }
}

async function rebuild(keepRange, ltp) {
  let raw;
  if (st.demo) {
    raw = demoCache[st.key] || (demoCache[st.key] = demoRaw(st.key));
    tickDemo(raw);
  } else {
    raw = await loadLiveRaw(st.key);
  }
  const dataByTf = buildSeries({ intraday: raw.intraday, daily: st.demo ? raw.daily : withTodayDaily(raw) });
  if (!st.demo && ltp) applyLtp(dataByTf, ltp);
  const P = { leg: +$('pLeg').value, base: +$('pBase').value, max: +$('pMax').value, min: 0, fresh: false };
  const zonesByTf = {}, all = [];
  for (const tf of ALL_TFS) {
    const zs = detect(dataByTf[tf] || [], P, tf, st.demo ? { forming: true } : undefined);
    zonesByTf[tf] = zs; all.push(...zs);
  }
  st.zonesByTf = zonesByTf; st.allZones = all;
  st.candles = dataByTf[st.tf] || [];
  st._times = st.candles.map(c => c.time);
  st.zones = zonesByTf[st.tf] || [];
  const p = st.candles.length ? st.candles[st.candles.length - 1].close : 0;
  st.ladder = buildLadder(all, p, st.candles);
  series.setData(st.candles);
  if (!keepRange && st.candles.length) chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, st.candles.length - 120), to: st.candles.length + 8 });
  if (!(ltp > 0) && p) setPrice(p); else if (ltp > 0) setPrice(ltp);
  renderTables(p);
  drawZones();
}

async function pollLive() {
  const key = st.key;
  const raw = await loadLiveRaw(key);
  if (key !== st.key) return;
  let ltp = null;
  try {
    const q = await api('market-quote/ltp?instrument_key=' + encodeURIComponent(key));
    ltp = Object.values(q)[0]?.last_price || null;
  } catch { }
  if (key !== st.key) return;
  if (ltp) st.lastLtp = ltp;
  await rebuild(true, ltp || st.lastLtp);
  status('LIVE', 'live');
}

// ---------- rendering ----------
const fmt = v => Number(v).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
let lastPrice = null;
function setPrice(p) {
  const el = $('price'); el.textContent = fmt(p);
  el.style.color = lastPrice == null || p === lastPrice ? '' : p > lastPrice ? 'var(--g)' : 'var(--r)'; lastPrice = p;
  updateDist(p);
}
function dist(z, p) { return z.type === 'D' ? (p - z.proximal) / p * 100 : (z.proximal - p) / p * 100; }
function updateDist(p) {
  document.querySelectorAll('[data-z]').forEach(td => { const z = st.tableZones && st.tableZones[td.dataset.z]; if (z) td.textContent = dist(z, p).toFixed(2); });
}

function renderTables(p) {
  const order = z => (DRAW_ORDER.indexOf(z.tf) + 1) * 1000 + z.idx * (z.type === 'D' ? 1 : -1);
  const sorted = [...st.allZones].sort((a, b) => DRAW_ORDER.indexOf(a.tf) - DRAW_ORDER.indexOf(b.tf) || a.type.localeCompare(b.type) || String(a.code).localeCompare(String(b.code), undefined, { numeric: true }));
  st.tableZones = sorted;
  if (st.pending) {
    const m = sorted.find(z => z.tf === st.pending.tf && (z.code === st.pending.code || z.t0 === st.pending.t0));
    st.sel = m || null;
    if (m) {
      const idx = st._times.findIndex(t => t >= m.t0);
      const i0 = idx < 0 ? 0 : Math.max(0, idx - 20);
      chart.timeScale().setVisibleLogicalRange({ from: i0, to: Math.min(st._times.length + 8, i0 + 110) });
    }
    st.pending = null;
  }
  $('zcount').textContent = `${st.allZones.length} all-TF · ${st.zones.length} on ${st.tf}`;
  $('zbody').innerHTML = sorted.map((z, i) => `<tr data-i="${i}"><td><span class="pill ${z.type}">${z.type === 'D' ? 'DEMAND' : 'SUPPLY'}</span> <b>${z.code}</b>${z.pending ? ' <span style="color:var(--y)">·TESTING</span>' : ''}<br><span style="color:var(--mut);font-size:11px">${TF_NAME[z.tf] || z.tf} · ${z.pattern}${z.fresh ? ' ✦' : ''}</span></td>
    <td>${fmt(z.proximal)}</td><td>${fmt(z.distal)}</td><td data-z="${i}">${dist(z, p).toFixed(2)}</td>
    <td>${z.score} <span class="bar" style="width:${z.score * .3}px"></span></td></tr>`).join('') || '<tr><td colspan=5 style="color:var(--mut);padding:16px">No untested zones found.</td></tr>';
  document.querySelectorAll('#zbody tr[data-i]').forEach(tr => tr.onclick = () => {
    st.sel = st.tableZones[tr.dataset.i];
    const idx = st._times.findIndex(t => t >= st.sel.t0);
    const i0 = idx < 0 ? 0 : Math.max(0, idx - 20);
    chart.timeScale().setVisibleLogicalRange({ from: i0, to: Math.min(st._times.length + 8, i0 + 100) });
    drawZones();
  });
  plan(p);
  $('clock').textContent = 'Updated ' + new Date().toLocaleTimeString('en-IN');
}

function plan(p) {
  const M = MODES[st.mode];
  const A = atrArr(st.candles), atr = A.length ? A[A.length - 1] : 0;
  $('mname').textContent = `${M.label} · ${st.tf} · hold ${M.hold}`;
  const lp = st.ladder;
  let html = `<div style="padding:8px 12px;color:var(--mut)">ATR(14) ${fmt(atr || 0)} · <b style="color:var(--tx)">Untested zones across all TFs: ${st.allZones.length}</b></div>`;
  if (lp && lp.valid) {
    html += `<div class="note" style="border-top:0">${lp.side === 'BUY' ? '<b class="D">BUY</b>' : '<b class="S">SELL</b>'} ${lp.code} · ${TF_NAME[lp.zoneTf] || lp.zoneTf} ${lp.zonePattern}${lp.pending ? ' · TESTING' : ''} · ${lp.gapPct.toFixed(2)}% away${lp.ready ? ' · READY' : ''}</div>
    <table><thead><tr><th>Side / Zone</th><th>Entry</th><th>SL</th><th>T1</th><th>T2</th><th>R:R</th></tr></thead><tbody>
    <tr><td class="${lp.side === 'BUY' ? 'D' : 'S'}"><b>${lp.side}</b> ${lp.code}</td><td>${fmt(lp.entry)}</td><td>${fmt(lp.stopLoss)}</td><td>${fmt(lp.target1)}</td><td>${fmt(lp.target2)}</td><td>1:${lp.rr1.toFixed(1)} · 1:${lp.rr2.toFixed(1)}</td></tr></tbody></table>`;
  } else {
    html += `<div class="note">${(lp && lp.message) || 'No suitable tradeable zone found.'}</div>`;
  }
  html += `<div class="note">ENTRY / SL / T1 / T2 are drawn on the chart. Zone geometry only — not advice.</div>`;
  $('plan').innerHTML = html;
}

function setMode(m, restartNow = true) {
  const M = MODES[m]; st.mode = m; st.tf = M.tf; $('mode').value = m;
  $('pLeg').value = M.leg; $('pBase').value = M.base; $('pMax').value = M.max; $('pMin').value = M.min;
  [...$('tfs').children].forEach(b => b.classList.toggle('on', b.dataset.t === st.tf));
  localStorage.mode = m; if (restartNow) restart();
}
function setTheme(t) {
  document.documentElement.dataset.theme = t; localStorage.theme = t; $('theme').textContent = t === 'light' ? 'Dark' : 'Light';
  const L = t === 'light';
  chart.applyOptions({ layout: { background: { color: L ? '#ffffff' : '#121826' }, textColor: L ? '#4b5568' : '#9aa7c0' },
    grid: { vertLines: { color: L ? '#e9edf4' : '#1b2336' }, horzLines: { color: L ? '#e9edf4' : '#1b2336' } },
    rightPriceScale: { borderColor: L ? '#dde2ec' : '#232c40' }, timeScale: { borderColor: L ? '#dde2ec' : '#232c40' } });
}

// ---------- universe / catalog ----------
const DEMO_UNI = Array.from({ length: 120 }, (_, i) => ({ s: 'DEMO' + String(i + 1).padStart(3, '0'), n: 'Demo stock ' + (i + 1), k: 'DEMO|' + (i + 1) }));
let LIVE_UNI = [];
let CATALOG = { indices: [{ s: 'NIFTY 50', n: 'Index · NIFTY 50', k: 'NSE_INDEX|Nifty 50' }, { s: 'BANK NIFTY', n: 'Index · BANK NIFTY', k: 'NSE_INDEX|BANK NIFTY' }], fno: [] };
let FLAT = [];
function universe() {
  const seen = new Set(), out = [];
  for (const u of [...CATALOG.indices, ...CATALOG.fno, ...(st.demo ? DEMO_UNI : LIVE_UNI)]) {
    if (!u || !u.k || seen.has(u.s)) continue;
    seen.add(u.s); out.push(u);
  }
  return out;
}
function fillList() {
  $('symlist').innerHTML = universe().map(u => `<option value="${u.s}">${u.n}</option>`).join('');
  renderPick();
}
function renderPick() {
  FLAT = [...CATALOG.indices, ...CATALOG.fno];
  const nI = CATALOG.indices.length;
  $('pick').innerHTML = '<option value="">Nifty &amp; Sub-Indices / F&amp;O…</option>' +
    `<optgroup label="Nifty 50 & Sub-Indices (${nI})">` + CATALOG.indices.map((u, i) => `<option value="${i}">${u.s}</option>`).join('') + '</optgroup>' +
    `<optgroup label="F&O Stocks (${CATALOG.fno.length})">` + CATALOG.fno.map((u, i) => `<option value="${nI + i}">${u.s} — ${String(u.n || '').replace(/ · F&O$/, '')}</option>`).join('') + '</optgroup>';
}
async function loadCatalog() {
  try {
    const r = await fetch('/catalog'); const j = await r.json();
    if (j && j.indices && j.fno) { CATALOG = j; fillList(); }
  } catch { }
}
function findSym(t) {
  t = (t || '').trim(); const u = t.toUpperCase();
  return universe().find(x => x.s.toUpperCase() === u) || (t.includes('|') ? { s: t, k: t } : null);
}

// ---------- scan ----------
const sleep = ms => new Promise(r => setTimeout(r, ms));
let scanning = false;
async function loadScanCandles(key) {
  const tf = st.tf;
  if (TFS[tf] >= 1440) {
    if (tf === '1D' || tf === '1W') {
      const now = new Date(), f = new Date(now - 730 * 864e5);
      const d = await api(`historical-candle/${encodeURIComponent(key)}/day/${ymd(now)}/${ymd(f)}`);
      const day = (d.candles || []).map(toC).sort((a, b) => a.time - b.time);
      return tf === '1D' ? day : aggregate(day, tf);
    }
    const day = await loadDailyFull(key);
    return aggregate(day, tf);
  }
  const now = new Date(), f = new Date(now - 10 * 864e5);
  const [h, i] = await Promise.all([
    api(`historical-candle/${encodeURIComponent(key)}/1minute/${ymd(now)}/${ymd(f)}`).catch(() => ({ candles: [] })),
    api(`historical-candle/${encodeURIComponent(key)}/1minute/intraday`).catch(() => ({ candles: [] })),
  ]);
  const m = new Map();
  [...(h.candles || []), ...(i.candles || [])].map(toC).forEach(c => m.set(c.time, c));
  return aggregate([...m.values()].sort((a, b) => a.time - b.time), TFS[tf]);
}
async function fetchCandles(key) {
  if (st.demo) { await sleep(15); return demoScanCandles(key, st.tf); }
  try { return await loadScanCandles(key); } catch (e) { if (/429|rate|limit/i.test(e.message)) { await sleep(3000); return loadScanCandles(key); } throw e; }
}
async function scanAll() {
  let list;
  if ($('sUni').value === 'custom') {
    const want = $('sCustom').value.toUpperCase().split(/[\s,;]+/).filter(Boolean);
    list = want.map(w => universe().find(x => x.s === w)).filter(Boolean);
    if (!list.length) return alert('None of those symbols were found in the universe.');
  } else if (st.demo) list = DEMO_UNI;
  else {
    try {
      $('sstat').textContent = 'loading constituents…';
      const r = await fetch('/constituents?index=' + $('sUni').value); list = await r.json();
      if (!Array.isArray(list) || !list.length) throw new Error(list.error || 'empty');
    } catch (e) { $('sstat').textContent = 'idle'; return alert('Could not load index constituents: ' + e.message); }
  }
  const off = Math.max(0, +$('sOff').value || 0); list = list.slice(off, off + Math.max(1, +$('sMax').value || 300));
  const side = $('sSide').value, maxD = +$('sDist').value;
  const P = { leg: +$('pLeg').value, base: +$('pBase').value, max: +$('pMax').value, min: +$('sScore').value, fresh: $('sFresh').value === '1' };
  const hits = []; let done = 0, errs = 0; scanning = true;
  $('scan').disabled = true; $('sstop').disabled = false; $('sbody').innerHTML = '';
  const pace = TFS[st.tf] >= 1440 ? 280 : 550;
  for (const u of list) {
    if (!scanning) break;
    $('sstat').textContent = `${++done}/${list.length} · ${hits.length} found`; $('sprog').style.width = done / list.length * 100 + '%';
    try {
      const c = await fetchCandles(u.k);
      if (c.length < 30) continue;
      const p = c[c.length - 1].close;
      const z = detect(c, P, st.tf, st.demo ? { forming: true } : undefined)
        .filter(z => (side === 'B' || z.type === side) && dist(z, p) >= -0.3 && dist(z, p) <= maxD)
        .sort((a, b) => Math.abs(dist(a, p)) - Math.abs(dist(b, p)) || b.score - a.score)[0];
      if (z) { hits.push({ u, z, d: dist(z, p) }); hits.sort((a, b) => Math.abs(a.d) - Math.abs(b.d)); showHits(hits); }
    } catch (e) { errs++; if (/401|token|unauthor/i.test(e.message)) { alert('Upstox rejected the token: ' + e.message); break; } }
    if (!st.demo) await sleep(pace);
  }
  scanning = false; $('scan').disabled = false; $('sstop').disabled = true;
  $('sstat').textContent = `done · ${hits.length} found${errs ? ' · ' + errs + ' errors' : ''}`;
  if (!hits.length) $('sbody').innerHTML = '<tr><td colspan=5 style="color:var(--mut);padding:14px">No stocks met the criteria. Try a larger % distance or a lower min score.</td></tr>';
}
function showHits(hits) {
  $('sbody').innerHTML = hits.map((h, i) => `<tr data-h="${i}"><td><b>${h.u.s}</b></td><td><span class="pill ${h.z.type}">${h.z.type === 'D' ? 'DEMAND' : 'SUPPLY'}</span> <b>${h.z.code}</b> <span style="color:var(--mut)">${h.z.pattern}${h.z.pending ? ' ·T' : ''}</span></td><td>${fmt(h.z.proximal)}</td><td>${h.d.toFixed(2)}</td><td>${h.z.score}</td></tr>`).join('');
  document.querySelectorAll('#sbody tr[data-h]').forEach(tr => tr.onclick = () => {
    const h = hits[tr.dataset.h]; st.pending = { code: h.z.code, tf: st.tf, t0: h.z.t0 };
    $('sym').value = h.u.s; st.key = h.u.k; st.name = h.u.s; st.lastLtp = null; restart();
    document.querySelector('.toolbar').scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
}

// ---------- control ----------
function status(txt, cls = '') { const b = $('status'); b.textContent = txt; b.className = 'badge ' + cls; }
async function refresh(full) {
  if (st.busy) return;
  st.busy = true;
  try {
    if (st.demo) {
      status('DEMO');
      await rebuild(!full, null);
    } else {
      await pollLive();
    }
    if (full && st.candles.length) { chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, st.candles.length - 120), to: st.candles.length + 8 }); drawZones(); }
  } catch (e) { status(String(e.message || e).slice(0, 50), 'err'); }
  finally { st.busy = false; }
}
function restart(full = true) {
  clearInterval(st.timer);
  if (full) { st.candles = []; st.sel = null; }
  refresh(true).then(() => { st.timer = setInterval(() => refresh(false), Math.max(2, +$('pRef').value) * 1000); });
}
function changeSym() {
  const u = findSym($('sym').value); if (!u) return $('sym').select();
  if (u.k === st.key) return;
  st.key = u.k; st.name = u.s; st.pending = null; st.lastLtp = null; restart();
}
(async () => { try { LIVE_UNI = await (await fetch('/universe')).json(); if (!Array.isArray(LIVE_UNI)) LIVE_UNI = []; } catch { LIVE_UNI = []; } fillList(); })();
loadCatalog();
fillList();
$('sym').value = st.name; $('sym').onchange = changeSym;
$('pick').onchange = e => {
  const i = e.target.value; if (i === '') return; const u = FLAT[+i]; if (!u || !u.k) return; e.target.value = '';
  st.key = u.k; st.name = u.s; $('sym').value = u.s; st.pending = null; st.lastLtp = null; restart();
};
$('sUni').onchange = () => $('sCustomWrap').style.display = $('sUni').value === 'custom' ? '' : 'none';
$('sstop').onclick = () => { scanning = false; };
$('tfs').innerHTML = ALL_TFS.map(t => `<button data-t="${t}" class="${t === st.tf ? 'on' : ''}">${t}</button>`).join('');
$('mode').onchange = () => setMode($('mode').value);
$('theme').onclick = () => setTheme(document.documentElement.dataset.theme === 'light' ? 'dark' : 'light');
$('tfs').onclick = e => { const t = e.target.dataset.t; if (!t) return; st.tf = t; [...$('tfs').children].forEach(b => b.classList.toggle('on', b.dataset.t === t)); restart(); };
['pLeg', 'pBase', 'pMax', 'pMin', 'pFresh'].forEach(i => $(i).onchange = () => refresh(false));
$('pRef').onchange = () => restart(false);
$('connect').onclick = () => { const t = $('token').value.trim(); if (!t) return alert('Paste your Upstox access token first.'); localStorage.upstoxToken = t; st.demo = false; status('Connecting…'); fillList(); restart(); };
$('demo').onclick = () => { st.demo = true; status('DEMO'); fillList(); restart(); };
$('about').onclick = () => $('dlg').showModal();
$('scan').onclick = scanAll;
$('token').value = localStorage.upstoxToken || '';
if (localStorage.upstoxToken) { st.demo = false; status('Connecting…'); }
setTheme(localStorage.theme || 'dark');
resize(); setMode(localStorage.mode || 'short', false); restart();

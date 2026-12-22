// Shared Demand/Supply engine for ZoneScan.
// Rules:
//  - All timeframes (1Y, 6M, 1Q, 1M, 1W, 1D, 75m, 30m, 15m, 5m, 1m) are detected/drawn.
//  - Serial codes per timeframe + side (YDZ1, HYDZ1, QDZ1, MDZ1, WDZ1, DDZ1, 75mDZ1, 15mDZ1, 5mDZ1, ...SZ...).
//  - Untested zones are always returned. A closed candle of the zone's own TF touching proximal
//    or closing beyond distal deletes the zone. The forming candle touching/breaking marks it
//    pending ("Testing") and keeps it drawn until the next candle of that TF forms.
var DSEngine = (function () {
  const IST = 19800;
  const TFS = { '1m': 1, '5m': 5, '15m': 15, '30m': 30, '75m': 75, '1D': 1440, '1W': 10080, '1M': 43200, '1Q': 129600, '6M': 259200, '1Y': 525600 };
  const TF_CODE = { '1m': '1m', '5m': '5m', '15m': '15m', '30m': '30m', '75m': '75m', '1D': 'D', '1W': 'W', '1M': 'M', '1Q': 'Q', '6M': 'HY', '1Y': 'Y' };
  const TF_NAME = { '1m': '1-Min', '5m': '5-Min', '15m': '15-Min', '30m': '30-Min', '75m': '75-Min', '1D': 'Daily', '1W': 'Weekly', '1M': 'Monthly', '1Q': 'Quarterly', '6M': 'Half-Yearly', '1Y': 'Yearly' };
  const ALL_TFS = ['1m', '5m', '15m', '30m', '75m', '1D', '1W', '1M', '1Q', '6M', '1Y'];
  // Draw coarse (HTF) first, active/fine last.
  const DRAW_ORDER = ['1Y', '6M', '1Q', '1M', '1W', '1D', '75m', '30m', '15m', '5m', '1m'];
  const MODES = {
    intraday: { label: 'Intraday', tf: '5m', leg: 1.5, base: .8, max: 3, min: 55, hold: 'Same session' },
    short: { label: 'Short positional', tf: '30m', leg: 1.5, base: .8, max: 4, min: 55, hold: '2–5 days' },
    swing: { label: 'Swing', tf: '1D', leg: 1.5, base: .8, max: 4, min: 50, hold: 'Days to weeks' },
    long: { label: 'Long term', tf: '1W', leg: 1.3, base: .9, max: 5, min: 45, hold: 'Months to years' },
  };
  const isIntraday = tf => (TFS[tf] || 0) < 1440;
  const pad = n => String(n).padStart(2, '0');
  const uDate = t => new Date(t * 1000);

  function dayKey(t) { const d = uDate(t); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`; }
  function weekMonday(t) { const d = uDate(t); const dow = (d.getUTCDay() + 6) % 7; return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - dow) / 1000; }
  function monthStart(t) { const d = uDate(t); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) / 1000; }
  function quarterStart(t) { const d = uDate(t); return Date.UTC(d.getUTCFullYear(), Math.floor(d.getUTCMonth() / 3) * 3, 1) / 1000; }
  function halfStart(t) { const d = uDate(t); return Date.UTC(d.getUTCFullYear(), Math.floor(d.getUTCMonth() / 6) * 6, 1) / 1000; }
  function yearStart(t) { const d = uDate(t); return Date.UTC(d.getUTCFullYear(), 0, 1) / 1000; }

  function bucketStart(t, tf) {
    if (isIntraday(tf)) { const sec = TFS[tf] * 60; return t - (t % sec); }
    if (tf === '1D') return Math.floor(t / 86400) * 86400;
    if (tf === '1W') return weekMonday(t);
    if (tf === '1M') return monthStart(t);
    if (tf === '1Q') return quarterStart(t);
    if (tf === '6M') return halfStart(t);
    if (tf === '1Y') return yearStart(t);
    return t;
  }

  function aggregate(c, tf) {
    if (tf === '1m' || !c || !c.length) return c || [];
    const out = [];
    for (const x of c) {
      const b = bucketStart(x.time, tf);
      const l = out[out.length - 1];
      if (l && l.time === b) { l.high = Math.max(l.high, x.high); l.low = Math.min(l.low, x.low); l.close = x.close; }
      else out.push({ time: b, open: x.open, high: x.high, low: x.low, close: x.close });
    }
    return out;
  }

  function isLastForming(candles, tf, nowMs) {
    if (!candles || !candles.length) return false;
    const last = candles[candles.length - 1];
    const now = Math.floor((nowMs == null ? Date.now() : nowMs) / 1000) + IST;
    if (isIntraday(tf)) {
      if (dayKey(last.time) !== dayKey(now)) return false;
      const d = uDate(now); const nowMin = d.getUTCHours() * 60 + d.getUTCMinutes();
      if (nowMin < 555 || nowMin > 930) return false;
      return last.time >= bucketStart(now, tf) && last.time <= now + 60;
    }
    if (tf === '1D') { const d = uDate(now); return d.getUTCHours() * 60 + d.getUTCMinutes() >= 555 && dayKey(last.time) === dayKey(now); }
    if (tf === '1W') return weekMonday(last.time) === weekMonday(now);
    if (tf === '1M') return monthStart(last.time) === monthStart(now);
    if (tf === '1Q') return quarterStart(last.time) === quarterStart(now);
    if (tf === '6M') return halfStart(last.time) === halfStart(now);
    if (tf === '1Y') return yearStart(last.time) === yearStart(now);
    return false;
  }

  function atrArr(c, n = 14) {
    const a = []; let prev = null;
    for (let i = 0; i < c.length; i++) {
      const tr = i ? Math.max(c[i].high - c[i].low, Math.abs(c[i].high - c[i - 1].close), Math.abs(c[i].low - c[i - 1].close)) : c[i].high - c[i].low;
      prev = i < n ? (prev == null ? tr : (prev * i + tr) / (i + 1)) : (prev * (n - 1) + tr) / n;
      a.push(prev);
    }
    return a;
  }

  function detect(c, P, tf, opts) {
    P = P || {}; tf = tf || '1D'; opts = opts || {};
    if (!c || c.length < 6) return [];
    const par = { leg: P.leg == null ? 1.5 : +P.leg, base: P.base == null ? 0.8 : +P.base, max: P.max == null ? 4 : +P.max, min: P.min == null ? 0 : +P.min, fresh: Boolean(P.fresh) };
    const n = c.length;
    const forming = opts.forming === undefined ? isLastForming(c, tf) : Boolean(opts.forming);
    const closedEnd = forming ? n - 1 : n;
    if (closedEnd < 4) return [];
    const A = atrArr(c.slice(0, closedEnd));
    const zones = [];
    const startK = Math.max(3, Math.min(15, Math.floor(closedEnd / 3)));
    for (let k = startK; k < closedEnd; k++) {
      const lo = c[k], body = Math.abs(lo.close - lo.open), rng = (lo.high - lo.low) || 1e-9;
      const atr = A[k - 1]; if (!(atr > 0)) continue;
      if (body < par.leg * atr || body / rng < .6) continue;
      const dir = lo.close > lo.open ? 1 : -1;
      let j = k - 1, cnt = 0;
      while (j >= 0 && cnt < par.max && (c[j].high - c[j].low) <= par.base * A[j]) { j--; cnt++; }
      if (!cnt) continue;
      const base = c.slice(j + 1, k), li = c[j];
      if (!li || !base.length) continue;
      const liDir = li.close > li.open ? 1 : -1, liBody = Math.abs(li.close - li.open);
      const pattern = (liDir > 0 ? 'R' : 'D') + 'B' + (dir > 0 ? 'R' : 'D');
      const bt = Math.max(...base.map(x => Math.max(x.open, x.close))), bb = Math.min(...base.map(x => Math.min(x.open, x.close)));
      const z = dir > 0
        ? { type: 'D', proximal: bt, distal: Math.min(...base.map(x => x.low)) }
        : { type: 'S', proximal: bb, distal: Math.max(...base.map(x => x.high)) };
      // Own-TF closed candles: touch proximal OR close beyond distal => delete zone.
      let closedTested = false, broken = false;
      for (let m = k + 1; m < closedEnd; m++) {
        const x = c[m];
        const beyond = z.type === 'D' ? x.close < z.distal : x.close > z.distal;
        if (beyond) { broken = true; break; }
        const touch = z.type === 'D' ? x.low <= z.proximal : x.high >= z.proximal;
        if (touch) { closedTested = true; break; }
      }
      if (broken || closedTested) continue;
      // Forming candle of this TF: touch/break => pending Testing, still drawn until next candle forms.
      let pending = false;
      if (forming && closedEnd < n) {
        const fc = c[closedEnd];
        const fBreak = z.type === 'D' ? fc.close < z.distal : fc.close > z.distal;
        const fTouch = z.type === 'D' ? fc.low <= z.proximal : fc.high >= z.proximal;
        if (fBreak || fTouch) pending = true;
      }
      const fresh = !pending;
      const s1 = Math.min(40, (body / atr - par.leg) * 20 + 25), s2 = [0, 20, 16, 11, 6][cnt] ?? 3;
      const s3 = fresh ? 25 : 10, s4 = Math.min(15, liBody / atr * 8 * (liDir === dir ? 1 : .8));
      const score = Math.round(Math.max(0, Math.min(100, s1 + s2 + s3 + s4)));
      zones.push({ type: z.type, pattern, proximal: z.proximal, distal: z.distal, t0: base[0].time, idx: k, tf, tests: 0, fresh, pending, status: pending ? 'Testing' : 'Untested', score });
    }
    // Serial codes per timeframe + side: most recent zone = 1 (e.g. DDZ1, DDZ2, MDZ1...).
    const assign = (arr, letter) => arr.sort((a, b) => b.idx - a.idx).map((z, i) => Object.assign(z, { code: `${TF_CODE[tf] || tf}${letter}Z${i + 1}` }));
    const demand = assign(zones.filter(z => z.type === 'D'), 'D');
    const supply = assign(zones.filter(z => z.type === 'S'), 'S');
    const all = [...demand, ...supply].sort((a, b) => b.score - a.score || b.idx - a.idx);
    return all.filter(z => z.score >= par.min && (!par.fresh || z.fresh));
  }

  function buildSeries(raw) {
    const map = {};
    map['1m'] = raw.intraday || [];
    for (const tf of ['5m', '15m', '30m', '75m']) map[tf] = aggregate(map['1m'], tf);
    map['1D'] = raw.daily || [];
    for (const tf of ['1W', '1M', '1Q', '6M', '1Y']) map[tf] = aggregate(map['1D'], tf);
    return map;
  }

  function buildLadder(allZones, price, activeCandles) {
    const zones = allZones || [];
    if (!zones.length || !(price > 0)) return { valid: false, message: 'No untested zones available.' };
    const A = activeCandles && activeCandles.length ? atrArr(activeCandles) : [];
    const atr = A.length ? A[A.length - 1] : price * 0.005;
    const buf = Math.max(0.25 * (atr || price * 0.005), price * 0.0005);
    const tol = 0.002;
    const cands = [];
    for (const z of zones) {
      if (z.type === 'D') {
        if (!(z.distal <= price && z.proximal <= price * (1 + tol))) continue;
        cands.push({ z, side: 'BUY', gapPct: Math.max(0, (price - z.proximal) / price * 100) });
      } else {
        if (!(z.distal >= price && z.proximal >= price * (1 - tol))) continue;
        cands.push({ z, side: 'SELL', gapPct: Math.max(0, (z.proximal - price) / price * 100) });
      }
    }
    if (!cands.length) return { valid: false, message: 'No suitable untested/tradeable zone near price.' };
    cands.sort((a, b) => a.gapPct - b.gapPct || b.z.score - a.z.score || (a.side === 'BUY' ? -1 : 1));
    const pick = cands[0], z = pick.z, side = pick.side, long = side === 'BUY';
    const entry = z.proximal;
    const sl = long ? z.distal - buf : z.distal + buf;
    const risk = Math.abs(entry - sl) || price * 0.005;
    const opp = zones.filter(o => o.type !== z.type && o !== z).map(o => o.proximal)
      .filter(px => long ? px > entry + risk * 0.75 : px < entry - risk * 0.75)
      .sort((a, b) => Math.abs(a - entry) - Math.abs(b - entry));
    let t1, t2, src;
    if (opp.length) {
      t1 = opp[0];
      t2 = opp[1] != null ? opp[1] : (long ? entry + 3 * risk : entry - 3 * risk);
      src = 'OPPOSING_ZONE';
      if (Math.abs(t2 - entry) - Math.abs(t1 - entry) < risk * 0.5) t2 = long ? t1 + risk : t1 - risk;
    } else {
      t1 = long ? entry + 2 * risk : entry - 2 * risk;
      t2 = long ? entry + 3 * risk : entry - 3 * risk;
      src = 'R_MULTIPLE';
    }
    return {
      valid: true, side, zone: z, code: z.code, zoneTf: z.tf, zoneTfName: TF_NAME[z.tf] || z.tf, zonePattern: z.pattern,
      pending: Boolean(z.pending), entry, stopLoss: sl, stop: sl, target1: t1, target2: t2,
      rr1: Math.abs(t1 - entry) / risk, rr2: Math.abs(t2 - entry) / risk, gapPct: pick.gapPct,
      ready: pick.gapPct <= 0.75, targetSource: src,
    };
  }

  // ---------- demo data ----------
  function demoSeries(seed, n, mins, endShift) {
    let s = seed, rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
    let p = 1000 + (seed % 500);
    const step = mins * 60;
    const nowShift = Math.floor(Date.now() / 1000) + IST;
    const end = endShift != null ? endShift : Math.floor(nowShift / step) * step;
    let t = end - (n - 1) * step;
    const out = []; let trend = 0, lt = 0;
    for (let i = 0; i < n; i++) {
      if (lt-- <= 0) { trend = rnd() < .15 ? (rnd() < .5 ? 1 : -1) * (2 + rnd() * 2) : 0; lt = trend ? 1 + (rnd() * 2 | 0) : 4 + (rnd() * 8 | 0); }
      const vol = trend ? 1.2 : .35, o = p, c = o + (trend ? trend * (.6 + rnd() * .6) : (rnd() - .5) * vol) * (p * .002);
      out.push({ time: t, open: o, high: Math.max(o, c) + rnd() * vol * p * .0008, low: Math.min(o, c) - rnd() * vol * p * .0008, close: c });
      p = c; t += step;
    }
    return out;
  }

  function demoRaw(key) {
    const seed = [...key].reduce((a, c) => a + c.charCodeAt(0) * 7, 13);
    const nowShift = Math.floor(Date.now() / 1000) + IST;
    const intraday = demoSeries(seed, 360 * 12, 1, bucketStart(nowShift, '1m'));
    const daily = demoSeries(seed + 7, 7500, 1440, bucketStart(nowShift, '1D'));
    return { intraday, daily };
  }

  function tickDemo(raw) {
    for (const arr of [raw.intraday, raw.daily]) {
      if (!arr || !arr.length) continue;
      const l = arr[arr.length - 1];
      const nc = l.close * (1 + (Math.random() - .5) * .0015);
      l.close = nc; l.high = Math.max(l.high, nc); l.low = Math.min(l.low, nc);
    }
  }

  function demoScanCandles(key, tf) {
    const seed = [...key].reduce((a, c) => a + c.charCodeAt(0) * 7, 13);
    const nowShift = Math.floor(Date.now() / 1000) + IST;
    return demoSeries(seed, 600, TFS[tf] || 5, bucketStart(nowShift, tf || '5m'));
  }

  return {
    IST, TFS, TF_CODE, TF_NAME, ALL_TFS, DRAW_ORDER, MODES,
    isIntraday, bucketStart, aggregate, isLastForming, atrArr, detect, buildSeries, buildLadder,
    demoRaw, tickDemo, demoScanCandles, demoSeries,
  };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = DSEngine;
if (typeof window !== 'undefined') window.DSEngine = DSEngine;

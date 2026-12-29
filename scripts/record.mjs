// Saves each day's closing value to data/history.json. Runs from .github/workflows/daily.yml.
// Holdings and the Finnhub key are read from index.html, so there is one place to edit.
import fs from 'node:fs';

const FILE = 'data/history.json';
const html = fs.readFileSync('index.html', 'utf8');
const PORTFOLIOS = new Function(html.match(/const PORTFOLIOS = \[[\s\S]*?\n\];/)[0] + 'return PORTFOLIOS;')();
const KEY = process.env.FINNHUB_KEY || html.match(/EMBEDDED_API_KEY = '([^']+)'/)[1];
const sleep = ms => new Promise(r => setTimeout(r, ms));
const et = (t, o) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', ...o }).format(t);
const day = t => et(t, { year: 'numeric', month: '2-digit', day: '2-digit' });
const round = (n, d) => +n.toFixed(d);

async function api(path, params, tries = 4) {
  const r = await fetch(`https://finnhub.io/api/v1/${path}?${new URLSearchParams({ ...params, token: KEY })}`);
  if (r.status === 429 && tries) { await sleep(61000); return api(path, params, tries - 1); }
  if (!r.ok) throw new Error(`${path} ${params.symbol}: HTTP ${r.status}`);
  return r.json();
}
async function quote(symbol) {
  const q = await api('quote', { symbol });
  if (!q.c || !q.pc) throw new Error(`No price for ${symbol}`);
  await sleep(1200);
  return q;
}

const h = fs.existsSync(FILE) ? JSON.parse(fs.readFileSync(FILE)) : null;
const spy = await quote('SPY'), d = day(spy.t * 1000);
const [hh, mm] = et(Date.now(), { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).split(':').map(Number);
if (d === day(Date.now()) && hh * 60 + mm < 960) { console.log('Market still open, nothing saved'); process.exit(); }
if (h && h.last.d >= d) { console.log(`${d} is already saved`); process.exit(); }

const id = p => p.name.toLowerCase();
const now = Object.fromEntries(PORTFOLIOS.map(p => [id(p), Object.fromEntries(p.positions.map(x => [x.ticker, x.shares]))]));
const tickers = new Set([...Object.values(now), ...Object.values(h?.last.shares || {})].flatMap(Object.keys));
const q = { SPY: spy };
for (const t of tickers) q[t] ??= await quote(t);

let out = h;
if (!out) {
  // First run: start from the previous session's close so there is a line from day one
  const p = new Date(d + 'T12:00Z'); do p.setUTCDate(p.getUTCDate() - 1); while ([0, 6].includes(p.getUTCDay()));
  const base = p.toISOString().slice(0, 10);
  out = { portfolios: {}, last: { d: base, shares: now, prices: Object.fromEntries(Object.entries(q).map(([t, x]) => [t, x.pc])) } };
  for (const x of PORTFOLIOS) out.portfolios[id(x)] = [{ d: base, v: round(x.positions.reduce((a, y) => a + y.shares * q[y.ticker].pc, 0), 2), c: round(x.positions.reduce((a, y) => a + y.shares * y.tradePrice, 0), 2), i: 100, s: 100 }];
}
// Growth since the last saved day. A huge jump means a stock split, so use the day's own change instead.
const growth = t => { const r = q[t].c / out.last.prices[t]; return r > .55 && r < 1.8 ? r : q[t].c / q[t].pc; };
for (const p of PORTFOLIOS) {
  // "i" is an index of return on what was held, so buying, selling or editing holdings doesn't count as a gain or loss
  const list = out.portfolios[id(p)] ??= [], prev = list.at(-1), held = Object.entries(out.last.shares[id(p)] || {});
  const before = held.reduce((a, [t, n]) => a + n * out.last.prices[t], 0), after = held.reduce((a, [t, n]) => a + n * out.last.prices[t] * growth(t), 0);
  list.push({
    d, v: round(p.positions.reduce((a, y) => a + y.shares * q[y.ticker].c, 0), 2), c: round(p.positions.reduce((a, y) => a + y.shares * y.tradePrice, 0), 2),
    i: round(prev && before ? prev.i * after / before : 100, 4), s: round(prev ? prev.s * growth('SPY') : 100, 4),
  });
}
out.last = { d, shares: now, prices: Object.fromEntries(Object.entries(q).map(([t, x]) => [t, x.c])) };
if (out.dividendDates === undefined) {
  try { await api('stock/dividend', { symbol: [...tickers][0], from: d, to: d }); out.dividendDates = true; }
  catch (e) { out.dividendDates = false; console.log('Dividend dates not available:', e.message); }
}
fs.mkdirSync('data', { recursive: true });
fs.writeFileSync(FILE, JSON.stringify(out).replace(/\{"d"/g, '\n{"d"') + '\n');
console.log(`Saved ${d}`);

// Vendas do próprio jogador, lidas do log do Torn com a key que ele envia. A key NÃO é guardada.
const { httpErr } = require('./http');

const SELL = /^(item market|bazaar) sell( \((old|new|legacy)\))?$/i;
const MAX_PAGES = 5;

async function torn(path, key) {
  let j = null;
  try {
    const r = await fetch('https://api.torn.com/v2/' + path, { headers: { Authorization: 'ApiKey ' + key }, signal: AbortSignal.timeout(5000) });
    j = await r.json();
  } catch { /* tratado abaixo */ }
  if (!j) throw httpErr(502, 'torn_unavailable', 'Torn API did not answer. Try again in a minute.');
  if (j.error) {
    if (j.error.code === 16) throw httpErr(403, 'no_log_access', 'Your API key cannot read your log. Create the full key in Settings.');
    if ([5, 8, 9].includes(j.error.code)) throw httpErr(503, 'torn_busy', 'Torn API is busy. Try again in a minute.');
    throw httpErr(502, 'torn_error', 'Torn API error.');
  }
  return j;
}

/** Entradas do log desde segunda-feira -> { day, week } com { key, total, buyers }. */
function summarise(entries, now) {
  const start = new Date(now);
  start.setUTCHours(0, 0, 0, 0);
  const today = start.getTime() / 1000, dayKey = start.toISOString().slice(0, 10);
  start.setUTCDate(start.getUTCDate() - (start.getUTCDay() + 6) % 7);
  const monday = start.getTime() / 1000;
  const sum = (from, key) => {
    let total = 0;
    const buyers = new Set();
    for (const e of entries) {
      if (e.timestamp < from) continue;
      const d = e.data || {};
      const qty = Number((Array.isArray(d.items) ? d.items[0]?.qty : d.quantity) || 1);
      const value = Number(d.cost_total ?? (d.cost_each != null ? d.cost_each * qty : d.cost));
      if (value > 0) total += value;
      const buyer = Number(d.buyer?.id ?? d.buyer ?? d.buyer_id);
      if (buyer) buyers.add(buyer);
    }
    return { key, total, buyers: buyers.size };
  };
  return { day: sum(today, dayKey), week: sum(monday, start.toISOString().slice(0, 10)), monday };
}

async function readSales(key, now = Date.now()) {
  const types = await torn('torn/logtypes?comment=TornCheck', key);
  const src = types.logtypes || types;
  const list = Array.isArray(src) ? src.map((x) => [x.id, x.title]) : Object.entries(src);
  const ids = list.filter(([, title]) => SELL.test(String(title).trim())).map(([id]) => id).slice(0, 10);
  if (!ids.length) throw httpErr(502, 'torn_error', 'Torn API error.');
  const { monday } = summarise([], now);
  const seen = new Map();
  let to = '';
  for (let page = 0; page < MAX_PAGES; page++) {
    const res = await torn(`user/log?log=${ids.join(',')}&from=${monday}${to}&limit=100&comment=TornCheck`, key);
    const rows = Array.isArray(res.log) ? res.log : Object.entries(res.log || {}).map(([id, e]) => ({ id, ...e }));
    const before = seen.size;
    for (const e of rows) seen.set(String(e.id), e);
    if (rows.length < 100 || seen.size === before) break;
    to = '&to=' + Math.min(...rows.map((e) => e.timestamp));
  }
  const { day, week } = summarise([...seen.values()], now);
  return { day, week };
}

module.exports = { readSales, summarise };

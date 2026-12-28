// GET /api/item?itemId=123
// Carregado só quando o utilizador abre os detalhes de uma proposta. Devolve:
//   cheapest  as 5 listagens mais baratas AGORA (Item Market + Bazaars, já misturadas)
//   stock     unidades visíveis no Item Market (as 15 mais baratas que o bot recolhe)
//   sales     estimativa de vendas dos últimos 7 dias (unidades que saíram do Item Market, ver o bot)
// O conteúdo devolvido depende do plano (lib/plans.js): o corte é feito AQUI, no servidor.
// Lê só market_latest e market_sales (o utilizador Atlas precisa de "read" nestas duas coleções).
const { guard, send, httpErr } = require('../lib/http');
const { authenticate, accessOf, limit } = require('../lib/auth');
const { getDb } = require('../lib/mongo');
const { featuresOf, planOf, lockedFor, SALES_RANK } = require('../lib/plans');

const DAY = 86400000;
const TTL_MS = 30 * 1000;
const TOP = 5;
const SALES_DAYS = 7;
const MARKET_WINDOW = 15;               // o bot pede 15 listagens ao Item Market
const BAZ_MAX_AGE_MS = 60 * 60 * 1000;  // bazaars mais velhos que isto já não são fiáveis
const BAZ_MIN_RATIO = 0.25, BAZ_MAX_RATIO = 3; // mesmos limites do bot (descarta erros de digitação)

const SALES_DOS = [1, 3, 10, 30];  // dias que o stock visível demora a esgotar: <=1 muito rápido, <=3 rápido, <=10 normal, <=30 lento, resto quase parado
const SALES_LABELS = [['hi', 'Sells very fast'], ['hi', 'Sells fast'], ['mid', 'Sells steadily'], ['lo', 'Sells slowly']];
const SALES_EARLY_H = 12;          // com menos horas observadas a estimativa é preliminar

function salesLevel(perDay, units, obsH, stockUnits) {
  const early = !(obsH >= SALES_EARLY_H);
  if (perDay == null) return { k: 'none', t: 'Collecting data', early: true, dos: null };
  if (!(units > 0)) return early ? { k: 'none', t: 'No sales seen yet', early, dos: null } : { k: 'lo', t: 'Not selling', early, dos: null };
  const dos = stockUnits / perDay, i = SALES_DOS.findIndex((x) => dos <= x);
  const l = i >= 0 ? SALES_LABELS[i] : ['lo', 'Barely sells'];
  return { k: l[0], t: l[1], early, dos: Math.round(dos * 100) / 100 };
}

const cache = () => global.__tmcItem || (global.__tmcItem = new Map());
const median = (nums) => {
  const s = nums.slice().sort((a, b) => a - b), n = s.length;
  return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
};
const dayKey = (ms) => new Date(ms).toISOString().slice(0, 10);

async function build(itemId) {
  const db = await getDb();
  const now = Date.now();
  const since = Math.floor(now / DAY) * DAY - (SALES_DAYS - 1) * DAY;

  const [doc, sales] = await Promise.all([
    db.collection('market_latest').findOne({ itemId }, {
      projection: { _id: 0, 'market.name': 1, 'market.avg': 1, 'market.at': 1, 'market.listings': 1, 'bazaar.at': 1, 'bazaar.list': 1 },
    }),
    db.collection('market_sales').find({ itemId, day: { $gte: new Date(since) } }, { projection: { _id: 0, day: 1, units: 1, obsMs: 1 } }).toArray(),
  ]);
  if (!doc || !doc.market) return null;

  const m = doc.market;
  const marketList = (m.listings || []).filter((l) => l.price > 0 && l.amount > 0)
    .map((l) => ({ price: l.price, qty: l.amount, source: 'Market', at: m.at, link: l.link || null }));

  // Bazaars: mesmo filtro de plausibilidade do bot, ancorado no preço central do Item Market.
  const head = marketList.slice().sort((a, b) => a.price - b.price).slice(0, 12).map((l) => l.price);
  const anchor = head.length >= 3 ? median(head) : (Number(m.avg) || 0);
  const baz = doc.bazaar && now - doc.bazaar.at <= BAZ_MAX_AGE_MS ? doc.bazaar : null;
  const bazList = baz && anchor ? (baz.list || [])
    .filter((l) => l.price >= anchor * BAZ_MIN_RATIO && l.price <= anchor * BAZ_MAX_RATIO && l.price > 0 && l.amount > 0)
    .map((l) => ({
      price: l.price, qty: l.amount, source: 'Bazaar', who: l.who ? String(l.who).slice(0, 80) : null,
      at: l.seen ? Math.round(l.seen * 1000) : baz.at, link: l.link || null,
    })) : [];

  const all = marketList.concat(bazList).sort((a, b) => a.price - b.price || b.qty - a.qty);
  const cheapest = all.slice(0, TOP);
  // Stock por preço para o gráfico: [preço, unidades, 1 se Bazaar]. Sem vendedores nem links.
  const book = all.slice(0, 60).map((l) => [l.price, l.qty, l.source === 'Bazaar' ? 1 : 0]);

  // Vendas: um documento por dia (UTC). Os dias sem recolha ficam a 0 horas observadas.
  const byDay = new Map(sales.map((s) => [dayKey(new Date(s.day).getTime()), s]));
  const days = [];
  let units = 0, obsMs = 0;
  for (let i = 0; i < SALES_DAYS; i++) {
    const d = dayKey(since + i * DAY), s = byDay.get(d);
    const u = s ? Number(s.units) || 0 : 0, o = s ? Number(s.obsMs) || 0 : 0;
    days.push({ d, units: u, obsH: Math.round(o / 36000) / 100 });
    units += u; obsMs += o;
  }
  const obsH = obsMs / 3600000;

  const stockUnits = marketList.reduce((n, l) => n + l.qty, 0);
  const perDay = obsH >= 1 ? Math.round((units / obsH) * 24 * 10) / 10 : null; // ritmo médio por dia, sobre as horas realmente observadas
  const level = salesLevel(perDay, units, obsH, stockUnits);

  return {
    itemId, name: m.name, avg: Number(m.avg) || 0,
    marketAt: m.at, bazAt: baz ? baz.at : null,
    cheapest, book,
    stock: { units: stockUnits, listings: marketList.length, capped: marketList.length >= MARKET_WINDOW },
    sales: { days, units, obsH: Math.round(obsH * 10) / 10, perDay, level: { k: level.k, t: level.t, early: level.early }, stockDays: level.dos },
  };
}

/** Corta a resposta ao que o plano pode ver. O que não sai daqui nunca chega ao utilizador. */
function shape(d, plan) {
  const f = featuresOf(plan);
  const cheapest = d.cheapest.slice(0, f.cheapest).map((r) => {
    const o = { price: r.price, qty: r.qty, source: r.source, at: r.at };
    if (f.sellers && r.who) o.who = r.who;
    if (f.links && r.link) o.link = r.link;
    return o;
  });
  const rank = SALES_RANK[f.sales];
  const sales = { level: d.sales.level };
  if (rank >= SALES_RANK.numbers) Object.assign(sales, { perDay: d.sales.perDay, units: d.sales.units, obsH: d.sales.obsH, stockDays: d.sales.stockDays });
  if (rank >= SALES_RANK.full) sales.days = d.sales.days;
  const out = {
    itemId: d.itemId, name: d.name, avg: d.avg, marketAt: d.marketAt, bazAt: d.bazAt,
    cheapest, sales,
    access: { plan: planOf(plan), shown: cheapest.length, total: d.cheapest.length, locked: lockedFor(plan, d.cheapest.length) },
  };
  if (rank >= SALES_RANK.numbers) out.stock = d.stock;
  if (f.cheapest >= TOP) out.book = d.book; // Economy e Prime
  return out;
}

module.exports = guard(async (req, res) => {
  const who = await authenticate(req);
  limit(who.tornId, 15);
  const acc = await accessOf(who.tornId);
  if (!acc) throw httpErr(403, 'not_linked', 'Link your Torn ID in the Discord server first.');

  const itemId = Number(new URL(req.url, 'http://x').searchParams.get('itemId'));
  if (!Number.isSafeInteger(itemId) || itemId <= 0) throw httpErr(400, 'bad_item', 'A valid itemId is required.');

  const c = cache(), now = Date.now(), hit = c.get(itemId);
  let data;
  if (hit && now - hit.at < TTL_MS) data = hit.data;
  else {
    data = await build(itemId);
    c.set(itemId, { at: now, data });
    if (c.size > 300) {
      for (const [k, v] of c) if (now - v.at > TTL_MS) c.delete(k);
      while (c.size > 300) c.delete(c.keys().next().value);
    }
  }
  if (!data) throw httpErr(404, 'item_not_found', 'No market data for this item yet.');

  send(res, 200, { ...shape(data, acc.plan), token: who.token, tokenExp: who.tokenExp });
});

// Aula diária: trends (market_snapshots, dias fechados), vendas (market_sales) e walls (market_latest). O mercado do dia fica em app_lessons.
const { httpErr } = require('./http');
const BANK = require('./questions');
const SCORE = require('./score-questions');
const DAY = 86400000, ROUNDS = 6;
const rnd = (n) => Math.floor(Math.random() * n);
const mix = (a) => a.map((x) => [Math.random(), x]).sort((x, y) => x[0] - y[0]).map((p) => p[1]);
const money = (n) => '$' + Math.round(n).toLocaleString('en-US');
const dayOf = (ms = Date.now()) => new Date(ms).toISOString().slice(0, 10);

// Só entram itens com vendas observadas nos últimos 7 dias (market_sales, o mesmo que /api/item usa).
const MIN_ITEMS = 12, MIN_UNITS = 5, MIN_PER_DAY = 2, MIN_OBS_H = 6;

// Primeira "wall" do Item Market: mesmas regras do gráfico do userscript.
function wallOf(listings) {
  const by = new Map();
  for (const l of listings || []) if (l.price > 0 && l.amount > 0) by.set(l.price, (by.get(l.price) || 0) + l.amount);
  const lv = [...by].sort((a, b) => a[0] - b[0]);
  if (lv.length < 3) return null;
  const q = lv.map((l) => l[1]).sort((a, b) => a - b), at = Math.max(10, 3 * q[Math.floor(q.length / 2)]);
  const i = lv.findIndex((l) => l[1] >= at);
  if (i < 1 || lv[i][0] > lv[0][0] * 1.5 || lv[i][0] - lv[i - 1][0] < 2) return null;
  const from = Math.max(0, i - 3), book = lv.slice(from, i + 2);
  return { book, price: lv[i][0], qty: lv[i][1], full: from === 0 };
}

const BUDGET_MS = 8000; // o script desiste aos 15 s

const CANDIDATES = 48; // os que mais vendem

// Média por dia (UTC) das amostras de um item.
function daily(id, snaps) {
  const days = new Map();
  let n = null;
  for (const x of snaps) {
    if (!(x.averagePrice > 0)) continue;
    const d = dayOf(x.collectedAt.getTime()), t = days.get(d) || [0, 0];
    days.set(d, [t[0] + x.averagePrice, t[1] + 1]);
    n = x.itemName || n;
  }
  return { _id: id, n, h: [...days.values()].map(([sum, count]) => sum / count), last: [...days.keys()].pop() || null };
}

let memo = null;
async function market(db, budgetMs = BUDGET_MS) {
  const day = dayOf(), today = Date.parse(day);
  if (memo?.day === day) return memo.items;
  const col = db.collection('app_lessons');
  let items = (await col.findOne({ _id: 'market3:' + day }))?.items;
  if (!items) {
    const sold = await db.collection('market_sales').aggregate([
      { $match: { day: { $gte: new Date(today - 7 * DAY) } } },
      { $group: { _id: '$itemId', units: { $sum: '$units' }, obsMs: { $sum: '$obsMs' } } },
    ]).toArray();
    const rates = new Map(sold.filter((r) => r.units >= MIN_UNITS && r.obsMs >= MIN_OBS_H * 3600000)
      .map((r) => [r._id, r.units / r.obsMs * DAY]).filter(([, v]) => v >= MIN_PER_DAY));
    const ids = [...rates].sort((a, b) => b[1] - a[1]).slice(0, CANDIDATES).map(([id]) => id);
    // Um item de cada vez, com a mesma consulta (e índice) do /api/history. Cada item fica guardado:
    // se o pedido não chegar ao fim, o seguinte continua daqui.
    const started = Date.now(), rows = [];
    let next = 0, missing = 0;
    const worker = async () => {
      while (next < ids.length) {
        const id = ids[next++], _id = `item1:${day}:${id}`;
        let row = (await col.findOne({ _id }))?.row;
        if (!row) {
          if (Date.now() - started > budgetMs) { missing++; continue; }
          const snaps = await db.collection('market_snapshots').find(
            { itemId: id, collectedAt: { $gte: new Date(today - 14 * DAY), $lt: new Date(today) } },
            { projection: { _id: 0, itemName: 1, collectedAt: 1, averagePrice: 1 } },
          ).sort({ collectedAt: 1 }).toArray();
          row = daily(id, snaps);
          await col.updateOne({ _id }, { $set: { row } }, { upsert: true });
        }
        rows.push(row);
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    if (missing) throw httpErr(503, 'preparing', 'Preparing today\u2019s lesson. Try again in a few seconds.');
    const latest = await db.collection('market_latest').find({ itemId: { $in: ids } }, { projection: { _id: 0, itemId: 1, 'market.listings': 1 } }).toArray();
    const walls = new Map(latest.map((d) => [d.itemId, wallOf(d.market?.listings)]));
    items = rows.filter((r) => r.n && r.last === dayOf(today - DAY) && r.h.length >= 7 && r.h.every((v) => v > 0))
      .map((r) => { const h = r.h.map(Math.round); return { n: r.n, h, p: h[h.length - 1], rate: Math.round(rates.get(r._id) * 10) / 10, wall: walls.get(r._id) || null }; });
    if (items.length >= MIN_ITEMS) await col.updateOne({ _id: 'market3:' + day }, { $set: { items } }, { upsert: true });
  }
  if (items.length >= MIN_ITEMS) memo = { day, items };
  return items;
}

const plain = ({ n, h, p, rate }) => ({ n, h, p, rate });
const sold = (x) => `${Math.round(x.rate)} sold/day`;

// k itens ao acaso em que cada vizinho na ordem difere o suficiente (sem empates) mas não de forma gritante.
function spread(items, used, k, value, apart) {
  for (const pool of [items.filter((x) => !used.has(x.n)), items]) {
    if (pool.length < k) continue;
    for (let t = 0; t < 600; t++) {
      const set = mix(pool).slice(0, k).sort((a, b) => value(b) - value(a));
      if (set.every((x, i) => !i || apart(value(set[i - 1]), value(x)))) {
        set.forEach((x) => used.add(x.n));
        return set;
      }
    }
  }
  return null;
}
const ratio = (min, max) => (a, b) => b > 0 && a / b >= min && a / b <= max;

// Pergunta de ordenar: "set" já vem do maior para o menor. w = índices das opções pela ordem certa.
function order(q, hint, set, value, detail, why) {
  const shown = mix(set);
  return { type: 'order', q, hint, o: shown.map((x) => x.n), d: detail ? shown.map(detail) : null,
    w: set.map((x) => shown.indexOf(x)), v: shown.map(value), why, s: shown.map(plain) };
}
function choice(q, options, why, items, extra = {}) {
  const o = mix(options);
  return { q, o, w: o.indexOf(options[0]), why, s: items.map(plain), ...extra };
}

const gain = (x) => x.h[x.h.length - 1] / x.h[0] - 1;
const avg = (x) => x.h.reduce((a, b) => a + b, 0) / x.h.length;
const swing = (x) => (Math.max(...x.h) - Math.min(...x.h)) / avg(x);
const pc = (v) => (v > 0 ? '+' : '') + (v * 100).toFixed(1) + '%';

// Opções sempre pela mesma ordem (a dos gráficos, ou uma escala fixa); right = índice da certa.
const fixed = (q, o, right, why, items) => ({ q, o, w: right, why, s: items.map(plain), charts: true });

// 2 ou 3 gráficos: a opção n é sempre o gráfico n, antes e depois de responder.
const COMPARE = [
  { q: 'Which one rose the most over this period?', value: gain, apart: (a, b) => a - b > 0.05, ok: (top) => top > 0.04,
    why: (set) => `${set.map((x) => `${x.n} ${pc(gain(x))}`).join(', ')}. The percentage matters, not the price tag. A rise earns more 7d trend points.` },
  { q: 'Which one is losing value the fastest?', value: (x) => -gain(x), apart: (a, b) => a - b > 0.05, ok: (top) => top > 0.04,
    why: (set) => `${set.map((x) => `${x.n} ${pc(gain(x))}`).join(', ')}. A falling price can turn a good offer into a loss before you sell.` },
  { q: 'Which price has been the steadiest?', value: (x) => -swing(x), apart: (a, b) => a - b > 0.04, ok: () => true,
    why: (set) => `Gap between highest and lowest: ${set.map((x) => `${x.n} ${(swing(x) * 100).toFixed(1)}%`).join(', ')}. Steady prices earn more Stability points.` },
];
function compare(items, used) {
  for (const k of mix([2, 3])) {
    for (const t of mix(COMPARE)) {
      const set = spread(items, used, k, t.value, t.apart);
      if (!set || !t.ok(t.value(set[0]))) continue;
      const shown = mix(set);
      return fixed(t.q, shown.map((x) => x.n), shown.indexOf(set[0]), t.why(shown), shown);
    }
  }
  return null;
}

// Um gráfico: tendência ou posição face à média. Escala sempre pela mesma ordem.
const TREND = ['Rising', 'Sideways', 'Falling'], VS = ['Above its average', 'About on its average', 'Below its average'];
const band = (v, big, small) => (v > big ? 0 : v < -big ? 2 : Math.abs(v) < small ? 1 : -1);
const SINGLE = [
  { test: (x) => band(gain(x), 0.05, 0.015), q: (x) => `What is ${x.n} doing over this period?`, o: TREND,
    why: (x, i) => `From ${money(x.h[0])} to ${money(x.h[x.h.length - 1])} (${pc(gain(x))}). ${['A rise forgives a slower sale, but do not chase the top.', 'Sideways: buy under the average and sell near it.', 'In a falling market, sell fast or skip it.'][i]}` },
  { test: (x) => band(x.h[x.h.length - 1] / avg(x) - 1, 0.03, 0.01), q: (x) => `Where did ${x.n} end against the dashed average?`, o: VS,
    why: (x, i) => `Latest ${money(x.h[x.h.length - 1])}, average ${money(avg(x))} (${pc(x.h[x.h.length - 1] / avg(x) - 1)}). ${['Above the average favours selling over buying.', 'Near the average there is no discount from the trend itself.', 'Below the average is only a bargain if the price is not still falling.'][i]}` },
];
function single(items, used) {
  for (const t of mix(SINGLE)) {
    const want = rnd(3), free = items.filter((x) => !used.has(x.n) && t.test(x) >= 0);
    const pool = free.filter((x) => t.test(x) === want);
    const x = mix(pool.length ? pool : free)[0];
    if (!x) continue;
    used.add(x.n);
    return fixed(t.q(x), t.o, t.test(x), t.why(x, t.test(x)), [x]);
  }
  return null;
}

const MAKERS = {
  price(items, used) {
    const set = spread(items, used, 4, (x) => x.p, ratio(1.2, 5));
    return set && order('Order by price', 'Yesterday\u2019s average. Tap from most expensive to cheapest.', set, (x) => money(x.p), null,
      'These are yesterday\u2019s average prices. Knowing them is how you spot a cheap listing.');
  },
  rate(items, used) {
    const set = spread(items, used, 3, (x) => x.rate, ratio(1.5, 8));
    return set && order('Order by how fast they sell', 'Sales of the last 7 days. Tap from fastest to slowest.', set, sold, null,
      'Sales observed over the last 7 days. Fast items return your money sooner.');
  },
};

// Seis perguntas: três com dados do mercado (se houver), duas sobre o Score e o resto do banco.
function lesson(items) {
  const used = new Set();
  const order2 = mix(Object.values(MAKERS))[0];
  const qs = items.length ? [compare, single, order2].map((make) => make(items, used)).filter(Boolean) : [];
  const ask = ([q, right, b, c, why]) => choice(q, [right, b, c], why, []);
  qs.push(...mix(SCORE).slice(0, 2).map(ask));
  qs.push(...mix(BANK).slice(0, ROUNDS - qs.length).map(ask));
  return mix(qs);
}

module.exports = { market, lesson, wallOf, dayOf, ROUNDS, MIN_ITEMS };

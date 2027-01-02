// Aula diária: trends (market_snapshots, dias fechados), vendas (market_sales) e walls (market_latest). O mercado do dia fica em app_lessons.
const { httpErr } = require('./http');
const DAY = 86400000, ROUNDS = 6;
const BOTS = ['Kestrel', 'MadOx', 'Nyx', 'Bramble', 'Rook'];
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

const gain = (x) => x.p / x.h[0] - 1;
const pc = (v) => (v > 0 ? '+' : '') + (v * 100).toFixed(1) + '%';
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
    w: set.map((x) => shown.indexOf(x)), v: shown.map(value), why, s: set.map(plain) };
}
function choice(q, options, why, items, extra = {}) {
  const o = mix(options);
  return { q, o, w: o.indexOf(options[0]), why, s: items.map(plain), ...extra };
}

// Negócios de exemplo com preços reais: compra abaixo da média, venda à média.
const deal = (x, cut) => ({ ...x, buy: Math.round(x.p * (1 - cut)), net: Math.round(x.p * 0.95) - Math.round(x.p * (1 - cut)) });
function deals(items, used, value, apart) {
  for (let t = 0; t < 200; t++) {
    const set = mix(items).slice(0, 3).map((x) => deal(x, (8 + rnd(23)) / 100)).sort((a, b) => value(b) - value(a));
    if (set.every((x) => value(x) > 0) && set.every((x, i) => !i || apart(value(set[i - 1]), value(x)))) {
      set.forEach((x) => used.add(x.n));
      return set;
    }
  }
  return null;
}
const dealText = (x) => `Buy ${money(x.buy)}, sell ${money(x.p)}`;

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
  turnover(items, used) {
    const value = (x) => x.p * Math.round(x.rate);
    const set = spread(items, used, 3, value, ratio(1.2, 3));
    return set && order('Where does the most money move each day?', 'Price \u00d7 units sold. Tap from most to least.', set,
      (x) => `${money(value(x))} a day`, (x) => `${money(x.p)}, ${sold(x)}`,
      'A cheap item that sells a lot can move more money than an expensive one.');
  },
  growth(items, used) {
    const set = spread(items, used, 3, gain, (a, b) => a - b >= 0.02 && a - b <= 0.3);
    return set && order('Order by 14-day change', 'Work out the %, then tap from best to worst.', set, (x) => pc(gain(x)),
      (x) => `${money(x.h[0])} \u2192 ${money(x.p)}`, 'Compare percentages, not dollars: that is what your money earns or loses.');
  },
  profit(items, used) {
    const set = deals(items, used, (x) => x.net, ratio(1.15, 4));
    return set && order('Order by profit per unit', 'Item Market takes 5% of the sale. Tap from most to least.', set,
      (x) => `${money(x.net)} profit`, dealText, 'Profit = sale price \u2212 5% fee \u2212 what you paid.');
  },
  roi(items, used) {
    const value = (x) => x.net / x.buy;
    const set = deals(items, used, value, (a, b) => a - b >= 0.03);
    return set && order('Order by ROI', 'Profit compared with the money you put in, after the 5% fee.', set,
      (x) => `${(value(x) * 100).toFixed(1)}% ROI`, dealText, 'ROI = profit \u00f7 buy price. It shows which deal grows your money fastest.');
  },
  queue(items, used) {
    // Quantas unidades estão à frente do teu preço: obriga a somar o livro.
    const x = spread(items.filter((v) => v.wall?.full), used, 1, () => 0, () => true)?.[0];
    if (!x) return null;
    const book = x.wall.book, at = book.length - 1, mine = book[at][0] - 1;
    if (at < 2 || mine <= book[at - 1][0]) return null;
    const sum = (n) => book.slice(0, n).reduce((a, l) => a + l[1], 0);
    const options = [...new Set([sum(at), sum(at - 1), sum(at + 1), book[at - 1][1]])];
    if (options.length < 3) return null;
    return choice(`${x.n}: you list at ${money(mine)}. How many units are ahead of you?`, options.slice(0, 3).map((n) => `${n} units`),
      `Every listing cheaper than yours sells first: ${book.slice(0, at).map((l) => l[1]).join(' + ')} = ${sum(at)} units.`, [x], { book });
  },
};

// Seis perguntas: uma de cada tipo primeiro, depois repete com outros itens.
function lesson(items) {
  if (!items.length) return null;
  const used = new Set(), qs = [], names = Object.keys(MAKERS);
  for (const name of [...mix(names), ...mix(names), ...mix(names)]) {
    const q = qs.length < ROUNDS && MAKERS[name](items, used);
    if (q) qs.push(q);
  }
  return qs.length === ROUNDS ? qs : null;
}

// Bots só para arrancar a competição. Pontuações fixas por dia, modestas, e identificados como bots.
function bots(day) {
  const seed = Math.floor(Date.parse(day) / DAY);
  return BOTS.map((name, i) => {
    const week = Array.from({ length: 7 }, (_, k) => [33, 50, 50, 67, 67, 83][((seed - k) * 7 + i * 5) % 6]);
    return { name: name + ' (bot)', today: week[0], week: week.reduce((a, b) => a + b, 0), bot: true };
  });
}

module.exports = { market, lesson, wallOf, bots, dayOf, ROUNDS, MIN_ITEMS };

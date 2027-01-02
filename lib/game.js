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
  return { book, price: lv[i][0], qty: lv[i][1] };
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
  let items = (await col.findOne({ _id: 'market2:' + day }))?.items;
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
    if (items.length >= MIN_ITEMS) await col.updateOne({ _id: 'market2:' + day }, { $set: { items } }, { upsert: true });
  }
  if (items.length >= MIN_ITEMS) memo = { day, items };
  return items;
}

const gain = (x) => x.p / x.h[0] - 1;
const avg = (x) => x.h.reduce((a, b) => a + b, 0) / x.h.length;
const pc = (v) => (v > 0 ? '+' : '') + (v * 100).toFixed(1) + '%';
const plain = ({ n, h, p, rate }) => ({ n, h, p, rate });
// A primeira opção é a certa; a ordem é baralhada.
function ask(q, options, why, items, extra = {}) {
  const o = mix(options);
  return { q, o, w: o.indexOf(options[0]), why, s: items.map(plain), ...extra };
}
// Um item ainda não usado nesta aula que cumpra a condição.
function one(items, used, test = () => true) {
  const ok = items.filter((x) => !used.has(x.n) && test(x));
  if (!ok.length) return null;
  const x = ok[rnd(ok.length)];
  used.add(x.n);
  return x;
}
function two(items, used, value, differs) {
  for (let t = 0; t < 300; t++) {
    const a = items[rnd(items.length)], b = items[rnd(items.length)];
    if (a !== b && !used.has(a.n) && !used.has(b.n) && differs(value(a), value(b))) {
      used.add(a.n).add(b.n);
      return value(a) > value(b) ? [a, b] : [b, a];
    }
  }
  return null;
}

const MAKERS = {
  trend(items, used) {
    const want = rnd(3);
    const fits = [(x) => gain(x) > 0.06, (x) => gain(x) < -0.06, (x) => Math.abs(gain(x)) < 0.02];
    const x = one(items, used, fits[want]) || one(items, used, (v) => fits.some((f) => f(v)));
    if (!x) return null;
    const i = fits.findIndex((f) => f(x)), names = ['Rising', 'Falling', 'Sideways'];
    return ask(`What is ${x.n} doing over these 14 days?`, [names[i], ...names.filter((_, k) => k !== i)],
      `It moved ${pc(gain(x))}. ${['A rising item forgives a slower sale, but do not chase the top.', 'A falling item can turn a deal into a loss, so sell fast or skip it.', 'Sideways: buy under the average and sell near it.'][i]}`, [x], { charts: true });
  },
  gained(items, used) {
    const s = two(items, used, gain, (a, b) => Math.abs(a - b) > 0.05);
    return s && ask('Which has the stronger 14-day trend?', s.map((x) => x.n),
      `${s[0].n} moved ${pc(gain(s[0]))} and ${s[1].n} ${pc(gain(s[1]))}. Compare the percentage, not the price.`, s, { charts: true });
  },
  faster(items, used) {
    const s = two(items, used, (x) => x.rate, (a, b) => Math.max(a, b) / Math.min(a, b) > 2);
    return s && ask('Which one sells faster?', s.map((x) => x.n),
      `${s[0].n} sells about ${Math.ceil(s[0].rate)} units a day, ${s[1].n} about ${Math.ceil(s[1].rate)}. Faster sales return your money sooner.`, s);
  },
  average(items, used) {
    const x = one(items, used, (v) => Math.abs(v.p / avg(v) - 1) > 0.04);
    if (!x) return null;
    const below = x.p < avg(x), names = below ? ['Below its average', 'Above its average'] : ['Above its average', 'Below its average'];
    return ask(`Where is ${x.n} now against the dashed 14-day average?`, [...names, 'Right on it'],
      `Now ${money(x.p)}, average ${money(avg(x))} (${pc(x.p / avg(x) - 1)}). ${below ? 'Below average is only a bargain if the trend is not falling.' : 'Above average favours selling over buying.'}`, [x], { charts: true });
  },
  wall(items, used, book) {
    const x = book && one(items, used, (v) => v.wall);
    if (!x) return null;
    const w = x.wall, others = w.book.map((l) => l[0]).filter((p) => p !== w.price);
    return ask(`${x.n}: where is the wall in this Item Market book?`, [money(w.price), ...mix(others).slice(0, 2).map(money)],
      `${w.qty} units sit at ${money(w.price)}. The price rarely climbs past a wall until those units sell.`, [x], { book: w.book, wall: w.price });
  },
  before(items, used, book) {
    const x = book && one(items, used, (v) => v.wall);
    if (!x) return null;
    const w = x.wall;
    return ask(`${x.n}: you hold 2 units. Which price gets them sold before the wall?`, [money(w.price - 1), money(w.price + 1), money(w.price * 1.1)],
      `Stay just under the ${w.qty} units at ${money(w.price)}. Above it, you wait for all of them to sell first.`, [x], { book: w.book, wall: w.price });
  },
  worth(items, used) {
    const x = one(items, used);
    if (!x) return null;
    return ask(`About how much does ${x.n} sell for?`, [1, 0.5, 1.9].map((k) => money(x.p * k)),
      `Around ${money(x.p)}. Knowing the usual price is how you spot a cheap listing.`, [x]);
  },
};

// Um de cada tipo, por ordem aleatória; se faltarem dados para um tipo, repete outros.
function lesson(items, book = false) {
  if (!items.length) return null;
  const used = new Set(), qs = [];
  const names = mix(Object.keys(MAKERS).filter((n) => n !== 'worth'));
  for (const name of [...names, ...mix(names), 'worth', 'worth', 'worth', 'worth', 'worth', 'worth']) {
    const q = qs.length < ROUNDS && MAKERS[name](items, used, book);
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

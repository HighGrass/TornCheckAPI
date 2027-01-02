// Aula diária: perguntas sobre médias de dias fechados (market_snapshots). O mercado do dia fica em app_lessons.
const DAY = 86400000, ROUNDS = 6;
const BOTS = ['Kestrel', 'MadOx', 'Nyx', 'Bramble', 'Rook'];
const rnd = (n) => Math.floor(Math.random() * n);
const mix = (a) => a.map((x) => [Math.random(), x]).sort((x, y) => x[0] - y[0]).map((p) => p[1]);
const money = (n) => '$' + Math.round(n).toLocaleString('en-US');
const dayOf = (ms = Date.now()) => new Date(ms).toISOString().slice(0, 10);

let memo = null;
async function market(db) {
  const day = dayOf(), today = Date.parse(day);
  if (memo?.day === day) return memo.items;
  const col = db.collection('app_lessons');
  let items = (await col.findOne({ _id: 'market:' + day }))?.items;
  if (!items) {
    const rows = await db.collection('market_snapshots').aggregate([
      { $match: { collectedAt: { $gte: new Date(today - 14 * DAY), $lt: new Date(today) } } },
      { $group: { _id: { id: '$itemId', d: { $dateToString: { format: '%Y-%m-%d', date: '$collectedAt' } } }, n: { $last: '$itemName' }, p: { $avg: '$averagePrice' } } },
      { $sort: { '_id.d': 1 } },
      { $group: { _id: '$_id.id', n: { $last: '$n' }, h: { $push: '$p' }, last: { $last: '$_id.d' } } },
    ], { allowDiskUse: true }).toArray();
    items = rows.filter((r) => r.n && r.last === dayOf(today - DAY) && r.h.length >= 7 && r.h.every((v) => v > 0))
      .map((r) => { const h = r.h.map(Math.round); return { n: r.n, h, p: h[h.length - 1] }; });
    if (items.length >= 20) await col.updateOne({ _id: 'market:' + day }, { $set: { items } }, { upsert: true });
  }
  if (items.length >= 20) memo = { day, items };
  return items;
}

// Itens de preços diferentes (x1,2 no mínimo) mas próximos (x6 no máximo): nem óbvio nem à sorte.
function pick(items, n, used, extra = () => true) {
  for (let t = 0; t < 1000; t++) {
    const a = items[rnd(items.length)];
    const near = mix(items.filter((b) => b !== a && Math.max(a.p, b.p) / Math.min(a.p, b.p) < 6));
    const s = [a];
    for (const b of near) if (s.length < n && s.every((x) => Math.max(x.p, b.p) / Math.min(x.p, b.p) > 1.2)) s.push(b);
    if (s.length === n && extra(s) && (t > 500 || s.every((x) => !used.has(x.n)))) { s.forEach((x) => used.add(x.n)); return s; }
  }
  return null;
}

const gain = (x) => x.p / x.h[0] - 1;
const top = (s, f) => [...s].sort((a, b) => f(b) - f(a))[0];
const ask = (q, s, right) => ({ q, o: s.map((x) => x.n), w: s.indexOf(right), s });
const TYPES = [
  [2, (s) => ask('Which sells for more?', s, top(s, (x) => x.p))],
  [3, (s) => ask('Which is the cheapest?', s, top(s, (x) => -x.p))],
  [4, (s) => ask('Which is the most expensive?', s, top(s, (x) => x.p))],
  [3, (s) => { const x = s[rnd(3)]; return ask(`Which one sells for about ${money(+x.p.toPrecision(2))}?`, s, x); }],
  [1, ([x]) => { const m = mix([0.5, 1, 1.9]); return { q: `Average price of ${x.n}?`, o: m.map((k) => money(x.p * k)), w: m.indexOf(1), s: [x] }; }],
  [2, (s) => ({ ...ask('Which gained more in 14 days?', s, top(s, gain)), charts: true }), (s) => Math.abs(gain(s[0]) - gain(s[1])) > 0.05],
];

function lesson(items) {
  const used = new Set();
  const qs = mix(TYPES).map(([n, make, extra]) => { const s = pick(items, n, used, extra); return s && make(s); }).filter(Boolean);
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

module.exports = { market, lesson, bots, dayOf, ROUNDS };

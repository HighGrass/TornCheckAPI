// Minijogo diário que desbloqueia o check-in da streak. Nada é guardado: o desafio sai do dia (TCT)
// e de médias de dias já fechados, por isso é igual para todos e em todas as instâncias.
// Lê market_snapshots. Dias alternados: "higher" (mais caro ou mais barato) e "trader".
const crypto = require('crypto');
const { getDb } = require('./mongo');

const DAY = 86400000;
const ROUNDS = 5, SHOWN = 6, PICKS = 3, BUDGET = 1_000_000;

async function pricesOf(db, from) {
  const rows = await db.collection('market_snapshots').aggregate([
    { $match: { collectedAt: { $gte: new Date(from), $lt: new Date(from + DAY) } } },
    { $group: { _id: '$itemId', name: { $first: '$itemName' }, price: { $avg: '$averagePrice' } } },
  ], { allowDiskUse: true }).toArray();
  return new Map(rows.filter((r) => r.price > 0 && r.name).map((r) => [r._id, { id: r._id, name: r.name, price: Math.round(r.price) }]));
}

// Ordem baralhada mas repetível: depende do dia e do segredo do servidor.
function shuffle(list, day) {
  const rank = (x) => crypto.createHmac('sha256', process.env.SESSION_SECRET || '').update(`${day}:${x.id}`).digest('hex');
  return list.map((x) => [rank(x), x]).sort((a, b) => (a[0] < b[0] ? -1 : 1)).map((p) => p[1]);
}

async function build(today) {
  const db = await getDb(), day = new Date(today).toISOString().slice(0, 10);
  const type = (today / DAY) % 2 ? 'trader' : 'higher';
  const last = await pricesOf(db, today - DAY);
  if (type === 'higher') {
    const pool = shuffle([...last.values()], day), pairs = [];
    while (pool.length > 1 && pairs.length < ROUNDS) {
      const a = pool.shift();
      const i = pool.findIndex((b) => Math.max(a.price, b.price) >= Math.min(a.price, b.price) * 1.2);
      if (i >= 0) pairs.push([a, pool.splice(i, 1)[0]]);
    }
    return pairs.length === ROUNDS ? { day, type, pairs } : null;
  }
  const old = await pricesOf(db, today - 8 * DAY);
  const both = [...old.values()].filter((x) => last.has(x.id)).map((x) => ({ ...x, now: last.get(x.id).price }));
  const items = shuffle(both, day).slice(0, SHOWN);
  return items.length === SHOWN ? { day, type, items } : null;
}

let memo = null;
async function puzzle(now = Date.now()) {
  const today = Math.floor(now / DAY) * DAY;
  if (!memo || memo.today !== today || now - memo.at > 10 * 60 * 1000) memo = { today, at: now, data: await build(today) };
  return memo.data;
}

// O que vai para a app: sem os preços que são a resposta.
function view(p) {
  if (!p) return { type: null };
  const pub = ({ id, name }) => ({ id, name });
  return p.type === 'higher'
    ? { day: p.day, type: p.type, pairs: p.pairs.map((x) => x.map(pub)) }
    : { day: p.day, type: p.type, budget: BUDGET, picks: PICKS, items: p.items.map((x) => ({ ...pub(x), price: x.price })) };
}

// higher: a = uma letra 0/1 por ronda (pode vir incompleto). trader: a = os 3 índices escolhidos.
function check(p, a) {
  a = String(a || '');
  if (p.type === 'higher') {
    if (!/^[01]{1,5}$/.test(a)) return null;
    const rounds = [...a].map((c, i) => {
      const [x, y] = p.pairs[i];
      return { correct: Number(c) === (y.price > x.price ? 1 : 0), prices: [x.price, y.price] };
    });
    return { rounds, passed: a.length === ROUNDS && rounds.every((r) => r.correct) };
  }
  if (!/^[0-5]{3}$/.test(a) || new Set(a).size !== PICKS) return null;
  const gain = (x) => (BUDGET / PICKS) * (x.now / x.price - 1);
  const profit = Math.round([...a].reduce((n, i) => n + gain(p.items[i]), 0));
  const best = Math.round(p.items.map(gain).sort((x, y) => y - x).slice(0, PICKS).reduce((n, g) => n + g, 0));
  // Numa semana em que tudo desceu, passa quem escolher o melhor possível.
  return { profit, best, now: p.items.map((x) => x.now), passed: profit > 0 || profit >= best };
}

module.exports = { puzzle, view, check };

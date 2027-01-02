// Perfil de preferências: para cada traço, o jogador puxa para um lado (-100) ou para o outro (+100)?
// Cada item é colocado no mercado por percentil (0 = o mais baixo, 100 = o mais alto). O perfil compara
// os itens de que o jogador gostou com os que recusou. A ordem de TRAITS é a mesma do userscript.
const TRAITS = ['price', 'roi', 'prof', 'speed', 'trend', 'demand', 'stab', 'gap', 'wall'];
// traço -> sub-score da impressão digital publicada pelo bot (price e speed vêm do app_swipe_pool)
const FROM_PRINT = { roi: 'roi', prof: 'prof', trend: 'trend', demand: 'vtrend', stab: 'stab', gap: 'gap', wall: 'wall' };
const MIN_LIKES = 3, MIN_ANSWERS = 8, DAMP = 5;

const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;

// Percentil com empates ao meio: valores todos iguais ficam em 50.
function rank(sorted, x) {
  let lo = 0, hi = sorted.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (sorted[m] < x) lo = m + 1; else hi = m; }
  let end = lo;
  while (end < sorted.length && sorted[end] === x) end++;
  return Math.round(((lo + end) / 2 / sorted.length) * 100);
}

const rawOf = (card, print) => {
  const v = { price: card?.price, speed: card?.sold };
  for (const [trait, key] of Object.entries(FROM_PRINT)) v[trait] = print?.v?.[key];
  return v;
};

/** cards = app_swipe_pool.items; prints = app_fingerprints desses itens. Devolve { of(card, print), items: Map(id -> percentis) } */
function market(cards, prints) {
  const by = new Map(prints.map((p) => [p._id, p]));
  const raws = cards.map((c) => [c.id, rawOf(c, by.get(c.id))]);
  const dist = Object.fromEntries(TRAITS.map((k) => [k, raws.map(([, r]) => r[k]).filter(Number.isFinite).sort((a, b) => a - b)]));
  const place = (raw) => Object.fromEntries(TRAITS.filter((k) => Number.isFinite(raw[k]) && dist[k].length).map((k) => [k, rank(dist[k], raw[k])]));
  return { of: (card, print) => place(rawOf(card, print)), items: new Map(raws.map(([id, r]) => [id, place(r)])) };
}

/** likes/passes = listas de percentis. null enquanto não houver respostas que cheguem. */
function learn(likes, passes) {
  if (likes.length < MIN_LIKES || likes.length + passes.length < MIN_ANSWERS) return null;
  const v = {};
  for (const k of TRAITS) {
    const yes = likes.map((x) => x[k]).filter(Number.isFinite), no = passes.map((x) => x[k]).filter(Number.isFinite);
    if (yes.length < MIN_LIKES) continue;
    const compare = no.length >= MIN_LIKES;
    const diff = mean(yes) - (compare ? mean(no) : 50), n = compare ? Math.min(yes.length, no.length) : yes.length;
    // Poucas respostas puxam o valor para o zero: três cartas não fazem um gosto.
    v[k] = Math.round(Math.max(-100, Math.min(100, diff * 2.5 * (n / (n + DAMP)))));
  }
  return v;
}

module.exports = { TRAITS, MIN_LIKES, MIN_ANSWERS, market, learn, rank };

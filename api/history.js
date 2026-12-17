// GET /api/history?itemId=123&days=7&price=lowestPrice
// Histórico carregado apenas quando o utilizador abre os detalhes de uma proposta.
const { guard, send, httpErr } = require('../lib/http');
const { authenticate, accessOf, limit } = require('../lib/auth');
const { getDb } = require('../lib/mongo');
const { featuresOf } = require('../lib/plans');

const DAY = 86400000;
const TTL_MS = 5 * 60 * 1000;
const FIELDS = {
  lowestPrice: 1, medianPrice: 1, averagePrice: 1, totalQuantity: 1,
};
function cache() {
  return global.__tmcHistory || (global.__tmcHistory = new Map());
}

module.exports = guard(async (req, res) => {
  const who = await authenticate(req);
  // Histórico é uma operação mais cara do que ler a shortlist.
  limit(who.tornId, 12);
  const acc = await accessOf(who.tornId);
  if (!acc) throw httpErr(403, 'not_linked', 'Link your Torn ID in the Discord server first.');

  const q = new URL(req.url, 'http://x').searchParams;
  const itemId = Number(q.get('itemId'));
  const planDays = Math.min(30, featuresOf(acc.plan).historyDays);
  if (planDays < 3) throw httpErr(403, 'plan_required', 'Price history needs the Economy or Prime plan.');
  const maxDays = planDays; // o plano define o máximo de dias
  const days = Math.min(maxDays, Math.max(3, Math.floor(Number(q.get('days')) || 7)));
  const price = q.get('price') || 'lowestPrice';
  if (!Number.isSafeInteger(itemId) || itemId <= 0) throw httpErr(400, 'bad_item', 'A valid itemId is required.');
  if (!Object.prototype.hasOwnProperty.call(FIELDS, price)) throw httpErr(400, 'bad_price', 'Unsupported price metric.');

  const key = `${itemId}:${days}`;
  const now = Date.now(), c = cache().get(key);
  let rows;
  if (c && now - c.at < TTL_MS) rows = c.rows;
  else {
    const db = await getDb();
    const since = new Date(now - days * DAY);
    rows = await db.collection('market_snapshots').find(
      { itemId, collectedAt: { $gte: since } },
      { projection: { _id: 0, itemName: 1, collectedAt: 1, ...FIELDS } }
    ).sort({ collectedAt: 1 }).limit(240).toArray();
    cache().set(key, { at: now, rows });
    if (cache().size > 300) {
      for (const [k, v] of cache()) if (now - v.at > TTL_MS) cache().delete(k);
      while (cache().size > 300) cache().delete(cache().keys().next().value);
    }
  }

  send(res, 200, {
    itemId, days, maxDays, price,
    samples: rows.length,
    rows,
    token: who.token, tokenExp: who.tokenExp,
  });
});

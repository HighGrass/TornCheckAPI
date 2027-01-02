// Aba "Picks": o jogador diz que itens lhe interessam e o bot paga cada resposta.
// GET  /api/swipe                    -> carta atual, progresso e ganhos de hoje
// POST /api/swipe?item=ID&like=1|0   -> regista a resposta à carta atual
// Os 20 itens do dia e o valor de cada prémio são decididos aqui; quem credita o saldo é o bot (src/interest).
const crypto = require('crypto');
const { guard, send, httpErr } = require('../lib/http');
const { authenticate, accessOf, limit } = require('../lib/auth');
const { getDb } = require('../lib/mongo');

const ROUND = 10, PER_DAY = 20;
const dayOf = () => new Date().toISOString().slice(0, 10);

const mix = (a) => a.map((x) => [crypto.randomInt(1e9), x]).sort((x, y) => x[0] - y[0]).map((p) => p[1]);

// Um item de cada tipo à vez, para as cartas não serem todas do tipo mais numeroso.
function deal(items, n = PER_DAY) {
  const groups = new Map();
  for (const x of mix(items)) groups.set(x.type || '', [...(groups.get(x.type || '') || []), x]);
  const queues = mix([...groups.values()]), out = [];
  while (out.length < n && queues.some((q) => q.length)) {
    for (const q of queues) if (q.length && out.length < n) out.push(q.pop());
  }
  return out;
}

module.exports = guard(async (req, res) => {
  const who = await authenticate(req);
  limit(`swipe:${who.tornId}`, 60);
  if (!(await accessOf(who.tornId))) throw httpErr(403, 'not_linked', 'Link your Torn ID in the Discord server with /link first.');
  const db = await getDb(), day = dayOf(), session = { token: who.token, tokenExp: who.tokenExp };
  const cfg = await db.collection('app_swipe_config').findOne({ _id: 'config' });
  if (!cfg?.enabled) return send(res, 200, { enabled: false, ...session });
  if (!(await db.collection('balance_profiles').findOne({ tornId: who.tornId }, { projection: { _id: 1 } }))) {
    throw httpErr(403, 'not_linked', 'Link your Torn ID in the Discord server with /link first.');
  }

  const decks = db.collection('app_swipe_decks'), swipes = db.collection('app_swipes'), _id = `${who.tornId}:${day}`;
  let deck = await decks.findOne({ _id });
  if (!deck) {
    const pool = await db.collection('app_swipe_pool').findOne({ _id: 'pool' });
    if (!pool?.items?.length) throw httpErr(503, 'no_items', 'Items are not ready yet. Try again in a few minutes.');
    await decks.updateOne({ _id }, { $setOnInsert: { items: deal(pool.items), at: new Date() } }, { upsert: true });
    deck = await decks.findOne({ _id });
  }
  let mine = await swipes.find({ tornId: who.tornId, day }).toArray(), result = null;

  if (req.method === 'POST') {
    const q = new URL(req.url, 'http://x').searchParams;
    const like = q.get('like'), card = deck.items[mine.length];
    if (!card) throw httpErr(409, 'done', 'You have answered everything for today.');
    if (Number(q.get('item')) !== card.id || (like !== '0' && like !== '1')) throw httpErr(409, 'stale', 'That card is no longer current.');
    const reward = cfg.min + crypto.randomInt(Math.max(0, cfg.max - cfg.min) + 1);
    const row = { _id: `${_id}:${card.id}`, tornId: who.tornId, day, itemId: card.id, name: card.name, type: card.type || null, like: like === '1', reward, paid: false, at: new Date() };
    try { await swipes.insertOne(row); } catch (e) { if (e.code === 11000) throw httpErr(409, 'stale', 'Already answered.'); throw e; }
    mine = [...mine, row];
    result = { reward, like: row.like, name: card.name };
  }

  send(res, 200, {
    enabled: true, day, round: ROUND, total: deck.items.length, done: mine.length,
    card: deck.items[mine.length] || null, next: deck.items[mine.length + 1] || null,
    earned: mine.reduce((n, r) => n + (r.reward || 0), 0), waiting: mine.filter((r) => !r.paid).reduce((n, r) => n + (r.reward || 0), 0),
    reward: { min: cfg.min, max: cfg.max }, result, ...session,
  });
}, ['GET', 'POST']);

module.exports.deal = deal;

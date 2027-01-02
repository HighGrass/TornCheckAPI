// Aba "Picks": o jogador diz que itens lhe interessam e o bot paga cada resposta.
// GET  /api/swipe                    -> carta atual, progresso e ganhos da ronda
// POST /api/swipe?item=ID&like=1|0   -> regista a resposta à carta atual
// Há 10 cartas pagas por cada 24 h (contadas a partir da primeira resposta da ronda). O treino sem limite e sem
// pagamento está em /api/fingerprint. Os itens e o valor de cada prémio são decididos aqui; quem credita é o bot.
const crypto = require('crypto');
const { guard, send, httpErr } = require('../lib/http');
const { authenticate, accessOf, limit } = require('../lib/auth');
const { getDb } = require('../lib/mongo');
const { deal } = require('../lib/deal');

const ROUND = 10, ROUND_MS = 24 * 3600 * 1000;
const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10);

// A ronda atual do jogador. Só é trocada 24 h depois da primeira resposta (ou de criada, se ninguém respondeu).
async function currentRound(db, tornId) {
  const decks = db.collection('app_swipe_decks'), _id = String(tornId), now = Date.now();
  const doc = await decks.findOne({ _id });
  if (doc && now - (doc.first || doc.created) < ROUND_MS) return doc;
  const pool = await db.collection('app_swipe_pool').findOne({ _id: 'pool' });
  if (!pool?.items?.length) throw httpErr(503, 'no_items', 'Items are not ready yet. Try again in a few minutes.');
  const next = { items: deal(pool.items, ROUND), created: now, first: null, at: new Date(now) };
  try {
    // O filtro pela ronda antiga impede que dois pedidos ao mesmo tempo criem duas rondas.
    await decks.updateOne(doc ? { _id, created: doc.created, first: doc.first } : { _id }, doc ? { $set: next } : { $setOnInsert: next }, { upsert: !doc });
  } catch (e) { if (e.code !== 11000) throw e; }
  return decks.findOne({ _id });
}

module.exports = guard(async (req, res) => {
  const who = await authenticate(req);
  limit(`swipe:${who.tornId}`, 60);
  if (!(await accessOf(who.tornId))) throw httpErr(403, 'not_linked', 'Link your Torn ID in the Discord server with /link first.');
  const db = await getDb(), session = { token: who.token, tokenExp: who.tokenExp };
  const cfg = await db.collection('app_swipe_config').findOne({ _id: 'config' });
  if (!cfg?.enabled) return send(res, 200, { enabled: false, ...session });
  if (!(await db.collection('balance_profiles').findOne({ tornId: who.tornId }, { projection: { _id: 1 } }))) {
    throw httpErr(403, 'not_linked', 'Link your Torn ID in the Discord server with /link first.');
  }

  const swipes = db.collection('app_swipes');
  const round = await currentRound(db, who.tornId), key = `${who.tornId}:${round.created}`;
  let mine = await swipes.find({ tornId: who.tornId, round: key }).toArray(), first = round.first, result = null;

  if (req.method === 'POST') {
    const q = new URL(req.url, 'http://x').searchParams;
    const like = q.get('like'), card = round.items[mine.length];
    if (!card) throw httpErr(409, 'done', 'You have answered your 10 cards. Training in Algorithm has no limit.');
    if (Number(q.get('item')) !== card.id || (like !== '0' && like !== '1')) throw httpErr(409, 'stale', 'That card is no longer current.');
    if (!first) {
      first = Date.now();
      await db.collection('app_swipe_decks').updateOne({ _id: String(who.tornId), created: round.created, first: null }, { $set: { first } });
    }
    const reward = cfg.min + crypto.randomInt(Math.max(0, cfg.max - cfg.min) + 1);
    // `day` é o dia em que a ronda começou: o bot paga no máximo 10 respostas por `day`.
    const row = { _id: `${key}:${card.id}`, round: key, tornId: who.tornId, day: dayOf(first), itemId: card.id, name: card.name, type: card.type || null, like: like === '1', reward, paid: false, at: new Date() };
    try { await swipes.insertOne(row); } catch (e) { if (e.code === 11000) throw httpErr(409, 'stale', 'Already answered.'); throw e; }
    mine = [...mine, row];
    result = { reward, like: row.like, name: card.name };
  }

  const total = round.items.length, over = mine.length >= total;
  send(res, 200, {
    enabled: true, round: ROUND, total, done: mine.length,
    waitMs: over ? Math.max(1000, (first || round.created) + ROUND_MS - Date.now()) : 0,
    card: round.items[mine.length] || null, next: round.items[mine.length + 1] || null,
    earned: mine.reduce((n, r) => n + (r.reward || 0), 0), waiting: mine.filter((r) => !r.paid).reduce((n, r) => n + (r.reward || 0), 0),
    reward: { min: cfg.min, max: cfg.max }, result, ...session,
  });
}, ['GET', 'POST']);

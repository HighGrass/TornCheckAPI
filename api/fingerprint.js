// Perfil de preferências do jogador ("impressão digital"), onde cada item fica no mercado, e o treino sem limite.
// GET  /api/fingerprint                      -> { ideal }   (ideal.v: por traço, -100 a +100; ver lib/profile.js)
// GET  /api/fingerprint?id=ID                -> { item: { p }, ideal }   (p: percentil 0-100 por traço)
// GET  /api/fingerprint?ids=ID,ID,…          -> { items: { ID: p }, ideal } (até 60 itens num pedido, para ordenar ofertas)
// GET  /api/fingerprint?view=practice        -> { ideal, deck } (40 itens: um pedido chega para 40 cartas)
// POST /api/fingerprint?mode=practice&a=ID:1,ID:0[&more=1]  -> guarda até 50 respostas de uma vez; more=1 junta um novo `deck`
// POST /api/fingerprint?mode=manual&v=a,b,…  -> guarda o perfil (9 valores -100 a 100, pela ordem de TRAITS)
// POST /api/fingerprint?mode=auto            -> volta a aprender com as respostas
// O treino fica em app_ideals (nunca em app_swipes): o bot não o paga nem o usa na recolha.
const { guard, send, httpErr } = require('../lib/http');
const { authenticate, accessOf, limit } = require('../lib/auth');
const { getDb } = require('../lib/mongo');
const { deal } = require('../lib/deal');
const profile = require('../lib/profile');

const DECK = 40, MAX_ANSWERS = 50, MEMORY = 300, CACHE_MS = 5 * 60 * 1000;

// O mercado (pool + percentis) é o mesmo para todos: fica em memória uns minutos.
async function marketOf(db) {
  const c = global.__tmcMarket;
  if (c && c.db === db && Date.now() - c.t < CACHE_MS) return c;
  const pool = (await db.collection('app_swipe_pool').findOne({ _id: 'pool' }))?.items || [];
  const prints = pool.length ? await db.collection('app_fingerprints').find({ _id: { $in: pool.map((x) => x.id) } }, { projection: { v: 1 } }).toArray() : [];
  const fresh = { db, t: Date.now(), pool, ...profile.market(pool, prints) };
  if (pool.length) global.__tmcMarket = fresh;
  return fresh;
}

// "12:1,15:0" -> Map(id -> gostou). A última resposta de cada item ganha.
function parseAnswers(raw) {
  const parts = String(raw || '').split(','), out = new Map();
  if (parts.length > MAX_ANSWERS) throw httpErr(400, 'bad_answers', 'Too many answers at once.');
  for (const p of parts) {
    const m = /^([1-9]\d{0,8}):([01])$/.exec(p);
    if (!m) throw httpErr(400, 'bad_answers', 'Invalid answers.');
    out.set(Number(m[1]), m[2] === '1');
  }
  return out;
}

// Junta as respostas novas às antigas; só as últimas MEMORY de cada lado ficam.
function merge(saved, answers) {
  const keep = (list) => (list || []).filter((id) => !answers.has(id));
  const pick = (like) => [...answers].filter(([, v]) => v === like).map(([id]) => id);
  return { likes: [...keep(saved?.likes), ...pick(true)].slice(-MEMORY), passes: [...keep(saved?.passes), ...pick(false)].slice(-MEMORY) };
}

async function idealOf(db, market, tornId, saved) {
  if (saved?.mode === 'manual' && saved.lean) return { mode: 'manual', v: saved.lean };
  const rows = await db.collection('app_swipes').find({ tornId }, { projection: { itemId: 1, like: 1 } }).toArray();
  const votes = new Map(rows.map((r) => [r.itemId, !!r.like]));
  // O que o jogador disse no treino é mais recente do que uma carta paga antiga.
  for (const id of saved?.passes || []) votes.set(id, false);
  for (const id of saved?.likes || []) votes.set(id, true);
  const side = (like) => [...votes].filter(([id, v]) => v === like && market.items.has(id)).map(([id]) => market.items.get(id));
  const likes = side(true), passes = side(false);
  return { mode: 'auto', v: profile.learn(likes, passes), likes: likes.length, answers: likes.length + passes.length, needLikes: profile.MIN_LIKES, need: profile.MIN_ANSWERS };
}

// Itens ainda sem resposta no treino; quando acabam, recomeça com todos (o treino não tem fim).
function practiceDeck(market, saved, skip) {
  if (!market.pool.length) throw httpErr(503, 'no_items', 'Items are not ready yet. Try again in a few minutes.');
  const seen = new Set([...(saved?.likes || []), ...(saved?.passes || [])]);
  let free = market.pool.filter((x) => !seen.has(x.id) && !skip.has(x.id));
  if (free.length < DECK) free = market.pool.filter((x) => !skip.has(x.id));
  return deal(free, DECK).map((c) => ({ id: c.id, name: c.name, type: c.type || null, price: c.price, sold: c.sold ?? null, p: market.items.get(c.id) }));
}

module.exports = guard(async (req, res) => {
  const who = await authenticate(req);
  limit(`fp:${who.tornId}`, 60);
  if (!(await accessOf(who.tornId))) throw httpErr(403, 'not_linked', 'Link your Torn ID in the Discord server with /link first.');
  const db = await getDb(), q = new URL(req.url, 'http://x').searchParams;
  const ideals = db.collection('app_ideals'), _id = who.tornId;
  let answers = new Map(), wantsDeck = q.get('view') === 'practice';

  if (req.method === 'POST') {
    const mode = q.get('mode');
    if (mode === 'manual') {
      const values = String(q.get('v') || '').split(',').map((x) => (x === '' ? NaN : Number(x)));
      if (values.length !== profile.TRAITS.length || !values.every((x) => x >= -100 && x <= 100)) throw httpErr(400, 'bad_ideal', 'Update Torn Check to edit your profile.');
      await ideals.updateOne({ _id }, { $set: { mode, lean: Object.fromEntries(profile.TRAITS.map((k, i) => [k, values[i]])) } }, { upsert: true });
    } else if (mode === 'auto') await ideals.updateOne({ _id }, { $set: { mode } }, { upsert: true });
    else if (mode === 'practice') {
      answers = parseAnswers(q.get('a'));
      await ideals.updateOne({ _id }, { $set: merge(await ideals.findOne({ _id }), answers) }, { upsert: true });
      wantsDeck = q.get('more') === '1';
    } else throw httpErr(400, 'bad_mode', 'Invalid mode.');
  }

  const saved = await ideals.findOne({ _id }), market = await marketOf(db);
  const body = { item: null, ideal: await idealOf(db, market, who.tornId, saved), token: who.token, tokenExp: who.tokenExp };
  const id = Number(q.get('id'));
  if (Number.isSafeInteger(id) && id > 0) {
    const doc = await db.collection('app_fingerprints').findOne({ _id: id });
    if (doc) body.item = { p: market.of(market.pool.find((x) => x.id === id), doc), n: doc.n, days: (doc.at - doc.first) / 86400000 };
  }
  const ids = String(q.get('ids') || '').split(',').map(Number).filter((n) => Number.isSafeInteger(n) && n > 0).slice(0, 60);
  if (ids.length) {
    // Itens do pool já estão em memória; os outros (ex.: do scan) são lidos numa só consulta.
    const extra = ids.filter((n) => !market.items.has(n));
    const docs = extra.length ? await db.collection('app_fingerprints').find({ _id: { $in: extra } }, { projection: { v: 1 } }).toArray() : [];
    const more = new Map(docs.map((d) => [d._id, market.of(null, d)]));
    body.items = Object.fromEntries(ids.map((n) => [n, market.items.get(n) || more.get(n)]).filter(([, p]) => p && Object.keys(p).length));
  }
  if (wantsDeck) body.deck = practiceDeck(market, saved, new Set(answers.keys()));
  send(res, 200, body);
}, ['GET', 'POST']);

module.exports.parseAnswers = parseAnswers;
module.exports.merge = merge;

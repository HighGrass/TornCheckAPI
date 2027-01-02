// Impressão digital de um item, o ideal de cada jogador e o treino sem limite (sem pagamento).
// GET  /api/fingerprint?id=ID                -> { item, ideal }
// GET  /api/fingerprint?view=practice        -> { ideal, deck } (40 itens já com a impressão digital: um pedido chega para 40 cartas)
// POST /api/fingerprint?mode=practice&a=ID:1,ID:0[&more=1]  -> guarda até 50 respostas de uma vez; more=1 junta um novo `deck`
// POST /api/fingerprint?mode=manual&v=a,b,…  -> guarda o ideal (11 valores 0-100, pela ordem de KEYS)
// POST /api/fingerprint?mode=auto            -> volta a aprender com o que o jogador gostou
// O treino fica em app_ideals (nunca em app_swipes): o bot não o paga nem o usa na recolha.
const { guard, send, httpErr } = require('../lib/http');
const { authenticate, accessOf, limit } = require('../lib/auth');
const { getDb } = require('../lib/mongo');
const { deal } = require('../lib/deal');

const KEYS = ['stab', 'roi', 'prof', 'qty', 'inv', 'net', 'gap', 'wall', 'trend', 'sell', 'vtrend'];
// Age e Source são de uma oferta, não do item. Scripts antigos ainda enviam 13 valores: esses dois saem.
const OLD_KEYS = [...KEYS.slice(0, 9), 'fresh', ...KEYS.slice(9), 'src'];
const MIN_LIKES = 5, DECK = 40, MAX_ANSWERS = 50, MEMORY = 300;

const rounded = (v) => Object.fromEntries(KEYS.filter((k) => Number.isFinite(v?.[k])).map((k) => [k, Math.round(v[k])]));
function average(docs) {
  const v = {};
  for (const k of KEYS) {
    const xs = docs.map((d) => d.v?.[k]).filter(Number.isFinite);
    if (xs.length) v[k] = Math.round(xs.reduce((a, b) => a + b, 0) / xs.length);
  }
  return v;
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

async function idealOf(db, tornId, saved) {
  if (saved?.mode === 'manual') return { mode: 'manual', v: rounded(saved.v) };
  const rows = await db.collection('app_swipes').find({ tornId, like: true }, { projection: { itemId: 1 } }).toArray();
  const passes = new Set(saved?.passes);
  // Um "não" dado depois no treino anula o "sim" antigo de uma carta paga.
  const ids = [...new Set([...rows.map((r) => r.itemId).filter((id) => !passes.has(id)), ...(saved?.likes || [])])];
  const liked = ids.length >= MIN_LIKES ? await db.collection('app_fingerprints').find({ _id: { $in: ids } }).toArray() : [];
  return { mode: 'auto', v: liked.length >= MIN_LIKES ? average(liked) : null, likes: ids.length, need: MIN_LIKES };
}

// Itens ainda sem resposta no treino; quando acabam, recomeça com todos (o treino não tem fim).
async function practiceDeck(db, saved, skip) {
  const pool = (await db.collection('app_swipe_pool').findOne({ _id: 'pool' }))?.items;
  if (!pool?.length) throw httpErr(503, 'no_items', 'Items are not ready yet. Try again in a few minutes.');
  const seen = new Set([...(saved?.likes || []), ...(saved?.passes || [])]);
  let free = pool.filter((x) => !seen.has(x.id) && !skip.has(x.id));
  if (free.length < DECK) free = pool.filter((x) => !skip.has(x.id));
  const cards = deal(free, DECK);
  const prints = await db.collection('app_fingerprints').find({ _id: { $in: cards.map((c) => c.id) } }, { projection: { v: 1 } }).toArray();
  const by = new Map(prints.map((d) => [d._id, rounded(d.v)]));
  return cards.map((c) => ({ id: c.id, name: c.name, type: c.type || null, price: c.price, sold: c.sold ?? null, v: by.get(c.id) || null }));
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
      const keys = values.length === OLD_KEYS.length ? OLD_KEYS : KEYS;
      if (values.length !== keys.length || !values.every((x) => x >= 0 && x <= 100)) throw httpErr(400, 'bad_ideal', 'Invalid ideal.');
      await ideals.updateOne({ _id }, { $set: { mode, v: rounded(Object.fromEntries(keys.map((k, i) => [k, values[i]]))) } }, { upsert: true });
    } else if (mode === 'auto') await ideals.updateOne({ _id }, { $set: { mode } }, { upsert: true });
    else if (mode === 'practice') {
      answers = parseAnswers(q.get('a'));
      await ideals.updateOne({ _id }, { $set: merge(await ideals.findOne({ _id }), answers) }, { upsert: true });
      wantsDeck = q.get('more') === '1';
    } else throw httpErr(400, 'bad_mode', 'Invalid mode.');
  }

  const saved = await ideals.findOne({ _id });
  const body = { item: null, ideal: await idealOf(db, who.tornId, saved), token: who.token, tokenExp: who.tokenExp };
  const id = Number(q.get('id'));
  if (Number.isSafeInteger(id) && id > 0) {
    const doc = await db.collection('app_fingerprints').findOne({ _id: id });
    if (doc) body.item = { v: rounded(doc.v), n: doc.n, days: (doc.at - doc.first) / 86400000 };
  }
  if (wantsDeck) body.deck = await practiceDeck(db, saved, new Set(answers.keys()));
  send(res, 200, body);
}, ['GET', 'POST']);

module.exports.parseAnswers = parseAnswers;
module.exports.merge = merge;

// Impressão digital de um item e o ideal de cada jogador.
// GET  /api/fingerprint?id=ID               -> { item, ideal }
// POST /api/fingerprint?mode=manual&v=a,b,… -> guarda o ideal (13 valores 0-100, pela ordem de KEYS)
// POST /api/fingerprint?mode=auto           -> volta a aprender com os Picks "Interested"
const { guard, send, httpErr } = require('../lib/http');
const { authenticate, accessOf, limit } = require('../lib/auth');
const { getDb } = require('../lib/mongo');

const KEYS = ['stab', 'roi', 'prof', 'qty', 'inv', 'net', 'gap', 'wall', 'trend', 'fresh', 'sell', 'vtrend', 'src'];
const MIN_LIKES = 5;

function average(docs) {
  const v = {};
  for (const k of KEYS) {
    const xs = docs.map((d) => d.v?.[k]).filter(Number.isFinite);
    if (xs.length) v[k] = Math.round(xs.reduce((a, b) => a + b, 0) / xs.length);
  }
  return v;
}

module.exports = guard(async (req, res) => {
  const who = await authenticate(req);
  limit(`fp:${who.tornId}`, 60);
  if (!(await accessOf(who.tornId))) throw httpErr(403, 'not_linked', 'Link your Torn ID in the Discord server with /link first.');
  const db = await getDb(), q = new URL(req.url, 'http://x').searchParams;
  const ideals = db.collection('app_ideals'), prints = db.collection('app_fingerprints');

  if (req.method === 'POST') {
    const mode = q.get('mode');
    if (mode === 'manual') {
      const values = String(q.get('v') || '').split(',').map((x) => (x === '' ? NaN : Number(x)));
      if (values.length !== KEYS.length || !values.every((x) => x >= 0 && x <= 100)) throw httpErr(400, 'bad_ideal', 'Invalid ideal.');
      await ideals.updateOne({ _id: who.tornId }, { $set: { mode, v: Object.fromEntries(KEYS.map((k, i) => [k, values[i]])) } }, { upsert: true });
    } else if (mode === 'auto') await ideals.updateOne({ _id: who.tornId }, { $set: { mode } }, { upsert: true });
    else throw httpErr(400, 'bad_mode', 'Invalid mode.');
  }

  const saved = await ideals.findOne({ _id: who.tornId });
  let ideal = { mode: 'manual', v: saved?.v };
  if (saved?.mode !== 'manual') {
    const rows = await db.collection('app_swipes').find({ tornId: who.tornId, like: true }, { projection: { itemId: 1 } }).toArray();
    const ids = [...new Set(rows.map((r) => r.itemId))];
    const liked = ids.length >= MIN_LIKES ? await prints.find({ _id: { $in: ids } }).toArray() : [];
    ideal = { mode: 'auto', v: liked.length >= MIN_LIKES ? average(liked) : null, likes: ids.length, need: MIN_LIKES };
  }

  const id = Number(q.get('id'));
  const doc = Number.isSafeInteger(id) && id > 0 ? await prints.findOne({ _id: id }) : null;
  const item = doc ? { v: Object.fromEntries(Object.entries(doc.v).map(([k, x]) => [k, Math.round(x)])), n: doc.n, days: (doc.at - doc.first) / 86400000 } : null;
  send(res, 200, { item, ideal, token: who.token, tokenExp: who.tokenExp });
}, ['GET', 'POST']);

// GET /api/offers?min=0&limit=50   header x-tmc-token (ou x-torn-key)
// Devolve só o que o plano do jogador pode ver. O resto vem como "locked" (apenas o score, como no Discord).
const { guard, send, httpErr } = require('../lib/http');
const { authenticate, accessOf, limit } = require('../lib/auth');
const { versionField } = require('../lib/version');
const { getDb } = require('../lib/mongo');
const { featuresOf } = require('../lib/plans');

const FEED_TTL_MS = 10000;
function loadFeed() {
  const c = global.__tmcFeed;
  if (c && Date.now() - c.t < FEED_TTL_MS) return c.p;
  const p = (async () => {
    const db = await getDb();
    const [meta, docs] = await Promise.all([
      db.collection('userscript_meta').findOne({ _id: 'feed' }),
      db.collection('userscript_offers').find({}).toArray(),
    ]);
    const offers = [];
    for (const d of docs) {
      for (const o of d.offers || []) {
        offers.push({ id: d._id, name: d.name, at: d.at, avg: d.avg, trend7: d.trend7 == null ? null : d.trend7, stability: d.stability == null ? null : d.stability, ...o });
      }
    }
    return { meta, offers };
  })();
  global.__tmcFeed = { t: Date.now(), p };
  p.catch(() => { if (global.__tmcFeed && global.__tmcFeed.p === p) global.__tmcFeed = null; });
  return p;
}

// Teto de score do plano. Prime = sem teto. Plano desconhecido ou teto em falta = tudo bloqueado.
function ceilingOf(plan, meta) {
  if (plan === 'prime') return Infinity;
  const c = Number(meta.ceilings && meta.ceilings[plan]);
  return Number.isFinite(c) && c > 0 ? c : 0;
}

module.exports = guard(async (req, res) => {
  const who = await authenticate(req);
  limit(who.tornId, 40);
  const acc = await accessOf(who.tornId);
  if (!acc) throw httpErr(403, 'not_linked', 'Link your Torn ID in the Discord server with /link first.');

  const { meta, offers } = await loadFeed();
  if (!meta) throw httpErr(503, 'feed_unavailable', 'No offers published yet.');

  const q = new URL(req.url, 'http://x').searchParams;
  const min = Math.max(0, Number(q.get('min')) || 0);
  // O userscript só precisa de uma shortlist. Limite também aplicado no servidor.
  const cap = Math.min(50, Math.max(1, Math.floor(Number(q.get('limit'))) || 50));
  const ceil = ceilingOf(acc.plan, meta);

  const allowed = offers.filter((o) => o.score < ceil && o.score >= min).sort((a, b) => b.score - a.score || b.net - a.net);
  const locked = offers.filter((o) => o.score >= ceil).map((o) => o.score).sort((a, b) => b - a).slice(0, 20);

  send(res, 200, {
    plan: acc.plan, features: featuresOf(acc.plan), ceiling: Number.isFinite(ceil) ? ceil : null,
    at: meta.at, stale: Date.now() - meta.at > 10 * 60 * 1000,
    total: allowed.length, offers: allowed.slice(0, cap), locked,
    token: who.token, tokenExp: who.tokenExp,
    ...(await versionField()),
  });
});

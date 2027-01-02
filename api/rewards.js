// GET  /api/rewards                 -> { invites: { per, verified, pending, claimable }, streak, link, request }
// POST /api/rewards?do=link|claim|checkin -> 202 { requestId }
// A API só lê o progresso e regista o pedido em `app_invites`; quem cria o convite e dá os prémios é o bot
// (src/invites/requests.js). O jogador vem sempre do token, nunca de um parâmetro.
const crypto = require('crypto');
const { guard, send, httpErr } = require('../lib/http');
const { authenticate, accessOf, limit } = require('../lib/auth');
const { getDb } = require('../lib/mongo');

const PER_REWARD = 5;               // igual a PER_REWARD do bot (src/invites/store.js)
const ACTIONS = ['link', 'claim', 'checkin'];
const BUSY_MS = 30 * 1000;          // enquanto um pedido está em curso não se cria outro
const KEEP_MS = 10 * 60 * 1000;     // o bot apaga-os depois disto (índice TTL)
const DAY_MS = 24 * 3600 * 1000;
const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10);   // dia do Torn (UTC)

// A streak só está viva se o último check-in foi hoje ou ontem. Sem config (bot antigo) a app não a mostra.
function streakOf(doc, config) {
  if (!config) return null;
  const today = doc?.lastDay === dayOf(Date.now());
  const alive = today || doc?.lastDay === dayOf(Date.now() - DAY_MS);
  return { count: alive ? doc.count : 0, best: doc?.best || 0, today, cycle: config.cycle, steps: config.steps };
}

module.exports = guard(async (req, res) => {
  const who = await authenticate(req);
  // Contadores separados: a app lê várias vezes enquanto espera pela resposta do bot.
  if (req.method === 'GET') limit(`rewards-read:${who.tornId}`, 60); else limit(`rewards:${who.tornId}`, 6);
  if (!(await accessOf(who.tornId))) throw httpErr(403, 'not_linked', 'Link your Torn ID in the Discord server with /link first.');

  const db = await getDb();
  const requests = db.collection('app_invites');
  const session = { token: who.token, tokenExp: who.tokenExp };

  if (req.method === 'POST') {
    const action = new URL(req.url, 'http://x').searchParams.get('do');
    if (!ACTIONS.includes(action)) throw httpErr(400, 'bad_action', 'Unknown action.');
    const cur = await requests.findOne({ _id: who.tornId });
    if (cur && cur.status !== 'done' && Date.now() - new Date(cur.createdAt).getTime() < BUSY_MS) {
      if (cur.action !== action) throw httpErr(409, 'busy', 'Another request is still running. Try again in a few seconds.');
      return send(res, 202, { ...session, requestId: cur.requestId });
    }
    const now = Date.now(), requestId = crypto.randomBytes(12).toString('hex');
    await requests.updateOne({ _id: who.tornId },
      { $set: { requestId, action, status: 'pending', createdAt: new Date(now), expireAt: new Date(now + KEEP_MS) }, $unset: { ok: '', message: '' } },
      { upsert: true });
    return send(res, 202, { ...session, requestId });
  }

  const profile = await db.collection('balance_profiles').findOne({ tornId: who.tornId }, { projection: { guildId: 1 } });
  if (!profile) throw httpErr(403, 'not_linked', 'Link your Torn ID in the Discord server with /link first.');
  const streaks = db.collection('app_streaks');
  const [stats, pending, link, last, streak, config] = await Promise.all([
    db.collection('invite_stats').findOne({ _id: profile._id }),
    db.collection('invites').countDocuments({ inviterId: profile._id, status: 'pending' }),
    db.collection('invite_links').findOne({ ownerId: profile._id, guildId: profile.guildId }),
    requests.findOne({ _id: who.tornId }),
    streaks.findOne({ _id: profile._id }),
    streaks.findOne({ _id: 'config' }),
  ]);
  const verified = stats?.count || 0;
  send(res, 200, {
    ...session,
    invites: { per: PER_REWARD, verified, pending, claimable: Math.max(0, Math.floor(verified / PER_REWARD) - (stats?.rewards || 0)) },
    streak: streakOf(streak, config),
    link: link ? 'https://discord.gg/' + link._id : null,
    request: last ? { id: last.requestId, action: last.action, status: last.status, ok: last.ok, message: last.message } : null,
  });
}, ['GET', 'POST']);

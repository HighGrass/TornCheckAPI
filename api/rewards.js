// GET  /api/rewards                 -> { invites: { per, verified, pending, claimable }, streak, link, request }
// POST /api/rewards?do=link|claim|checkin|mission&id=... -> 202 { requestId }
// POST /api/rewards?do=sales  header x-torn-key -> 200 { sales }  (lê o log de vendas; a key não é guardada)
// A API só lê o progresso e regista o pedido em `app_invites`; quem cria o convite e dá os prémios é o bot
// (src/invites/requests.js). O jogador vem sempre do token, nunca de um parâmetro.
const crypto = require('crypto');
const { guard, send, httpErr } = require('../lib/http');
const { authenticate, identify, accessOf, limit } = require('../lib/auth');
const { readSales } = require('../lib/sales');
const { getDb } = require('../lib/mongo');

const PER_REWARD = 5;               // igual a PER_REWARD do bot (src/invites/store.js)
const ACTIONS = ['link', 'claim', 'checkin', 'mission', 'lesson'];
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

// Progresso das missões para a app (o bot volta a confirmar antes de pagar: src/rewards/missions.js).
async function missionsOf(db, userId, tornId) {
  const config = await db.collection('app_missions').findOne({ _id: 'config' });
  if (!config) return null;
  const day = new Date();
  day.setUTCHours(0, 0, 0, 0);
  const week = new Date(day);
  week.setUTCDate(week.getUTCDate() - (week.getUTCDay() + 6) % 7);
  const [streakDoc, sales] = await Promise.all([
    db.collection('app_streaks').findOne({ _id: userId }),
    db.collection('app_sales').findOne({ _id: tornId }),
  ]);
  const ledger = (type, from) => db.collection('balance_ledger').find({ discordId: userId, type, at: { $gte: from } }).toArray();
  return Promise.all(config.missions.map(async (m) => {
    const start = m.period === 'day' ? day : week, key = start.toISOString().slice(0, 10);
    let value = 0, buyers = 0;
    if (m.metric === 'invites') value = await db.collection('invites').countDocuments({ inviterId: userId, status: 'counted', countedAt: { $gte: start } });
    else if (m.metric === 'checkins') value = (streakDoc?.days || []).filter((d) => d >= key).length;
    else if (m.metric === 'sales' || m.metric === 'buyers') {
      const p = sales?.[m.period];
      if (p?.key === key) { buyers = p.buyers; value = m.metric === 'buyers' ? p.buyers : p.total; }
    }
    else if (m.metric === 'deposits') value = (await ledger('deposit', start)).reduce((a, x) => a + x.amount, 0);
    else value = (await ledger('purchase', start)).length;
    const claimed = !!(await db.collection('app_missions').findOne({ _id: `${userId}:${m.id}:${key}` }));
    return { ...m, value, buyers, claimed, done: value >= m.target && buyers >= m.minBuyers };
  }));
}

module.exports = guard(async (req, res) => {
  const who = await authenticate(req);
  // Contadores separados: a app lê várias vezes enquanto espera pela resposta do bot.
  if (req.method === 'GET') limit(`rewards-read:${who.tornId}`, 60); else limit(`rewards:${who.tornId}`, 12);
  if (!(await accessOf(who.tornId))) throw httpErr(403, 'not_linked', 'Link your Torn ID in the Discord server with /link first.');

  const db = await getDb();
  const requests = db.collection('app_invites');
  const session = { token: who.token, tokenExp: who.tokenExp };

  if (req.method === 'POST') {
    const params = new URL(req.url, 'http://x').searchParams;
    const action = params.get('do'), mission = params.get('id') || '';
    if (action === 'sales') {
      limit(`rewards-sales:${who.tornId}`, 3);
      const key = String(req.headers['x-torn-key'] || '').trim();
      // A key tem de ser do próprio jogador, mesmo que o pedido traga também um token.
      if (!key || (await identify(key)).tornId !== who.tornId) throw httpErr(401, 'bad_key', 'Send your own Torn API key.');
      const sales = await readSales(key);
      await db.collection('app_sales').updateOne({ _id: who.tornId }, { $set: { ...sales, at: new Date() } }, { upsert: true });
      return send(res, 200, { ...session, sales });
    }
    if (action === 'mission' && !/^[a-z_]{1,30}$/.test(mission)) throw httpErr(400, 'bad_action', 'Unknown action.');
    if (!ACTIONS.includes(action)) throw httpErr(400, 'bad_action', 'Unknown action.');
    // A streak exige uma resposta hoje; os $25k exigem uma aula ganha. O bot paga.
    if (action === 'checkin' || action === 'lesson') {
      const mine = await db.collection('app_scores').findOne({ _id: `${who.tornId}:${dayOf(Date.now())}` });
      if (!mine || (action === 'lesson' && !mine.won)) throw httpErr(403, 'lesson_required', 'Play today\u2019s lesson first.');
    }
    const cur = await requests.findOne({ _id: who.tornId });
    if (cur && cur.status !== 'done' && Date.now() - new Date(cur.createdAt).getTime() < BUSY_MS) {
      if (cur.action !== action || (cur.mission || '') !== mission) throw httpErr(409, 'busy', 'Another request is still running. Try again in a few seconds.');
      return send(res, 202, { ...session, requestId: cur.requestId });
    }
    const now = Date.now(), requestId = crypto.randomBytes(12).toString('hex');
    await requests.updateOne({ _id: who.tornId },
      { $set: { requestId, action, mission, status: 'pending', createdAt: new Date(now), expireAt: new Date(now + KEEP_MS) }, $unset: { ok: '', message: '' } },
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
    missions: await missionsOf(db, profile._id, who.tornId),
    link: link ? 'https://discord.gg/' + link._id : null,
    request: last ? { id: last.requestId, action: last.action, status: last.status, ok: last.ok, message: last.message } : null,
  });
}, ['GET', 'POST']);

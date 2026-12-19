// GET /api/scan   header x-tmc-token (ou x-torn-key)
// O scan pessoal do jogador (bot "Torn Scan"): só Prime, e só o documento do PRÓPRIO jogador (_id = tornId do token).
// { active: false } se não há sessão aberta. Formato das ofertas igual ao de /api/offers.
const { guard, send, httpErr } = require('../lib/http');
const { authenticate, accessOf, limit } = require('../lib/auth');
const { getScanDb } = require('../lib/scanDb');

module.exports = guard(async (req, res) => {
  const who = await authenticate(req);
  limit(who.tornId, 30);
  const acc = await accessOf(who.tornId);
  if (!acc) throw httpErr(403, 'not_linked', 'Link your Torn ID in the Discord server with /link first.');
  if (acc.plan !== 'prime') throw httpErr(403, 'prime_only', 'My scan is only for Prime members.');

  // _id vem do token assinado, nunca de um parâmetro do pedido: ninguém lê o scan de outro jogador.
  const doc = await (await getScanDb()).collection('scan_results').findOne({ _id: who.tornId });
  const base = { plan: acc.plan, token: who.token, tokenExp: who.tokenExp };
  if (!doc || (doc.expireAt && new Date(doc.expireAt).getTime() <= Date.now())) return send(res, 200, { ...base, active: false });

  const offers = [];
  for (const d of doc.items || []) {
    for (const o of d.offers || []) {
      offers.push({ id: d._id, name: d.name, at: d.at, avg: d.avg, trend7: d.trend7 == null ? null : d.trend7, stability: d.stability == null ? null : d.stability, ...o });
    }
  }
  offers.sort((a, b) => b.score - a.score || b.net - a.net);
  send(res, 200, {
    ...base, active: true, at: doc.at, idleEndsAt: doc.idleEndsAt || null,
    stale: Date.now() - doc.at > 10 * 60 * 1000, total: offers.length, offers: offers.slice(0, 25),
  });
});

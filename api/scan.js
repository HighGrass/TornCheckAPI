// GET /api/scan   header x-tmc-token (ou x-torn-key)
// POST /api/scan?action=open|stop   pede ao bot para abrir/fechar o canal (responde 202; o resultado vem no GET, em `request`).
// O scan pessoal do jogador (bot "Torn Scan"): só o documento do PRÓPRIO jogador (_id = tornId do token).
// Já não exige Prime: o documento só existe enquanto há um scan aberto, e o bot só abre scans a quem tem Scan Machines.
// { active: false } se não há sessão aberta. Formato das ofertas igual ao de /api/offers.
const { guard, send, httpErr } = require('../lib/http');
const { authenticate, accessOf, limit } = require('../lib/auth');
const { versionField } = require('../lib/version');
const { getScanDb } = require('../lib/scanDb');
const control = require('../lib/scanControl');

module.exports = guard(async (req, res) => {
  const who = await authenticate(req);
  limit(who.tornId, 30);
  const acc = await accessOf(who.tornId);
  if (!acc) throw httpErr(403, 'not_linked', 'Link your Torn ID in the Discord server with /link first.');

  if (req.method === 'POST') {
    const sp = new URL(req.url, 'http://x').searchParams;
    const request = await control.send(who.tornId, sp.get('action'), sp.get('p'));
    return send(res, 202, { token: who.token, tokenExp: who.tokenExp, request });
  }

  // _id vem do token assinado, nunca de um parâmetro do pedido: ninguém lê o scan de outro jogador.
  const doc = await (await getScanDb()).collection('scan_results').findOne({ _id: who.tornId });
  const base = { ...(await control.stateOf(who.tornId)), plan: acc.plan, token: who.token, tokenExp: who.tokenExp, ...(await versionField()) };
  if (!doc || (doc.expireAt && new Date(doc.expireAt).getTime() <= Date.now())) return send(res, 200, { ...base, active: false });

  // Optional filters (all are applied to this player's own results only):
  //   ?kind=quality|market   ?rarity=yellow|orange|red   ?source=Market|Bazaar|Auction
  const q = new URL(req.url, 'http://x').searchParams;
  const kind = q.get('kind'), rarity = (q.get('rarity') || '').toLowerCase(), source = (q.get('source') || '').toLowerCase();

  const offers = [];
  for (const d of doc.items || []) {
    for (const o of d.offers || []) {
      offers.push({ id: d._id, name: d.name, at: d.at, avg: d.avg, trend7: d.trend7 == null ? null : d.trend7, stability: d.stability == null ? null : d.stability, ...o });
    }
  }
  // Quality offers have no net profit (informative score only): treat a missing net as 0 so sorting never breaks.
  const isQuality = (o) => o.kind === 'quality';
  const shown = offers.filter((o) => (!kind || (kind === 'quality' ? isQuality(o) : !isQuality(o)))
    && (!rarity || o.rarity === rarity) && (!source || String(o.source || '').toLowerCase() === source));
  shown.sort((a, b) => b.score - a.score || (b.net || 0) - (a.net || 0));
  send(res, 200, {
    ...base, active: true, at: doc.at, idleEndsAt: doc.idleEndsAt || null,
    stale: Date.now() - doc.at > 10 * 60 * 1000, total: shown.length, offers: shown.slice(0, 25),
    counts: { quality: offers.filter(isQuality).length, auction: offers.filter((o) => o.source === 'Auction').length },   // for the userscript tabs (unfiltered)
  });
}, ['GET', 'POST']);

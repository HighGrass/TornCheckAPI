// GET /api/me   header x-torn-key (login) ou x-tmc-token (renovar o plano)
const { guard, send, httpErr } = require('../lib/http');
const { authenticate, accessOf, limit } = require('../lib/auth');
const { versionField } = require('../lib/version');

module.exports = guard(async (req, res) => {
  const who = await authenticate(req);
  limit(who.tornId, 30);
  const acc = await accessOf(who.tornId);
  if (!acc) throw httpErr(403, 'not_linked', 'Link your Torn ID in the Discord server with /link first.');
  send(res, 200, {
    tornId: who.tornId, name: who.name, plan: acc.plan,
    expiresAt: acc.exp ? new Date(acc.exp).getTime() : null,
    token: who.token, tokenExp: who.tokenExp,
    ...(await versionField()),
  });
});

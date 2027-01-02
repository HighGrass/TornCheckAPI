// GET /api/game        -> o minijogo de hoje (sem respostas)
// GET /api/game?a=...  -> o mesmo, mais o resultado dessas respostas
const { guard, send, httpErr } = require('../lib/http');
const { authenticate, accessOf, limit } = require('../lib/auth');
const game = require('../lib/game');

module.exports = guard(async (req, res) => {
  const who = await authenticate(req);
  limit(`game:${who.tornId}`, 60);
  if (!(await accessOf(who.tornId))) throw httpErr(403, 'not_linked', 'Link your Torn ID in the Discord server with /link first.');
  const p = await game.puzzle();
  const a = new URL(req.url, 'http://x').searchParams.get('a');
  const result = p && a ? game.check(p, a) : null;
  if (p && a && !result) throw httpErr(400, 'bad_answer', 'Invalid answer.');
  send(res, 200, { ...game.view(p), result, token: who.token, tokenExp: who.tokenExp });
});

// GET /api/account   header x-tmc-token (or x-torn-key). Only the caller's OWN balance, plan, Scan Machine and movements.
const { guard, send, httpErr } = require('../lib/http');
const { authenticate, accessOf, limit } = require('../lib/auth');
const { getDb } = require('../lib/mongo');

// Same rules as the main bot (src/machines/rules.js). Old documents count slots (1 -> 1, 2-3 -> 2, 4+ -> 3; Prime counts as one).
function machineOf(doc, prime, now) {
  let level = 0, exp = null;
  if (doc && doc.level) {
    if (doc.expiresAt > now) { level = doc.level; exp = doc.expiresAt; }
  } else if (doc) {
    const ends = (doc.slots || []).filter((s) => s && s.expiresAt > now).map((s) => s.expiresAt).sort((a, b) => b - a);
    const bonus = prime ? 1 : 0, n = ends.length + bonus;
    if (ends.length) {
      level = n >= 4 ? 3 : n >= 2 ? 2 : 1;
      exp = ends[[0, 1, 2, 4][level] - bonus - 1];
    }
  }
  if (prime && !level) level = 1;
  return { level, expiresAt: exp ? +exp : null };
}

module.exports = guard(async (req, res) => {
  const who = await authenticate(req);
  limit(who.tornId, 30);
  const acc = await accessOf(who.tornId);
  const db = await getDb();
  const profile = acc && await db.collection('balance_profiles').findOne({ tornId: who.tornId }, { projection: { balance: 1 } });
  if (!profile) throw httpErr(403, 'not_linked', 'Link your Torn ID in the Discord server with /link first.');
  const [machine, ledger] = await Promise.all([
    db.collection('scan_machines').findOne({ _id: profile._id }),
    db.collection('balance_ledger').find({ discordId: profile._id }, { projection: { _id: 0, at: 1, note: 1, amount: 1 } }).sort({ at: -1 }).limit(10).toArray(),
  ]);
  send(res, 200, {
    balance: profile.balance || 0, plan: acc.plan, expiresAt: acc.exp ? +new Date(acc.exp) : null,
    machine: machineOf(machine, acc.plan === 'prime', new Date()),
    history: ledger.map((x) => ({ at: +x.at, note: x.note, amount: x.amount })),
    token: who.token, tokenExp: who.tokenExp,
  });
});
module.exports.machineOf = machineOf;

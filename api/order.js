// POST /api/order?item=plan:economy|plan:prime
// Only records the order in `app_orders`. Nothing is charged here: a Torn API key (even Public) is enough to log in,
// so the main bot asks the player to confirm in a Discord DM before it charges.
// Off until ORDERS_ENABLED=1 (set it after the bot that handles the orders is running).
const crypto = require('crypto');
const { guard, send, httpErr } = require('../lib/http');
const { authenticate, accessOf, limit } = require('../lib/auth');
const { getDb } = require('../lib/mongo');

const ITEMS = ['plan:economy', 'plan:prime'];
const KEEP_MS = 10 * 60 * 1000;

module.exports = guard(async (req, res) => {
  if (process.env.ORDERS_ENABLED !== '1') throw httpErr(404, 'not_available', 'The Shop is not active yet. Use /plan buy in Discord.');
  const who = await authenticate(req);
  limit(who.tornId, 6);
  if (!(await accessOf(who.tornId))) throw httpErr(403, 'not_linked', 'Link your Torn ID in the Discord server with /link first.');
  const item = new URL(req.url, 'http://x').searchParams.get('item') || '';
  if (item.startsWith('machine:')) throw httpErr(409, 'not_supported', 'Buy Scan Machines with /machine buy in Discord for now.');
  if (!ITEMS.includes(item)) throw httpErr(400, 'bad_item', 'Unknown item.');

  const col = (await getDb()).collection('app_orders');
  const cur = await col.findOne({ _id: who.tornId });
  if (cur && cur.status === 'processing' && Date.now() - cur.createdAt < KEEP_MS) throw httpErr(409, 'busy', 'Your last order is still being processed.');
  if (cur && Date.now() - cur.createdAt < 30000) throw httpErr(429, 'rate_limited', 'Wait a few seconds before a new order.');
  const now = Date.now();
  await col.updateOne({ _id: who.tornId },
    { $set: { orderId: crypto.randomBytes(12).toString('hex'), item, status: 'pending', createdAt: new Date(now), expireAt: new Date(now + KEEP_MS) } },
    { upsert: true });
  send(res, 202, { token: who.token, tokenExp: who.tokenExp });
}, ['POST']);

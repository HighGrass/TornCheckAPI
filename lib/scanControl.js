// Pedidos de abrir/fechar o scan. A API só os regista em `scan_commands`; quem os executa é o bot "Torn Scan".
const { httpErr } = require('./http');
const { getScanDb } = require('./scanDb');

const ACTIONS = ['open', 'stop', 'panel', 'add', 'remove', 'auction', 'settings', 'weight', 'mute', 'reset'];
const BUSY_MS = 60 * 1000;          // enquanto um pedido está em curso não se cria outro
const KEEP_MS = 10 * 60 * 1000;     // o bot apaga-os depois disto (índice TTL)

const view = (c) => (c ? { action: c.action, status: c.status, at: new Date(c.createdAt).getTime(), ...(c.result || {}) } : null);

async function send(tornId, action, raw) {
  let params = {};
  try { if (raw && raw.length <= 1500) params = JSON.parse(raw); else if (raw) throw 0; }
  catch { throw httpErr(400, 'bad_params', 'Invalid or too long request.'); }
  if (!ACTIONS.includes(action)) throw httpErr(400, 'bad_action', 'Unknown action.');
  const col = (await getScanDb()).collection('scan_commands');
  const cur = await col.findOne({ _id: tornId });
  if (cur && cur.status !== 'done' && Date.now() - new Date(cur.createdAt).getTime() < BUSY_MS) {
    if (cur.action !== action) throw httpErr(409, 'busy', 'Another request is still running. Try again in a few seconds.');
    return view(cur);
  }
  const now = Date.now();
  const doc = { action, params, status: 'pending', createdAt: new Date(now), expireAt: new Date(now + KEEP_MS), result: null };
  await col.updateOne({ _id: tornId }, { $set: doc }, { upsert: true });
  return view(doc);
}

/** { open, request } do próprio jogador. Se faltar a permissão, o resto do /scan continua a funcionar. */
async function stateOf(tornId) {
  try {
    const db = await getScanDb();
    const [session, cmd] = await Promise.all([
      db.collection('scan_sessions').findOne({ tornId }),
      db.collection('scan_commands').findOne({ _id: tornId }),
    ]);
    return { open: Boolean(session), request: view(cmd) };
  } catch (e) {
    console.error('[api] scan state:', e.message);
    return {};
  }
}

module.exports = { send, stateOf };

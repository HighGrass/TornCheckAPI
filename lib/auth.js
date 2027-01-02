// Identidade = dono da API key do Torn (a key só serve para dizer quem é o jogador).
// A key é validada UMA vez e trocada por um token assinado (12 h); o plano é lido da BD em cada pedido.
const crypto = require('crypto');
const { getDb } = require('./mongo');
const { httpErr } = require('./http');

const TOKEN_MS = 12 * 3600 * 1000;
const secret = () => {
  const s = process.env.SESSION_SECRET || '';
  if (s.length < 32) throw Object.assign(new Error('server_misconfigured'), { status: 500 });
  return s;
};
const mac = (body) => crypto.createHmac('sha256', secret()).update(body).digest('base64url');

function sign(payload) {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return body + '.' + mac(body);
}
function verify(token) {
  if (typeof token !== 'string' || token.length > 600) return null;
  const [body, sig] = token.split('.');
  if (!body || !sig) return null;
  const a = Buffer.from(sig), b = Buffer.from(mac(body));
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    return p && Number.isInteger(p.t) && p.e > Date.now() ? p : null;
  } catch { return null; }
}

async function identify(key) {
  if (!/^[A-Za-z0-9]{16}$/.test(key)) throw httpErr(401, 'bad_key', 'That does not look like a Torn API key.');
  let r;
  try {
    // A key vai num header (não no URL) para nunca aparecer em logs.
    r = await fetch('https://api.torn.com/v2/user/basic', { headers: { Authorization: 'ApiKey ' + key }, signal: AbortSignal.timeout(8000) });
  } catch { throw httpErr(502, 'torn_unavailable', 'Torn API did not answer. Try again in a minute.'); }
  const j = await r.json().catch(() => null);
  if (!j) throw httpErr(502, 'torn_unavailable', 'Torn API did not answer. Try again in a minute.');
  if (j.error) {
    const c = j.error.code;
    if ([2, 10, 13, 18].includes(c)) throw httpErr(401, 'bad_key', 'Torn rejected this API key.');
    if ([5, 8, 9].includes(c)) throw httpErr(503, 'torn_busy', 'Torn API is busy. Try again in a minute.');
    throw httpErr(502, 'torn_error', 'Torn API error.');
  }
  const p = j.profile || j;
  const id = Number(p.id != null ? p.id : p.player_id);
  if (!Number.isInteger(id) || id <= 0) throw httpErr(502, 'torn_error', 'Could not read the player from Torn.');
  return { tornId: id, name: String(p.name || '').slice(0, 40) };
}

/** { tornId, name, token?, tokenExp? } — token só vem quando acabou de ser emitido. */
async function authenticate(req) {
  const tok = req.headers['x-tmc-token'], key = req.headers['x-torn-key'];
  if (tok) {
    const p = verify(String(tok));
    if (p) return { tornId: p.t, name: p.n || '' };
    if (!key) throw httpErr(401, 'token_expired', 'Session expired.');
  }
  if (!key) throw httpErr(401, 'missing_credentials', 'Missing Torn API key.');
  const who = await identify(String(key).trim());
  const e = Date.now() + TOKEN_MS;
  return { ...who, token: sign({ t: who.tornId, n: who.name, e }), tokenExp: e };
}

/** Plano atual do jogador (lido da BD) ou null se não tem o Torn ID ligado no Discord (/link). */
async function accessOf(tornId) {
  const now = Date.now();
  const cache = global.__tmcAccess || (global.__tmcAccess = new Map());
  const hit = cache.get(tornId);
  if (hit && now - hit.at < 30000) return hit.value;
  const doc = await (await getDb()).collection('userscript_access').findOne({ _id: tornId });
  if (!doc) {
    cache.set(tornId, { at: now, value: null });
    return null;
  }
  const expired = doc.plan !== 'free' && (!doc.exp || new Date(doc.exp).getTime() <= now);
  const value = { plan: expired ? 'free' : doc.plan, exp: expired ? null : doc.exp };
  cache.set(tornId, { at: now, value });
  if (cache.size > 2000) for (const [id, v] of cache) if (now - v.at > 60000) cache.delete(id);
  return value;
}

// Limite por jogador (por instância: é uma proteção simples, não um limite global).
function limit(id, max) {
  const m = global.__tmcHits || (global.__tmcHits = new Map()), now = Date.now();
  const a = (m.get(id) || []).filter((t) => now - t < 60000);
  if (a.length >= max) throw httpErr(429, 'rate_limited', 'Too many requests. Slow down.');
  a.push(now); m.set(id, a);
  if (m.size > 2000) for (const [k, v] of m) if (!v.length || now - v[v.length - 1] > 60000) m.delete(k);
}

module.exports = { authenticate, identify, accessOf, limit, sign, verify };

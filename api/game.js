// GET  /api/game              -> estado de hoje, pergunta atual e ranking
// POST /api/game?do=start     -> nova aula (as que quiser); v=3 obrigatório (puzzles de ordenar)
// POST /api/game?do=answer&a=N   (nas de ordenar: a=2,0,1)
// As respostas certas ficam no servidor. Escreve em app_lessons e app_scores.
const crypto = require('crypto');
const { guard, send, httpErr } = require('../lib/http');
const { authenticate, accessOf, limit } = require('../lib/auth');
const { getDb } = require('../lib/mongo');
const game = require('../lib/game');

const START_MS = 9000;

async function ranking(db, me, day) {
  const since = game.dayOf(Date.parse(day) - 6 * 86400000);
  const rows = await db.collection('app_scores').aggregate([
    { $match: { day: { $gte: since } } },
    { $group: { _id: '$tornId', name: { $last: '$name' }, week: { $sum: '$score' }, today: { $sum: { $cond: [{ $eq: ['$day', day] }, '$score', 0] } }, played: { $max: { $eq: ['$day', day] } } } },
  ]).toArray();
  const all = [...rows.map((r) => ({ name: r.name || `Player ${r._id}`, today: r.played ? r.today : null, week: r.week, me: r._id === me }))]
    .sort((a, b) => b.week - a.week);
  all.forEach((r, i) => { r.rank = i + 1; });
  const scored = all.filter((r) => r.today != null);
  // Sem ninguém a jogar hoje não há média.
  return { average: scored.length ? Math.round(scored.reduce((n, r) => n + r.today, 0) / scored.length) : null, rows: all.filter((r, i) => i < 20 || r.me) };
}

// A pergunta em curso, sem a resposta.
function open(l) {
  if (!l || l.i >= l.qs.length || !l.lives) return null;
  const x = l.qs[l.i];
  return { i: l.i, total: l.qs.length, lives: l.lives, q: x.q, o: x.o, charts: x.charts ? x.s.map((s) => ({ n: s.n, h: s.h })) : null,
    book: x.book || null, type: x.type || 'choice', hint: x.hint || null, d: x.d || null };
}

module.exports = guard(async (req, res) => {
  const who = await authenticate(req);
  limit(`game:${who.tornId}`, 90);
  if (!(await accessOf(who.tornId))) throw httpErr(403, 'not_linked', 'Link your Torn ID in the Discord server with /link first.');
  const db = await getDb(), day = game.dayOf(), lessons = db.collection('app_lessons'), scores = db.collection('app_scores');
  const sid = `${who.tornId}:${day}`, params = new URL(req.url, 'http://x').searchParams;
  let l = await lessons.findOne({ _id: who.tornId, day }), result = null;

  if (req.method === 'POST' && params.get('do') === 'start') {
    if (params.get('v') !== '3') throw httpErr(426, 'update', 'Update Torn Check to play the new lesson.');
    // Sem dados do mercado a aula sai só com o banco de perguntas: o streak nunca fica bloqueado.
    // Cada pedido continua a preparar o que falta.
    // O script desiste aos 15 s: se os dados demorarem, a aula sai já com o banco.
    let timer;
    const items = await Promise.race([game.market(db), new Promise((done) => { timer = setTimeout(done, START_MS, []); })])
      .catch((e) => { console.error('[game] market:', e.code || e.message); return []; });
    clearTimeout(timer);
    const qs = game.lesson(items.length >= game.MIN_ITEMS ? items : []);
    l = { day, id: crypto.randomBytes(8).toString('hex'), qs, i: 0, lives: 3, good: 0 };
    await lessons.updateOne({ _id: who.tornId }, { $set: l }, { upsert: true });
  } else if (req.method === 'POST') {
    const q = open(l), picks = String(params.get('a') ?? '').split(',').map(Number);
    const valid = q && picks.length === (q.type === 'order' ? q.o.length : 1) && new Set(picks).size === picks.length
      && picks.every((n) => Number.isInteger(n) && n >= 0 && n < q.o.length);
    if (params.get('do') !== 'answer' || !valid) throw httpErr(400, 'bad_answer', 'Start a new lesson.');
    const x = l.qs[l.i], ok = picks.join() === [x.w].flat().join();
    const a = x.type === 'order' ? picks : picks[0];
    const done = await lessons.updateOne({ _id: who.tornId, id: l.id, i: l.i }, { $inc: { i: 1, good: ok ? 1 : 0, lives: ok ? 0 : -1 } });
    if (!done.modifiedCount) throw httpErr(409, 'busy', 'Already answered.');
    l.i += 1; l.good += ok ? 1 : 0; l.lives -= ok ? 0 : 1;
    result = { ok, a, w: x.w, items: x.s, why: x.why || null, wall: x.wall || null, v: x.v || null };
    // A pontuação do dia é a da primeira aula; vencer pode ser em qualquer uma.
    await scores.updateOne({ _id: sid }, { $setOnInsert: { tornId: who.tornId, day, lesson: l.id, won: false }, $set: { name: who.name } }, { upsert: true });
    await scores.updateOne({ _id: sid, lesson: l.id }, { $set: { score: Math.round((l.good / game.ROUNDS) * 100) } });
    if (l.i === l.qs.length && l.lives > 0) await scores.updateOne({ _id: sid }, { $set: { won: true } });
  }

  const mine = await scores.findOne({ _id: sid });
  const profile = await db.collection('balance_profiles').findOne({ tornId: who.tornId });
  const paid = !!(profile && await db.collection('app_missions').findOne({ _id: `${profile._id}:lesson:${day}` }));
  send(res, 200, {
    day, question: open(l), result, good: l?.good || 0, lives: l?.lives ?? 3,
    played: !!mine, score: mine?.score ?? null, won: !!mine?.won, paid,
    ranking: await ranking(db, who.tornId, day), token: who.token, tokenExp: who.tokenExp,
  });
}, ['GET', 'POST']);

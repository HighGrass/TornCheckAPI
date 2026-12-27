const send = (res, status, body) => {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.end(JSON.stringify(body));
};

const httpErr = (status, code, message) => Object.assign(new Error(code), { status, code, publicMessage: message });

// Só os métodos pedidos (por defeito GET). Erros conhecidos saem com o seu código; os desconhecidos nunca mostram detalhes.
const guard = (handler, methods = ['GET']) => async (req, res) => {
  if (!methods.includes(req.method)) { res.setHeader('Allow', methods.join(', ')); return send(res, 405, { error: 'method_not_allowed' }); }
  try { await handler(req, res); }
  catch (e) {
    if (e && e.code && e.status) return send(res, e.status, { error: e.code, message: e.publicMessage });
    console.error('[api]', e && e.message);
    send(res, 500, { error: 'server_error' });
  }
};

module.exports = { send, httpErr, guard };

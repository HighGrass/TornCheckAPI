const crypto = require('crypto');

const mix = (a) => a.map((x) => [crypto.randomInt(1e9), x]).sort((x, y) => x[0] - y[0]).map((p) => p[1]);

// Um item de cada tipo à vez, para as cartas não serem todas do tipo mais numeroso.
function deal(items, n) {
  const groups = new Map();
  for (const x of mix(items)) groups.set(x.type || '', [...(groups.get(x.type || '') || []), x]);
  const queues = mix([...groups.values()]), out = [];
  while (out.length < n && queues.some((q) => q.length)) {
    for (const q of queues) if (q.length && out.length < n) out.push(q.pop());
  }
  return out;
}

module.exports = { deal };

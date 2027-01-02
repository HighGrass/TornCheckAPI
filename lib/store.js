// O que se guarda de cada jogador: UM documento pequeno em app_ideals, com o mesmo Torn ID do perfil.
//   _id  Torn ID
//   a    respostas do treino, 2 bytes cada (id do item * 2 + gostou), da mais antiga para a mais recente
//   m    perfil feito à mão, 1 byte por traço (-100 a 100); só existe enquanto estiver em uso
//   s    definições do treino, só as que diferem das de fábrica
// O perfil aprendido não é guardado: calcula-se a partir das respostas.
const MEMORY = 300, MAX_ID = 32767, ALL_TRAITS = 511;
const DEFAULTS = { t: ALL_TRAITS, c: 0, p: 0, n: MEMORY, k: 1 };   // traços, cartas, preço, memória, contar picks pagos
const ALLOWED = {
  t: (x) => x >= 0 && x <= ALL_TRAITS, c: (x) => x >= 0 && x <= 2, p: (x) => x >= 0 && x <= 2,
  n: (x) => [50, 150, MEMORY].includes(x), k: (x) => x === 0 || x === 1,
};

const bytes = (x) => (x ? Buffer.from(x.buffer || x) : Buffer.alloc(0));   // o driver devolve Binary

function unpack(a) {
  const b = bytes(a), out = new Map();
  for (let i = 0; i + 1 < b.length; i += 2) { const n = b.readUInt16LE(i); out.set(n >> 1, !!(n & 1)); }
  return out;
}
function pack(votes) {
  const list = [...votes].filter(([id]) => id <= MAX_ID).slice(-MEMORY), b = Buffer.alloc(list.length * 2);
  list.forEach(([id, like], i) => b.writeUInt16LE(id * 2 + (like ? 1 : 0), i * 2));
  return b;
}
// Uma resposta repetida passa para o fim: é a mais recente.
function add(a, answers) {
  const votes = unpack(a);
  for (const [id, like] of answers) { votes.delete(id); votes.set(id, like); }
  return pack(votes);
}

const settingsOf = (doc) => ({ ...DEFAULTS, ...doc?.s });
function cleanSettings(raw) {
  const s = {};
  for (const [k, ok] of Object.entries(ALLOWED)) {
    const x = raw[k] == null || raw[k] === '' ? NaN : Number(raw[k]);
    if (!Number.isInteger(x) || !ok(x)) return null;
    if (x !== DEFAULTS[k]) s[k] = x;
  }
  return s;
}

const packLean = (values) => Buffer.from(Int8Array.from(values, Math.round).buffer);
const unpackLean = (m) => (m ? [...new Int8Array(bytes(m))] : null);

module.exports = { MEMORY, DEFAULTS, unpack, add, settingsOf, cleanSettings, packLean, unpackLean };

// Versão mais recente do userscript (definida no Discord com /userscript version).
const { getDb } = require('./mongo');

const TTL_MS = 30000;
/** { latestVersion } ('' = aviso desligado). Se a BD falhar devolve {}: a versão nunca faz falhar o pedido. */
async function versionField() {
  const c = global.__tmcVersion;
  if (c && Date.now() - c.t < TTL_MS) return c.v;
  try {
    const doc = await (await getDb()).collection('userscript_meta').findOne({ _id: 'version' });
    const v = { latestVersion: String((doc && doc.latest) || '') };
    global.__tmcVersion = { t: Date.now(), v };
    return v;
  } catch (e) {
    console.error('[api] version:', e.message);
    return {};
  }
}

module.exports = { versionField };

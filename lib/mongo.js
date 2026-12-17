// Uma ligação por instância da função (reutilizada entre pedidos).
const { MongoClient } = require('mongodb');

function getDb() {
  if (!global.__tmcDb) {
    const uri = process.env.MONGODB_URI, name = process.env.MONGODB_DB;
    if (!uri || !name) throw Object.assign(new Error('server_misconfigured'), { status: 500 });
    global.__tmcDb = new MongoClient(uri, { maxPoolSize: 3, serverSelectionTimeoutMS: 8000, socketTimeoutMS: 15000 })
      .connect().then((c) => c.db(name))
      .catch((e) => { global.__tmcDb = null; throw e; });
  }
  return global.__tmcDb;
}

module.exports = { getDb };

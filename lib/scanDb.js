// Second connection: the scan bot's OWN database, READ-ONLY user, only the scan_results collection is needed.
// (Separate from lib/mongo.js, which points to the main bot's database.)
const { MongoClient } = require('mongodb');

function getScanDb() {
  if (!global.__tmcScanDb) {
    const uri = process.env.SCAN_MONGODB_URI, name = process.env.SCAN_MONGODB_DB;
    if (!uri || !name) throw Object.assign(new Error('server_misconfigured'), { status: 500 });
    global.__tmcScanDb = new MongoClient(uri, { maxPoolSize: 2, serverSelectionTimeoutMS: 8000, socketTimeoutMS: 15000 })
      .connect().then((c) => c.db(name))
      .catch((e) => { global.__tmcScanDb = null; throw e; });
  }
  return global.__tmcScanDb;
}

module.exports = { getScanDb };

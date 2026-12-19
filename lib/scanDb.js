// Scan results live in the same database as everything else by default: the scan bot writes `scan_results`
// in the shared MONGODB_DB, and this API reads it with the normal connection (lib/mongo.js).
// SCAN_MONGODB_URI + SCAN_MONGODB_DB are OPTIONAL: set BOTH only if the scan bot uses a separate database.
const { MongoClient } = require('mongodb');
const { getDb } = require('./mongo');

function getScanDb() {
  const uri = process.env.SCAN_MONGODB_URI, name = process.env.SCAN_MONGODB_DB;
  if (!uri || !name) return getDb();                       // shared database (default)
  if (!global.__tmcScanDb) {
    global.__tmcScanDb = new MongoClient(uri, { maxPoolSize: 2, serverSelectionTimeoutMS: 8000, socketTimeoutMS: 15000 })
      .connect().then((c) => c.db(name))
      .catch((e) => { global.__tmcScanDb = null; throw e; });
  }
  return global.__tmcScanDb;
}

module.exports = { getScanDb };

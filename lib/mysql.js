const mysql = require('mysql2/promise');
const { DB } = require('../config');

let pool = null;

function isConfigured() {
  return Boolean(DB.host && DB.user && DB.database);
}

function getPool() {
  if (!isConfigured()) return null;
  if (!pool) {
    pool = mysql.createPool({
      host: DB.host,
      port: DB.port,
      user: DB.user,
      password: DB.password,
      database: DB.database,
      waitForConnections: true,
      connectionLimit: 10,
      enableKeepAlive: true,
      keepAliveInitialDelay: 0,
    });
  }
  return pool;
}

module.exports = { getPool, isConfigured };

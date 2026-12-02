
const mysql = require('mysql2');
require('dotenv').config();

const db = mysql.createPool({
  host: process.env.DB_HOST,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME,
  port: Number(process.env.DB_PORT) || 4000,

  ssl: {
    minVersion: 'TLSv1.2',
    ca: process.env.DB_SSL_CA
  },

  waitForConnections: true,
  connectionLimit: 10,
  queueLimit: 0
});

db.getConnection((err, connection) => {
  if (err) {
    console.error('❌ TiDB connection error:', err.message);
    return;
  }

  console.log('✅ Connected to TiDB Cloud!');
  connection.release();
});

db.on('error', (err) => {
  console.error('❌ Database error:', err.message);
});

module.exports = db;

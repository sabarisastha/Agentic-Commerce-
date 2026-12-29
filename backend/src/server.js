const dns = require('dns');

// Prefer IPv4 first on Windows to avoid IPv6 connection timeouts to external APIs
dns.setDefaultResultOrder('ipv4first');

const environment = require('./config/environment');
const { getDb } = require('./config/database');
const app = require('./app');

// Initialize SQLite database and seed catalog if empty
getDb();

const server = app.listen(environment.port, () => {
  console.log(`Server running on port ${environment.port}`);
});

// Prevent unexpected async errors from crashing the Node process
process.on('unhandledRejection', (reason) => {
  console.error('[UNHANDLED REJECTION]', reason);
});

process.on('uncaughtException', (err) => {
  console.error('[UNCAUGHT EXCEPTION]', err);
});

module.exports = server;

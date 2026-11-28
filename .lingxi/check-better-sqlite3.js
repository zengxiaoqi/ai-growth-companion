// Check better-sqlite3 native addon loads on a given node binary
const path = require('path');
const backendDir = '/home/zxq/ai-growth-companion/src/backend/node_modules/better-sqlite3';
try {
  const m = require(backendDir);
  const db = new m(':memory:');
  console.log('better-sqlite3 OK, version =', db.prepare('select 1 as x').get().x);
  db.close();
} catch (e) {
  console.log('better-sqlite3 FAILED:', e.message.split('\n')[0]);
}

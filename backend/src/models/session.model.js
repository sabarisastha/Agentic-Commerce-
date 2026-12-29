const { getDb } = require('../config/database');

function findById(sessionId) {
  return getDb().prepare('SELECT * FROM Session WHERE id = ?').get(sessionId) || null;
}

function create(sessionId, initialState = 'CART_BUILDING') {
  getDb().prepare('INSERT INTO Session (id, state) VALUES (?, ?)').run(sessionId, initialState);
  return { id: sessionId, state: initialState };
}

function updateState(sessionId, state) {
  getDb().prepare('UPDATE Session SET state = ? WHERE id = ?').run(state, sessionId);
}

function countAll() {
  const row = getDb().prepare('SELECT COUNT(DISTINCT id) as cnt FROM Session').get();
  return row ? row.cnt : 0;
}

module.exports = {
  findById,
  create,
  updateState,
  countAll,
};

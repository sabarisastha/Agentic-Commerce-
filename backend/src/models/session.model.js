const { getDb } = require('../config/database');

function findById(sessionId) {
  return getDb().prepare('SELECT * FROM Session WHERE id = ?').get(sessionId) || null;
}

function create(sessionId, initialState = 'CART_BUILDING', sessionToken = null) {
  getDb()
    .prepare('INSERT INTO Session (id, state, session_token) VALUES (?, ?, ?)')
    .run(sessionId, initialState, sessionToken);
  return findById(sessionId);
}

function updateState(sessionId, state) {
  getDb().prepare('UPDATE Session SET state = ? WHERE id = ?').run(state, sessionId);
}

function updateSessionToken(sessionId, sessionToken) {
  getDb().prepare('UPDATE Session SET session_token = ? WHERE id = ?').run(sessionToken, sessionId);
}

function updateApproval(sessionId, { approvedTotal, approvalToken, checkoutKey }) {
  getDb()
    .prepare(
      'UPDATE Session SET approved_total = ?, approval_token = ?, checkout_key = ? WHERE id = ?'
    )
    .run(approvedTotal, approvalToken, checkoutKey, sessionId);
}

function clearApproval(sessionId) {
  getDb()
    .prepare('UPDATE Session SET approved_total = NULL, approval_token = NULL, checkout_key = NULL WHERE id = ?')
    .run(sessionId);
}

function clearApprovalToken(sessionId) {
  getDb().prepare('UPDATE Session SET approval_token = NULL WHERE id = ?').run(sessionId);
}

function countAll() {
  const row = getDb().prepare('SELECT COUNT(DISTINCT id) as cnt FROM Session').get();
  return row ? row.cnt : 0;
}

module.exports = {
  findById,
  create,
  updateState,
  updateSessionToken,
  updateApproval,
  clearApproval,
  clearApprovalToken,
  countAll,
};

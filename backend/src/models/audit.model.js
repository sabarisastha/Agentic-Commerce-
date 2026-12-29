const { getDb } = require('../config/database');

function formatPayload(rawPayload) {
  try {
    return JSON.stringify(JSON.parse(rawPayload), null, 2);
  } catch {
    return rawPayload;
  }
}

function logEvent(sessionId, eventType, data) {
  getDb()
    .prepare('INSERT INTO AuditLog (session_id, event_type, payload) VALUES (?, ?, ?)')
    .run(sessionId, eventType, JSON.stringify(data));
  console.log(`[AUDIT] ${eventType} for session ${sessionId}`);
}

function getLogs(sessionId) {
  const db = getDb();
  const rows = sessionId
    ? db.prepare('SELECT * FROM AuditLog WHERE session_id = ? ORDER BY timestamp ASC').all(sessionId)
    : db.prepare('SELECT * FROM AuditLog ORDER BY timestamp ASC').all();

  return rows.map((row) => ({
    ...row,
    payload: formatPayload(row.payload),
  }));
}

function countSearches() {
  const row = getDb()
    .prepare("SELECT COUNT(*) as cnt FROM AuditLog WHERE event_type = 'tool_call' AND payload LIKE '%search_products%'")
    .get();
  return row ? row.cnt : 0;
}

function countCartAdds() {
  const row = getDb()
    .prepare("SELECT COUNT(*) as cnt FROM AuditLog WHERE event_type = 'tool_call' AND payload LIKE '%add_to_cart%'")
    .get();
  return row ? row.cnt : 0;
}

function countCheckoutsInitiated() {
  const row = getDb()
    .prepare(
      "SELECT COUNT(*) as cnt FROM AuditLog WHERE event_type = 'state_transition' AND (payload LIKE '%AWAITING_USER_APPROVAL%' OR payload LIKE '%Requested payment auth%')"
    )
    .get();
  return row ? row.cnt : 0;
}

function countAuthApproved() {
  const row = getDb()
    .prepare("SELECT COUNT(*) as cnt FROM AuditLog WHERE event_type = 'state_transition' AND payload LIKE '%AUTHORIZED%'")
    .get();
  return row ? row.cnt : 0;
}

function findRecentTrustEvents(limit = 20) {
  return getDb()
    .prepare(
      `SELECT event_type, payload, timestamp
       FROM AuditLog
       WHERE event_type IN ('trust_boundary_enforced', 'tool_error', 'payment_failed')
       ORDER BY timestamp DESC
       LIMIT ?`
    )
    .all(limit);
}

module.exports = {
  logEvent,
  getLogs,
  countSearches,
  countCartAdds,
  countCheckoutsInitiated,
  countAuthApproved,
  findRecentTrustEvents,
};

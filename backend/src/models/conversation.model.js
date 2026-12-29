const { getDb } = require('../config/database');

function insertMessage(sessionId, msg) {
  const content =
    msg.role === 'tool'
      ? typeof msg.content === 'string' && msg.content.length > 0
        ? msg.content
        : JSON.stringify({ error: 'Tool returned no content' })
      : msg.content ?? null;

  getDb()
    .prepare(
      `INSERT INTO ConversationMessage (session_id, role, content, tool_calls, tool_call_id, name)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run(
      sessionId,
      msg.role,
      content,
      msg.tool_calls ? JSON.stringify(msg.tool_calls) : null,
      msg.tool_call_id || null,
      msg.name || null
    );
}

function findRawBySessionId(sessionId) {
  return getDb()
    .prepare('SELECT * FROM ConversationMessage WHERE session_id = ? ORDER BY id ASC')
    .all(sessionId);
}

function deleteBySessionId(sessionId) {
  getDb().prepare('DELETE FROM ConversationMessage WHERE session_id = ?').run(sessionId);
}

module.exports = {
  insertMessage,
  findRawBySessionId,
  deleteBySessionId,
};

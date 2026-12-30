const clients = {}; // session_id -> Express response object

function addClient(sessionId, res) {
  if (clients[sessionId] && clients[sessionId] !== res) {
    removeClient(sessionId);
  }

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    'Connection': 'keep-alive',
  });

  clients[sessionId] = res;

  // Send initial connected message
  emitEvent(sessionId, 'status', { label: 'Connected', done: true });
}

function removeClient(sessionId, expectedRes = null) {
  const res = clients[sessionId];
  if (!res) return;

  // If closing an older tab/connection, never close a newer active stream
  if (expectedRes && res !== expectedRes) {
    return;
  }

  delete clients[sessionId];
  if (!res.writableEnded && !res.destroyed) {
    try {
      res.end();
    } catch {
      // Ignore socket close errors on disconnect
    }
  }
}

function emitEvent(sessionId, type, data) {
  const res = clients[sessionId];
  if (!res || res.writableEnded || res.destroyed) {
    return;
  }

  try {
    const payload = { type, ...data };
    res.write(`data: ${JSON.stringify(payload)}\n\n`);
  } catch (err) {
    console.error(`[SSE] Failed writing event "${type}" for session ${sessionId}:`, err.message);
    removeClient(sessionId, res);
  }
}

module.exports = {
  addClient,
  removeClient,
  emitEvent,
};

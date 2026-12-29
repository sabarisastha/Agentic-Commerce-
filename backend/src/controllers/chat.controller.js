const AppError = require('../utils/appError');
const { addClient, removeClient } = require('../utils/sseManager');
const agentService = require('../services/agent/agent.service');

function stream(req, res) {
  const { sessionId } = req.params;
  addClient(sessionId, res);

  req.on('close', () => {
    removeClient(sessionId);
  });
}

function sendMessage(req, res) {
  const { sessionId } = req.params;
  const { message } = req.body || {};

  if (typeof message !== 'string' || !message.trim()) {
    throw new AppError('Message is required', 400, 'VALIDATION_ERROR');
  }

  // Run agent loop in background; SSE manager pushes events to the client
  agentService.runAgent(sessionId, message.trim()).catch(console.error);

  res.status(202).json({ status: 'processing' });
}

module.exports = {
  stream,
  sendMessage,
};

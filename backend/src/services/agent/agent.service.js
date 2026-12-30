const tools = require('./tools');
const systemPrompt = require('./systemPrompt');
const llmClient = require('./llmClient');
const toolExecutor = require('./toolExecutor');
const { emitEvent } = require('../../utils/sseManager');
const conversationModel = require('../../models/conversation.model');

const MAX_HISTORY_MESSAGES = 10;
const MAX_LOOP_ITERATIONS = 10;

// Serializes concurrent runAgent calls per session so history & tool calls never overlap
const sessionQueues = new Map();

function parseToolCalls(rawToolCalls) {
  if (!rawToolCalls) return null;
  try {
    return JSON.parse(rawToolCalls);
  } catch {
    return null;
  }
}

function loadHistory(sessionId) {
  const rows = conversationModel.findRawBySessionId(sessionId);
  if (rows.length === 0) return null;

  return rows.map((row) => {
    const msg = { role: row.role };
    if (typeof row.content === 'string' && row.content.length > 0) {
      msg.content = row.content;
    } else if (row.role === 'tool') {
      msg.content = JSON.stringify({ error: 'Tool result was missing from stored history' });
    }
    const parsedCalls = parseToolCalls(row.tool_calls);
    if (parsedCalls) msg.tool_calls = parsedCalls;
    if (row.tool_call_id) msg.tool_call_id = row.tool_call_id;
    if (row.name) msg.name = row.name;
    return msg;
  });
}

function trimHistory(history, maxMessages = MAX_HISTORY_MESSAGES) {
  const systemMessages = history.filter((m) => m.role === 'system');
  const trimmed = history.filter((m) => m.role !== 'system').slice(-maxMessages);

  // Drop orphaned leading tool messages so the LLM never receives tool results without their tool_calls
  while (trimmed.length > 0 && trimmed[0].role === 'tool') {
    trimmed.shift();
  }

  return [...systemMessages, ...trimmed];
}

function parseToolArguments(rawArgs) {
  if (!rawArgs) return {};
  if (typeof rawArgs === 'object') return rawArgs;
  return JSON.parse(rawArgs);
}

async function executeAgentTurn(sessionId, userMessage) {
  try {
    let history = loadHistory(sessionId);

    if (!history) {
      history = [{ role: 'system', content: systemPrompt }];
      conversationModel.insertMessage(sessionId, { role: 'system', content: systemPrompt });
    }

    if (userMessage) {
      const userMsg = { role: 'user', content: userMessage };
      history.push(userMsg);
      conversationModel.insertMessage(sessionId, userMsg);
    }

    for (let step = 0; step < MAX_LOOP_ITERATIONS; step += 1) {
      const response = await llmClient.chat(trimHistory(history), tools);

      if (response.metrics) {
        emitEvent(sessionId, 'metrics', response.metrics);
      }

      history.push(response.rawMessage);
      conversationModel.insertMessage(sessionId, response.rawMessage);

      if (response.finishReason === 'tool_calls' && response.toolCalls.length > 0) {
        for (const toolCall of response.toolCalls) {
          const toolName = toolCall.function.name;
          try {
            const args = parseToolArguments(toolCall.function.arguments);

            emitEvent(sessionId, 'tool_event', {
              id: toolCall.id,
              toolName,
              input: args,
              status: 'active',
            });

            const result = await toolExecutor.executeTool(sessionId, toolName, args);

            emitEvent(sessionId, 'tool_event', {
              id: toolCall.id,
              toolName,
              output: result,
              status: 'done',
            });

            const toolResultMsg = {
              role: 'tool',
              tool_call_id: toolCall.id,
              name: toolName,
              content: JSON.stringify(result ?? { error: 'Tool returned no result' }),
            };
            history.push(toolResultMsg);
            conversationModel.insertMessage(sessionId, toolResultMsg);
          } catch (error) {
            emitEvent(sessionId, 'tool_event', {
              id: toolCall.id,
              toolName,
              output: { error: error.message },
              status: 'error',
            });

            const errMsg = {
              role: 'tool',
              tool_call_id: toolCall.id,
              name: toolName,
              content: JSON.stringify({ error: error.message }),
            };
            history.push(errMsg);
            conversationModel.insertMessage(sessionId, errMsg);
          }
        }
      } else {
        if (response.text) {
          emitEvent(sessionId, 'text', { text: response.text });
        }
        return;
      }
    }

    emitEvent(sessionId, 'text', {
      text: 'I ran into too many steps processing that request. Please try rephrasing or starting again.',
    });
  } catch (error) {
    console.error('Agent error:', error);
    emitEvent(sessionId, 'text', {
      text: 'I ran into a temporary issue processing your request. Please try again in a moment.',
    });
  }
}

function runAgent(sessionId, userMessage) {
  const prev = sessionQueues.get(sessionId) || Promise.resolve();
  const next = prev
    .catch(() => {})
    .then(() => executeAgentTurn(sessionId, userMessage));

  sessionQueues.set(sessionId, next);
  return next.finally(() => {
    if (sessionQueues.get(sessionId) === next) {
      sessionQueues.delete(sessionId);
    }
  });
}

module.exports = {
  runAgent,
  loadHistory,
  trimHistory,
};

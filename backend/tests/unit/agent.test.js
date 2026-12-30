const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const errorHandler = require('../../src/middleware/errorHandler');
const sseManager = require('../../src/utils/sseManager');
const llmClient = require('../../src/services/agent/llmClient');
const toolExecutor = require('../../src/services/agent/toolExecutor');
const agentService = require('../../src/services/agent/agent.service');
const orderService = require('../../src/services/order.service');
const chatRoutes = require('../../src/routes/chat.routes');
const paymentService = require('../../src/services/payment.service');
const { setupTestDb, teardownTestDb } = require('../helpers/testDb');

const PRODUCTS = [
  { id: 'LP01', name: 'Work Laptop', category: 'laptop', price: 50000, stock: 5, ram_gb: 8, storage_gb: 512, rating: 4.5, tags: ['student'] },
  { id: 'MS01', name: 'Wireless Mouse', category: 'wireless-mouse', price: 1500, stock: 10, rating: 4.6, tags: ['mouse'] },
];

function attachMockSse(sessionId) {
  const events = [];
  sseManager.addClient(sessionId, {
    writableEnded: false,
    destroyed: false,
    writeHead() {},
    write(chunk) {
      const jsonStr = chunk.replace(/^data:\s*/, '').trim();
      events.push(JSON.parse(jsonStr));
    },
    end() {
      this.writableEnded = true;
    },
  });
  return events;
}

describe('Agent Service, ToolExecutor & Chat Routes', () => {
  let db = null;
  let originalChat;

  beforeEach(() => {
    db = setupTestDb(PRODUCTS);
    originalChat = llmClient.chat;
    paymentService.setRazorpayClient({
      orders: {
        create: async (opts) => ({ id: 'order_rzp_1', amount: opts.amount, status: 'created' }),
      },
    });
  });

  afterEach(() => {
    llmClient.chat = originalChat;
    sseManager.removeClient('s-agent');
    sseManager.removeClient('s-loop');
    sseManager.removeClient('s-queue');
    teardownTestDb(db);
    db = null;
  });

  it('search_products does not emit duplicate products cards while display_products does', async () => {
    const events = attachMockSse('s-agent');

    const searchRes = await toolExecutor.executeTool('s-agent', 'search_products', { category: 'laptop' });
    assert.equal(searchRes.items.length, 1);
    assert.equal(events.filter((e) => e.type === 'products').length, 0);

    await toolExecutor.executeTool('s-agent', 'display_products', { product_ids: ['LP01'] });
    assert.equal(events.filter((e) => e.type === 'products').length, 1);
  });

  it('trimHistory drops orphaned leading tool messages', () => {
    const history = [
      { role: 'system', content: 'SYS' },
      { role: 'user', content: 'u1' },
      { role: 'assistant', content: null, tool_calls: [{ id: '1' }] },
      { role: 'tool', tool_call_id: '1', content: '{"ok":true}' },
      { role: 'user', content: 'u2' },
    ];
    // maxMessages=2 slices to [tool, user] -> leading tool message must be dropped
    const trimmed = agentService.trimHistory(history, 2);
    assert.deepEqual(
      trimmed.map((m) => m.role),
      ['system', 'user']
    );
    assert.equal(trimmed[1].content, 'u2');
  });

  it('serializes concurrent runAgent calls per session via queue', async () => {
    attachMockSse('s-queue');
    const trace = [];
    let releaseFirst;

    llmClient.chat = async (msgs) => {
      const last = msgs[msgs.length - 1].content;
      trace.push(`start:${last}`);
      if (last === 'first') {
        await new Promise((r) => {
          releaseFirst = r;
        });
      }
      trace.push(`end:${last}`);
      return {
        text: `reply:${last}`,
        finishReason: 'stop',
        toolCalls: [],
        rawMessage: { role: 'assistant', content: `reply:${last}` },
      };
    };

    const p1 = agentService.runAgent('s-queue', 'first');
    const p2 = agentService.runAgent('s-queue', 'second');

    await new Promise((r) => setTimeout(r, 20));
    // second must not have started while first is still awaiting LLM
    assert.deepEqual(trace, ['start:first']);

    releaseFirst();
    await Promise.all([p1, p2]);
    assert.deepEqual(trace, ['start:first', 'end:first', 'start:second', 'end:second']);
  });

  it('never leaks raw LLM errors to the user over SSE', async () => {
    const events = attachMockSse('s-loop');
    llmClient.chat = async () => {
      throw new Error('SECRET_INTERNAL_STACK');
    };

    await agentService.runAgent('s-loop', 'Hello');
    const textEvent = events.find((e) => e.type === 'text');
    assert.ok(textEvent);
    assert.equal(textEvent.text.includes('SECRET_INTERNAL_STACK'), false);
    assert.match(textEvent.text, /temporary issue/i);
  });

  it('enforces session auth on POST /chat/message/:sessionId and returns 202', async () => {
    const received = [];
    const origRunAgent = agentService.runAgent;
    agentService.runAgent = async (sid, msg) => {
      received.push({ sid, msg });
    };

    const { sessionId, sessionToken } = orderService.initSession();
    const app = express();
    app.use(express.json());
    app.use('/chat', chatRoutes);
    app.use(errorHandler);

    const server = app.listen(0);
    const { port } = server.address();

    try {
      const unauth = await fetch(`http://127.0.0.1:${port}/chat/message/${sessionId}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: 'Hi' }),
      });
      assert.equal(unauth.status, 401);

      const badRes = await fetch(`http://127.0.0.1:${port}/chat/message/${sessionId}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-session-token': sessionToken },
        body: JSON.stringify({ message: '   ' }),
      });
      assert.equal(badRes.status, 400);

      const okRes = await fetch(`http://127.0.0.1:${port}/chat/message/${sessionId}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-session-token': sessionToken },
        body: JSON.stringify({ message: 'Hello Nexus' }),
      });
      assert.equal(okRes.status, 202);
      assert.deepEqual(received, [{ sid: sessionId, msg: 'Hello Nexus' }]);
    } finally {
      agentService.runAgent = origRunAgent;
      server.close();
    }
  });
});

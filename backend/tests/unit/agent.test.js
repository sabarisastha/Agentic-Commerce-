const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const errorHandler = require('../../src/middleware/errorHandler');
const sseManager = require('../../src/utils/sseManager');
const llmClient = require('../../src/services/agent/llmClient');
const toolExecutor = require('../../src/services/agent/toolExecutor');
const agentService = require('../../src/services/agent/agent.service');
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
    teardownTestDb(db);
    db = null;
  });

  it('executes catalog, cart, cross-sell, and emits trust_boundary events on violations', async () => {
    const events = attachMockSse('s-agent');

    await assert.rejects(() => toolExecutor.executeTool('s-agent', 'request_payment_authorization', {}));
    assert.ok(events.some((e) => e.type === 'trust_boundary' && e.toolName === 'request_payment_authorization'));

    const searchRes = await toolExecutor.executeTool('s-agent', 'search_products', { category: 'laptop' });
    assert.equal(searchRes.items.length, 1);
    assert.ok(events.some((e) => e.type === 'products'));

    const cartRes = await toolExecutor.executeTool('s-agent', 'add_to_cart', { product_id: 'LP01', quantity: 1 });
    assert.equal(cartRes.items.length, 1);
    assert.ok(events.some((e) => e.type === 'cart_summary' && e.total === 50000));

    const crossSell = await toolExecutor.executeTool('s-agent', 'get_cross_sell', { product_id: 'LP01' });
    assert.equal(crossSell.found, true);
    assert.equal(crossSell.product.id, 'MS01');

    await assert.rejects(() => toolExecutor.executeTool('s-agent', 'create_payment', {}));
    assert.ok(events.some((e) => e.type === 'trust_boundary' && e.toolName === 'create_payment'));
  });

  it('runs multi-turn agent loop, handles bad tool JSON, and catches LLM failures safely', async () => {
    const events = attachMockSse('s-loop');
    let callNum = 0;

    llmClient.chat = async () => {
      callNum += 1;
      if (callNum === 1) {
        return {
          text: '',
          finishReason: 'tool_calls',
          toolCalls: [
            { id: 'tc-1', function: { name: 'search_products', arguments: JSON.stringify({ category: 'laptop' }) } },
            { id: 'tc-bad', function: { name: 'view_cart', arguments: '{not-valid-json' } },
          ],
          rawMessage: {
            role: 'assistant',
            content: null,
            tool_calls: [
              { id: 'tc-1', type: 'function', function: { name: 'search_products', arguments: '{"category":"laptop"}' } },
              { id: 'tc-bad', type: 'function', function: { name: 'view_cart', arguments: '{not-valid-json' } },
            ],
          },
          metrics: { latencyMs: 12, totalTokens: 50 },
        };
      }
      return {
        text: 'I found the Work Laptop for you!',
        finishReason: 'stop',
        toolCalls: [],
        rawMessage: { role: 'assistant', content: 'I found the Work Laptop for you!' },
        metrics: { latencyMs: 10, totalTokens: 30 },
      };
    };

    await agentService.runAgent('s-loop', 'Show me laptops');

    assert.equal(callNum, 2);
    assert.ok(events.some((e) => e.type === 'metrics'));
    assert.ok(events.some((e) => e.type === 'tool_event' && e.id === 'tc-1' && e.status === 'done'));
    assert.ok(events.some((e) => e.type === 'tool_event' && e.id === 'tc-bad' && e.status === 'error'));
    assert.ok(events.some((e) => e.type === 'text' && e.text === 'I found the Work Laptop for you!'));
  });

  it('never throws unhandled rejection when LLM client fails', async () => {
    const events = attachMockSse('s-loop');
    llmClient.chat = async () => {
      throw new Error('Groq unavailable');
    };

    await agentService.runAgent('s-loop', 'Hello');
    assert.ok(events.some((e) => e.type === 'text' && e.text.includes('System Error: Groq unavailable')));
  });

  it('serves POST /chat/message/:sessionId with 202 and validates empty messages', async () => {
    const received = [];
    const origRunAgent = agentService.runAgent;
    agentService.runAgent = async (sid, msg) => {
      received.push({ sid, msg });
    };

    const app = express();
    app.use(express.json());
    app.use('/chat', chatRoutes);
    app.use(errorHandler);

    const server = app.listen(0);
    const { port } = server.address();

    try {
      const badRes = await fetch(`http://127.0.0.1:${port}/chat/message/s-chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: '   ' }),
      });
      assert.equal(badRes.status, 400);

      const okRes = await fetch(`http://127.0.0.1:${port}/chat/message/s-chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: 'Hello Nexus' }),
      });
      assert.equal(okRes.status, 202);
      assert.deepEqual(await okRes.json(), { status: 'processing' });
      assert.deepEqual(received, [{ sid: 's-chat', msg: 'Hello Nexus' }]);
    } finally {
      agentService.runAgent = origRunAgent;
      server.close();
    }
  });
});

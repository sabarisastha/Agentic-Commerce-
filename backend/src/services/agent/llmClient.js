const Groq = require('groq-sdk');
const environment = require('../../config/environment');

let groqClient = new Groq({
  apiKey: environment.groqApiKey,
  timeout: 30000,
});

function setGroqClient(client) {
  groqClient = client;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function chat(messages, tools, retries = 3) {
  try {
    const startTime = Date.now();
    const response = await groqClient.chat.completions.create({
      model: environment.groqModel,
      messages,
      tools,
      tool_choice: 'auto',
    });
    const latencyMs = Date.now() - startTime;

    const choice = response.choices[0];
    const message = choice.message;

    return {
      text: message.content || '',
      toolCalls: message.tool_calls || [],
      finishReason: choice.finish_reason,
      rawMessage: message,
      metrics: {
        latencyMs,
        totalTokens: response.usage?.total_tokens || 0,
      },
    };
  } catch (error) {
    const isRateLimit = error?.status === 429;
    const isTransientNetwork =
      error?.name === 'APIConnectionTimeoutError' ||
      error?.name === 'APIConnectionError';

    if ((isRateLimit || isTransientNetwork) && retries > 0) {
      const retryAfter = error?.headers?.['retry-after'];
      const waitMs = isRateLimit
        ? retryAfter
          ? parseFloat(retryAfter) * 1000
          : 10000 * (4 - retries)
        : 2000;

      console.warn(
        `[LLM] ${isRateLimit ? 'Rate limited' : 'Transient network timeout'}. Retrying in ${waitMs}ms... (${retries} retries left)`
      );
      await sleep(waitMs);
      return chat(messages, tools, retries - 1);
    }
    console.error('LLM Client Error:', error);
    throw error;
  }
}

module.exports = {
  chat,
  setGroqClient,
};

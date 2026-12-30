const path = require('path');
const dotenv = require('dotenv');

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

const razorpayKeySecret = process.env.RAZORPAY_KEY_SECRET;
if (!razorpayKeySecret || !razorpayKeySecret.trim()) {
  throw new Error('RAZORPAY_KEY_SECRET environment variable is required');
}

const port = Number(process.env.PORT) || 3001;

const environment = {
  port,
  baseUrl: process.env.BASE_URL || `http://localhost:${port}`,
  clientOrigin: process.env.CLIENT_ORIGIN || 'http://localhost:5173',
  dbPath: process.env.DB_PATH || path.resolve(__dirname, '../../catalog.db'),
  groqApiKey: process.env.GROQ_API_KEY || '',
  groqModel: process.env.GROQ_MODEL || 'qwen/qwen3.8-27b',
  razorpayKeyId: process.env.RAZORPAY_KEY_ID || '',
  razorpayKeySecret: razorpayKeySecret.trim(),
  razorpayWebhookSecret: (process.env.RAZORPAY_WEBHOOK_SECRET || razorpayKeySecret).trim(),
  get merchantApiKey() {
    return (process.env.MERCHANT_API_KEY || '').trim();
  },
  get simulateFailure() {
    return process.env.SIMULATE_FAILURE === 'true';
  },
};

module.exports = environment;

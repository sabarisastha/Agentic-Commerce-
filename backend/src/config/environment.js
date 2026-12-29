const path = require('path');
const dotenv = require('dotenv');

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

const port = Number(process.env.PORT) || 3001;

const environment = {
  port,
  baseUrl: process.env.BASE_URL || `http://localhost:${port}`,
  clientOrigin: process.env.CLIENT_ORIGIN || 'http://localhost:5173',
  dbPath: process.env.DB_PATH || path.resolve(__dirname, '../../catalog.db'),
  groqApiKey: process.env.GROQ_API_KEY || 'dummy_key_to_allow_boot',
  groqModel: process.env.GROQ_MODEL || 'qwen/qwen3.8-27b',
  razorpayKeyId: process.env.RAZORPAY_KEY_ID || 'test_key',
  razorpayKeySecret: process.env.RAZORPAY_KEY_SECRET || 'test_secret',
  get simulateFailure() {
    return process.env.SIMULATE_FAILURE === 'true';
  },
};

module.exports = environment;

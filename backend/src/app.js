const express = require('express');
const cors = require('cors');
const environment = require('./config/environment');
const notFound = require('./middleware/notFound');
const errorHandler = require('./middleware/errorHandler');
const sessionController = require('./controllers/session.controller');

const chatRoutes = require('./routes/chat.routes');
const sessionRoutes = require('./routes/session.routes');
const merchantRoutes = require('./routes/merchant.routes');

const app = express();

app.use(cors({ origin: environment.clientOrigin }));

// Webhook must receive the raw body bytes for Razorpay HMAC signature verification
app.post(
  '/webhooks/razorpay',
  express.raw({ type: 'application/json' }),
  sessionController.razorpayWebhook
);

app.use(express.json());

// Route -> Middleware -> Controller -> Service -> Model
app.use('/chat', chatRoutes);
app.use('/session', sessionRoutes);
app.use('/merchant', merchantRoutes);

app.get('/health', (req, res) => {
  res.json({ status: 'ok' });
});

app.use(notFound);
app.use(errorHandler);

module.exports = app;

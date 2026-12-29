const express = require('express');
const cors = require('cors');
const notFound = require('./middleware/notFound');
const errorHandler = require('./middleware/errorHandler');

const chatRoutes = require('./routes/chat.routes');
const sessionRoutes = require('./routes/session.routes');
const authRoutes = require('./routes/auth.routes');
const merchantRoutes = require('./routes/merchant.routes');

const app = express();

app.use(cors());
app.use(express.json());

// Route -> Controller -> Service -> Model
app.use('/chat', chatRoutes);
app.use('/session', sessionRoutes);
app.use('/auth', authRoutes);
app.use('/merchant', merchantRoutes);

app.get('/health', (req, res) => {
  res.json({ status: 'ok' });
});

app.use(notFound);
app.use(errorHandler);

module.exports = app;

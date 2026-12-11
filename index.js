const express = require('express');
const bodyParser = require('body-parser');
const path = require('path');
const http = require('http');
const cors = require('cors');
const { Server } = require('socket.io');
require('dotenv').config();

const authRoutes = require('./routes/auth');
const chatRoutes = require('./routes/chat');
const propertyRoutes = require('./routes/property');
const paymentsRouter = require('./routes/payment');
const analyticsRoutes = require('./routes/analytics');
const userSettingsRoutes = require('./routes/userSettings');
const agentSettingsRoutes = require('./routes/agentSettings');
const db = require('./db');

const app = express();
const PORT = process.env.PORT || 5000;

// Development CORS
app.use(cors({
  origin: [
    'http://localhost:3000',
    'https://renty-client.vercel.app'
  ],
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
  allowedHeaders: [
    'Content-Type',
    'Authorization',
    'x-access-token'
  ],
  credentials: true
}));

app.use(bodyParser.json());

app.use((req, res, next) => {
  console.log('REQUEST:', req.method, req.path, 'ORIGIN:', req.headers.origin);
  next();
});

// HTTP + Socket.IO setup
const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: [
      'http://localhost:3000',
      'https://renty-client.vercel.app'
    ],
    methods: ['GET', 'POST'],
    credentials: true
  }
});

// Socket.IO events
io.on('connection', (socket) => {
  console.log('🟢 A user connected');

  socket.on('sendGroupMessage', (message) => {
    io.emit('receiveGroupMessage', message);

    const { userId, userName, message: msg } = message;
    const timestamp = new Date();

    const query = 'INSERT INTO group_messages (userId, userName, message, timestamp) VALUES (?, ?, ?, ?)';
    db.query(query, [userId, userName, msg, timestamp], (err) => {
      if (err) {
        console.error('❌ Error saving message to DB:', err.message);
      }
    });
  });

  socket.on('disconnect', () => {
    console.log('🔴 A user disconnected');
  });
});
const uploadsPath = path.join(__dirname, 'uploads');

console.log('STATIC UPLOAD DIRECTORY:', uploadsPath);
console.log('UPLOAD DIRECTORY EXISTS:', require('fs').existsSync(uploadsPath));

// Routes
app.use('/api/auth', authRoutes);
app.use('/api/chat', chatRoutes);
app.use('/api/properties', propertyRoutes);
app.use('/api/payments', paymentsRouter);
app.use('/api/analytics', analyticsRoutes);
app.use('/api/userSettings', userSettingsRoutes);
app.use('/api/agentSettings', agentSettingsRoutes);
app.use('/uploads', express.static(uploadsPath));

// Health check route
app.get('/', (req, res) => {
  res.send('✅ Renty backend is running');
});

// Start server - Render compatible
server.listen(PORT, '0.0.0.0', () => {
  console.log(`🚀 Renty backend is running on port ${PORT}`);
});

server.on('error', (err) => {
  console.error('❌ Server startup error:', err);
});

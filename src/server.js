
require('dotenv').config();

const express = require('express');
const http = require('http');
const cors = require('cors');
const { Server } = require('socket.io');
const mongoose = require('mongoose');

const routes = require('./routes');
const { verifySocket } = require('./middleware');

const app = express();
const server = http.createServer(app);

// Live frontend URLs must be configured in Vercel Environment Variables
const allowedOrigins = (process.env.CLIENT_ORIGINS || '')
  .split(',')
  .map(origin => origin.trim().replace(/\/$/, ''))
  .filter(Boolean);

// CORS configuration
const corsOptions = {
  origin: (origin, callback) => {
    // Allow requests without an Origin header (server-to-server)
    if (!origin) {
      return callback(null, true);
    }

    const normalizedOrigin = origin.replace(/\/$/, '');

    if (allowedOrigins.includes(normalizedOrigin)) {
      return callback(null, true);
    }

    console.error('CORS blocked origin:', origin);
    return callback(new Error(`CORS blocked origin: ${origin}`));
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
};

// Apply CORS before routes
app.use(cors(corsOptions));

// Handle preflight requests
app.options(/.*/, cors(corsOptions));

app.use(express.json({ limit: '5mb' }));

// Socket.IO configuration
const io = new Server(server, {
  cors: {
    origin: allowedOrigins,
    credentials: true,
    methods: ['GET', 'POST'],
  },
});

io.use(verifySocket);

io.on('connection', socket => {
  // CHAT JOIN
  socket.on('chat:join', async room => {
    try {
      const { Booking } = require('./models');

      const permitted = await Booking.exists({
        meetingRoom: room,
        $or: [
          { student: socket.user.id },
          { trainer: socket.user.id },
        ],
      });

      if (!permitted) {
        return socket.emit(
          'error:message',
          'You are not a participant in this chat'
        );
      }

      socket.join(`chat:${room}`);
    } catch (e) {
      socket.emit('error:message', e.message);
    }
  });

  // CHAT MESSAGE
  socket.on('chat:message', async data => {
    try {
      const { Booking, Message } = require('./models');

      const room = String(data.room || '');
      const text = String(data.text || '').trim();

      const permitted = await Booking.exists({
        meetingRoom: room,
        $or: [
          { student: socket.user.id },
          { trainer: socket.user.id },
        ],
      });

      if (!permitted) {
        return socket.emit(
          'error:message',
          'You are not a participant in this chat'
        );
      }

      if (!text || text.length > 5000) {
        return socket.emit(
          'error:message',
          'Message text is required and must be under 5000 characters'
        );
      }

      const doc = await Message.create({
        room,
        sender: socket.user.id,
        text,
        attachments: data.attachments || [],
      });

      io.to(`chat:${room}`).emit(
        'chat:message',
        await doc.populate('sender', 'name role avatar')
      );
    } catch (e) {
      socket.emit('error:message', e.message);
    }
  });

  // VIDEO CALL JOIN
  socket.on('call:join', async ({ room }) => {
    try {
      const { Booking, User } = require('./models');

      room = String(room || '');

      const rows = await Booking.find({
        meetingRoom: room,
        status: { $in: ['accepted', 'rescheduled'] },
      });

      const authorized = rows.some(
        booking =>
          String(booking.student) === socket.user.id ||
          String(booking.trainer) === socket.user.id
      );

      if (!rows.length || !authorized) {
        return socket.emit(
          'error:message',
          'You are not authorized for this accepted meeting'
        );
      }

      const user = await User.findById(socket.user.id)
        .select('name avatar role');

      const max = Number(process.env.VIDEO_MAX_PARTICIPANTS || 6);
      const roomName = `call:${room}`;

      const members = await io.in(roomName).fetchSockets();

      if (members.length >= max) {
        return socket.emit(
          'error:message',
          `This class has reached its ${max}-participant limit`
        );
      }

      const peers = members.map(member => ({
        peerId: member.id,
        userId: member.user.id,
        name: member.data.callUser?.name || 'Participant',
        avatar: member.data.callUser?.avatar || '',
        role: member.data.callUser?.role || '',
      }));

      socket.join(roomName);

      socket.data.callRoom = room;
      socket.data.callUser = {
        name: user?.name || 'Participant',
        avatar: user?.avatar || '',
        role: user?.role || '',
      };

      socket.emit('call:joined', {
        peers,
        maxParticipants: max,
      });

      socket.to(roomName).emit('call:participant-joined', {
        peerId: socket.id,
        userId: socket.user.id,
        name: user?.name || 'Participant',
        avatar: user?.avatar || '',
        role: user?.role || '',
      });
    } catch (e) {
      socket.emit('error:message', e.message);
    }
  });

  // VIDEO CALL SIGNAL
  socket.on('call:signal', async ({ room, peerId, signal }) => {
    try {
      const { Booking } = require('./models');

      const permitted = await Booking.exists({
        meetingRoom: String(room),
        status: { $in: ['accepted', 'rescheduled'] },
        $or: [
          { student: socket.user.id },
          { trainer: socket.user.id },
        ],
      });

      const target = io.sockets.sockets.get(peerId);

      if (
        !permitted ||
        !peerId ||
        !target ||
        !target.rooms.has(`call:${room}`)
      ) {
        return socket.emit(
          'error:message',
          'Not authorized to signal this meeting participant'
        );
      }

      io.to(peerId).emit('call:signal', {
        peerId: socket.id,
        signal,
      });
    } catch (e) {
      socket.emit('error:message', e.message);
    }
  });

  // VIDEO CALL LEAVE
  socket.on('call:leave', ({ room } = {}) => {
    const active = String(room || socket.data.callRoom || '');

    if (active) {
      socket.to(`call:${active}`).emit('call:peer-left', {
        peerId: socket.id,
      });

      socket.leave(`call:${active}`);
      socket.data.callRoom = null;
    }
  });

  // DISCONNECT
  socket.on('disconnect', () => {
    const active = socket.data.callRoom;

    if (active) {
      socket.to(`call:${active}`).emit('call:peer-left', {
        peerId: socket.id,
      });
    }
  });
});

// Expose Socket.IO instance to routes
app.set('io', io);

// API routes
app.use('/api', routes);

// Health check
app.get('/health', (req, res) => {
  res.json({
    ok: true,
    service: 'avenqori-api',
    db: mongoose.connection.readyState === 1
      ? 'connected'
      : 'disconnected',
  });
});

// Error handler
app.use((err, req, res, next) => {
  console.error('Server error:', err.message);

  res.status(err.status || 500).json({
    message: err.message || 'Server error',
  });
});

// MongoDB connection and server startup
const port = process.env.PORT || 4000;

mongoose
  .connect(
    process.env.MONGO_URI ||
    'mongodb://127.0.0.1:27017/avenqori'
  )
  .then(() => {
    server.listen(port, () => {
      console.log(`Avenqori API listening on ${port}`);
      console.log('Allowed frontend origins:', allowedOrigins);
    });
  })
  .catch(err => {
    console.error('MongoDB connection failed:', err.message);
    process.exit(1);
  });

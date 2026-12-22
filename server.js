'use strict';
/**
 * Ochena Adda — anonymous stranger chat.
 * Node.js + Express + Socket.io. In-memory only, no database.
 * Messages are never stored after a chat ends.
 */
const path = require('path');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');

const PORT = process.env.PORT || 3000;
const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*' },
  maxHttpBufferSize: 1e5, // 100 KB, plenty for text
});

app.disable('x-powered-by');
app.use(express.static(path.join(__dirname, 'public'), {
  maxAge: process.env.NODE_ENV === 'production' ? '1h' : 0,
}));
app.get('/healthz', (_req, res) => res.json({ ok: true, online: onlineCount() }));

// ---------------------------------------------------------------------------
// State (in-memory)
// ---------------------------------------------------------------------------
const users = new Map();   // socketId -> { alias, topic, mood, roomId, queueSince, msgTimes[], reports }
const queue = [];          // socketIds waiting for a match, in arrival order
const rooms = new Map();   // roomId -> { a, b, startedAt }
const banned = new Map();  // ip -> banUntil (timestamp)
let roomSeq = 0;
const reunions = new Map(); // id -> {a,b,expires,tapped:Set}
let totalChats = 0;
let totalMessages = 0;

const TOPICS = ['any', 'adda', 'mon', 'gan', 'porashona', 'career', 'golpo'];
const MOODS = ['any', 'hasikhushi', 'monkharap', 'bore', 'chinta'];

const ALIAS_A = ['Silent', 'Happy', 'Chatty', 'Dreamer', 'Tea Cup', 'Rainy', 'Night Owl', 'Storyteller', 'Forgetful', 'Calm', 'Naughty', 'Poet'];
const ALIAS_B = ['Listener', 'Walker', 'Friend', 'Traveler', 'Soul', 'Shadow', 'Bird', 'Star', 'Cloud', 'Moon'];
const ICEBREAKERS = [
  'How is the weather where you are?',
  'What was the funniest thing today?',
  'Tea or coffee — which one?',
  'Which song are you replaying lately?',
  'What is your district famous for eating?',
  'Where would you travel on a holiday?',
  'Honestly, how is your mood today?',
];

// Basic profanity list (Bengali + English). Extend freely.
const PROFANITY = [
  'মাদারচোদ', 'বাইনচোদ', 'খানকি', 'চুদি', 'চোদা', 'বালের', 'শুয়োরের বাচ্চা',
  'কুত্তার বাচ্চা', 'হারামজাদা', 'বেশ্যা', 'মাগি', 'ধোন', 'গুদ',
  'fuck', 'fucking', 'bitch', 'bastard', 'asshole', 'dick', 'pussy',
  'motherfucker', 'whore', 'slut', 'nigger',
];

function randomAlias() {
  const a = ALIAS_A[Math.floor(Math.random() * ALIAS_A.length)];
  const b = ALIAS_B[Math.floor(Math.random() * ALIAS_B.length)];
  const n = Math.floor(Math.random() * 90) + 10;
  return `${a} ${b} ${n}`;
}

function onlineCount() {
  return io.engine.clientsCount || 0;
}

function broadcastStats() {
  io.emit('stats', {
    online: onlineCount(),
    waiting: queue.length,
    totalChats,
    totalMessages,
  });
}

/** Returns a reason string if the message must be blocked, else null. */
function blockedReason(text) {
  const t = text.toLowerCase();
  // Phone numbers: BD mobile (01XXXXXXXXX, +8801..., spaced/dashed variants)
  const digits = t.replace(/[\s\-().]/g, '');
  if (/(?:\+?880)?01[3-9]\d{8}/.test(digits)) return 'phone';
  if (/\d{7,}/.test(digits)) return 'phone'; // any long digit run
  // Email
  if (/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i.test(t)) return 'email';
  // Links
  if (/(https?:\/\/|www\.)/i.test(t)) return 'link';
  if (/\b[a-z0-9-]+\.(com|net|org|bd|io|me|xyz|info|site|online|live|global)\b/i.test(t)) return 'link';
  // Social handles / messenger invites
  if (/(facebook|fb\.com|instagram|whatsapp|imo|telegram|t\.me|messenger)/i.test(t)) return 'link';
  return null;
}

function censorProfanity(text) {
  let out = text;
  for (const word of PROFANITY) {
    const re = new RegExp(word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
    out = out.replace(re, (m) => '★'.repeat(Math.max(3, m.length)));
  }
  return out;
}

function removeFromQueue(socketId) {
  const i = queue.indexOf(socketId);
  if (i !== -1) queue.splice(i, 1);
}

function endRoom(roomId, reason, exceptId) {
  const room = rooms.get(roomId);
  if (!room) return;
  rooms.delete(roomId);
  let reunionId = null;
  if ((reason || 'left') === 'left') {
    reunionId = 'r' + roomId + '-' + Date.now();
    reunions.set(reunionId, { a: room.a, b: room.b, expires: Date.now() + 60000, tapped: new Set() });
    setTimeout(() => reunions.delete(reunionId), 61000);
  }
  for (const id of [room.a, room.b]) {
    const u = users.get(id);
    if (u && u.roomId === roomId) u.roomId = null;
    if (id !== exceptId) {
      io.to(id).emit('partner-left', { reason: reason || 'left', reunionId });
    } else if (reunionId) {
      io.to(id).emit('chat-ended', { reunionId });
    }
  }
}

/** Try to pair a waiting user with the best candidate in queue. */
function tryMatch(socket) {
  const me = users.get(socket.id);
  if (!me || me.roomId) return false;

  let bestIdx = -1;
  let bestScore = -1;
  const now = Date.now();
  for (let i = 0; i < queue.length; i++) {
    const otherId = queue[i];
    if (otherId === socket.id) continue;
    const other = users.get(otherId);
    if (!other || other.roomId) continue;
    // Never re-pair with someone you just skipped/reported in this session.
    if (me.avoid.has(otherId) || other.avoid.has(socket.id)) continue;
    let score = 0;
    if (me.topic !== 'any' && me.topic === other.topic) score += 2;
    if (me.mood !== 'any' && me.mood === other.mood) score += 1;
    // Instant matching: topic/mood only rank preference, never block.
    if (score > bestScore) { bestScore = score; bestIdx = i; }
  }
  if (bestIdx === -1) return false;

  const partnerId = queue[bestIdx];
  const partner = users.get(partnerId);
  removeFromQueue(socket.id);
  removeFromQueue(partnerId);

  const roomId = ++roomSeq;
  rooms.set(roomId, { a: socket.id, b: partnerId, startedAt: Date.now() });
  me.roomId = roomId;
  partner.roomId = roomId;
  totalChats++;

  const icebreaker = ICEBREAKERS[Math.floor(Math.random() * ICEBREAKERS.length)];
  socket.emit('matched', { partnerAlias: partner.alias, icebreaker });
  io.to(partnerId).emit('matched', { partnerAlias: me.alias, icebreaker });
  broadcastStats();
  return true;
}

io.on('connection', (socket) => {
  const ip = socket.handshake.headers['x-forwarded-for']?.split(',')[0]?.trim()
    || socket.handshake.address || 'unknown';
  const banUntil = banned.get(ip);
  if (banUntil && banUntil > Date.now()) {
    socket.emit('banned', { until: banUntil });
    socket.disconnect(true);
    return;
  }

  const me = {
    alias: randomAlias(),
    topic: 'any',
    mood: 'any',
    roomId: null,
    queueSince: null,
    msgTimes: [],
    reports: 0,
    avoid: new Set(),
    ip,
  };
  users.set(socket.id, me);
  socket.emit('welcome', { alias: me.alias });
  broadcastStats();

  socket.on('find', (opts = {}) => {
    if (me.roomId) return;
    me.topic = TOPICS.includes(opts.topic) ? opts.topic : 'any';
    me.mood = MOODS.includes(opts.mood) ? opts.mood : 'any';
    if (typeof opts.alias === 'string' && opts.alias.trim()) {
      me.alias = opts.alias.trim().slice(0, 24);
    }
    if (!queue.includes(socket.id)) {
      me.queueSince = Date.now();
      queue.push(socket.id);
    }
    if (!tryMatch(socket)) {
      socket.emit('waiting', { waiting: queue.length });
    }
    broadcastStats();
  });

  // Heartbeat while waiting: re-try matching (topic patience expires etc.)
  socket.on('poll', () => {
    if (!me.roomId && queue.includes(socket.id)) tryMatch(socket);
  });

  socket.on('cancel-find', () => {
    removeFromQueue(socket.id);
    broadcastStats();
  });

  socket.on('message', (raw) => {
    if (!me.roomId) return;
    const room = rooms.get(me.roomId);
    if (!room) return;
    let text = typeof raw === 'string' ? raw : (raw && raw.text) || '';
    text = text.trim().slice(0, 500);
    if (!text) return;

    // Rate limit: max 20 messages / 10 seconds.
    const now = Date.now();
    me.msgTimes = me.msgTimes.filter((t) => now - t < 10000);
    if (me.msgTimes.length >= 20) {
      socket.emit('system', { text: 'Slow down a bit, friend — spam detected.' });
      return;
    }
    me.msgTimes.push(now);

    const reason = blockedReason(text);
    if (reason) {
      const msgs = {
        phone: 'For safety, phone numbers cannot be sent.',
        email: 'For safety, emails cannot be sent.',
        link: 'For safety, links or social IDs cannot be sent.',
      };
      socket.emit('system', { text: msgs[reason] });
      return;
    }

    text = censorProfanity(text);
    totalMessages++;
    const partnerId = room.a === socket.id ? room.b : room.a;
    io.to(partnerId).emit('message', { from: me.alias, text, at: now });
    socket.emit('message-sent', { text, at: now });
  });

  socket.on('seen', () => {
    if (!me.roomId) return;
    const room = rooms.get(me.roomId);
    if (!room) return;
    const partnerId = room.a === socket.id ? room.b : room.a;
    io.to(partnerId).emit('seen');
  });

  socket.on('typing', (isTyping) => {
    if (!me.roomId) return;
    const room = rooms.get(me.roomId);
    if (!room) return;
    const partnerId = room.a === socket.id ? room.b : room.a;
    io.to(partnerId).emit('typing', { typing: !!isTyping });
  });

  // Skip / next stranger
  socket.on('next', () => {
    if (me.roomId) {
      const room = rooms.get(me.roomId);
      let partnerId = null;
      if (room) {
        partnerId = room.a === socket.id ? room.b : room.a;
        me.avoid.add(partnerId);
        const partner = users.get(partnerId);
        if (partner) partner.avoid.add(socket.id);
      }
      endRoom(me.roomId, 'skipped', socket.id);
      // The partner left behind also auto-searches for a new partner.
      if (partnerId) {
        const partner = users.get(partnerId);
        const partnerSocket = io.sockets.sockets.get(partnerId);
        if (partner && partnerSocket) {
          partner.queueSince = Date.now();
          if (!queue.includes(partnerId)) queue.push(partnerId);
          if (!tryMatch(partnerSocket)) partnerSocket.emit('waiting', { waiting: queue.length });
        }
      }
    }
    me.queueSince = Date.now();
    if (!queue.includes(socket.id)) queue.push(socket.id);
    if (!tryMatch(socket)) socket.emit('waiting', { waiting: queue.length });
    broadcastStats();
  });

  socket.on('leave', () => {
    if (me.roomId) endRoom(me.roomId, 'left', socket.id);
    removeFromQueue(socket.id);
    broadcastStats();
  });


  socket.on('talk-again', (data) => {
    const r = data && reunions.get(data.reunionId);
    if (!r || r.expires < Date.now() || (r.a !== socket.id && r.b !== socket.id)) {
      socket.emit('talk-again-failed'); return;
    }
    r.tapped.add(socket.id);
    const otherId = r.a === socket.id ? r.b : r.a;
    io.to(otherId).emit('talk-again-request');
    if (r.tapped.has(r.a) && r.tapped.has(r.b)) {
      const other = users.get(otherId);
      if (!other || me.roomId || other.roomId) { socket.emit('talk-again-failed'); return; }
      removeFromQueue(r.a); removeFromQueue(r.b);
      reunions.delete(data.reunionId);
      const roomId = ++roomSeq;
      rooms.set(roomId, { a: r.a, b: r.b, startedAt: Date.now() });
      me.roomId = roomId; other.roomId = roomId;
      socket.emit('matched', { partnerAlias: other.alias, reunion: true });
      io.to(otherId).emit('matched', { partnerAlias: me.alias, reunion: true });
      broadcastStats();
    } else {
      socket.emit('talk-again-waiting');
    }
  });

  socket.on('disconnect', () => {
    if (me.roomId) endRoom(me.roomId, 'left', socket.id);
    removeFromQueue(socket.id);
    users.delete(socket.id);
    broadcastStats();
  });
});

server.listen(PORT, () => {
  console.log(`Ochena Adda running: http://localhost:${PORT}`);
});

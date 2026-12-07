'use strict';
const path = require('path');
const fs = require('fs');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const { Server } = require('socket.io');
const Room = require('./room');
const { rid, randInt, GameError } = require('./util');

const PORT = Number(process.env.PORT || 3000);
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const DATA_FILE = path.join(DATA_DIR, 'rooms.json');
fs.mkdirSync(DATA_DIR, { recursive: true });

// key used to encrypt the room snapshots kept on phones (survives server restarts if SNAPSHOT_KEY is set)
let KEY;
if (process.env.SNAPSHOT_KEY) KEY = crypto.createHash('sha256').update(process.env.SNAPSHOT_KEY).digest();
else {
  const kf = path.join(DATA_DIR, 'snapshot.key');
  if (!fs.existsSync(kf)) fs.writeFileSync(kf, crypto.randomBytes(32).toString('hex'));
  KEY = Buffer.from(fs.readFileSync(kf, 'utf8').trim(), 'hex');
}
const seal = (obj) => {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', KEY, iv);
  const data = Buffer.concat([c.update(JSON.stringify(obj)), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), data]).toString('base64');
};
const unseal = (s) => {
  const b = Buffer.from(String(s), 'base64');
  const d = crypto.createDecipheriv('aes-256-gcm', KEY, b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28));
  return JSON.parse(Buffer.concat([d.update(b.subarray(28)), d.final()]).toString());
};

// ---------- state ----------
const rooms = new Map();
const timers = new Map(); // code -> Set(timeout)
const online = new Map(); // code -> Map(pid -> count)

function loadAll() {
  try {
    const arr = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    for (const r of arr) { rooms.set(r.code, r); Room.restoreTimers(r, ctx); }
    console.log(`loaded ${arr.length} rooms`);
  } catch (e) { if (e.code !== 'ENOENT') console.error('load failed', e.message); }
}
let saveTimer = null;
function saveSoon() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    const cutoff = Date.now() - 1000 * 60 * 60 * 24 * 60; // keep rooms for 60 days
    const arr = [...rooms.values()].filter((r) => (r.touchedAt || r.createdAt) > cutoff);
    const tmp = DATA_FILE + '.tmp';
    fs.writeFile(tmp, JSON.stringify(arr), (err) => { if (!err) fs.rename(tmp, DATA_FILE, () => {}); });
  }, 800);
}

const ctx = {
  schedule(room, ms, fn) {
    const code = room.code;
    if (!timers.has(code)) timers.set(code, new Set());
    const t = setTimeout(() => {
      timers.get(code).delete(t);
      const r = rooms.get(code);
      if (r !== room) return; // room was replaced (restore/reset)
      try { fn(); } catch (e) { console.error(e); }
      changed(room);
    }, ms);
    timers.get(code).add(t);
  },
  clearTimers(room) { for (const t of timers.get(room.code) || []) clearTimeout(t); timers.delete(room.code); },
  isOnline: (room, pid) => ((online.get(room.code) || new Map()).get(pid) || 0) > 0,
};

// ---------- http ----------
const app = express();
app.disable('x-powered-by');
app.get('/healthz', (req, res) => res.send('ok'));
app.use('/vendor/preact', express.static(path.join(__dirname, '..', 'node_modules', 'preact', 'dist')));
app.use('/vendor/hooks', express.static(path.join(__dirname, '..', 'node_modules', 'preact', 'hooks', 'dist')));
app.use('/vendor/htm', express.static(path.join(__dirname, '..', 'node_modules', 'htm', 'dist')));
app.use(express.static(path.join(__dirname, '..', 'public'), { maxAge: 0 }));
app.get(/^\/r\/[A-Z0-9]+$/i, (req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'index.html')));

const server = http.createServer(app);
const io = new Server(server, { pingInterval: 10000, pingTimeout: 8000, maxHttpBufferSize: 2e6 });

function sendState(room) {
  for (const [, s] of io.of('/').sockets) {
    if (s.data.code === room.code && s.data.pid) {
      try { s.emit('state', Room.view(room, s.data.pid, ctx)); } catch (e) { console.error('view error', e); }
    }
  }
}
const snapTimers = new Map();
function sendSnapSoon(room) {
  if (snapTimers.has(room.code)) return;
  snapTimers.set(room.code, setTimeout(() => {
    snapTimers.delete(room.code);
    const snap = seal(room);
    io.to(room.code).emit('snap', { code: room.code, v: room.v, snap });
  }, 2000));
}
function changed(room) {
  room.v++; room.touchedAt = Date.now();
  sendState(room); saveSoon(); sendSnapSoon(room);
}

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const newCode = () => { let c; do { c = Array.from({ length: 5 }, () => CODE_CHARS[randInt(0, CODE_CHARS.length - 1)]).join(''); } while (rooms.has(c)); return c; };
const cleanName = (n) => String(n || '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 12);

function attach(socket, room, player) {
  if (socket.data.code && socket.data.pid) detach(socket);
  socket.data.code = room.code; socket.data.pid = player.id;
  socket.join(room.code);
  if (!online.has(room.code)) online.set(room.code, new Map());
  const m = online.get(room.code);
  m.set(player.id, (m.get(player.id) || 0) + 1);
  player.lastSeen = Date.now();
  changed(room);
}
function detach(socket) {
  const { code, pid } = socket.data;
  const m = online.get(code);
  if (m && m.get(pid)) m.set(pid, m.get(pid) - 1);
  socket.leave(code);
  socket.data.code = null; socket.data.pid = null;
  const room = rooms.get(code);
  if (room) { const p = room.players.find((x) => x.id === pid); if (p) p.lastSeen = Date.now(); sendState(room); }
}

io.on('connection', (socket) => {
  let bucket = 30, last = Date.now();
  const limited = () => { const now = Date.now(); bucket = Math.min(30, bucket + (now - last) / 100); last = now; if (bucket < 1) return true; bucket--; return false; };
  const ack = (cb, v) => { if (typeof cb === 'function') cb(v); };

  socket.on('create', (a, cb) => {
    if (limited()) return ack(cb, { error: '操作が多すぎます' });
    const name = cleanName(a && a.name);
    if (!name) return ack(cb, { error: 'ニックネームを入力してください' });
    const room = Room.newRoom(newCode());
    const p = { id: rid(8), name, token: rid(24), pin: String(randInt(1000, 9999)), joinedAt: Date.now() };
    room.players.push(p); room.hostId = p.id;
    Room.addLog(room, `${name}がルームを作成`);
    rooms.set(room.code, room);
    ack(cb, { code: room.code, token: p.token });
    attach(socket, room, p);
  });

  socket.on('join', (a, cb) => {
    if (limited()) return ack(cb, { error: '操作が多すぎます' });
    const code = String((a && a.code) || '').toUpperCase().trim();
    const room = rooms.get(code);
    if (!room) return ack(cb, { error: 'ルームが見つかりません', noRoom: true });
    const name = cleanName(a.name);
    if (!name) return ack(cb, { error: 'ニックネームを入力してください' });
    const ex = room.players.find((p) => p.name === name);
    if (ex) {
      if (String(a.pin || '') !== ex.pin) return ack(cb, { error: 'その名前は使用中です。本人なら再入室PINを入力してください', needPin: true });
      ack(cb, { code, token: ex.token });
      return attach(socket, room, ex);
    }
    if (room.phase !== 'lobby') return ack(cb, { error: '大会開始後は新規参加できません（再入室は名前とPINで）' });
    if (room.players.length >= room.settings.playerCount) return ack(cb, { error: `満員です（${room.settings.playerCount}人）` });
    const p = { id: rid(8), name, token: rid(24), pin: String(randInt(1000, 9999)), joinedAt: Date.now() };
    room.players.push(p);
    Room.addLog(room, `${name}が参加`);
    ack(cb, { code, token: p.token });
    attach(socket, room, p);
  });

  socket.on('hello', (a, cb) => {
    const code = String((a && a.code) || '').toUpperCase();
    const room = rooms.get(code);
    if (!room) return ack(cb, { error: 'ルームが見つかりません', noRoom: true });
    const p = room.players.find((x) => x.token === a.token);
    if (!p) return ack(cb, { error: '参加者情報が見つかりません', badToken: true });
    ack(cb, { ok: true });
    attach(socket, room, p);
  });

  // a phone that kept an encrypted snapshot can bring a room back after a server restart
  socket.on('restore', (a, cb) => {
    try {
      const room = unseal(a.snap);
      if (!room || room.code !== String(a.code).toUpperCase()) return ack(cb, { error: '復元データが不正です' });
      const cur = rooms.get(room.code);
      if (cur && cur.v >= room.v) return ack(cb, { ok: true, already: true });
      ctx.clearTimers(room);
      rooms.set(room.code, room);
      Room.restoreTimers(room, ctx);
      Room.addLog(room, 'サーバー再起動からルームを復元');
      saveSoon();
      ack(cb, { ok: true });
    } catch (e) { ack(cb, { error: '復元できませんでした' }); }
  });

  socket.on('act', (a, cb) => {
    if (limited()) return ack(cb, { error: '操作が多すぎます。少し待ってください' });
    const room = rooms.get(socket.data.code);
    if (!room || !socket.data.pid) return ack(cb, { error: '接続が切れています。再読み込みしてください' });
    const reqId = a && a.reqId;
    if (reqId && room.processed[reqId]) return ack(cb, room.processed[reqId]); // duplicate send
    let res;
    try {
      const out = Room.handle(room, socket.data.pid, a || {}, ctx) || {};
      if (out.log) Room.addLog(room, out.log);
      res = { ok: true };
    } catch (e) {
      if (!(e instanceof GameError)) console.error(e);
      res = { error: e instanceof GameError ? e.message : 'エラーが発生しました' };
    }
    if (reqId) {
      room.processed[reqId] = res;
      const keys = Object.keys(room.processed);
      if (keys.length > 300) keys.slice(0, keys.length - 300).forEach((k) => delete room.processed[k]);
    }
    ack(cb, res);
    if (res.ok) changed(room);
  });

  socket.on('leave', () => detach(socket));
  socket.on('disconnect', () => { if (socket.data.code) detach(socket); });
});

setInterval(() => { for (const r of rooms.values()) if (Room.tick(r)) changed(r); }, 1000);

loadAll();
server.listen(PORT, () => console.log(`listening on :${PORT}`));
const shutdown = () => {
  const arr = [...rooms.values()];
  try { fs.writeFileSync(DATA_FILE, JSON.stringify(arr)); } catch (e) {}
  process.exit(0);
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

/*
 * Online play server. Needs Node.js 18 or newer and no packages: node server.js
 *
 * It serves the game page and keeps each online game ("room") in memory. The
 * server decides everything: it checks moves with engine.js and runs the clocks.
 *
 *   POST /api/create  { name, color, minutes, increment }  -> { code, token, host }
 *   POST /api/join    { code, name }                       -> { code, token }
 *   POST /api/act     { code, token, type, ... }           -> {}
 *   GET  /api/events?code=&token=   the full game state, sent again on every change
 */
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const Chess = require('./engine.js');

const PORT = Number(process.env.PORT) || 3000;
const CODE_LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no I, L, O, 0, 1
const CODE_LENGTH = 5;
const MAX_ROOMS = 5000;
const MAX_BODY = 4096;
const EMPTY_ROOM_LIFETIME = 60 * 60 * 1000; // after both players disconnect

// Only these files are ever served.
const FILES = {
  '/': ['index.html', 'text/html'],
  '/index.html': ['index.html', 'text/html'],
  '/style.css': ['style.css', 'text/css'],
  '/engine.js': ['engine.js', 'text/javascript'],
  '/ai.js': ['ai.js', 'text/javascript'],
  '/online.js': ['online.js', 'text/javascript'],
  '/game.js': ['game.js', 'text/javascript'],
};

const rooms = new Map();

class Refused extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/* ---------- Rooms ---------- */

const makePlayer = name => ({
  name,
  token: crypto.randomBytes(24).toString('hex'),
  streams: new Set(),
  left: false,
});

const cleanName = (name, fallback) =>
  (typeof name === 'string' && name.trim().slice(0, 20)) || fallback;

function wholeNumber(value, max) {
  if (!Number.isInteger(value) || value < 0 || value > max) throw new Refused(400, 'That clock setting is not valid.');
  return value;
}

function startRound(room) {
  const ms = room.minutes * 60000;
  room.round++;
  room.clock = { w: ms, b: ms };
  room.turns = [{ state: Chess.parseFen(Chess.START_FEN), move: null, clock: { ...room.clock } }];
  room.result = null;
  room.offer = null;
  room.lastTick = Date.now();
}

function createRoom({ name, color, minutes, increment }) {
  if (rooms.size >= MAX_ROOMS) throw new Refused(503, 'The server is full. Try again later.');
  const mine = color === 'w' || color === 'b' ? color : 'wb'[crypto.randomInt(2)];
  const room = {
    minutes: wholeNumber(minutes, 180),
    increment: wholeNumber(increment, 60),
    players: { [mine]: makePlayer(cleanName(name, 'Host')) },
    round: 0,
    timer: null,
    emptySince: Date.now(),
  };
  do {
    room.code = Array.from({ length: CODE_LENGTH },
      () => CODE_LETTERS[crypto.randomInt(CODE_LETTERS.length)]).join('');
  } while (rooms.has(room.code));
  startRound(room);
  rooms.set(room.code, room);
  return { code: room.code, token: room.players[mine].token };
}

function findRoom(code) {
  const room = rooms.get(String(code).trim().toUpperCase());
  if (!room) throw new Refused(404, 'No game has that code. Check it and try again.');
  return room;
}

const isFull = room => !!(room.players.w && room.players.b);

function joinRoom({ code, name }) {
  const room = findRoom(code);
  if (isFull(room)) throw new Refused(409, 'That game already has two players.');
  const player = makePlayer(cleanName(name, 'Guest'));
  room.players[room.players.w ? 'b' : 'w'] = player;
  broadcast(room);
  return { code: room.code, token: player.token };
}

function findSeat(code, token) {
  const room = findRoom(code);
  const color = ['w', 'b'].find(c => room.players[c] && room.players[c].token === token);
  if (!color) throw new Refused(404, 'You are not a player in that game.');
  return { room, color };
}

function removeRoom(room) {
  clearTimeout(room.timer);
  rooms.delete(room.code);
  for (const player of Object.values(room.players)) for (const stream of player.streams) stream.end();
}

/* ---------- Clocks ---------- */

const clockRunning = room => room.minutes > 0 && room.turns.length > 1 && !room.result;
const currentState = room => room.turns[room.turns.length - 1].state;

function settleClock(room) {
  const now = Date.now();
  if (clockRunning(room)) {
    const { turn, board } = currentState(room);
    room.clock[turn] = Math.max(0, room.clock[turn] - (now - room.lastTick));
    if (room.clock[turn] === 0) {
      // A lone king can never give mate, so running out of time is then a draw.
      const winner = Chess.other(turn);
      const canWin = board.some(p => Chess.colorOf(p) === winner && p.toLowerCase() !== 'k');
      room.result = canWin
        ? { winner, reason: 'timeout' }
        : { winner: null, reason: 'timeout against a lone king' };
      room.offer = null;
    }
  }
  room.lastTick = now;
}

function scheduleTimeout(room) {
  clearTimeout(room.timer);
  if (!clockRunning(room)) return;
  room.timer = setTimeout(() => {
    settleClock(room);
    if (room.result) broadcast(room);
    else scheduleTimeout(room);
  }, room.clock[currentState(room).turn] + 5);
  room.timer.unref(); // a waiting clock should not keep a stopped server alive
}

/* ---------- What players can do ---------- */

function requirePlaying(room) {
  if (!isFull(room)) throw new Refused(409, 'Your opponent has not joined yet.');
  if (room.result) throw new Refused(409, 'The game is over.');
}

// How many moves to take back so that this player's last move is undone.
const undoCount = (room, color) => (currentState(room).turn === color ? 2 : 1);

const actions = {
  ping() {},

  move(room, color, { ply, from, to, promotion }) {
    requirePlaying(room);
    const state = currentState(room);
    if (state.turn !== color || ply !== room.turns.length - 1) throw new Refused(409, 'It is not your turn.');
    const move = Chess.legalMoves(state).find(m =>
      m.from === from && m.to === to && (m.promotion || null) === (promotion || null));
    if (!move) throw new Refused(400, 'That move is not allowed.');

    if (clockRunning(room)) room.clock[color] += room.increment * 1000;
    room.turns.push({ state: Chess.applyMove(state, move), move, clock: { ...room.clock } });
    room.result = Chess.outcome(room.turns.map(t => t.state));
    // Moving on turns down the opponent's offer. Your own draw offer still stands.
    if (room.result || (room.offer && (room.offer.from !== color || room.offer.kind === 'undo'))) room.offer = null;
  },

  offer(room, color, { kind }) {
    if (!['draw', 'undo', 'rematch'].includes(kind)) throw new Refused(400, 'Unknown offer.');
    if (kind === 'rematch') {
      if (!room.result) throw new Refused(409, 'The game is not over yet.');
      if (room.players[Chess.other(color)].left) throw new Refused(409, 'Your opponent has left.');
    } else {
      requirePlaying(room);
    }
    if (kind === 'undo' && room.turns.length <= undoCount(room, color)) {
      throw new Refused(409, 'You have no move to undo.');
    }
    if (room.offer && room.offer.from !== color) {
      if (room.offer.kind === kind && kind !== 'undo') return acceptOffer(room);
      throw new Refused(409, 'Answer your opponent first.');
    }
    room.offer = { kind, from: color };
  },

  answer(room, color, { accept }) {
    if (!room.offer || room.offer.from === color) throw new Refused(409, 'That offer is no longer open.');
    if (accept === true) acceptOffer(room);
    else room.offer = null;
  },

  resign(room, color) {
    requirePlaying(room);
    room.result = { winner: Chess.other(color), reason: 'resignation' };
    room.offer = null;
  },

  leave(room, color) {
    if (!isFull(room)) return removeRoom(room);
    if (!room.result) actions.resign(room, color);
    room.offer = null;
    room.players[color].left = true;
    if (room.players[Chess.other(color)].left) removeRoom(room);
  },
};

function acceptOffer(room) {
  const { kind, from } = room.offer;
  room.offer = null;
  if (kind === 'draw') {
    room.result = { winner: null, reason: 'agreement' };
  } else if (kind === 'undo') {
    room.turns.splice(-undoCount(room, from));
    room.clock = { ...room.turns[room.turns.length - 1].clock };
  } else {
    room.players = { w: room.players.b, b: room.players.w };
    startRound(room);
  }
}

function act(body) {
  const { room, color } = findSeat(body.code, body.token);
  if (!Object.hasOwn(actions, body.type)) throw new Refused(400, 'Unknown action.');
  settleClock(room);
  try {
    actions[body.type](room, color, body);
  } finally {
    if (rooms.has(room.code) && body.type !== 'ping') {
      scheduleTimeout(room);
      broadcast(room);
    }
  }
  return {};
}

/* ---------- Live updates ---------- */

function snapshot(room, color) {
  const each = read => ({ w: read(room.players.w), b: read(room.players.b) });
  return {
    code: room.code,
    you: color,
    round: room.round,
    started: isFull(room),
    names: each(p => (p ? p.name : null)),
    connected: each(p => !!p && p.streams.size > 0),
    left: each(p => !!p && p.left),
    minutes: room.minutes,
    increment: room.increment,
    moves: room.turns.slice(1).map(({ move, clock }) =>
      ({ from: move.from, to: move.to, promotion: move.promotion || null, clock })),
    clock: room.clock,
    offer: room.offer,
    result: room.result,
  };
}

function broadcast(room) {
  settleClock(room);
  for (const color of ['w', 'b']) {
    const player = room.players[color];
    if (!player || !player.streams.size) continue;
    const message = `data: ${JSON.stringify(snapshot(room, color))}\n\n`;
    for (const stream of player.streams) stream.write(message);
  }
}

function openStream(req, res, query) {
  const { room, color } = findSeat(query.get('code'), query.get('token'));
  const player = room.players[color]; // keeps its identity when a rematch swaps colours
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    'X-Accel-Buffering': 'no',
  });
  res.write('retry: 1500\n\n');
  player.streams.add(res);
  room.emptySince = null;
  broadcast(room);

  const ping = setInterval(() => res.write(': ping\n\n'), 20000);
  res.on('close', () => {
    clearInterval(ping);
    player.streams.delete(res);
    if (!rooms.has(room.code)) return;
    if (!Object.values(room.players).some(p => p.streams.size)) room.emptySince = Date.now();
    broadcast(room);
  });
}

setInterval(() => {
  for (const room of rooms.values()) {
    if (room.emptySince && Date.now() - room.emptySince > EMPTY_ROOM_LIFETIME) removeRoom(room);
  }
}, 60000).unref();

/* ---------- HTTP ---------- */

// The address other devices on the same network can use.
function networkAddress() {
  const found = [];
  for (const [name, addresses] of Object.entries(os.networkInterfaces())) {
    const virtual = /vethernet|wsl|virtualbox|vmware|docker/i.test(name);
    for (const a of addresses) {
      if (a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.')) {
        found.push({ address: a.address, virtual });
      }
    }
  }
  found.sort((a, b) => a.virtual - b.virtual);
  return found.length ? found[0].address : null;
}

// An invite link to "localhost" would not work on the other player's device.
function inviteHost(req) {
  const match = /^(?:localhost|127\.0\.0\.1)(:\d+)?$/.exec(req.headers.host || '');
  const address = match && networkAddress();
  return address ? `http://${address}${match[1] || ''}` : null;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', chunk => {
      size += chunk.length;
      if (size > MAX_BODY) reject(new Refused(413, 'That request is too large.'));
      else chunks.push(chunk);
    });
    req.on('error', reject);
    req.on('end', () => {
      try {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!body || typeof body !== 'object') throw new Error('not an object');
        resolve(body);
      } catch {
        reject(new Refused(400, 'That request could not be read.'));
      }
    });
  });
}

function sendJson(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}

async function handle(req, res) {
  const url = new URL(req.url, 'http://localhost');
  if (req.method === 'POST' && url.pathname === '/api/create') {
    return sendJson(res, 200, { ...createRoom(await readBody(req)), host: inviteHost(req) });
  }
  if (req.method === 'POST' && url.pathname === '/api/join') return sendJson(res, 200, joinRoom(await readBody(req)));
  if (req.method === 'POST' && url.pathname === '/api/act') return sendJson(res, 200, act(await readBody(req)));
  if (req.method === 'GET' && url.pathname === '/api/events') return openStream(req, res, url.searchParams);
  if (req.method === 'GET' && Object.hasOwn(FILES, url.pathname)) {
    const [file, type] = FILES[url.pathname];
    const content = await fs.promises.readFile(path.join(__dirname, file));
    res.writeHead(200, { 'Content-Type': `${type}; charset=utf-8`, 'Cache-Control': 'no-cache' });
    return res.end(content);
  }
  throw new Refused(404, 'Not found.');
}

const server = http.createServer((req, res) => {
  handle(req, res).catch(error => {
    if (!(error instanceof Refused)) console.error(error);
    if (res.headersSent) return res.end();
    sendJson(res, error.status || 500, {
      error: error instanceof Refused ? error.message : 'Something went wrong on the server.',
    });
  });
});

if (require.main === module) {
  server.on('error', error => {
    console.error(error.code === 'EADDRINUSE'
      ? `Port ${PORT} is already in use. The server may already be running.`
      : error.message);
    process.exit(1);
  });
  server.listen(PORT, () => {
    const address = networkAddress();
    console.log('Chess server is running. Keep this window open while you play.');
    console.log(`  On this computer:            http://localhost:${PORT}`);
    if (address) console.log(`  Other devices, same network: http://${address}:${PORT}`);
  });
}

module.exports = server;

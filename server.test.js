/* Plays real games against the server over HTTP. Run with: node --test */
const test = require('node:test');
const assert = require('node:assert');
const server = require('./server.js');
const Chess = require('./engine.js');

let base;
test.before(async () => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => { server.close(); server.closeAllConnections(); });

async function post(path, body) {
  const res = await fetch(base + path, { method: 'POST', body: JSON.stringify(body) });
  return { status: res.status, ...(await res.json()) };
}
const act = (seat, type, details) => post('/api/act', { ...seat, type, ...details });

// The first message on a new stream is the current state.
async function look(seat) {
  const res = await fetch(`${base}/api/events?code=${seat.code}&token=${seat.token}`);
  if (!res.ok) return { status: res.status };
  const reader = res.body.getReader();
  let text = '';
  for (;;) {
    text += Buffer.from((await reader.read()).value).toString();
    const match = /data: (.*)\n\n/.exec(text);
    if (match) { await reader.cancel(); return JSON.parse(match[1]); }
  }
}

async function start(options = {}) {
  const w = await post('/api/create', { name: 'Asha', color: 'w', minutes: 0, increment: 0, ...options });
  const b = await post('/api/join', { code: w.code.toLowerCase(), name: 'Bo' });
  return { w: { code: w.code, token: w.token }, b: { code: b.code, token: b.token } };
}
const move = (seat, ply, text) => act(seat, 'move', {
  ply, from: Chess.squareIndex(text.slice(0, 2)), to: Chess.squareIndex(text.slice(2, 4)), promotion: text[4],
});
async function playAll(seats, moves) {
  for (const [ply, text] of moves.entries()) {
    assert.equal((await move(ply % 2 ? seats.b : seats.w, ply, text)).status, 200, text);
  }
}

test('create and join, with a third player refused', async () => {
  const seats = await start();
  const state = await look(seats.b);
  assert.equal(state.you, 'b');
  assert.equal(state.started, true);
  assert.deepEqual(state.names, { w: 'Asha', b: 'Bo' });
  assert.equal((await post('/api/join', { code: seats.w.code, name: 'Cy' })).status, 409);
  assert.equal((await post('/api/join', { code: 'nope', name: 'Cy' })).status, 404);
});

test('no moves before the opponent joins', async () => {
  const { code, token } = await post('/api/create', { color: 'w', minutes: 0, increment: 0 });
  assert.equal((await move({ code, token }, 0, 'e2e4')).status, 409);
});

test('illegal, out-of-turn and forged moves are refused', async () => {
  const { w, b } = await start();
  assert.equal((await move(w, 0, 'e2e5')).status, 400);
  assert.equal((await move(b, 0, 'e7e5')).status, 409);
  assert.equal((await move({ code: w.code, token: 'x' }, 0, 'e2e4')).status, 404);
  assert.equal((await move(w, 0, 'e2e4')).status, 200);
  assert.equal((await move(w, 1, 'd2d4')).status, 409);
  assert.equal((await look(b)).moves.length, 1);
});

test('checkmate, then a rematch with colours swapped', async () => {
  const seats = await start();
  await playAll(seats, ['f2f3', 'e7e5', 'g2g4', 'd8h4']);
  assert.deepEqual((await look(seats.w)).result, { winner: 'b', reason: 'checkmate' });
  assert.equal((await act(seats.w, 'offer', { kind: 'rematch' })).status, 200);
  assert.equal((await act(seats.b, 'answer', { accept: true })).status, 200);
  const state = await look(seats.w);
  assert.equal(state.you, 'b');
  assert.equal(state.result, null);
  assert.equal(state.moves.length, 0);
  assert.equal((await move(seats.b, 0, 'e2e4')).status, 200);
});

test('undo needs consent and takes back the asker\'s own move', async () => {
  const seats = await start();
  await playAll(seats, ['e2e4', 'e7e5']);
  await act(seats.w, 'offer', { kind: 'undo' });
  assert.equal((await act(seats.w, 'answer', { accept: true })).status, 409);
  assert.equal((await look(seats.w)).moves.length, 2);
  await act(seats.b, 'answer', { accept: true });
  assert.equal((await look(seats.w)).moves.length, 0);
  assert.equal((await act(seats.b, 'offer', { kind: 'undo' })).status, 409);
});

test('draw: moving on declines it, accepting ends the game', async () => {
  const { w, b } = await start();
  await act(b, 'offer', { kind: 'draw' });
  await move(w, 0, 'e2e4');
  assert.equal((await look(w)).offer, null);
  await act(b, 'offer', { kind: 'draw' });
  await act(w, 'answer', { accept: true });
  assert.deepEqual((await look(b)).result, { winner: null, reason: 'agreement' });
});

test('leaving a running game resigns it and closes rematches', async () => {
  const { w, b } = await start();
  await act(w, 'leave');
  assert.deepEqual((await look(b)).result, { winner: 'b', reason: 'resignation' });
  assert.equal((await act(b, 'offer', { kind: 'rematch' })).status, 409);
});

test('the server runs the clock and ends the game on time', async t => {
  const seats = await start({ minutes: 1, increment: 2 });
  await playAll(seats, ['e2e4', 'e7e5']);
  assert.ok((await look(seats.w)).clock.b > 61000, 'increment added');
  const realNow = Date.now;
  t.after(() => { Date.now = realNow; });
  Date.now = () => realNow() + 90000;
  assert.equal((await move(seats.w, 2, 'g1f3')).status, 409);
  assert.deepEqual((await look(seats.w)).result, { winner: 'b', reason: 'timeout' });
});

test('bad requests do no harm, and only game files are served', async () => {
  assert.equal((await post('/api/create', null)).status, 400);
  assert.equal((await post('/api/create', { minutes: 'x', increment: 0 })).status, 400);
  assert.equal((await post('/api/join', { code: 'x'.repeat(5000) })).status, 413);
  const { w } = await start();
  assert.equal((await act(w, 'constructor')).status, 400);
  for (const path of ['/server.js', '/package.json', '/../server.js', '/constructor']) {
    assert.equal((await fetch(base + path)).status, 404, path);
  }
  assert.equal((await fetch(base + '/')).status, 200);
});

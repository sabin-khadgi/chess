/* Checks the computer player. Run with: node --test */
const test = require('node:test');
const assert = require('node:assert');
const Chess = require('./engine.js');
const ai = require('./ai.js')(Chess);

const pick = (fen, level) => {
  const state = Chess.parseFen(fen);
  return Chess.toSan(state, ai.choose([state], level).move);
};

function playGame(white, black, fen = Chess.START_FEN, maxPlies = 200, maxMs = 60) {
  const states = [Chess.parseFen(fen)];
  while (!Chess.outcome(states) && states.length <= maxPlies) {
    const state = states[states.length - 1];
    const { move } = ai.choose(states, state.turn === 'w' ? white : black, maxMs);
    const legal = Chess.legalMoves(state).some(m =>
      m.from === move.from && m.to === move.to && m.promotion === move.promotion);
    assert.ok(legal, 'only legal moves');
    states.push(Chess.applyMove(state, move));
  }
  return Chess.outcome(states);
}

test('medium and hard give mate in one', () => {
  for (const level of ['medium', 'hard']) {
    assert.equal(pick('6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1', level), 'Ra8#', level);
    assert.equal(pick('r5k1/5ppp/8/8/8/8/5PPP/6K1 b - - 0 1', level), 'Ra1#', level);
  }
});

test('hard finds mate in two', () => {
  assert.equal(pick('7k/8/8/8/8/8/R7/1R5K w - - 0 1', 'hard')[0], 'R');
  const state = Chess.parseFen('7k/8/8/8/8/8/R7/1R5K w - - 0 1');
  assert.ok(ai.choose([state], 'hard').score > 90000);
});

test('every level takes a free queen, and better levels refuse a poisoned pawn', () => {
  for (const level of ['easy', 'medium', 'hard']) {
    assert.equal(pick('4k3/8/8/3q4/4P3/8/8/4K3 w - - 0 1', level), 'exd5', level);
  }
  for (const level of ['medium', 'hard']) {
    assert.notEqual(pick('4k3/2p5/3p4/8/8/8/3Q4/4K3 w - - 0 1', level), 'Qxd6', level);
  }
});

test('hard keeps to its time limit', () => {
  const state = Chess.parseFen('r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1');
  const started = Date.now();
  ai.choose([state], 'hard', 300);
  assert.ok(Date.now() - started < 600);
});

test('hard can finish a won endgame', () => {
  assert.deepEqual(playGame('hard', 'hard', '8/8/8/2k5/8/8/8/3QK3 w - - 0 1'), { winner: 'w', reason: 'checkmate' });
});

test('hard beats easy with either colour', () => {
  assert.equal(playGame('hard', 'easy')?.winner, 'w');
  assert.equal(playGame('easy', 'hard')?.winner, 'b');
});

test('draw offers: accepted when losing, refused when winning', () => {
  const losing = Chess.parseFen('3qk3/8/8/8/8/8/8/R3K3 b - - 0 1'); // computer is White
  const winning = Chess.parseFen('3rk3/8/8/8/8/8/8/Q3K3 b - - 0 1');
  assert.equal(ai.acceptsDraw([losing]), true);
  assert.equal(ai.acceptsDraw([winning]), false);
});

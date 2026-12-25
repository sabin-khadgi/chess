/*
 * The computer player. createAi holds the thinking and has no browser code;
 * Computer, at the bottom, runs it in a background worker.
 */
function createAi(Chess) {
  // depth: moves looked ahead. noise: random error in hundredths of a pawn.
  const LEVELS = {
    easy: { depth: 1, ms: 500, noise: 130, exchanges: false },
    medium: { depth: 2, ms: 1000, noise: 30, exchanges: true },
    hard: { depth: 30, ms: 1500, noise: 0, exchanges: true },
  };
  const MATE = 100000;
  const VALUES = { p: 100, n: 320, b: 330, r: 500, q: 900, k: 0 };

  // Bonus for each square, from White's side with the eighth rank first.
  const TABLES = {
    p: [0, 0, 0, 0, 0, 0, 0, 0, 50, 50, 50, 50, 50, 50, 50, 50, 10, 10, 20, 30, 30, 20, 10, 10, 5, 5, 10, 25, 25, 10, 5, 5,
      0, 0, 0, 20, 20, 0, 0, 0, 5, -5, -10, 0, 0, -10, -5, 5, 5, 10, 10, -20, -20, 10, 10, 5, 0, 0, 0, 0, 0, 0, 0, 0],
    n: [-50, -40, -30, -30, -30, -30, -40, -50, -40, -20, 0, 0, 0, 0, -20, -40, -30, 0, 10, 15, 15, 10, 0, -30, -30, 5, 15, 20, 20, 15, 5, -30,
      -30, 0, 15, 20, 20, 15, 0, -30, -30, 5, 10, 15, 15, 10, 5, -30, -40, -20, 0, 5, 5, 0, -20, -40, -50, -40, -30, -30, -30, -30, -40, -50],
    b: [-20, -10, -10, -10, -10, -10, -10, -20, -10, 0, 0, 0, 0, 0, 0, -10, -10, 0, 5, 10, 10, 5, 0, -10, -10, 5, 5, 10, 10, 5, 5, -10,
      -10, 0, 10, 10, 10, 10, 0, -10, -10, 10, 10, 10, 10, 10, 10, -10, -10, 5, 0, 0, 0, 0, 5, -10, -20, -10, -10, -10, -10, -10, -10, -20],
    r: [0, 0, 0, 0, 0, 0, 0, 0, 5, 10, 10, 10, 10, 10, 10, 5, -5, 0, 0, 0, 0, 0, 0, -5, -5, 0, 0, 0, 0, 0, 0, -5,
      -5, 0, 0, 0, 0, 0, 0, -5, -5, 0, 0, 0, 0, 0, 0, -5, -5, 0, 0, 0, 0, 0, 0, -5, 0, 0, 0, 5, 5, 0, 0, 0],
    q: [-20, -10, -10, -5, -5, -10, -10, -20, -10, 0, 0, 0, 0, 0, 0, -10, -10, 0, 5, 5, 5, 5, 0, -10, -5, 0, 5, 5, 5, 5, 0, -5,
      0, 0, 5, 5, 5, 5, 0, -5, -10, 5, 5, 5, 5, 5, 0, -10, -10, 0, 5, 0, 0, 0, 0, -10, -20, -10, -10, -5, -5, -10, -10, -20],
    k: [-30, -40, -40, -50, -50, -40, -40, -30, -30, -40, -40, -50, -50, -40, -40, -30, -30, -40, -40, -50, -50, -40, -40, -30, -30, -40, -40, -50, -50, -40, -40, -30,
      -20, -30, -30, -40, -40, -30, -30, -20, -10, -20, -20, -20, -20, -20, -20, -10, 20, 20, 0, 0, 0, 0, 20, 20, 20, 30, 10, 0, 0, 10, 30, 20],
  };
  const fromCentre = sq => Math.abs((sq >> 3) - 3.5) + Math.abs((sq & 7) - 3.5);

  // How good the position is for the side to move.
  function evaluate({ board, turn }) {
    let score = 0;
    const force = { w: 0, b: 0 }; // pieces other than pawns
    const kings = {};
    for (let sq = 0; sq < 64; sq++) {
      const piece = board[sq];
      if (piece === '') continue;
      const color = piece < 'a' ? 'w' : 'b';
      const type = piece.toLowerCase();
      if (type === 'k') { kings[color] = sq; continue; }
      if (type !== 'p') force[color] += VALUES[type];
      const value = VALUES[type] + TABLES[type][color === 'w' ? sq : sq ^ 56];
      score += color === 'w' ? value : -value;
    }
    for (const color of ['w', 'b']) {
      const sign = color === 'w' ? 1 : -1;
      const mine = kings[color];
      const theirs = kings[color === 'w' ? 'b' : 'w'];
      const enemyForce = force[color === 'w' ? 'b' : 'w'];
      // Hide the king while the enemy has pieces, bring it out in the endgame.
      score += sign * (enemyForce > 1300 ? TABLES.k[color === 'w' ? mine : mine ^ 56] : -8 * fromCentre(mine));
      // To give mate, push a bare king to the edge and walk the own king closer.
      if (enemyForce === 0 && force[color] >= 500) {
        const distance = Math.abs((mine >> 3) - (theirs >> 3)) + Math.abs((mine & 7) - (theirs & 7));
        score += sign * (12 * fromCentre(theirs) - 5 * distance);
      }
    }
    return turn === 'w' ? score : -score;
  }

  function makeSearch(deadline, exchanges) {
    let nodes = 0;
    const killers = [];
    const outOfTime = new Error('out of time');

    // Trying good moves first lets the search skip most of the others.
    function inOrder(moves, killer) {
      for (const m of moves) {
        m.order = (m.captured ? 10 * VALUES[m.captured.toLowerCase()] - VALUES[m.piece.toLowerCase()] / 10 + 1000 : 0) +
          (m.promotion ? VALUES[m.promotion] * 10 : 0) +
          (killer && m.from === killer.from && m.to === killer.to ? 900 : 0);
      }
      return moves.sort((a, b) => b.order - a.order);
    }

    // Plays captures out, so a trade is never judged halfway through.
    function settle(state, alpha, beta) {
      count();
      const now = evaluate(state);
      if (!exchanges || now >= beta) return now;
      let best = now;
      if (now > alpha) alpha = now;
      for (const move of inOrder(Chess.pseudoMoves(state).filter(m => m.captured || m.promotion === 'q'))) {
        if (move.captured && now + VALUES[move.captured.toLowerCase()] + (move.promotion ? 800 : 0) + 200 < alpha) continue;
        const next = Chess.applyMove(state, move);
        if (Chess.inCheck(next, state.turn)) continue;
        const score = -settle(next, -beta, -alpha);
        if (score > best) best = score;
        if (score > alpha) alpha = score;
        if (alpha >= beta) break;
      }
      return best;
    }

    function search(state, depth, ply, alpha, beta) {
      count();
      if (state.half >= 100 || Chess.insufficientMaterial(state)) return 0;
      const check = Chess.inCheck(state);
      if (check && ply < 12) depth++; // look one move further when in check
      if (depth <= 0) return settle(state, alpha, beta);
      let best = -Infinity;
      for (const move of inOrder(Chess.pseudoMoves(state), killers[ply])) {
        const next = Chess.applyMove(state, move);
        if (Chess.inCheck(next, state.turn)) continue;
        const score = -search(next, depth - 1, ply + 1, -beta, -alpha);
        if (score > best) best = score;
        if (score > alpha) alpha = score;
        if (alpha >= beta) {
          if (!move.captured) killers[ply] = move;
          break;
        }
      }
      if (best === -Infinity) return check ? ply - MATE : 0; // sooner mates score higher
      return best;
    }

    function count() {
      if (++nodes % 128 === 0 && Date.now() > deadline) throw outOfTime;
    }
    return { search, inOrder, outOfTime };
  }

  // states: every position of the game so far, the current one last.
  // Returns { move, score } with the score from the mover's side.
  function choose(states, levelName, maxMs = Infinity) {
    const level = LEVELS[levelName];
    const state = states[states.length - 1];
    const deadline = Date.now() + Math.min(level.ms, maxMs);
    const { search, inOrder, outOfTime } = makeSearch(deadline, level.exchanges);
    const seen = new Set(states.map(Chess.positionKey));

    let ranked = inOrder(Chess.legalMoves(state)).map(move => {
      const next = Chess.applyMove(state, move);
      return { move, next, repeats: seen.has(Chess.positionKey(next)), score: 0 };
    });
    if (ranked.length === 1 && levelName !== 'hard') return ranked[0];

    let best = ranked[0];
    for (let depth = 1; depth <= level.depth; depth++) {
      let alpha = -Infinity;
      let leader = null;
      try {
        for (const option of ranked) {
          // Going back to an earlier position is treated as heading for a draw.
          let score = option.repeats ? 0
            : -search(option.next, depth - 1, 1, -Infinity, level.noise ? Infinity : -alpha);
          if (level.noise) score += (Math.random() - 0.5) * 2 * level.noise;
          option.score = score;
          if (score > alpha) { alpha = score; leader = option; }
        }
      } catch (error) {
        if (error !== outOfTime) throw error;
        // The best move so far is searched first, so a new leader is an improvement.
        if (leader) best = { move: leader.move, score: leader.score };
        break;
      }
      best = { move: leader.move, score: leader.score };
      if (Math.abs(best.score) > MATE - 100) break; // forced mate found
      ranked = [leader, ...ranked.filter(option => option !== leader)];
    }
    return { move: best.move, score: best.score };
  }

  // Whether the computer, whose opponent is to move, takes a draw.
  function acceptsDraw(states) {
    const score = -choose(states, 'hard', 700).score;
    return score <= -150 || (score <= 20 && states.length > 60);
  }

  return { choose, acceptsDraw };
}

const Computer = (() => {
  let worker = null;
  let timer = null;

  // Built from source text because browsers refuse worker files when the page
  // is opened straight from disk.
  function start() {
    const source = `
      const Chess = (${createChess})();
      const ai = (${createAi})(Chess);
      onmessage = ({ data }) => postMessage(data.draw
        ? ai.acceptsDraw(data.states)
        : ai.choose(data.states, data.level, data.maxMs).move);`;
    const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
    const created = new Worker(url);
    URL.revokeObjectURL(url);
    return created;
  }

  function cancel() {
    clearTimeout(timer);
    if (worker?.busy) {
      worker.terminate();
      worker = null;
    }
  }

  function request(message, minDelay, callback) {
    cancel();
    worker = worker || start();
    worker.busy = true;
    const started = Date.now();
    worker.onmessage = ({ data }) => {
      worker.busy = false;
      timer = setTimeout(() => callback(data), Math.max(0, minDelay - (Date.now() - started)));
    };
    worker.postMessage(message);
  }

  return {
    cancel,
    // clockMs is the time left on the computer's clock, or null without clocks.
    think(states, level, clockMs, callback) {
      const share = clockMs === null ? null : clockMs / 25;
      // A short pause, so that an instant reply can still be followed.
      request({ states, level, maxMs: share ?? undefined }, Math.min(500, share ?? 500), callback);
    },
    considerDraw: (states, callback) => request({ draw: true, states }, 0, callback),
  };
})();

if (typeof module !== 'undefined') module.exports = createAi;

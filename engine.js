/*
 * Chess rules. No DOM code in here.
 *
 * Squares are numbered 0-63 from a8 to h1 (White's point of view, left to right,
 * top to bottom). Pieces are FEN letters: uppercase White, lowercase Black,
 * '' for an empty square. States are never modified; applyMove returns a new one.
 */
function createChess() {
  const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

  const DIAGONALS = [[-1, -1], [-1, 1], [1, -1], [1, 1]];
  const STRAIGHTS = [[-1, 0], [1, 0], [0, -1], [0, 1]];
  const ALL_DIRS = [...DIAGONALS, ...STRAIGHTS];
  const KNIGHT_JUMPS = [[-2, -1], [-2, 1], [-1, -2], [-1, 2], [1, -2], [1, 2], [2, -1], [2, 1]];

  // Moving from or capturing on one of these squares loses the castling right.
  const RIGHTS_LOST = { 0: 'q', 4: 'kq', 7: 'k', 56: 'Q', 60: 'KQ', 63: 'K' };

  const rowOf = sq => sq >> 3;
  const colOf = sq => sq & 7;
  const inside = (r, c) => r >= 0 && r < 8 && c >= 0 && c < 8;
  const colorOf = piece => (piece === '' ? null : piece < 'a' ? 'w' : 'b');
  const other = color => (color === 'w' ? 'b' : 'w');
  const pieceFor = (color, type) => (color === 'w' ? type.toUpperCase() : type);
  const squareName = sq => 'abcdefgh'[colOf(sq)] + (8 - rowOf(sq));
  const squareIndex = name => (8 - Number(name[1])) * 8 + 'abcdefgh'.indexOf(name[0]);

  function parseFen(fen) {
    const [rows, turn, castling, ep, half = '0', full = '1'] = fen.split(' ');
    const board = [];
    for (const ch of rows.replace(/\//g, '')) {
      if (/\d/.test(ch)) for (let i = 0; i < Number(ch); i++) board.push('');
      else board.push(ch);
    }
    return {
      board,
      turn,
      castling: castling === '-' ? '' : castling,
      ep: ep === '-' ? -1 : squareIndex(ep),
      half: Number(half),
      full: Number(full),
    };
  }

  function isAttacked(board, sq, by) {
    const r = rowOf(sq);
    const c = colOf(sq);

    const pawnRow = r + (by === 'w' ? 1 : -1);
    for (const dc of [-1, 1]) {
      if (inside(pawnRow, c + dc) && board[pawnRow * 8 + c + dc] === pieceFor(by, 'p')) return true;
    }
    for (const [dr, dc] of KNIGHT_JUMPS) {
      if (inside(r + dr, c + dc) && board[(r + dr) * 8 + c + dc] === pieceFor(by, 'n')) return true;
    }
    for (const [dr, dc] of ALL_DIRS) {
      const slider = pieceFor(by, dr && dc ? 'b' : 'r');
      for (let step = 1; inside(r + dr * step, c + dc * step); step++) {
        const piece = board[(r + dr * step) * 8 + c + dc * step];
        if (piece === '') continue;
        if (piece === slider || piece === pieceFor(by, 'q')) return true;
        if (step === 1 && piece === pieceFor(by, 'k')) return true;
        break;
      }
    }
    return false;
  }

  function inCheck(state, color = state.turn) {
    return isAttacked(state.board, state.board.indexOf(pieceFor(color, 'k')), other(color));
  }

  // Moves that follow each piece's pattern but may leave the king in check.
  function pseudoMoves(state) {
    const { board, turn, castling, ep } = state;
    const moves = [];

    for (let from = 0; from < 64; from++) {
      const piece = board[from];
      if (colorOf(piece) !== turn) continue;
      const r = rowOf(from);
      const c = colOf(from);
      const type = piece.toLowerCase();

      const add = (to, extra) => moves.push({ from, to, piece, captured: board[to], ...extra });

      if (type === 'p') {
        const dir = turn === 'w' ? -1 : 1;
        const startRow = turn === 'w' ? 6 : 1;
        const lastRow = turn === 'w' ? 0 : 7;
        const addPawn = to => {
          if (rowOf(to) === lastRow) for (const promotion of 'qrbn') add(to, { promotion });
          else add(to);
        };
        const ahead = from + dir * 8;
        if (board[ahead] === '') {
          addPawn(ahead);
          if (r === startRow && board[ahead + dir * 8] === '') add(ahead + dir * 8);
        }
        for (const dc of [-1, 1]) {
          if (!inside(r + dir, c + dc)) continue;
          const to = ahead + dc;
          if (colorOf(board[to]) === other(turn)) addPawn(to);
          else if (to === ep) add(to, { captured: pieceFor(other(turn), 'p'), enPassant: true });
        }
        continue;
      }

      const dirs = { n: KNIGHT_JUMPS, b: DIAGONALS, r: STRAIGHTS, q: ALL_DIRS, k: ALL_DIRS }[type];
      const slides = 'brq'.includes(type);
      for (const [dr, dc] of dirs) {
        for (let step = 1; inside(r + dr * step, c + dc * step); step++) {
          const to = (r + dr * step) * 8 + c + dc * step;
          if (colorOf(board[to]) !== turn) add(to);
          if (board[to] !== '' || !slides) break;
        }
      }

      if (type === 'k') {
        const enemy = other(turn);
        const empty = (...squares) => squares.every(sq => board[sq] === '');
        const safe = (...squares) => squares.every(sq => !isAttacked(board, sq, enemy));
        if (castling.includes(pieceFor(turn, 'k')) &&
            empty(from + 1, from + 2) && safe(from, from + 1, from + 2)) {
          add(from + 2, { castle: 'k' });
        }
        if (castling.includes(pieceFor(turn, 'q')) &&
            empty(from - 1, from - 2, from - 3) && safe(from, from - 1, from - 2)) {
          add(from - 2, { castle: 'q' });
        }
      }
    }
    return moves;
  }

  function applyMove(state, move) {
    const board = state.board.slice();
    const { from, to, piece } = move;
    const isPawn = piece.toLowerCase() === 'p';

    board[from] = '';
    board[to] = move.promotion ? pieceFor(state.turn, move.promotion) : piece;
    if (move.enPassant) board[rowOf(from) * 8 + colOf(to)] = '';
    if (move.castle) {
      const [rookFrom, rookTo] = move.castle === 'k' ? [to + 1, to - 1] : [to - 2, to + 1];
      board[rookTo] = board[rookFrom];
      board[rookFrom] = '';
    }

    const lost = (RIGHTS_LOST[from] || '') + (RIGHTS_LOST[to] || '');
    return {
      board,
      turn: other(state.turn),
      castling: [...state.castling].filter(right => !lost.includes(right)).join(''),
      ep: isPawn && Math.abs(to - from) === 16 ? (from + to) / 2 : -1,
      half: isPawn || move.captured ? 0 : state.half + 1,
      full: state.full + (state.turn === 'b' ? 1 : 0),
    };
  }

  function legalMoves(state) {
    return pseudoMoves(state).filter(move => !inCheck(applyMove(state, move), state.turn));
  }

  // Standard notation, e.g. Nbd7, exd6, O-O, e8=Q#
  function toSan(state, move) {
    let san;
    if (move.castle) {
      san = move.castle === 'k' ? 'O-O' : 'O-O-O';
    } else {
      const type = move.piece.toUpperCase();
      const capture = move.captured ? 'x' : '';
      const target = squareName(move.to);
      if (type === 'P') {
        san = (capture ? squareName(move.from)[0] + 'x' : '') + target;
        if (move.promotion) san += '=' + move.promotion.toUpperCase();
      } else {
        const rivals = legalMoves(state).filter(m =>
          m.piece === move.piece && m.to === move.to && m.from !== move.from);
        let hint = '';
        if (rivals.length) {
          const [file, rank] = squareName(move.from);
          if (!rivals.some(m => colOf(m.from) === colOf(move.from))) hint = file;
          else if (!rivals.some(m => rowOf(m.from) === rowOf(move.from))) hint = rank;
          else hint = file + rank;
        }
        san = type + hint + capture + target;
      }
    }
    const next = applyMove(state, move);
    if (inCheck(next)) san += legalMoves(next).length ? '+' : '#';
    return san;
  }

  // Neither side can possibly give mate.
  function insufficientMaterial({ board }) {
    const minors = [];
    for (let sq = 0; sq < 64; sq++) {
      const type = board[sq].toLowerCase();
      if (type === '' || type === 'k') continue;
      if (type !== 'b' && type !== 'n') return false;
      minors.push({ type, shade: (rowOf(sq) + colOf(sq)) % 2 });
    }
    if (minors.length <= 1) return true;
    return minors.every(m => m.type === 'b' && m.shade === minors[0].shade);
  }

  // Two positions are the same only if the same moves are available in both,
  // so the en passant square counts only when the capture is really possible.
  function positionKey(state) {
    const ep = state.ep >= 0 && legalMoves(state).some(m => m.enPassant) ? state.ep : '-';
    return [state.board.map(p => p || '.').join(''), state.turn, state.castling, ep].join(' ');
  }

  // states: every position of the game so far, the current one last.
  // Returns null while the game goes on, else { winner: 'w' | 'b' | null, reason }.
  function outcome(states) {
    const state = states[states.length - 1];
    if (!legalMoves(state).length) {
      return inCheck(state)
        ? { winner: other(state.turn), reason: 'checkmate' }
        : { winner: null, reason: 'stalemate' };
    }
    if (insufficientMaterial(state)) return { winner: null, reason: 'insufficient material' };
    if (state.half >= 100) return { winner: null, reason: 'the fifty-move rule' };
    const key = positionKey(state);
    if (states.filter(s => positionKey(s) === key).length >= 3) {
      return { winner: null, reason: 'threefold repetition' };
    }
    return null;
  }

  return {
    START_FEN, parseFen, pseudoMoves, legalMoves, applyMove, toSan, inCheck, outcome,
    insufficientMaterial, positionKey, colorOf, other, squareName, squareIndex,
  };
}
const Chess = createChess();

// The online server checks moves with these same rules.
if (typeof module !== 'undefined') module.exports = Chess;

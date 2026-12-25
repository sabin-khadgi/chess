/* The screen: board, clocks, dialogs and saved game. Rules live in engine.js. */
(() => {
  const $ = id => document.getElementById(id);
  const SAVE_KEY = 'two-player-chess';
  const SETTINGS_KEY = 'two-player-chess-settings';
  // \uFE0E asks for the plain text symbol instead of an emoji.
  const GLYPHS = { k: '♚\uFE0E', q: '♛\uFE0E', r: '♜\uFE0E', b: '♝\uFE0E', n: '♞\uFE0E', p: '♟\uFE0E' };
  const PIECE_NAMES = { k: 'king', q: 'queen', r: 'rook', b: 'bishop', n: 'knight', p: 'pawn' };
  const VALUES = { q: 9, r: 5, b: 3, n: 3, p: 1 };
  const COLORS = { w: 'White', b: 'Black' };

  // game.turns[0] is the starting position; each later entry is one move:
  // { state, move, san, clock } where clock holds both times after that move.
  let game;
  let clock;             // live times in ms, { w, b }
  let lastTick = 0;
  let selected = null;
  let legal = [];        // legal moves in the current position
  let flipped = false;
  let drag = null;
  let onConfirm = null;
  let online = null;     // latest state from the server, or null for a local game
  let connected = true;  // to the server
  let errorNote = '';

  const load = key => { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } };
  const store = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* storage is optional */ } };

  const latest = () => game.turns[game.turns.length - 1];
  const current = () => latest().state;
  const clockRunning = () => game.minutes > 0 && game.turns.length > 1 && !game.result;
  const save = () => { if (!online) store(SAVE_KEY, { ...game, clock }); };
  // game.cpu is { color, level } when the computer plays one side.
  const myColor = () => (online ? online.you : game.cpu ? Chess.other(game.cpu.color) : null);
  // Whether the person at this screen may move now.
  const canMove = () => !game.result && (!online || online.started) &&
    (myColor() === null || myColor() === current().turn);

  function span(className, text) {
    const el = document.createElement('span');
    el.className = className;
    el.textContent = text;
    return el;
  }
  const pieceEl = piece => span(`piece ${Chess.colorOf(piece)}`, GLYPHS[piece.toLowerCase()]);

  /* ---------- Game flow ---------- */

  function newGame(names, minutes, increment, cpu = null) {
    const ms = minutes * 60000;
    clock = { w: ms, b: ms };
    game = {
      names, minutes, increment, cpu, result: null,
      turns: [{ state: Chess.parseFen(Chess.START_FEN), move: null, san: null, clock: { ...clock } }],
    };
    flipped = false;
    errorNote = '';
    refresh();
  }

  function play(move) {
    const state = current();
    tick();
    if (game.result) return; // time ran out just before the move
    if (clockRunning()) clock[state.turn] += game.increment * 1000;
    game.turns.push({
      state: Chess.applyMove(state, move),
      move,
      san: Chess.toSan(state, move),
      clock: { ...clock },
    });
    if (online) {
      // Shown at once; the server's reply confirms or corrects it.
      Online.act('move', { ply: game.turns.length - 2, from: move.from, to: move.to, promotion: move.promotion });
    }
    lastTick = Date.now();
    game.result = Chess.outcome(game.turns.map(t => t.state));
    refresh();
  }

  function finish(winner, reason) {
    game.result = { winner, reason };
    for (const id of ['promotion', 'confirm']) if ($(id).open) $(id).close();
    refresh();
  }

  function tick() {
    const now = Date.now();
    if (clockRunning()) {
      const { turn, board } = current();
      clock[turn] = Math.max(0, clock[turn] - (now - lastTick));
      if (clock[turn] === 0 && !online) { // online, the server calls time
        // A lone king can never give mate, so running out of time is then a draw.
        const winner = Chess.other(turn);
        const canWin = board.some(p => Chess.colorOf(p) === winner && p.toLowerCase() !== 'k');
        finish(canWin ? winner : null, canWin ? 'timeout' : 'timeout against a lone king');
      } else {
        renderClocks();
      }
    }
    lastTick = now;
  }

  function ask(text, yes, no, action) {
    $('confirm-text').textContent = text;
    $('confirm-yes').textContent = yes;
    $('confirm-no').textContent = no;
    onConfirm = action;
    $('confirm').showModal();
  }

  /* ---------- Drawing ---------- */

  function refresh() {
    selected = null;
    endDrag();
    legal = canMove() ? Chess.legalMoves(current()) : [];
    render();
    save();
    Computer.cancel(); // drop any thinking about an earlier position
    if (game.cpu && !game.result && current().turn === game.cpu.color) computerMove();
  }

  function computerMove() {
    const time = game.minutes ? clock[game.cpu.color] : null;
    Computer.think(game.turns.map(t => t.state), game.cpu.level, time, choice => {
      play(Chess.legalMoves(current()).find(m => moveId(m) === moveId(choice)));
    });
  }

  const bottomColor = () => {
    if (myColor()) return flipped ? Chess.other(myColor()) : myColor();
    if ($('auto-flip').checked && !game.result) return current().turn;
    return flipped ? 'b' : 'w';
  };

  function render() {
    renderBoard();
    renderPlayers();
    renderStatus();
    renderMoves();
    $('undo').disabled = game.turns.length <= undoCount() || !!game.result;
    $('draw').disabled = $('resign').disabled = !!game.result;
    if (game.cpu && !canMove()) $('draw').disabled = true;
    $('flip').disabled = !myColor() && $('auto-flip').checked;
    renderOnline();
  }

  // The 64 buttons are made once. Button i is always the i-th place on screen.
  const squares = Array.from({ length: 64 }, (_, i) => {
    const el = document.createElement('button');
    el.tabIndex = i === 52 ? 0 : -1;
    $('board').append(el);
    return el;
  });

  function renderBoard() {
    const { board, turn } = current();
    const reverse = bottomColor() === 'b';
    const last = latest().move;
    const checked = Chess.inCheck(current()) ? board.indexOf(turn === 'w' ? 'K' : 'k') : -1;
    const targets = new Set(legal.filter(m => m.from === selected).map(m => m.to));
    const captures = new Set(legal.filter(m => m.from === selected && m.captured).map(m => m.to));

    squares.forEach((el, i) => {
      const sq = reverse ? 63 - i : i;
      const piece = board[sq];
      const name = Chess.squareName(sq);
      el.dataset.sq = sq;
      el.className = 'sq';
      el.classList.toggle('dark', ((sq >> 3) + sq) % 2 === 1);
      el.classList.toggle('last', !!last && (sq === last.from || sq === last.to));
      el.classList.toggle('selected', sq === selected);
      el.classList.toggle('check', sq === checked);
      el.classList.toggle('own', canMove() && Chess.colorOf(piece) === turn);
      el.classList.toggle('target', targets.has(sq));
      el.classList.toggle('capture', captures.has(sq));
      el.setAttribute('aria-label',
        name + (piece ? `, ${COLORS[Chess.colorOf(piece)]} ${PIECE_NAMES[piece.toLowerCase()]}` : ', empty') +
        (sq === selected ? ', selected' : targets.has(sq) ? ', can move here' : ''));
      el.replaceChildren();
      if (i % 8 === 0) el.append(span('coord rank', name[1]));
      if (i >= 56) el.append(span('coord file', name[0]));
      if (piece) el.append(pieceEl(piece));
    });
  }

  function renderPlayers() {
    const bottom = bottomColor();
    drawPlayer($('player-bottom'), bottom);
    drawPlayer($('player-top'), Chess.other(bottom));
    renderClocks();
  }

  function drawPlayer(el, color) {
    el.dataset.color = color;
    el.className = 'player' + (!game.result && current().turn === color ? ' active' : '');

    const taken = game.turns
      .filter(t => t.move && t.move.captured && Chess.colorOf(t.move.captured) !== color)
      .map(t => t.move.captured.toLowerCase())
      .sort((a, b) => 'qrbnp'.indexOf(a) - 'qrbnp'.indexOf(b));
    const takenEl = span('taken', taken.map(p => GLYPHS[p]).join(''));
    takenEl.style.display = 'block';
    const lead = material(color) - material(Chess.other(color));
    if (lead > 0) takenEl.append(span('lead', `+${lead}`));

    const who = document.createElement('div');
    who.className = 'who';
    const name = span('name', game.names[color]);
    name.style.display = 'block';
    who.append(name, takenEl);
    el.replaceChildren(span(`dot ${color}`, ''), who);
    if (game.minutes) el.append(span('clock', ''));
  }

  const material = color => current().board.reduce(
    (sum, p) => sum + (Chess.colorOf(p) === color ? VALUES[p.toLowerCase()] || 0 : 0), 0);

  function renderClocks() {
    for (const el of document.querySelectorAll('.player')) {
      const face = el.querySelector('.clock');
      if (!face) continue;
      const ms = clock[el.dataset.color];
      const seconds = Math.ceil(ms / 1000);
      face.textContent = ms < 10000
        ? (ms / 1000).toFixed(1)
        : `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
      face.classList.toggle('low', ms < 20000);
    }
  }

  function renderStatus() {
    const { result, names } = game;
    const { turn } = current();
    let text;
    if (result && result.winner) text = `${names[result.winner]} wins by ${result.reason}`;
    else if (result) text = `Draw by ${result.reason}`;
    else if (online && !online.started) text = 'Waiting for your opponent to join';
    else {
      const who = myColor() === turn ? 'Your move'
        : game.cpu ? `${names[turn]} is thinking` : `${names[turn]} to move`;
      text = `${who} (${COLORS[turn]})` + (Chess.inCheck(current()) ? '. Check!' : '');
    }
    $('status').textContent = text;
    document.title = `${text} | Chess`;
  }

  function renderMoves() {
    const played = game.turns.slice(1);
    const list = $('moves');
    list.replaceChildren();
    if (!played.length) {
      const li = document.createElement('li');
      li.className = 'empty';
      li.textContent = 'No moves yet. White starts.';
      list.append(li);
    }
    for (let i = 0; i < played.length; i += 2) {
      const li = document.createElement('li');
      li.append(span('num', `${i / 2 + 1}.`));
      for (const j of [i, i + 1]) {
        if (played[j]) li.append(span(j === played.length - 1 ? 'latest' : '', played[j].san));
      }
      list.append(li);
    }
    list.scrollTop = list.scrollHeight;
  }

  /* ---------- Online play ---------- */

  function renderOnline() {
    const started = !!online && online.started;
    const opponent = online && Chess.other(online.you);
    const offer = started ? online.offer : null;

    $('undo').textContent = online ? 'Ask to undo' : 'Undo move';
    $('new').textContent = !online ? 'New game' : started ? 'Leave game' : 'Cancel game';
    $('new').classList.toggle('primary', !online);
    $('auto-flip-row').hidden = !!myColor();
    $('rematch').hidden = !started || !game.result;
    if (online) {
      if (!started || offer) $('undo').disabled = true;
      if (!started || offer) $('draw').disabled = true;
      if (!started) $('resign').disabled = true;
      $('rematch').disabled = !!offer || online.left[opponent];
    }

    $('invite').hidden = !online || started;
    if (online && !started) {
      $('invite-code').textContent = online.code;
      $('invite-link').value = Online.inviteLink();
    }

    $('offer').hidden = !offer;
    if (offer) {
      const name = game.names[opponent];
      const mine = offer.from === online.you;
      const sent = { draw: 'You offered a draw.', undo: 'You asked to undo your move.', rematch: 'You asked for a rematch.' };
      const received = { draw: 'offers a draw.', undo: 'asks to undo their last move.', rematch: 'wants a rematch.' };
      $('offer-text').textContent = mine
        ? `${sent[offer.kind]} Waiting for ${name}.` : `${name} ${received[offer.kind]}`;
      $('offer-buttons').hidden = mine;
    }

    let note = '';
    if (online && !connected) note = 'Connection lost. Reconnecting…';
    else if (errorNote) note = errorNote;
    else if (started && online.left[opponent]) note = `${game.names[opponent]} has left.`;
    else if (started && !online.connected[opponent]) note = `${game.names[opponent]} is disconnected.`;
    if ($('connection').textContent !== note) $('connection').textContent = note;
    $('connection').hidden = !note;
  }

  const moveId = m => `${m.from}-${m.to}${m.promotion || ''}`;

  function showServerState(s) {
    const newRound = !online || online.code !== s.code || online.round !== s.round;
    const changed = newRound || online.started !== s.started || !!s.result !== !!game.result ||
      s.moves.map(moveId).join() !== game.turns.slice(1).map(t => moveId(t.move)).join();
    online = s;

    if (changed) {
      if (newRound) flipped = false;
      const ms = s.minutes * 60000;
      const turns = [{ state: Chess.parseFen(Chess.START_FEN), move: null, san: null, clock: { w: ms, b: ms } }];
      for (const m of s.moves) {
        const { state } = turns[turns.length - 1];
        const move = Chess.legalMoves(state).find(l => moveId(l) === moveId(m));
        turns.push({ state: Chess.applyMove(state, move), move, san: Chess.toSan(state, move), clock: m.clock });
      }
      game = { minutes: s.minutes, increment: s.increment, turns };
      if ($('promotion').open) $('promotion').close();
      if (s.result && $('confirm').open) $('confirm').close();
    }
    game.result = s.result;
    game.names = { w: s.names.w || 'Waiting…', b: s.names.b || 'Waiting…' };
    clock = { ...s.clock };
    lastTick = Date.now();
    if (changed) refresh();
    else render(); // keeps a piece that is being moved
  }

  function leaveOnline() {
    online = null;
    connected = true;
    errorNote = '';
    for (const id of ['promotion', 'confirm']) if ($(id).open) $(id).close();
    if (!restoreSaved()) newGame({ w: 'Player 1', b: 'Player 2' }, 0, 0);
    openSetup();
  }

  Online.handlers.state = s => {
    showServerState(s);
    if ($('setup').open) $('setup').close();
  };
  Online.handlers.connection = ok => {
    if (ok === connected) return;
    connected = ok;
    renderOnline();
  };
  // Shows a message for a few seconds.
  function flashNote(message) {
    errorNote = message;
    renderOnline();
    setTimeout(() => {
      if (errorNote !== message) return;
      errorNote = '';
      renderOnline();
    }, 5000);
  }
  Online.handlers.error = flashNote;
  Online.handlers.gone = () => {
    leaveOnline();
    setupError('That online game is no longer on the server.');
  };

  $('accept').onclick = () => Online.act('answer', { accept: true });
  $('decline').onclick = () => Online.act('answer', { accept: false });
  $('rematch').onclick = () => Online.act('offer', { kind: 'rematch' });
  $('copy').onclick = async () => {
    $('invite-link').select();
    let copied = false;
    try {
      await navigator.clipboard.writeText($('invite-link').value);
      copied = true;
    } catch {
      copied = document.execCommand('copy'); // for plain http addresses
    }
    $('copy').textContent = copied ? 'Copied' : 'Press Ctrl+C';
    setTimeout(() => { $('copy').textContent = 'Copy link'; }, 2000);
  };

  /* ---------- Moving pieces: click, drag or keyboard ---------- */

  function tryMove(from, to) {
    const options = legal.filter(m => m.from === from && m.to === to);
    if (!options.length) return false;
    if (options.length === 1) {
      play(options[0]);
    } else {
      $('promotion-choices').replaceChildren(...options.map(move => {
        const button = document.createElement('button');
        button.setAttribute('aria-label', PIECE_NAMES[move.promotion]);
        button.append(pieceEl(move.piece === 'P' ? move.promotion.toUpperCase() : move.promotion));
        button.onclick = () => { $('promotion').close(); play(move); };
        return button;
      }));
      $('promotion').showModal();
    }
    return true;
  }

  const isOwn = sq => canMove() && Chess.colorOf(current().board[sq]) === current().turn;

  function select(sq) {
    selected = sq;
    renderBoard();
  }

  function endDrag() {
    if (drag && drag.ghost) drag.ghost.remove();
    drag = null;
  }

  const squareAt = (x, y) => {
    const el = document.elementFromPoint(x, y)?.closest('.sq');
    return el ? Number(el.dataset.sq) : null;
  };

  $('board').addEventListener('pointerdown', e => {
    const el = e.target.closest('.sq');
    if (!el || e.button !== 0 || !e.isPrimary) return;
    const sq = Number(el.dataset.sq);
    if (selected !== null && tryMove(selected, sq)) return;
    if (!isOwn(sq)) return select(null);
    drag = { from: sq, el, x: e.clientX, y: e.clientY, wasSelected: selected === sq, ghost: null };
    select(sq);
  });

  window.addEventListener('pointermove', e => {
    if (!drag || !e.isPrimary) return;
    if (!drag.ghost) {
      if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 5) return;
      drag.ghost = pieceEl(current().board[drag.from]);
      drag.ghost.classList.add('ghost');
      document.body.append(drag.ghost);
      drag.el.querySelector('.piece').classList.add('lifted');
    }
    drag.ghost.style.left = `${e.clientX}px`;
    drag.ghost.style.top = `${e.clientY}px`;
  });

  window.addEventListener('pointerup', e => {
    if (!drag || !e.isPrimary) return;
    const { from, ghost, wasSelected } = drag;
    endDrag();
    if (ghost) {
      const to = squareAt(e.clientX, e.clientY);
      if (to === null || !tryMove(from, to)) select(from); // keep it picked up for a click
    } else if (wasSelected) {
      select(null);
    }
  });

  window.addEventListener('pointercancel', () => { if (drag) { endDrag(); renderBoard(); } });

  $('board').addEventListener('keydown', e => {
    const i = squares.indexOf(e.target.closest('.sq'));
    if (i < 0) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      const sq = Number(squares[i].dataset.sq);
      if (selected !== null && tryMove(selected, sq)) return;
      select(isOwn(sq) && sq !== selected ? sq : null);
      return;
    }
    if (e.key === 'Escape') return select(null);
    const col = i % 8;
    const next = {
      ArrowLeft: col > 0 ? i - 1 : i,
      ArrowRight: col < 7 ? i + 1 : i,
      ArrowUp: i > 7 ? i - 8 : i,
      ArrowDown: i < 56 ? i + 8 : i,
    }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    squares[i].tabIndex = -1;
    squares[next].tabIndex = 0;
    squares[next].focus();
  });

  /* ---------- Buttons and dialogs ---------- */

  $('promotion').addEventListener('close', renderBoard);

  // Acts on the answer itself; the dialog's close event arrives later, by which
  // time another game could have started.
  $('confirm').querySelector('form').addEventListener('submit', e => {
    if (e.submitter === $('confirm-yes') && !game.result) onConfirm();
  });

  // With an opponent who has already replied, undoing takes back both moves.
  const undoCount = () => (myColor() === current().turn ? 2 : 1);

  $('undo').onclick = () => {
    if (online) return Online.act('offer', { kind: 'undo' });
    game.turns.splice(-undoCount());
    clock = { ...latest().clock };
    lastTick = Date.now();
    refresh();
  };

  $('flip').onclick = () => { flipped = !flipped; render(); };
  $('auto-flip').onchange = () => {
    settings.autoFlip = $('auto-flip').checked;
    store(SETTINGS_KEY, settings);
    render();
  };

  $('draw').onclick = () => {
    if (online) return Online.act('offer', { kind: 'draw' });
    if (game.cpu) {
      return Computer.considerDraw(game.turns.map(t => t.state), accepted => {
        if (game.result) return;
        if (accepted) finish(null, 'agreement');
        else flashNote('The computer declines the draw.');
      });
    }
    const { turn } = current();
    ask(`${game.names[Chess.other(turn)]}, do you accept a draw?`, 'Accept draw', 'Play on',
      () => finish(null, 'agreement'));
  };

  $('resign').onclick = () => {
    if (online) return ask('Resign this game?', 'Resign', 'Play on', () => Online.act('resign'));
    if (game.cpu) return ask('Resign this game?', 'Resign', 'Play on', () => finish(game.cpu.color, 'resignation'));
    const { turn } = current();
    ask(`${game.names[turn]}, resign this game?`, 'Resign', 'Play on',
      () => finish(Chess.other(turn), 'resignation'));
  };

  function openSetup() {
    if (game) {
      // Default names stay as placeholders so they are easy to replace.
      if (game.cpu) {
        $('level').value = game.cpu.level;
        $('setup-form').elements.mode.value = 'cpu';
      } else {
        $('name-w').value = game.names.w === 'Player 1' ? '' : game.names.w;
        $('name-b').value = game.names.b === 'Player 2' ? '' : game.names.b;
      }
      $('time').value = `${game.minutes}+${game.increment}`;
    }
    $('setup-title').textContent = game && game.turns.length > 1 && !game.result
      ? 'Start over with a new game?' : 'New game';
    $('your-name').value = settings.name || '';
    const seat = Online.lastSeat();
    $('rejoin').hidden = !seat || location.protocol === 'file:';
    if (seat) $('rejoin').textContent = `Return to online game ${seat.code}`;
    setMode(mode());
    $('setup').showModal();
  }

  const mode = () => $('setup-form').elements.mode.value;

  function setMode(value) {
    $('setup-form').elements.mode.value = value;
    for (const el of document.querySelectorAll('[data-modes]')) {
      el.hidden = !el.dataset.modes.split(' ').includes(value);
    }
    $('setup-submit').textContent = { local: 'Start game', cpu: 'Start game', create: 'Create game', join: 'Join game' }[value];
    setupError('');
  }
  for (const radio of $('setup-form').elements.mode) radio.onchange = () => setMode(mode());

  function setupError(text) {
    $('setup-error').textContent = text;
    $('setup-error').hidden = !text;
  }

  $('rejoin').onclick = () => Online.resume(Online.lastSeat());

  $('new').onclick = () => {
    if (!online) return openSetup();
    const leave = () => { Online.leave(); leaveOnline(); };
    if (!online.started || game.result) leave();
    else ask('Leave this game? That counts as resigning.', 'Leave and resign', 'Play on', leave);
  };
  $('setup-cancel').onclick = () => $('setup').close();
  $('swap').onclick = () => {
    const white = $('name-w').value;
    $('name-w').value = $('name-b').value;
    $('name-b').value = white;
  };
  $('setup-form').addEventListener('submit', async e => {
    const [minutes, increment] = $('time').value.split('+').map(Number);
    if (mode() === 'cpu') {
      const chosen = $('color').value;
      const mine = chosen === 'random' ? (Math.random() < 0.5 ? 'w' : 'b') : chosen;
      const level = $('level').value;
      settings.name = $('your-name').value.trim();
      store(SETTINGS_KEY, settings);
      const names = {
        [mine]: settings.name || 'You',
        [Chess.other(mine)]: `Computer (${$('level').selectedOptions[0].text})`,
      };
      newGame(names, minutes, increment, { color: Chess.other(mine), level });
      return;
    }
    if (mode() !== 'local') {
      e.preventDefault(); // the dialog closes when the server answers
      const name = $('your-name').value.trim();
      const code = $('join-code').value.trim();
      if (mode() === 'join' && !code) {
        setupError('Enter the code your opponent gave you.');
        $('join-code').focus();
        return;
      }
      settings.name = name;
      store(SETTINGS_KEY, settings);
      setupError('');
      $('setup-submit').disabled = true;
      try {
        if (mode() === 'create') await Online.create({ name, color: $('color').value, minutes, increment });
        else await Online.join(code, name);
      } catch (error) {
        setupError(error.message);
      }
      $('setup-submit').disabled = false;
      return;
    }
    newGame({
      w: $('name-w').value.trim() || 'Player 1',
      b: $('name-b').value.trim() || 'Player 2',
    }, minutes, increment);
  });

  /* ---------- Start ---------- */

  const settings = load(SETTINGS_KEY) || {};
  $('auto-flip').checked = !!settings.autoFlip;

  function restoreSaved() {
    const saved = load(SAVE_KEY);
    if (!saved?.turns?.length || !saved.clock) return false;
    // Clocks stand still while the page is closed.
    ({ clock, ...game } = saved);
    flipped = false;
    lastTick = Date.now();
    refresh();
    return true;
  }

  const restored = restoreSaved();
  if (!restored) newGame({ w: 'Player 1', b: 'Player 2' }, 0, 0);

  const invited = new URLSearchParams(location.search).get('join');
  if (invited) {
    history.replaceState(null, '', location.pathname); // so a reload does not join again
    openSetup();
    $('join-code').value = invited;
    setMode('join');
    $('your-name').focus();
  } else if (Online.tabSeat()) {
    Online.resume(Online.tabSeat());
  } else if (!restored) {
    openSetup();
  }
  setInterval(tick, 100);
  window.addEventListener('pagehide', save);
})();

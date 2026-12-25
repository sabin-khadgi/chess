/* The browser's connection to server.js. It knows nothing about the screen. */
const Online = (() => {
  // The tab remembers its own seat, so two tabs can be two players. The browser
  // also remembers the last seat, so a closed tab can be rejoined.
  const SEAT_KEY = 'two-player-chess-seat';
  let seat = null; // { code, token, host }
  let source = null;

  const handlers = { state() {}, connection() {}, error() {}, gone() {} };

  const read = storage => { try { return JSON.parse(storage().getItem(SEAT_KEY)); } catch { return null; } };
  const write = (storage, value) => {
    try {
      if (value) storage().setItem(SEAT_KEY, JSON.stringify(value));
      else storage().removeItem(SEAT_KEY);
    } catch { /* storage is optional */ }
  };
  const tab = () => sessionStorage;
  const browser = () => localStorage;

  async function post(path, body) {
    if (location.protocol === 'file:') {
      throw new Error('Online play needs the game server. Run "node server.js" in the game folder, then open the address it shows.');
    }
    let response;
    try {
      response = await fetch(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    } catch {
      throw new Error('Can\'t reach the game server. Check your connection and try again.');
    }
    const data = await response.json().catch(() => null);
    if (!response.ok || !data) {
      const error = new Error(data?.error || 'The game server is not responding.');
      error.gone = response.status === 404 && !!data?.error;
      throw error;
    }
    return data;
  }

  function listen() {
    source?.close();
    const mine = new EventSource(`/api/events?${new URLSearchParams({ code: seat.code, token: seat.token })}`);
    source = mine;
    mine.onmessage = e => {
      if (source !== mine) return;
      handlers.connection(true);
      handlers.state(JSON.parse(e.data));
    };
    mine.onerror = () => {
      if (source !== mine) return;
      handlers.connection(false);
      // The browser retries dropped connections itself, but not refused ones.
      if (mine.readyState === EventSource.CLOSED) setTimeout(() => { if (source === mine) retry(); }, 1000);
    };
  }

  async function retry() {
    const mine = source;
    try {
      await post('/api/act', { ...credentials(), type: 'ping' });
    } catch (error) {
      if (source !== mine) return;
      if (error.gone) {
        forget();
        handlers.gone();
        return;
      }
    }
    if (source === mine) listen();
  }

  const credentials = () => ({ code: seat.code, token: seat.token });

  // Free hosts put a server to sleep when no requests arrive for a while, which
  // would end the game. Players may think for longer than that.
  setInterval(() => {
    if (seat) post('/api/act', { ...credentials(), type: 'ping' }).catch(() => { /* the stream reports problems */ });
  }, 5 * 60 * 1000);

  function take(newSeat) {
    seat = newSeat;
    write(tab, seat);
    write(browser, seat);
    listen();
  }

  function forget() {
    source?.close();
    source = null;
    if (read(browser)?.token === seat?.token) write(browser, null);
    write(tab, null);
    seat = null;
  }

  return {
    handlers,
    create: async options => take(await post('/api/create', options)),
    join: async (code, name) => take(await post('/api/join', { code, name })),

    // The seat this tab was using before a reload.
    tabSeat: () => read(tab),
    // The last seat used in this browser, for example in a tab that was closed.
    lastSeat: () => read(browser),
    resume: take,

    async act(type, details) {
      const mine = seat;
      try {
        await post('/api/act', { ...credentials(), type, ...details });
      } catch (error) {
        if (seat !== mine) return;
        handlers.error(error.message);
        listen(); // fetch the true state again
      }
    },

    leave() {
      const body = { ...credentials(), type: 'leave' };
      forget();
      post('/api/act', body).catch(() => { /* the server clears abandoned games */ });
    },

    inviteLink: () => `${seat?.host || location.origin}/?join=${seat?.code}`,
  };
})();

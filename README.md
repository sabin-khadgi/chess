# Two-player chess

Play against a friend on one computer, against the computer, or online with a join code.

## On one computer

Open `index.html` in a browser. Nothing to install. In **New game**, choose two players or
**Against the computer** (Easy, Medium or Hard).

## Online

One computer runs the game server. It needs [Node.js](https://nodejs.org) 18 or newer and no other packages.

1. In this folder, run `node server.js` and keep the window open.
2. Open the address it shows, such as `http://localhost:3000`.
3. Choose **Create online game** and send your opponent the link or the code.
4. Your opponent opens the link, or opens the same address and chooses **Join with a code**.

**Same Wi-Fi or network:** this works as it is. If Windows asks whether to allow Node.js through the firewall, allow it on private networks. The other player needs only a browser.

**Over the internet:** put this folder on any host that runs Node.js. The start command is `npm start`, and the server uses the `PORT` the host sets. Run a single instance, because games are kept in that server's memory.

For example, on [Render](https://render.com), create a **Web Service** from this repository with:

| Setting | Value |
| --- | --- |
| Language | Node |
| Build command | `npm install` |
| Start command | `npm start` |
| Instance type | Free |

A free Render server sleeps after 15 minutes without visitors and takes about a minute to wake. An open online game keeps it awake.

Restarting the server ends all online games. A game is also removed an hour after both players disconnect.

To use another port in PowerShell: `$env:PORT = 8080; node server.js`

## Files

| File | What it does |
| --- | --- |
| `engine.js` | Chess rules, used by the page, the computer player and the server |
| `ai.js` | The computer player and its levels |
| `game.js`, `index.html`, `style.css` | The page |
| `online.js` | The page's connection to the server |
| `server.js` | Online games: join codes, move checking, clocks |

## Tests

- Rules: open `tests.html` in a browser.
- Server and computer player: run `node --test`.

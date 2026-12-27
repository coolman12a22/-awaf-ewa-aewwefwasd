const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const PUB = path.join(__dirname, 'public');
const N = 7, C = 3;
const COLORS = ['red', 'yellow', 'green', 'blue'];
const DIRS = [[-1,0],[-1,1],[0,1],[1,1],[1,0],[1,-1],[0,-1],[-1,-1]];
const DIRNAMES = ['N','NE','E','SE','S','SW','W','NW'];
const DISASTERS = ['Storm', 'Quake', 'Lightning'];
const START_HAND = 7;
const MAX_LOG = 60;

const rnd = n => Math.floor(Math.random() * n);
const pick = a => a[rnd(a.length)];
const inB = (r, c) => r >= 0 && c >= 0 && r < N && c < N;
function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) { const j = rnd(i + 1); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

// ---------- Deck ----------
function buildDeck() {
  const d = [];
  for (const c of COLORS) {
    d.push({ c, v: 0 });
    for (let n = 1; n <= 9; n++) d.push({ c, v: n }, { c, v: n });
    for (const a of ['skip', 'reverse', 'draw2']) d.push({ c, v: a }, { c, v: a });
  }
  for (let i = 0; i < 4; i++) d.push({ c: 'wild', v: 'wild' }, { c: 'wild', v: 'wild4' });
  return shuffle(d);
}

function cardName(card) {
  if (typeof card.v === 'number') return `${card.c} ${card.v}`;
  if (card.c === 'wild') return card.v === 'wild4' ? 'Wild Draw Four' : 'Wild';
  return `${card.c} ${card.v}`;
}

// ---------- Board ----------
function makeBoard() {
  const b = [];
  for (let r = 0; r < N; r++) {
    b.push([]);
    for (let c = 0; c < N; c++) {
      let t = 'blank';
      if (r === C && c === C) t = 'center';
      else {
        const x = Math.random();
        if (x < 0.22) t = 'card';
        else if (x < 0.40) t = 'disaster';
        else if (x < 0.50) t = 'reroll';
      }
      b[r].push(t);
    }
  }
  b[0][0] = 'blank';
  b[N - 1][N - 1] = 'blank';
  return b;
}

// ---------- Game state ----------
function logm(s, msg) {
  s.log.push(msg);
  if (s.log.length > MAX_LOG) s.log.shift();
}

function newGame() {
  const deck = buildDeck();
  const idx = deck.findIndex(c => typeof c.v === 'number');
  const top = deck.splice(idx, 1)[0];
  const s = {
    board: makeBoard(),
    deck,
    discard: [top],
    color: top.c,
    cur: 0,
    over: false,
    winner: null,
    players: [
      { r: 0, c: 0, start: [0, 0], hand: [] },
      { r: N - 1, c: N - 1, start: [N - 1, N - 1], hand: [] }
    ],
    skipNext: [false, false],
    rolled: false,
    played: false,
    drew: false,
    extra: false,
    reverse: false,
    bonus: 0,
    lastRoll: null,
    log: []
  };
  for (let i = 0; i < START_HAND; i++) {
    s.players[0].hand.push(s.deck.pop());
    s.players[1].hand.push(s.deck.pop());
  }
  logm(s, 'New game. Player 1 goes first.');
  return s;
}

function drawN(s, seat, n) {
  for (let i = 0; i < n; i++) {
    if (!s.deck.length) {
      if (s.discard.length <= 1) return;
      const top = s.discard.pop();
      s.deck = shuffle(s.discard);
      s.discard = [top];
    }
    s.players[seat].hand.push(s.deck.pop());
  }
}

function disaster(s, seat) {
  const me = s.players[seat];
  const d = pick(DISASTERS);
  if (d === 'Storm') {
    if (me.hand.length) {
      const lost = me.hand.splice(rnd(me.hand.length), 1)[0];
      s.discard.unshift(lost);
      logm(s, `Storm! P${seat + 1} lost a ${cardName(lost)}.`);
    } else logm(s, `Storm! P${seat + 1} had nothing to lose.`);
  } else if (d === 'Quake') {
    const [dr, dc] = pick(DIRS);
    for (let i = 0; i < 2; i++) {
      const nr = me.r + dr, nc = me.c + dc;
      if (inB(nr, nc)) { me.r = nr; me.c = nc; }
    }
    logm(s, `Quake! P${seat + 1} was thrown across the board.`);
  } else {
    [me.r, me.c] = me.start;
    logm(s, `Lightning! P${seat + 1} is sent back to the start.`);
  }
}

function endTurn(s) {
  s.rolled = false;
  s.played = false;
  s.drew = false;
  s.reverse = false;
  s.bonus = 0;
  s.extra = false;
  s.cur = 1 - s.cur;
  if (s.skipNext[s.cur]) {
    s.skipNext[s.cur] = false;
    logm(s, `P${s.cur + 1} is skipped.`);
    s.cur = 1 - s.cur;
  }
  logm(s, `P${s.cur + 1}'s turn.`);
}

function rollTurn(s, seat) {
  const me = s.players[seat];
  s.extra = false;
  let move = rnd(6) + 1 + s.bonus;
  s.bonus = 0;
  let dir = rnd(8);
  if (s.reverse) dir = (dir + 4) % 8;
  s.rolled = true;
  s.lastRoll = { move, dir: DIRNAMES[dir], n: Date.now() };
  logm(s, `P${seat + 1} rolls ${move} steps ${DIRNAMES[dir]}.`);

  const [dr, dc] = DIRS[dir];
  for (let i = 0; i < move; i++) {
    const nr = me.r + dr, nc = me.c + dc;
    if (!inB(nr, nc)) { logm(s, 'Edge of the board.'); break; }
    me.r = nr; me.c = nc;
    if (s.board[nr][nc] === 'center') break;
  }

  if (s.board[me.r][me.c] === 'center') {
    s.over = true;
    s.winner = seat;
    logm(s, `P${seat + 1} reached the center and WINS!`);
    return;
  }

  const t = s.board[me.r][me.c];
  if (t === 'card') {
    drawN(s, seat, 1);
    logm(s, `P${seat + 1} drew a card from the square.`);
  } else if (t === 'disaster') {
    disaster(s, seat);
  } else if (t === 'reroll') {
    logm(s, `P${seat + 1} landed on a reroll square. Roll again!`);
    s.extra = true;
    s.rolled = false;
    return;
  }
  endTurn(s);
}

function act(s, seat, a) {
  if (s.over) throw new Error('The game is over');
  if (seat !== s.cur) throw new Error('Not your turn');
  const me = s.players[seat];
  const opp = 1 - seat;

  switch (a.type) {
    case 'play': {
      if (s.rolled) throw new Error('You already rolled this turn');
      if (s.played) throw new Error('One card per turn');
      const card = me.hand[a.index];
      if (!card) throw new Error('No such card');
      const top = s.discard[s.discard.length - 1];
      const ok = card.c === 'wild' || card.c === s.color || card.v === top.v;
      if (!ok) throw new Error("That card doesn't match the discard");
      let chosen = null;
      if (card.c === 'wild') {
        if (!COLORS.includes(a.color)) throw new Error('Pick a color for the wild card');
        chosen = a.color;
      }
      me.hand.splice(a.index, 1);
      s.discard.push(card);
      s.color = chosen || card.c;
      s.played = true;
      logm(s, `P${seat + 1} played ${cardName(card)}${chosen ? ` and chose ${chosen}` : ''}.`);

      if (typeof card.v === 'number') {
        s.bonus += card.v;
        if (card.v) logm(s, `+${card.v} steps added to this roll.`);
      } else if (card.v === 'skip') {
        s.skipNext[opp] = true;
        logm(s, `P${opp + 1} will be skipped.`);
      } else if (card.v === 'reverse') {
        s.reverse = !s.reverse;
        logm(s, 'Direction reversed for this roll.');
      } else if (card.v === 'draw2') {
        drawN(s, opp, 2);
        logm(s, `P${opp + 1} draws 2.`);
      } else if (card.v === 'wild4') {
        drawN(s, opp, 4);
        logm(s, `P${opp + 1} draws 4.`);
      }

      if (me.hand.length === 0) {
        s.over = true;
        s.winner = seat;
        logm(s, `P${seat + 1} played their last card and WINS!`);
      }
      break;
    }
    case 'draw': {
      if (s.rolled || s.drew) throw new Error('You cannot draw now');
      drawN(s, seat, 1);
      s.drew = true;
      logm(s, `P${seat + 1} drew a card.`);
      break;
    }
    case 'roll': {
      if (s.rolled) throw new Error('You already rolled');
      rollTurn(s, seat);
      break;
    }
    default:
      throw new Error('Unknown action');
  }
}

// ---------- Rooms and networking ----------
const rooms = new Map();
const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function makeCode() {
  let code;
  do {
    code = Array.from({ length: 4 }, () => LETTERS[rnd(LETTERS.length)]).join('');
  } while (rooms.has(code));
  return code;
}

function view(room, seat) {
  const s = room.game;
  return {
    seat,
    over: s.over,
    winner: s.winner,
    cur: s.cur,
    color: s.color,
    top: s.discard[s.discard.length - 1],
    board: s.board,
    players: s.players.map((p, i) => ({
      r: p.r, c: p.c, count: p.hand.length, frozen: s.skipNext[i]
    })),
    hand: s.players[seat].hand,
    rolled: s.rolled,
    played: s.played,
    drew: s.drew,
    lastRoll: s.lastRoll,
    reverse: s.reverse,
    deck: s.deck.length,
    log: s.log.slice(-30)
  };
}

function send(ws, obj) {
  if (ws.readyState === 1) ws.send(JSON.stringify(obj));
}

function broadcast(room) {
  const connected = room.sockets.map(Boolean);
  room.sockets.forEach((ws, seat) => {
    if (!ws) return;
    send(ws, {
      t: 'state',
      code: room.code,
      connected,
      state: room.game ? view(room, seat) : null
    });
  });
}

function leave(ws) {
  const room = ws.room;
  if (!room) return;
  room.sockets[ws.seat] = null;
  if (room.game) logm(room.game, `P${ws.seat + 1} disconnected.`);
  if (room.sockets.every(s => !s)) rooms.delete(room.code);
  else broadcast(room);
}

function handle(ws, m) {
  if (m.t === 'join') {
    if (ws.room) throw new Error('Already in a room');
    let room;
    if (!m.room) {
      const code = makeCode();
      room = { code, sockets: [null, null], game: null };
      rooms.set(code, room);
    } else {
      room = rooms.get(String(m.room).toUpperCase());
      if (!room) throw new Error('Room not found');
    }
    const seat = room.sockets[0] === null ? 0 : room.sockets[1] === null ? 1 : -1;
    if (seat < 0) throw new Error('Room is full');
    room.sockets[seat] = ws;
    ws.room = room;
    ws.seat = seat;
    send(ws, { t: 'joined', seat, room: room.code });
    if (room.sockets[0] && room.sockets[1] && !room.game) room.game = newGame();
    broadcast(room);
    return;
  }

  const room = ws.room;
  if (!room) throw new Error('Join a room first');

  if (m.t === 'rematch') {
    if (!room.game || !room.game.over) throw new Error('Game is still running');
    if (!room.sockets[0] || !room.sockets[1]) throw new Error('Waiting for both players');
    room.game = newGame();
    broadcast(room);
    return;
  }

  if (m.t === 'act') {
    if (!room.game) throw new Error('Waiting for an opponent');
    if (!room.sockets[0] || !room.sockets[1]) throw new Error('Opponent disconnected');
    act(room.game, ws.seat, m.a || {});
    broadcast(room);
    return;
  }

  throw new Error('Unknown message');
}

// ---------- HTTP + WebSocket ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css' };

const server = http.createServer((req, res) => {
  const urlPath = req.url.split('?')[0];
  if (urlPath === '/healthz') {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    return res.end('ok');
  }
  const file = path.join(PUB, urlPath === '/' ? 'index.html' : urlPath);
  if (!file.startsWith(PUB + path.sep) && file !== PUB) {
    res.writeHead(403);
    return res.end('forbidden');
  }
  fs.readFile(file, (err, data) => {
    if (err) {
      res.writeHead(404);
      return res.end('not found');
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  });
});

const wss = new WebSocketServer({ server, path: '/ws' });
wss.on('connection', ws => {
  ws.room = null;
  ws.seat = null;
  ws.on('message', raw => {
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    try { handle(ws, m); } catch (e) { send(ws, { t: 'error', msg: e.message }); }
  });
  ws.on('close', () => leave(ws));
});

server.listen(PORT, () => console.log(`Chaos Dice listening on ${PORT}`));

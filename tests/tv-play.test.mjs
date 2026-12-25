// Regression tests for TV Play: the real js/app.js and js/tv-play.js on a small page stub, with a
// stand-in for the Controller+ SDK. Run with "node --test" (no packages, browser or network).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const html = read('index.html');
const appScript = read('js/app.js');
// node:vm does not run import(), so the stub answers that single call
const tvScript = read('js/tv-play.js').replace('import(SDK_URL)', 'importSdk(SDK_URL)');

// Phone buttons; FIRST and SECOND are the main and the other choice of a menu screen
const [FIRST, SECOND, PAUSE, UP, DOWN, LEFT, RIGHT] = [0, 1, 9, 12, 13, 14, 15];
const settle = () => new Promise(resolve => setImmediate(resolve));

function createElement() {
  const classes = new Set();
  const listeners = {};
  const element = {
    style: { setProperty() {} },
    children: [],
    classList: {
      add: (...names) => names.forEach(name => classes.add(name)),
      remove: (...names) => names.forEach(name => classes.delete(name)),
      toggle: (name, on = !classes.has(name)) => { classes[on ? 'add' : 'delete'](name); },
      contains: name => classes.has(name)
    },
    setAttribute: (name, value) => { element[name] = String(value); },
    getAttribute: name => element[name] ?? null,
    removeAttribute: name => { delete element[name]; },
    addEventListener: (type, listener) => { (listeners[type] ||= []).push(listener); },
    dispatch: (type, event = {}) => {
      (listeners[type] || []).forEach(listener => listener({ preventDefault() {}, ...event }));
    },
    click: () => { element.dispatch('click'); element.onclick?.(); },
    appendChild: child => { element.children.push(child); child.parentNode = element; return child; },
    insertBefore: child => element.appendChild(child),
    removeChild: child => { element.children.splice(element.children.indexOf(child), 1); },
    querySelector: () => createElement(),
    querySelectorAll: () => [],
    getContext: () => null
  };
  return element;
}

// A room with the SDK's shape. The phone side is driven through join, drop, hold and tap.
function createRoom(options) {
  const listeners = {};
  const players = Object.assign(new Map(), { online: true, close() {} });
  const room = {
    options, players, views: [], removed: [], closed: 0,
    qrSVG: '<svg xmlns="http://www.w3.org/2000/svg"/>', joinCode: 'ABC234',
    on: (type, listener) => { (listeners[type] ||= []).push(listener); },
    emit: (type, event) => (listeners[type] || []).forEach(listener => listener(event)),
    view: (player, view) => room.views.push({ player, ...view.surface }),
    remove: id => { room.removed.push(id); players.delete(id); room.changed(players); },
    close: () => { room.closed++; },
    join: (id, name, resumed = false) => {
      players.set(id, { id, name, connected: true });
      room.changed(players);
      room.joined(players.get(id), { resumed });
    },
    drop: id => {
      room.hold(id);
      players.get(id).connected = false;
      room.changed(players);
    },
    hold: (id, ...held) => room.send(id, held),
    send: (id, held, extra) => room.emit('input', {
      playerId: id, input: { buttons: Array.from({ length: 16 }, (_, i) => (held.includes(i) ? 1 : 0)) }, ...extra
    }),
    tap: (id, button) => { room.hold(id, button); room.hold(id); }
  };
  return room;
}

function openPage(t) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  const elements = {};
  const window = Object.assign(createElement(), {
    innerWidth: 1280, innerHeight: 720, matchMedia: () => ({ matches: false })
  });
  const page = {
    window, imports: [], rooms: [],
    service: { load: async () => {}, create: async () => {} },
    // Only what index.html really contains
    get: id => (html.includes(`id="${id}"`) ? (elements[id] ||= createElement()) : null),
    press: key => window.dispatch('keydown', { key }),
    wait: ms => t.mock.timers.tick(ms),
    get modal() {
      return ['start', 'gameover', 'settings', 'help', 'achievements', 'tv'].map(name => `modal-${name}`)
        .find(id => page.get(id).classList.contains('active'));
    },
    get screen() { return page.rooms.at(-1).views.at(-1).id; },
    get turns() { return Array.from(page.game.inputQueue, turn => turn.name); }
  };
  const sdk = {
    createRoom: async options => {
      await page.service.create();
      const room = createRoom(options);
      page.rooms.push(room);
      return room;
    },
    trackPlayers: (room, { changed, joined }) => {
      Object.assign(room, { changed, joined });
      changed(room.players);
      return room.players;
    }
  };
  const store = {};
  const context = vm.createContext({
    window, console, setTimeout, clearTimeout, setInterval, clearInterval, Date, performance,
    requestAnimationFrame: () => 1, cancelAnimationFrame() {},
    localStorage: { getItem: key => store[key] ?? null, setItem: (key, value) => { store[key] = value; } },
    document: Object.assign(createElement(), {
      getElementById: page.get, createElement, body: createElement(), documentElement: createElement()
    }),
    importSdk: async url => {
      page.imports.push(url);
      await page.service.load();
      return sdk;
    }
  });
  vm.runInContext(tvScript, context);
  vm.runInContext(appScript, context);
  window.dispatch('DOMContentLoaded');
  page.game = window.snakeGame;
  page.connect = async () => {
    page.get('btn-start-open-tv').click();
    page.get('btn-tv-primary').click();
    await settle();
    return page.rooms.at(-1);
  };
  return page;
}

// A paired phone in a running game that has not moved yet (the snake faces right)
async function openGame(t) {
  const page = openPage(t);
  const room = await page.connect();
  room.join('p1', 'Ada');
  room.hold('p1');
  room.tap('p1', FIRST);
  page.wait(3000);
  assert.equal(page.game.state, 'PLAYING');
  return { page, room };
}

test('nothing is requested before Connect Phone is pressed', async t => {
  const page = openPage(t);
  page.get('btn-start-game').click();
  page.wait(3000);
  page.press('ArrowUp');
  page.game.gameOver();
  page.get('btn-gameover-menu').click();
  page.get('btn-start-open-tv').click();
  await settle();
  assert.equal(page.modal, 'modal-tv');
  assert.deepEqual(page.imports, []);
  assert.doesNotMatch(html, /(src|srcset|action)="[^"]*controller\.plus|<link[^>]*controller\.plus/);

  page.get('btn-tv-primary').click();
  await settle();
  assert.deepEqual(page.imports, ['https://controller.plus/sdk/src/relay-host.mjs']);
  assert.deepEqual(JSON.parse(JSON.stringify(page.rooms[0].options)), {
    game: { id: 'snake-game', name: 'Snake' }, maxPlayers: 1, localControllers: false
  });
});

test('the invitation is an image and a short code, and the phone name stays plain text', async t => {
  const page = openPage(t);
  const room = await page.connect();
  assert.equal(page.get('tv-qr').src, `data:image/svg+xml;charset=utf-8,${encodeURIComponent(room.qrSVG)}`);
  assert.equal(page.get('tv-code').textContent, 'ABC234');

  room.join('p1', '<img src=x onerror=alert(1)>');
  assert.equal(page.get('tv-heading').textContent, '<img src=x onerror=alert(1)>');
  assert.match(page.get('tv-text').textContent, /Player 1/);
  assert.doesNotMatch(tvScript, /innerHTML|insertAdjacentHTML|document\.write/);
});

test('phone turns follow the keyboard rules: two buffered turns, no repeats, no reversals', async t => {
  const { page, room } = await openGame(t);
  const keys = { [UP]: 'ArrowUp', [DOWN]: 'ArrowDown', [LEFT]: 'ArrowLeft', [RIGHT]: 'ArrowRight' };
  const queueAfter = act => {
    page.game.inputQueue = [];
    act();
    return page.turns.join();
  };
  let sequences = [[]];
  for (let length = 1; length <= 4; length++) {
    sequences = sequences.flatMap(sequence => [UP, DOWN, LEFT, RIGHT].map(button => [...sequence, button]));
    for (const sequence of sequences) {
      const phone = queueAfter(() => sequence.forEach(button => room.tap('p1', button)));
      const keyboard = queueAfter(() => sequence.forEach(button => page.press(keys[button])));
      assert.equal(phone, keyboard, sequence.map(button => keys[button]).join());
    }
  }
  assert.equal(queueAfter(() => [LEFT, RIGHT, UP, UP, DOWN, LEFT, DOWN].forEach(button => room.tap('p1', button))), 'up,left');

  const { x, y } = page.game.snake[0];
  page.game.step();
  page.game.step();
  assert.deepEqual([page.game.snake[0].x, page.game.snake[0].y], [x - 1, y - 1]);
});

test('overlapping keys each turn once, and holding a key does not repeat it', async t => {
  const { page, room } = await openGame(t);
  room.hold('p1', UP);
  room.hold('p1', UP);
  room.hold('p1', UP, LEFT);
  room.hold('p1', LEFT);
  assert.deepEqual(page.turns, ['up', 'left']);
  page.game.step();
  page.game.step();
  room.hold('p1', LEFT, PAUSE);
  assert.equal(page.game.state, 'PAUSED');
  room.hold('p1', LEFT);
  assert.deepEqual(page.turns, []);
});

test('the phone screen follows the game through every menu', async t => {
  const page = openPage(t);
  const room = await page.connect();
  room.join('p1', 'Ada');
  room.hold('p1');
  assert.equal(page.screen, 'menu');
  room.tap('p1', PAUSE); // Not on this screen
  assert.equal(page.game.state, 'MENU');

  room.tap('p1', FIRST); // Start Game
  assert.deepEqual([page.game.state, page.screen, page.modal], ['COUNTDOWN', 'play', undefined]);
  room.tap('p1', PAUSE); // Ignored during the countdown, like Space
  assert.equal(page.game.state, 'COUNTDOWN');
  page.wait(3000);

  room.tap('p1', PAUSE);
  assert.deepEqual([page.game.state, page.screen], ['PAUSED', 'paused']);
  room.tap('p1', FIRST); // Resume
  assert.deepEqual([page.game.state, page.screen], ['PLAYING', 'play']);

  page.press(' '); // Paused with the keyboard
  page.wait(200);
  assert.equal(page.screen, 'paused');
  page.press('h'); // The guide opens on the TV: nothing to press on the phone
  page.wait(200);
  assert.equal(page.screen, 'wait');
  room.hold('p1', FIRST, SECOND);
  room.hold('p1');
  assert.equal(page.game.state, 'PAUSED');
  page.press('Escape');
  page.get('btn-header-tv').click(); // The TV Play window itself does not block Resume
  page.wait(200);
  assert.deepEqual([page.modal, page.screen], ['modal-tv', 'paused']);
  room.hold('p1', FIRST, SECOND); // Resume and Restart together must not lose the run
  room.hold('p1');
  assert.deepEqual([page.game.state, page.modal], ['PLAYING', undefined]);

  room.tap('p1', PAUSE);
  room.tap('p1', SECOND); // Restart
  assert.equal(page.game.state, 'COUNTDOWN');
  for (let round = 0; round < 2; round++) {
    page.wait(3000);
    page.game.gameOver();
    page.wait(200);
    assert.equal(page.screen, 'over');
    room.tap('p1', FIRST); // Play Again
    assert.deepEqual([page.game.state, page.screen], ['COUNTDOWN', 'play']);
  }
  page.wait(3000);
  page.game.gameOver();
  room.tap('p1', SECOND); // Main Menu
  assert.deepEqual([page.game.state, page.modal, page.screen], ['MENU', 'modal-start', 'menu']);
  assert.ok(room.views.every((view, i) => view.id !== room.views[i - 1]?.id), 'a screen is only sent when it changes');
});

test('a lost phone pauses the game and returns to its seat without a stray press', async t => {
  const { page, room } = await openGame(t);
  room.hold('p1', UP);
  room.drop('p1');
  assert.equal(page.game.state, 'PAUSED');
  assert.deepEqual(page.turns, []);
  assert.match(page.get('tv-text').textContent, /kept for five minutes/);

  const sent = room.views.length;
  room.join('p1', 'Ada', true);
  assert.deepEqual([room.views.length, page.screen], [sent + 1, 'paused']);
  room.hold('p1', FIRST); // Still down from before
  assert.equal(page.game.state, 'PAUSED');
  room.hold('p1');
  room.send('p1', [FIRST], { recovered: true }); // Restored by the SDK after a gap
  assert.equal(page.game.state, 'PAUSED');
  room.hold('p1');
  room.tap('p1', FIRST);
  assert.equal(page.game.state, 'PLAYING');

  // The TV losing its own connection holds the game too
  room.players.online = false;
  room.changed(room.players);
  assert.equal(page.game.state, 'PAUSED');
  assert.equal(page.get('tv-heading').textContent, 'Connection Lost');
});

test('only the seated phone can play or give up the seat', async t => {
  const { page, room } = await openGame(t);
  room.tap('p2', UP);
  assert.deepEqual(page.turns, []);
  room.emit('event', { playerId: 'p2', event: 'something-else', payload: { playerId: 'p1' } });
  assert.deepEqual(room.removed, []);

  room.drop('p1');
  room.tap('p1', FIRST);
  room.tap('p1', FIRST);
  assert.equal(page.game.state, 'PAUSED');
  room.join('p1', 'Ada', true);
  room.drop('p1');
  page.get('btn-tv-primary').click(); // Pair Again
  assert.deepEqual(room.removed, ['p1']);
  assert.equal(page.get('tv-heading').textContent, 'Scan with Your Phone');

  room.join('p2', 'Bo');
  assert.deepEqual([room.views.at(-1).id, room.views.at(-1).player], ['paused', 'p2']);
  room.emit('event', { playerId: 'p2', event: 'controller-leave', payload: { playerId: 'p1' } });
  assert.deepEqual(room.removed, ['p1', 'p2']);
});

test('a connection that fails, is refused, hangs or is cancelled can be retried', async t => {
  t.mock.method(console, 'warn', () => {});
  const page = openPage(t);
  const { service } = page;
  const heading = () => page.get('tv-heading').textContent;
  const reason = () => page.get('tv-text').textContent;

  service.load = async () => { throw new TypeError('Failed to fetch'); };
  await page.connect();
  assert.deepEqual([heading(), /could not be reached/.test(reason())], ['Phone Not Connected', true]);
  service.load = async () => {};
  service.create = async () => { throw Object.assign(new Error('<b>limit</b>'), { code: 'room_limit' }); };
  await page.connect();
  assert.match(reason(), /^Too many rooms/);

  const late = [];
  service.create = () => new Promise(resolve => late.push(resolve));
  await page.connect();
  assert.equal(heading(), 'Connecting...');
  page.wait(20000);
  assert.deepEqual([heading(), /could not be reached/.test(reason())], ['Phone Not Connected', true]);
  await page.connect();
  page.get('btn-tv-secondary').click(); // Cancel
  assert.equal(heading(), 'Steer from the Couch');
  late.forEach(resolve => resolve());
  await settle();
  assert.deepEqual(page.rooms.map(room => room.closed), [1, 1]);
  assert.equal(heading(), 'Steer from the Couch');

  service.create = async () => {};
  const room = await page.connect();
  assert.equal(heading(), 'Scan with Your Phone');
  room.emit('connection', { state: 'reconnecting' });
  assert.equal(heading(), 'Scan with Your Phone');
  room.emit('connection', { state: 'disconnected' });
  assert.deepEqual([heading(), /has ended/.test(reason()), room.closed], ['Phone Not Connected', true, 1]);
});

test('ending the session or leaving the page closes the room, and the game plays on', async t => {
  const { page, room } = await openGame(t);
  room.close = () => { room.closed++; throw new AggregateError([], 'listener'); };
  t.mock.method(console, 'warn', () => {});
  page.get('btn-header-tv').click();
  page.get('btn-tv-secondary').click(); // End Session
  assert.deepEqual([room.closed, page.modal, page.get('btn-header-tv').style.display], [1, undefined, 'none']);
  assert.equal(page.get('tv-qr').src, undefined);
  page.press(' ');
  assert.equal(page.game.state, 'PLAYING');
  page.press('ArrowUp');
  assert.deepEqual(page.turns, ['up']);

  const next = await page.connect();
  page.window.dispatch('pagehide');
  assert.equal(next.closed, 1);
});

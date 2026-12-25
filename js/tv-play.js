/**
 * Snake Game - TV Play (Optional Phone Controller)
 *
 * Turns a phone into the D-pad through Controller+ (https://controller.plus).
 * Nothing is requested until the player presses "Connect Phone"; only then is the
 * SDK imported and a room opened. Phone presses call the same game methods as the
 * keyboard, so the direction queue treats every input alike.
 *
 * @repository https://github.com/ramazancetinkaya/snake-game
 * @license    MIT License
 */

(function () {
  'use strict';

  // =========================================================================
  // 1. Constants & Phone Screens
  // =========================================================================
  // This address always serves the current SDK release. For a fixed version, host a
  // copy of the SDK's src/ folder with the game and change only this line.
  const SDK_URL = 'https://controller.plus/sdk/src/relay-host.mjs';
  const ROOM_OPTIONS = { game: { id: 'snake-game', name: 'Snake' }, maxPlayers: 1, localControllers: false };
  const CONNECT_TIMEOUT_MS = 20000;
  const SYNC_INTERVAL_MS = 150;

  const ERRORS = {
    unreachable: 'controller.plus could not be reached. Check the internet connection or a content blocker, then try again.',
    refused: 'controller.plus could not open a room right now. Try again in a moment.',
    busy: 'Too many rooms were opened from this network. Wait a minute, then try again.',
    ended: 'The TV Play session has ended. Connect again to keep playing with a phone.'
  };

  const AMBER = '#d97706';
  const GREEN = '#059669';
  const SLATE = '#475569';

  // Button numbers follow the standard gamepad: 12-15 D-pad, 9 Start, 0 and 1 for choices
  const key = (button, label, style) => ({
    type: 'keys', shape: 'round', keys: [Object.assign({ id: `key-${button}`, button, label }, style)]
  });
  const display = (title, text, layout) => Object.assign({ type: 'lcd', title, text }, layout);
  const group = (type, children, layout) => Object.assign({ type, children }, layout);

  // The main action always sits where Pause is, and nothing sits where the arrows are:
  // a double tap on Pause resumes, and a last-second turn cannot press a menu key
  const choices = (title, text, keys) => group('row', [
    display(title, text, { weight: 1.7 }),
    group('column', keys)
  ]);

  const SCREENS = {
    menu: () => choices('SNAKE', 'Ready to play?', [
      { type: 'spacer', size: 200 },
      key(0, 'Start Game', { color: GREEN })
    ]),
    play: () => group('row', [
      group('row', [
        key(14, 'Left', { icon: 'left' }),
        group('column', [key(12, 'Up', { icon: 'up' }), key(13, 'Down', { icon: 'down' })]),
        key(15, 'Right', { icon: 'right' })
      ], { weight: 2.4 }),
      group('column', [
        display('SNAKE', 'Eyes on the TV', { size: 120 }),
        key(9, 'Pause', { color: AMBER })
      ])
    ]),
    paused: score => choices('PAUSED', `Score ${score}`, [
      key(1, 'Restart', { color: SLATE }),
      key(0, 'Resume', { color: GREEN })
    ]),
    over: score => choices('GAME OVER', `Score ${score}`, [
      key(1, 'Main Menu', { color: SLATE }),
      key(0, 'Play Again', { color: GREEN })
    ]),
    wait: () => group('row', [display('SNAKE', 'Look at the TV')])
  };

  function closeRoom(room) {
    try {
      room.close();
    } catch (error) {
      // The SDK finishes closing first and only then reports problems
      console.warn('TV Play close error:', error);
    }
  }

  // =========================================================================
  // 2. TV Play
  // =========================================================================
  const TvPlay = {
    state: 'off',
    room: null,
    players: null,
    held: null,       // Buttons in the phone's last sample, null until its first one
    screen: null,     // Phone screen sent last
    attempt: 0,
    deadline: null,
    syncTimer: null,

    init({ game, ModalManager, Toast, SoundFX, STATES, DIRECTIONS }) {
      Object.assign(this, { game, ModalManager, Toast, SoundFX, STATES });
      this.dom = {
        modal: document.getElementById('modal-tv'),
        btnHeader: document.getElementById('btn-header-tv'),
        icon: document.getElementById('tv-icon'),
        heading: document.getElementById('tv-heading'),
        text: document.getElementById('tv-text'),
        qr: document.getElementById('tv-qr'),
        code: document.getElementById('tv-code'),
        codeRow: document.getElementById('tv-code-row'),
        btnPrimary: document.getElementById('btn-tv-primary'),
        btnSecondary: document.getElementById('btn-tv-secondary')
      };

      // What the phone's buttons do on each phone screen
      this.actions = {
        menu: {
          0: () => game.startCountdownAndPlay()
        },
        play: {
          9: () => game.togglePause(),
          12: () => game.handleDirectionInput(DIRECTIONS.UP),
          13: () => game.handleDirectionInput(DIRECTIONS.DOWN),
          14: () => game.handleDirectionInput(DIRECTIONS.LEFT),
          15: () => game.handleDirectionInput(DIRECTIONS.RIGHT)
        },
        paused: {
          0: () => {
            ModalManager.closeAll();
            game.resumeGame();
          },
          1: () => game.startCountdownAndPlay()
        },
        over: {
          0: () => game.startCountdownAndPlay(),
          1: () => game.showStartModal()
        },
        wait: {}
      };

      // What the TV Play window shows in each state: [label, handler] for its buttons
      const dismiss = () => ModalManager.closeDismissableModal();
      const endSession = ['End Session', () => {
        this.end();
        dismiss();
        Toast.show('TV Play session ended.', 'fa-solid fa-mobile-screen-button');
      }];
      this.views = {
        off: {
          icon: 'fa-solid fa-mobile-screen-button',
          heading: 'Steer from the Couch',
          text: 'Your phone becomes a D-pad with Pause, Start and Restart. Keyboard and touch controls keep working.',
          secondary: ['Not Now', dismiss],
          primary: ['Connect Phone', () => this.connect()]
        },
        connecting: {
          icon: 'fa-solid fa-circle-notch fa-spin',
          heading: 'Connecting...',
          text: 'Opening a room on controller.plus.',
          secondary: ['Cancel', () => this.end()]
        },
        invite: {
          icon: 'fa-solid fa-qrcode',
          heading: 'Scan with Your Phone',
          text: 'Point the camera at the code, choose Join in your browser and enter a name.',
          secondary: endSession
        },
        paired: {
          icon: 'fa-solid fa-check',
          text: 'Connected as Player 1. Start, steer, pause and restart from the phone.',
          secondary: endSession,
          primary: ['Back to Game', dismiss]
        },
        away: {
          icon: 'fa-solid fa-pause',
          text: 'Player 1 is away. The seat is kept for five minutes: reopen the controller on that phone, or pair again.',
          secondary: endSession,
          primary: ['Pair Again', () => this.room.remove(this.seat().id)]
        },
        offline: {
          icon: 'fa-solid fa-circle-notch fa-spin',
          heading: 'Connection Lost',
          text: 'Reconnecting to controller.plus. The phone keeps its seat.',
          secondary: endSession
        },
        error: {
          icon: 'fa-solid fa-exclamation',
          heading: 'Phone Not Connected',
          secondary: ['Close', dismiss],
          primary: ['Try Again', () => this.connect()]
        }
      };

      const btnOpen = document.getElementById('btn-start-open-tv');
      btnOpen.style.display = '';
      [btnOpen, this.dom.btnHeader].forEach(btn => btn.addEventListener('click', () => {
        SoundFX.click();
        if (this.state === 'error') this.setState('off');
        ModalManager.open(this.dom.modal);
      }));
      document.getElementById('btn-close-tv').addEventListener('click', () => {
        SoundFX.click();
        dismiss();
      });
      window.addEventListener('pagehide', () => this.end());

      this.render();
    },

    // -----------------------------------------------------------------------
    // Session
    // -----------------------------------------------------------------------
    async connect() {
      this.reset();
      this.setState('connecting');
      const attempt = this.attempt;
      this.deadline = setTimeout(() => this.fail('unreachable'), CONNECT_TIMEOUT_MS);

      let sdk = null;
      try {
        sdk = await import(SDK_URL);
        if (attempt !== this.attempt) return;
        const room = await sdk.createRoom(ROOM_OPTIONS);
        if (attempt !== this.attempt) {
          closeRoom(room); // Cancelled or timed out meanwhile
          return;
        }
        this.openRoom(sdk, room);
      } catch (error) {
        if (attempt !== this.attempt) return;
        const busy = error.code === 'room_limit' || error.code === 'rate_limited';
        this.fail(!sdk ? 'unreachable' : busy ? 'busy' : 'refused');
      }
    },

    openRoom(sdk, room) {
      clearTimeout(this.deadline);
      this.room = room;
      this.dom.qr.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(room.qrSVG)}`;
      this.dom.code.textContent = room.joinCode;
      this.dom.codeRow.style.display = room.joinCode ? '' : 'none';

      sdk.trackPlayers(room, {
        changed: players => this.updatePlayers(players),
        joined: () => {
          this.held = null;
          this.screen = null;
          this.sync();
        }
      });
      room.on('input', frame => this.handleInput(frame));
      room.on('event', ({ playerId, event }) => {
        // The phone's own Disconnect button: free its seat at once
        if (event === 'controller-leave') room.remove(playerId);
      });
      room.on('connection', ({ state }) => {
        if (room === this.room && (state === 'disconnected' || state === 'moved')) this.fail('ended');
      });
      this.syncTimer = setInterval(() => this.sync(), SYNC_INTERVAL_MS);
    },

    // Drops the room, its phone and any attempt still under way
    reset() {
      const { room, players } = this;
      this.attempt++;
      this.room = null;
      this.players = null;
      clearTimeout(this.deadline);
      clearInterval(this.syncTimer);
      this.dom.qr.removeAttribute('src');
      if (players) players.close();
      if (room) closeRoom(room);
    },

    end() {
      this.reset();
      this.setState('off');
    },

    fail(reason) {
      this.reset();
      this.views.error.text = ERRORS[reason];
      this.setState('error');
      if (this.ModalManager.activeModal !== this.dom.modal) {
        this.Toast.show(ERRORS[reason], 'fa-solid fa-triangle-exclamation');
      }
    },

    // The only seat: kept for the same phone for five minutes when it drops out
    seat() {
      return this.players ? this.players.values().next().value : undefined;
    },

    updatePlayers(players) {
      this.players = players;
      const seat = this.seat();
      this.setState(!players.online ? 'offline' : !seat ? 'invite' : seat.connected ? 'paired' : 'away');
    },

    setState(state) {
      const previous = this.state;
      this.state = state;
      if (state !== 'paired') {
        this.held = null;
        if (previous === 'paired') this.holdGame();
      } else if (previous !== 'paired' && this.ModalManager.activeModal !== this.dom.modal) {
        this.Toast.show('Phone connected.', 'fa-solid fa-mobile-screen-button');
      }
      this.render();
    },

    // The phone is gone: forget the turns it queued that were not played yet, and pause
    holdGame() {
      const { game, STATES } = this;
      game.inputQueue = [];
      if (game.state !== STATES.PLAYING && game.state !== STATES.COUNTDOWN) return;
      game.pauseGame('Phone connection lost.');
      this.Toast.show('Phone connection lost: Game automatically paused.', 'fa-solid fa-pause');
    },

    render() {
      const { dom, SoundFX } = this;
      const view = this.views[this.state];
      const active = this.state !== 'off' && this.state !== 'error';
      const status = this.state === 'paired' ? 'TV Play: Phone connected' : 'TV Play: Waiting for a phone';
      // A missing button keeps its place, so a double click cannot land on the other one
      const setButton = (btn, action) => {
        btn.style.visibility = action ? '' : 'hidden';
        btn.textContent = action ? action[0] : '';
        btn.onclick = action ? () => { SoundFX.click(); action[1](); } : null;
      };

      dom.modal.setAttribute('data-tv-state', this.state);
      dom.btnHeader.setAttribute('data-tv-state', this.state);
      dom.btnHeader.setAttribute('aria-label', status);
      dom.btnHeader.title = status;
      dom.btnHeader.style.display = active ? '' : 'none';
      dom.icon.className = view.icon;
      dom.heading.textContent = view.heading || this.seat().name;
      dom.text.textContent = view.text;
      setButton(dom.btnSecondary, view.secondary);
      setButton(dom.btnPrimary, view.primary);
    },

    // -----------------------------------------------------------------------
    // Phone Screen & Input
    // -----------------------------------------------------------------------
    // The TV Play window itself does not count: the phone acts on what it covers
    currentScreen() {
      const { activeModal, returnModal, startModal, gameoverModal, confirmOverlay } = this.ModalManager;
      const modal = activeModal === this.dom.modal ? returnModal : activeModal;
      if (confirmOverlay.classList.contains('active')) return 'wait';
      if (modal === startModal) return 'menu';
      if (modal === gameoverModal) return 'over';
      if (modal) return 'wait';
      return this.game.state === this.STATES.PAUSED ? 'paused' : 'play';
    },

    sync() {
      const seat = this.seat();
      const screen = this.currentScreen();
      if (!seat || !seat.connected || screen === this.screen) return;
      this.screen = screen;
      this.room.view(seat.id, {
        kind: 'surface',
        surface: { v: 1, id: screen, root: SCREENS[screen](this.game.score) }
      });
    },

    // One press, one action: holding a key does not repeat it. The first sample after a
    // phone (re)joins and holds the SDK restores after a gap are not new presses.
    handleInput({ playerId, input, recovered }) {
      const seat = this.seat();
      if (!seat || !seat.connected || seat.id !== playerId) return;
      const before = this.held;
      this.held = input.buttons.map(value => value >= 0.5);
      if (!before || recovered) return;
      this.held.forEach((down, button) => {
        if (down && !before[button]) this.press(button);
      });
    },

    press(button) {
      const action = this.actions[this.currentScreen()][button];
      if (!action) return;
      action();
      this.sync();
    }
  };

  window.TvPlay = TvPlay;
})();

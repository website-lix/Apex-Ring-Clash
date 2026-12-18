const GAME_URL = 'https://website-lix.github.io/Apex-Ring-Clash/';
const START_DELAY_MS = 1800;
const PEERJS_URL = 'https://cdn.jsdelivr.net/npm/peerjs@1.5.5/dist/peerjs.min.js';

const p1KeyCodes = new Set([
  'KeyA',
  'KeyD',
  'KeyW',
  'KeyS',
  'KeyJ',
  'KeyK',
  'KeyL',
  'KeyF',
  'KeyG',
  'KeyH',
  'ShiftLeft',
]);
const p2KeyCodes = new Set([
  'ArrowLeft',
  'ArrowRight',
  'ArrowUp',
  'ArrowDown',
  'Numpad0',
  'Numpad1',
  'Numpad2',
  'Numpad3',
  'Comma',
  'Period',
  'Slash',
  'ShiftRight',
]);
const p1TouchKeys = {
  left: 'KeyA',
  right: 'KeyD',
  jump: 'KeyW',
  block: 'KeyS',
  light: 'KeyJ',
  heavy: 'KeyK',
  special: 'KeyL',
};
const p2TouchKeys = {
  left: 'ArrowLeft',
  right: 'ArrowRight',
  jump: 'ArrowUp',
  block: 'ArrowDown',
  light: 'Numpad1',
  heavy: 'Numpad2',
  special: 'Numpad3',
};
const fighterIds = new Set([
  'zephyr',
  'vortex',
  'spark',
  'titan',
  'goliath',
  'anvil',
  'stride',
  'reacher',
  'apex',
  'blink',
  'pebble',
  'zip',
  'boulda',
  'sumox',
  'crater',
  'phantom',
]);
const arenaIds = new Set(['classic', 'underground', 'neon', 'rooftop', 'dojo', 'inferno']);

const panel = document.getElementById('online-panel');
const title = document.getElementById('online-title');
const message = document.getElementById('online-message');
const shareRow = document.getElementById('online-share-row');
const inviteUrlInput = document.getElementById('online-invite-url');
const copyButton = document.getElementById('online-copy-button');
const cancelButton = document.getElementById('online-cancel-button');
const remoteEvents = new WeakSet();
const pointerKeys = new Map();
const locallyHeldKeys = new Set();
const remotelyHeldKeys = new Set();

let role = null;
let peer = null;
let connection = null;
let activeConfig = null;
let matchStarted = false;
let inviteRoom = null;
let peerScriptPromise = null;

function showPanel(panelTitle, panelMessage, showInvite = false) {
  title.textContent = panelTitle;
  message.textContent = panelMessage;
  shareRow.hidden = !showInvite;
  panel.hidden = false;
}

function hidePanel() {
  panel.hidden = true;
}

function releaseRemoteKeys() {
  for (const code of remotelyHeldKeys) {
    dispatchKey(code, false);
  }
  remotelyHeldKeys.clear();
}

function dispatchKey(code, pressed) {
  const event = new KeyboardEvent(pressed ? 'keydown' : 'keyup', {
    bubbles: true,
    cancelable: true,
    code,
    key: code,
  });
  remoteEvents.add(event);
  window.dispatchEvent(event);
}

function sendInput(code, pressed) {
  if (!connection?.open) return;
  if (pressed) {
    if (locallyHeldKeys.has(code)) return;
    locallyHeldKeys.add(code);
  } else if (!locallyHeldKeys.delete(code)) {
    return;
  }

  try {
    connection.send({ type: 'input', code, pressed });
  } catch {
    showPanel('Connection interrupted', 'Your input could not reach the other player. Please reconnect.');
  }
}

function acceptRemoteInput(data) {
  if (typeof data.code !== 'string' || typeof data.pressed !== 'boolean') return;
  const allowedCodes = role === 'host' ? p2KeyCodes : p1KeyCodes;
  if (!allowedCodes.has(data.code)) return;

  if (data.pressed) {
    if (remotelyHeldKeys.has(data.code)) return;
    remotelyHeldKeys.add(data.code);
  } else if (!remotelyHeldKeys.delete(data.code)) {
    return;
  }
  dispatchKey(data.code, data.pressed);
}

function getSelectedValue(selector, dataKey, fallback) {
  const selected = document.querySelector(`${selector}.selected`);
  return selected?.dataset[dataKey] || fallback;
}

function readMatchConfig() {
  return {
    p1: getSelectedValue('[data-custom-p1]', 'customP1', 'zephyr'),
    p2: getSelectedValue('[data-custom-p2]', 'customP2', 'titan'),
    arena: getSelectedValue('[data-custom-arena]', 'customArena', 'classic'),
  };
}

function makeInviteUrl(peerId) {
  const url = new URL(GAME_URL);
  url.searchParams.set('mode', 'online');
  url.searchParams.set('role', 'guest');
  url.searchParams.set('room', peerId);
  return url.toString();
}

function loadPeerJs() {
  if (typeof window.Peer === 'function') return Promise.resolve(window.Peer);
  if (peerScriptPromise) return peerScriptPromise;

  peerScriptPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = PEERJS_URL;
    script.crossOrigin = 'anonymous';
    script.onload = () => {
      if (typeof window.Peer === 'function') {
        resolve(window.Peer);
      } else {
        peerScriptPromise = null;
        reject(new Error('PeerJS did not initialize.'));
      }
    };
    script.onerror = () => {
      peerScriptPromise = null;
      reject(new Error('The online connection library could not be loaded.'));
    };
    document.head.appendChild(script);
  });
  return peerScriptPromise;
}

function waitForReadyGame() {
  return new Promise((resolve, reject) => {
    const startedAt = Date.now();
    const check = () => {
      const game = window.game;
      const readyButton = document.querySelector('[data-action="quick-story"]');
      if (game?.startCustomMatch && readyButton?.dataset.gate === 'ready') {
        resolve(game);
      } else if (Date.now() - startedAt > 60000) {
        reject(new Error('The game did not finish loading in time.'));
      } else {
        window.setTimeout(check, 100);
      }
    };
    check();
  });
}

async function startMatch(config) {
  if (matchStarted) return;
  matchStarted = true;
  const startingRole = role;
  showPanel('Starting online match', 'Connecting both players to the ring...');

  try {
    const game = await waitForReadyGame();
    await new Promise((resolve) => window.setTimeout(resolve, START_DELAY_MS));
    if (role !== startingRole || !connection?.open) return;
    game.setArena(config.arena);
    game.startCustomMatch(config.p1, config.p2, config.arena, true);
    hidePanel();
  } catch (error) {
    matchStarted = false;
    showPanel('Could not start match', error.message || 'The game could not start. Please reload and try again.');
  }
}

function handleConnectionData(data) {
  if (!data || typeof data !== 'object') return;

  if (role === 'host' && data.type === 'ready' && !matchStarted) {
    try {
      connection.send({ type: 'start', config: activeConfig });
    } catch {
      showPanel('Connection interrupted', 'Could not start the match. Please create a new invite.');
      return;
    }
    void startMatch(activeConfig);
    return;
  }

  if (role === 'guest' && data.type === 'start' && !matchStarted) {
    const config = data.config;
    if (
      !config ||
      !fighterIds.has(config.p1) ||
      !fighterIds.has(config.p2) ||
      !arenaIds.has(config.arena)
    ) {
      showPanel('Invalid invite', 'The host sent an invalid match setup. Ask them to create a new invite.');
      return;
    }
    void startMatch(config);
    return;
  }

  if (data.type === 'input') {
    acceptRemoteInput(data);
  }
}

function bindConnection(dataConnection) {
  if (connection?.open) {
    dataConnection.close();
    return;
  }

  connection = dataConnection;
  connection.on('open', () => {
    if (role === 'guest') {
      showPanel('Connected', 'Waiting for the host to start the match...');
      connection.send({ type: 'ready' });
    } else {
      showPanel('Player connected', 'Starting the match...');
    }
  });
  connection.on('data', handleConnectionData);
  connection.on('close', () => {
    connection = null;
    locallyHeldKeys.clear();
    releaseRemoteKeys();
    if (!role) return;
    if (window.game?.state.screen === 'playing') window.game.pause();
    if (role === 'host') {
      showPanel('Player disconnected', 'Your friend disconnected. Share the invite again or create a new one.', true);
    } else {
      showPanel('Player disconnected', 'The connection closed. Ask the host for a new invite.');
    }
  });
  connection.on('error', () => {
    showPanel('Connection error', 'The online connection failed. Please create or open a new invite.');
  });
}

function attachInputForwarding() {
  window.addEventListener('keydown', (event) => {
    if (remoteEvents.has(event) || window.game?.state.screen !== 'playing') return;
    const localCodes = role === 'host' ? p1KeyCodes : p2KeyCodes;
    if (localCodes.has(event.code)) sendInput(event.code, true);
  }, true);

  window.addEventListener('keyup', (event) => {
    if (remoteEvents.has(event)) return;
    const localCodes = role === 'host' ? p1KeyCodes : p2KeyCodes;
    if (localCodes.has(event.code)) sendInput(event.code, false);
  }, true);

  document.addEventListener('pointerdown', (event) => {
    if (!role || window.game?.state.screen !== 'playing') return;
    const target = event.target instanceof Element
      ? event.target.closest('[data-touch-action]')
      : null;
    if (!target) return;
    const action = target.dataset.touchAction;
    const code = (role === 'host' ? p1TouchKeys : p2TouchKeys)[action];
    if (!code) return;

    pointerKeys.set(event.pointerId, code);
    if (role === 'guest') {
      event.preventDefault();
      event.stopImmediatePropagation();
      dispatchKey(code, true);
    }
    sendInput(code, true);
  }, true);

  for (const eventName of ['pointerup', 'pointercancel']) {
    document.addEventListener(eventName, (event) => {
      const code = pointerKeys.get(event.pointerId);
      if (!code) return;
      pointerKeys.delete(event.pointerId);
      if (role === 'guest') {
        event.preventDefault();
        event.stopImmediatePropagation();
        dispatchKey(code, false);
      }
      sendInput(code, false);
    }, true);
  }
}

async function startHost(config) {
  role = 'host';
  activeConfig = config;
  matchStarted = false;
  showPanel('Creating invite', 'Connecting to the online service...');

  try {
    const Peer = await loadPeerJs();
    peer = new Peer();
    peer.on('open', (peerId) => {
      inviteUrlInput.value = makeInviteUrl(peerId);
      showPanel(
        'Invite a player',
        'Copy this link and send it to one friend. Keep this page open while they join.',
        true
      );
    });
    peer.on('connection', bindConnection);
    peer.on('error', (error) => {
      const detail = error?.type === 'peer-unavailable'
        ? 'This invite has expired. Create a new one and send it again.'
        : 'Could not connect to the online service. Check your internet connection and retry.';
      showPanel('Online connection unavailable', detail);
    });
  } catch (error) {
    showPanel('Online connection unavailable', error.message || 'Could not load the online service.');
  }
}

async function startGuest(room) {
  role = 'guest';
  inviteRoom = room;
  showPanel('Joining online match', 'Connecting to the host...');

  try {
    const Peer = await loadPeerJs();
    peer = new Peer();
    peer.on('open', () => {
      connection = peer.connect(inviteRoom);
      bindConnection(connection);
    });
    peer.on('error', (error) => {
      const detail = error?.type === 'peer-unavailable'
        ? 'The host is offline or the invite has expired. Ask them to create a new invite.'
        : 'Could not connect to the host. Check your internet connection and try again.';
      showPanel('Could not join', detail);
    });
  } catch (error) {
    showPanel('Could not join', error.message || 'Could not load the online connection service.');
  }
}

async function copyInvite() {
  const text = inviteUrlInput.value;
  try {
    await navigator.clipboard.writeText(text);
    message.textContent = 'Invite link copied. Keep this page open until your friend joins.';
  } catch {
    inviteUrlInput.focus();
    inviteUrlInput.select();
    let copied = false;
    try {
      copied = document.execCommand('copy');
    } catch {
      copied = false;
    }
    message.textContent = copied
      ? 'Invite link copied. Keep this page open until your friend joins.'
      : 'Select the invite link above and copy it manually.';
  }
}

function cancelOnlineSession() {
  const wasMatchStarted = matchStarted;
  const wasGuest = role === 'guest';
  role = null;
  connection?.close();
  peer?.destroy();
  connection = null;
  peer = null;
  activeConfig = null;
  matchStarted = false;
  locallyHeldKeys.clear();
  pointerKeys.clear();
  releaseRemoteKeys();
  hidePanel();
  if (wasGuest) window.history.replaceState(null, '', `${window.location.pathname}${window.location.hash}`);
  if (wasMatchStarted) window.game?.returnHome();
}

document.addEventListener('click', (event) => {
  const button = event.target instanceof Element
    ? event.target.closest('[data-action="copy-invite"]')
    : null;
  if (!button) return;

  event.preventDefault();
  event.stopImmediatePropagation();
  if (role) return;
  void startHost(readMatchConfig());
}, true);

copyButton.addEventListener('click', () => void copyInvite());
cancelButton.addEventListener('click', cancelOnlineSession);
attachInputForwarding();

const query = new URLSearchParams(window.location.search);
if (query.get('mode') === 'online' && query.get('role') === 'guest') {
  const room = query.get('room');
  if (room && /^[A-Za-z0-9_-]{5,100}$/.test(room)) {
    void startGuest(room);
  } else {
    showPanel('Invalid invite link', 'This link is missing a valid room code. Ask the host to create a new invite.');
  }
}

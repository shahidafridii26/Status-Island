const { app, BrowserWindow, Tray, Menu, screen, ipcMain, globalShortcut, powerMonitor, nativeImage, clipboard, shell, dialog, powerSaveBlocker } = require('electron');
const path = require('path');
const fs = require('fs');
const sys = require('./collectors');
const ex = require('./extras');
ex.setProtectedCheck(sys.isProtected);

const W = 600, H = 580;              // size while the island is open
const STRIP_W = 170, STRIP_H = 14;   // size while resting: just the line
const ZONE_H = 5, ZONE_HALF = 60;    // hot zone: only the top 5px of the screen, 120px wide, around the line
let win = null, tray = null;
let mode = 'strip';
let interactive = false;
let currentDisplayId = null;
let visible = false;
let busy = false, tickN = 0;
let streakStart = Date.now();
let zoneIn = false, zoneSince = 0, zoneFired = false;
let paused = false;                  // true while the screen is locked or the PC sleeps
let lastBt = 0;
let lastArtKey = '';
let awakeId = null;
const onBattery = () => { try { return powerMonitor.isOnBatteryPower(); } catch { return false; } };

const cache = { bt: [], mem: null, privacy: { camera: [], mic: [], location: [] }, media: null, sensors: null, ping: -1, sec: null, health: [] };

/* ---------- persisted settings ---------- */
const DEFAULTS = { sound: true, line: true, devices: true, theme: 'glass', repo: '', commands: [], health: [] };
let settings = { ...DEFAULTS };
const userFile = (n) => path.join(app.getPath('userData'), n);

function cleanList(v, keys, max) {
  if (!Array.isArray(v)) return [];
  return v.slice(0, max || 8).map((x, i) => {
    const o = { id: String((x && x.id) || Date.now() + '' + i).slice(0, 40) };
    for (const k of keys) o[k] = String((x && x[k]) || '').slice(0, k === 'cmd' ? 300 : 200);
    return o;
  }).filter((o) => keys.every((k) => o[k]));
}
function loadSettings() {
  try {
    const j = JSON.parse(fs.readFileSync(userFile('settings.json'), 'utf8'));
    settings = {
      sound: j.sound !== false, line: j.line !== false, devices: j.devices !== false,
      theme: ['glass', 'neon', 'minimal'].includes(j.theme) ? j.theme : 'glass',
      repo: typeof j.repo === 'string' ? j.repo : '',
      commands: cleanList(j.commands, ['name', 'cmd']),
      health: cleanList(j.health, ['name', 'url']).filter((h) => /^https?:\/\//i.test(h.url))
    };
  } catch { /* first run */ }
}
function setSetting(key, value) {
  switch (key) {
    case 'sound': case 'line': case 'devices': settings[key] = !!value; break;
    case 'theme': if (['glass', 'neon', 'minimal'].includes(value)) settings.theme = value; else return; break;
    case 'repo': settings.repo = String(value || '').slice(0, 300); break;
    case 'commands': settings.commands = cleanList(value, ['name', 'cmd']); break;
    case 'health': settings.health = cleanList(value, ['name', 'url']).filter((h) => /^https?:\/\//i.test(h.url)); setTimeout(healthTick, 100); break;
    default: return;
  }
  try { fs.writeFileSync(userFile('settings.json'), JSON.stringify(settings)); } catch { /* ignore */ }
  if (key === 'line') applyMouse();
  if (key === 'devices') { if (settings.devices) startDevices(); else stopDevices(); }
  if (win && !win.isDestroyed()) win.webContents.send('settings', settings);
  refreshTray();
}

if (!app.requestSingleInstanceLock()) app.quit();

/* ---------- window: a tiny strip at rest, full size while open ---------- */
const displayById = () => screen.getAllDisplays().find((d) => d.id === currentDisplayId) || screen.getPrimaryDisplay();

function applyBounds() {
  const b = displayById().bounds;
  const w = mode === 'full' ? W : STRIP_W, h = mode === 'full' ? H : STRIP_H;
  win.setBounds({ x: Math.round(b.x + (b.width - w) / 2), y: b.y, width: w, height: h });
}
function applyMouse() {
  if (!win || win.isDestroyed()) return;
  // Resting: click-through (Chrome's tabs etc. work normally); only the top-edge hot zone takes mouse input.
  // Open: click-through everywhere except the island itself.
  const ignore = mode === 'strip' ? !(zoneIn && settings.line) : !interactive;
  win.setIgnoreMouseEvents(ignore, { forward: true });
}
function setMode(m) { mode = m; interactive = false; applyBounds(); applyMouse(); }

function createWindow() {
  const d = screen.getPrimaryDisplay();
  currentDisplayId = d.id;
  win = new BrowserWindow({
    width: STRIP_W, height: STRIP_H,
    x: Math.round(d.bounds.x + (d.bounds.width - STRIP_W) / 2), y: d.bounds.y,
    transparent: true, frame: false, resizable: false, movable: false,
    skipTaskbar: true, alwaysOnTop: true, hasShadow: false, show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, nodeIntegration: false, backgroundThrottling: false,
      autoplayPolicy: 'no-user-gesture-required'
    }
  });
  win.setAlwaysOnTop(true, 'screen-saver');
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  applyMouse();
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.once('ready-to-show', () => { win.showInactive(); refresh(true); });
  win.webContents.on('did-finish-load', () => win.webContents.send('settings', settings));
}

/* ---------- access log: when did something use the camera, mic or location ---------- */
const activeUse = new Map();       // "Camera|Zoom" -> start timestamp
let accessLog = [];                // finished sessions, newest first
let logSaveT = null;
function loadLog() { try { accessLog = JSON.parse(fs.readFileSync(userFile('access-log.json'), 'utf8')).slice(0, 200); } catch { accessLog = []; } }
function saveLogSoon() {
  clearTimeout(logSaveT);
  logSaveT = setTimeout(() => { try { fs.writeFileSync(userFile('access-log.json'), JSON.stringify(accessLog.slice(0, 200))); } catch { /* ignore */ } }, 3000);
}
function trackAccess(p) {
  const now = Date.now(), cur = new Set();
  [['Camera', p.camera], ['Microphone', p.mic], ['Location', p.location]].forEach(([cat, list]) => list.forEach((a) => {
    const key = cat + '|' + a; cur.add(key);
    if (!activeUse.has(key)) activeUse.set(key, now);
  }));
  for (const [key, start] of [...activeUse]) {
    if (cur.has(key)) continue;
    activeUse.delete(key);
    const [cat, appName] = key.split('|');
    accessLog.unshift({ cat, app: appName, start, end: now });
    if (accessLog.length > 200) accessLog.length = 200;
    saveLogSoon();
  }
}
function accessView() {
  const live = [...activeUse].map(([key, start]) => { const [cat, appName] = key.split('|'); return { cat, app: appName, start, end: null }; });
  return [...live, ...accessLog].slice(0, 60);
}
function callsNow() {
  const byApp = new Map();
  for (const [key, start] of activeUse) {
    const [cat, appName] = key.split('|');
    if (cat === 'Location') continue;
    byApp.set(appName, Math.min(byApp.get(appName) || start, start));
  }
  return [...byApp].map(([appName, since]) => ({ app: appName, since }));
}

// Follow the cursor across monitors while resting, and detect the top-edge hot zone.
function cursorTick() {
  if (!win || win.isDestroyed()) return;
  const p = screen.getCursorScreenPoint();
  const near = screen.getDisplayNearestPoint(p);
  if (mode === 'strip' && near.id !== currentDisplayId) { currentDisplayId = near.id; applyBounds(); }
  const b = displayById().bounds;
  const inZone = near.id === currentDisplayId && p.y >= b.y && p.y <= b.y + ZONE_H &&
    Math.abs(p.x - (b.x + b.width / 2)) <= ZONE_HALF;
  if (inZone !== zoneIn) {
    zoneIn = inZone; zoneSince = Date.now(); zoneFired = false;
    if (mode === 'strip') applyMouse();
    win.webContents.send('zone', inZone);
  }
  // Resting on the line for a third of a second opens the island.
  if (inZone && mode === 'strip' && settings.line && !zoneFired && Date.now() - zoneSince >= 300) {
    zoneFired = true;
    win.webContents.send('zone-open');
  }
}

/* ---------- system data ---------- */
function send() {
  if (!win || win.isDestroyed()) return;
  win.webContents.send('stats', {
    mem: cache.mem, privacy: cache.privacy, media: cache.media, sensors: cache.sensors,
    ping: cache.ping, sec: cache.sec, bt: cache.bt, health: cache.health, calls: callsNow(),
    focusMin: Math.floor((Date.now() - streakStart) / 60000)
  });
}

async function refresh(forceMedia) {
  if (busy && !forceMedia) return;
  busy = true;
  try {
    const jobs = [
      sys.memory().then((v) => (cache.mem = v)),
      sys.sensors().then((v) => (cache.sensors = v)),
      sys.latency().then((v) => (cache.ping = v))
    ];
    if (tickN % 2 === 0 || forceMedia) jobs.push(sys.media().then((v) => (cache.media = v)));
    if (tickN % 6 === 0) jobs.push(sys.security().then((v) => (cache.sec = v)));
    if (visible && Date.now() - lastBt > 60000) { lastBt = Date.now(); jobs.push(sys.btBattery().then((v) => (cache.bt = v))); }
    await Promise.all(jobs.map((j) => j.catch(() => {})));
    tickN++;
  } finally { busy = false; }
  send();
  maybeArt().catch(() => {});
}

// Album art is fetched once per track. Players often attach the picture a moment after the title, so retry a few times.
let artTries = 0;
async function maybeArt() {
  const m = cache.media;
  if (!m) { lastArtKey = ''; artTries = 0; return; }
  const key = m.title + '|' + m.artist;
  if (key === lastArtKey) return;
  if (key !== artKeyTried) { artKeyTried = key; artTries = 0; }
  lastArtKey = key;
  const data = await sys.mediaArt();
  if (!data && artTries < 4) {
    artTries++;
    setTimeout(() => { if (lastArtKey === key) lastArtKey = ''; }, 2500 * artTries);   // allow another attempt on a later refresh
    return;
  }
  if (win && !win.isDestroyed()) win.webContents.send('art', { key, data });
}
let artKeyTried = '';

async function healthTick() {
  if (!settings.health.length) { if (cache.health.length) { cache.health = []; send(); } return; }
  const res = await Promise.all(settings.health.map(async (h) => ({ id: h.id, name: h.name, ...(await ex.checkUrl(h.url)) })));
  cache.health = res;
  send();
}

/* ---------- adaptive timers: slower on battery, paused while locked or asleep ---------- */
function every(delayFn, fn) {
  const run = async () => {
    if (!paused) { try { await fn(); } catch { /* keep going */ } }
    setTimeout(run, delayFn());
  };
  setTimeout(run, delayFn());
}
function startLoops() {
  every(() => (visible ? (onBattery() ? 4000 : 2500) : (onBattery() ? 30000 : 8000)), () => refresh());
  // Camera / mic dots on the line need to be quick, so privacy has its own cheap loop.
  let last = '';
  every(() => (onBattery() ? 6000 : 3000), async () => {
    const p = await sys.privacy();
    trackAccess(p);
    const j = JSON.stringify(p);
    if (j !== last) { last = j; cache.privacy = p; send(); }
  });
  every(() => 5000, () => { if (powerMonitor.getSystemIdleTime() >= 300) streakStart = Date.now(); });
  every(() => (onBattery() ? 140 : 80), cursorTick);
  every(() => (onBattery() ? 90000 : 30000), healthTick);
}
function pauseAll() { paused = true; }
function resumeAll() { paused = false; refresh(); }

/* ---------- plugged-in / removed devices (Windows) ---------- */
let devWatcher = null;
function startDevices() {
  if (devWatcher || !settings.devices || process.platform !== 'win32') return;
  devWatcher = sys.watchDevices((events) => {
    if (win && !win.isDestroyed()) win.webContents.send('device', events);
    lastBt = 0; refresh();   // a headset may have just connected: refresh its battery too
  });
}
function stopDevices() { if (devWatcher) { devWatcher.stop(); devWatcher = null; } }

/* ---------- volume (batched so fast scrolling stays smooth) ---------- */
let volAcc = 0, volTimer = null;
function volumeStep(n) {
  volAcc += n;
  clearTimeout(volTimer);
  volTimer = setTimeout(() => { const s = volAcc; volAcc = 0; if (s) sys.volume('step', s); }, 140);
}

/* ---------- tray + right-click menu ---------- */
function buildMenu() {
  return Menu.buildFromTemplate([
    { label: 'Open island', click: () => win.webContents.send('peek') },
    { label: 'Pin / unpin (Ctrl+Alt+Space)', click: () => win.webContents.send('toggle-pin') },
    { type: 'separator' },
    { label: 'Alert sounds', type: 'checkbox', checked: settings.sound, click: (i) => setSetting('sound', i.checked) },
    { label: 'Show resting line', type: 'checkbox', checked: settings.line, click: (i) => setSetting('line', i.checked) },
    { label: 'Device plug-in pop-ups', type: 'checkbox', checked: settings.devices, click: (i) => setSetting('devices', i.checked) },
    { label: 'Start at login', type: 'checkbox', checked: app.getLoginItemSettings().openAtLogin,
      click: (i) => app.setLoginItemSettings({ openAtLogin: i.checked }) },
    { type: 'separator' },
    { label: 'Quit Status Island', click: () => app.quit() }
  ]);
}
function refreshTray() { if (tray) tray.setContextMenu(buildMenu()); }
function buildTray() {
  const img = nativeImage.createFromPath(path.join(__dirname, 'assets', 'icon.png')).resize({ width: 16, height: 16 });
  tray = new Tray(img);
  tray.setToolTip('Status Island');
  refreshTray();
  tray.on('click', () => win.webContents.send('peek'));
}

/* ---------- IPC ---------- */
ipcMain.handle('set-mode', (_e, m) => { if (m === 'full' || m === 'strip') setMode(m); });
ipcMain.on('interactive', (_e, v) => { if (mode === 'full') { interactive = !!v; applyMouse(); } });
ipcMain.on('visible', (_e, v) => { visible = !!v; });
ipcMain.on('set-setting', (_e, key, value) => setSetting(key, value));
ipcMain.on('volume', (_e, action, steps) => { if (action === 'mute') sys.volume('mute', 0); else volumeStep(Math.trunc(Number(steps) || 0)); });
ipcMain.on('line-menu', () => { if (win) buildMenu().popup({ window: win }); });
ipcMain.on('copy-text', (_e, t) => { clipboard.writeText(String(t || '').slice(0, 2000)); });
ipcMain.handle('close-app', async (_e, name) => { const ok = await sys.killByName(String(name || '')); setTimeout(() => refresh(), 700); return ok; });
ipcMain.handle('kill-pid', async (_e, pid) => { const ok = sys.killPid(Number(pid)); setTimeout(() => { cache.sec = null; refresh(); }, 700); return ok; });
ipcMain.handle('media', async (_e, cmd) => { await sys.mediaControl(String(cmd)); setTimeout(() => refresh(true), 450); });

// call tools and quick toggles
ipcMain.handle('mic-mute', (_e, action) => ex.micMute(action === 'toggle' ? 'toggle' : 'get'));
ipcMain.handle('toggles-get', async () => {
  const [dark, wifi, bt] = await Promise.all([ex.darkMode(false), ex.radio('WiFi', false), ex.radio('Bluetooth', false)]);
  return { dark, wifi, bt, awake: awakeId !== null && powerSaveBlocker.isStarted(awakeId) };
});
ipcMain.handle('toggle', async (_e, name) => {
  if (name === 'dark') return ex.darkMode(true);
  if (name === 'wifi') return ex.radio('WiFi', true);
  if (name === 'bt') return ex.radio('Bluetooth', true);
  if (name === 'awake') {
    if (awakeId !== null && powerSaveBlocker.isStarted(awakeId)) { powerSaveBlocker.stop(awakeId); awakeId = null; return false; }
    awakeId = powerSaveBlocker.start('prevent-display-sleep');
    return true;
  }
  return null;
});

// access log
ipcMain.handle('access-log', () => accessView());
ipcMain.on('access-clear', () => { accessLog = []; saveLogSoon(); });

// developer tools
ipcMain.handle('ports', () => ex.ports());
ipcMain.on('open-port', (_e, port) => { const n = Math.trunc(Number(port)); if (n >= 1 && n <= 65535) shell.openExternal('http://localhost:' + n); });
ipcMain.handle('docker-list', () => ex.dockerList());
ipcMain.handle('docker-act', (_e, action, name) => ex.dockerAct(String(action), String(name)));
ipcMain.handle('git-status', () => ex.gitStatus(settings.repo));
ipcMain.handle('git-pick', async () => {
  const r = await dialog.showOpenDialog({ properties: ['openDirectory'] });
  if (r.canceled || !r.filePaths[0]) return null;
  setSetting('repo', r.filePaths[0]);
  return r.filePaths[0];
});
ipcMain.handle('run-command', async (_e, id) => {
  const c = settings.commands.find((x) => x.id === String(id));
  if (!c) return null;
  return ex.runCommand(c.cmd, settings.repo || undefined);
});

app.whenReady().then(() => {
  loadSettings();
  loadLog();
  createWindow();
  buildTray();
  startLoops();
  startDevices();
  powerMonitor.on('lock-screen', pauseAll);
  powerMonitor.on('suspend', pauseAll);
  powerMonitor.on('unlock-screen', resumeAll);
  powerMonitor.on('resume', resumeAll);
  refresh(true);
  globalShortcut.register('Control+Alt+Space', () => win && win.webContents.send('toggle-pin'));
});
app.on('second-instance', () => win && win.webContents.send('peek'));
app.on('will-quit', () => { globalShortcut.unregisterAll(); stopDevices(); });
app.on('window-all-closed', (e) => e.preventDefault());

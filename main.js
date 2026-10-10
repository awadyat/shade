// Shade — screen privacy overlay.
// A dark, click-through layer sits on top of every monitor. Only the area
// around the mouse (spotlight) or a horizontal band (reading line) stays clear.
// Controls: floating button (one click on/off), control panel, tray icon, Alt+Q.
const { app, BrowserWindow, screen, globalShortcut, Tray, Menu, nativeImage, ipcMain, desktopCapturer } = require('electron');
const path = require('path');
const fs = require('fs');

// Only one Shade at a time: a second launch just tells the running one to show itself
if (!app.requestSingleInstanceLock()) { app.exit(0); process.exit(0); }

// ---------- log (next to Shade.exe) ----------
const logFile = () => path.join(path.dirname(app.getPath('exe')), 'shade-log.txt');
function log(...a) {
  const line = `[${new Date().toISOString()}] ${a.join(' ')}\n`;
  try { fs.appendFileSync(logFile(), line); } catch { try { fs.appendFileSync(path.join(app.getPath('userData'), 'shade-log.txt'), line); } catch {} }
}
process.on('uncaughtException', e => log('ERROR', (e && e.stack) || e));

// ---------- settings ----------
const TOGGLE_CHOICES = ['Alt+Q', 'Alt+`', 'Alt+S', 'Ctrl+Alt+S', 'Ctrl+Alt+Shift+H'];
const DEFAULTS = { enabled: true, mode: 'spot', size: 5, dark: 0.9, blackout: false, toggleKey: 'Alt+Q', showFloat: true, floatPos: null, style: 'dark', blur: 14, blurDark: 0.35, seenWelcome: false };
let cfg = { ...DEFAULTS };
const cfgFile = () => path.join(app.getPath('userData'), 'settings.json');
function loadCfg() {
  try { cfg = { ...DEFAULTS, ...JSON.parse(fs.readFileSync(cfgFile(), 'utf8')) }; } catch { cfg = { ...DEFAULTS }; }
  cfg.blackout = false;
  if (!TOGGLE_CHOICES.includes(cfg.toggleKey)) cfg.toggleKey = 'Alt+Q';
}
function saveCfg() { try { fs.writeFileSync(cfgFile(), JSON.stringify({ ...cfg, blackout: false })); } catch {} }

// ---------- windows ----------
let overlays = [];
let panel = null;
let floatBtn = null;
let tray = null;
let timer = null;
let last = { x: -1, y: -1 };

const web = { nodeIntegration: true, contextIsolation: false, backgroundThrottling: false };

function createOverlays() {
  overlays.forEach(w => { if (!w.isDestroyed()) w.destroy(); });
  const ds = screen.getAllDisplays();
  ds.forEach(d => log('display', d.id, 'bounds', JSON.stringify(d.bounds), 'scale', d.scaleFactor, d.id === screen.getPrimaryDisplay().id ? '(main)' : ''));
  overlays = ds.map(d => {
    const w = new BrowserWindow({
      x: d.bounds.x, y: d.bounds.y, width: d.bounds.width, height: d.bounds.height,
      transparent: true, frame: false, resizable: false, movable: false,
      minimizable: false, maximizable: false, fullscreenable: false,
      focusable: false, skipTaskbar: true, hasShadow: false, show: false,
      alwaysOnTop: true, backgroundColor: '#00000000', webPreferences: web
    });
    w.setAlwaysOnTop(true, 'screen-saver');
    w.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    watchFit(w);
    w.setIgnoreMouseEvents(true);         // every click goes to the apps underneath
    w.setContentProtection(true);         // keep the overlay out of screen recordings and calls
    w.bounds0 = d.bounds;
    w.display = d;
    fitTo(w);
    w.loadFile(path.join(__dirname, 'overlay.html'));
    w.webContents.once('did-finish-load', () => {
      log('overlay loaded', d.id, 'bounds now', JSON.stringify(w.getBounds()));
      pushCfg(w);
      fitTo(w);
      if (cfg.enabled) { w.showInactive(); fitTo(w); raiseControls(); }
      // Windows can size a window with the wrong screen's zoom when two screens
      // use different scaling. Re-fit a few times after it appears.
      [150, 500, 1200].forEach(ms => setTimeout(() => fitTo(w, ms === 1200), ms));
    });
    return w;
  });
}

function fitTo(w, report) {
  try {
    if (!w || w.isDestroyed()) return;
    const want = w.display.bounds;
    for (let i = 0; i < 3; i++) {
      const b = w.getBounds();
      if (b.x === want.x && b.y === want.y && b.width === want.width && b.height === want.height) break;
      // position first (so Windows applies the right screen's zoom), then size
      w.setPosition(want.x, want.y);
      w.setSize(want.width, want.height);
      w.setBounds(want);
    }
    if (report) {
      log('screen', w.display.id, 'scale', w.display.scaleFactor, 'wanted', JSON.stringify(want), 'got', JSON.stringify(w.getBounds()));
      w.webContents.send('measure');
    }
  } catch (e) { log('fit error', (e && e.stack) || e); }
}

// The overlay page reports the size it actually draws. If Windows gave it the
// wrong zoom (page smaller than its screen), force a real resize: shrink, then
// grow back, which makes Windows recalculate the size for that screen.
const fixTries = new Map();
ipcMain.on('measured', (e, m) => {
  const w = BrowserWindow.fromWebContents(e.sender);
  if (!w || w.isDestroyed() || !w.display) return;
  const want = w.display.bounds;
  log('page size', w.display.id, `page ${m.w}x${m.h} @${m.dpr}`, `screen ${want.width}x${want.height} @${w.display.scaleFactor}`);
  const off = Math.abs(m.w - want.width) > 4 || Math.abs(m.h - want.height) > 4;
  const n = fixTries.get(w.id) || 0;
  if (off && n < 4) {
    fixTries.set(w.id, n + 1);
    log('page size wrong, re-fitting (try', n + 1, ')');
    w.setBounds({ x: want.x + 10, y: want.y + 10, width: Math.round(want.width / 2), height: Math.round(want.height / 2) });
    setTimeout(() => {
      if (w.isDestroyed()) return;
      w.setBounds(want);
      // also scale by the ratio the page reported, in case Windows keeps using the other screen's zoom
      setTimeout(() => {
        if (w.isDestroyed()) return;
        w.webContents.send('measure');
      }, 300);
    }, 120);
  } else if (off && n === 4) {
    fixTries.set(w.id, n + 1);
    // last resort: compensate for the zoom difference directly
    const rx = want.width / Math.max(1, m.w), ry = want.height / Math.max(1, m.h);
    const b = w.getBounds();
    w.setBounds({ x: want.x, y: want.y, width: Math.round(b.width * rx), height: Math.round(b.height * ry) });
    log('compensated by', rx.toFixed(2), ry.toFixed(2));
    setTimeout(() => !w.isDestroyed() && w.webContents.send('measure'), 400);
  }
});

// if Windows still reports a size change later, snap back to the full screen
function watchFit(w) {
  let t = null, n = 0, since = Date.now();
  const again = () => {
    if (Date.now() - since > 3000) { n = 0; since = Date.now(); }
    if (++n > 6) return;                 // never fight Windows in a loop
    clearTimeout(t); t = setTimeout(() => fitTo(w), 80);
  };
  w.on('resize', again); w.on('move', again);
}

// keep the floating button and the panel above the dark layer
function raiseControls() {
  [floatBtn, panel].forEach(w => {
    if (w && !w.isDestroyed() && w.isVisible()) { w.setAlwaysOnTop(true, 'screen-saver'); w.moveTop(); }
  });
}

function createFloat() {
  const wa = screen.getPrimaryDisplay().workArea;
  const size = 64;
  let pos = cfg.floatPos;
  const onScreen = pos && screen.getAllDisplays().some(d =>
    pos.x >= d.workArea.x && pos.y >= d.workArea.y && pos.x + size <= d.workArea.x + d.workArea.width && pos.y + size <= d.workArea.y + d.workArea.height);
  if (!onScreen) pos = { x: wa.x + wa.width - size - 24, y: wa.y + wa.height - size - 24 };
  floatBtn = new BrowserWindow({
    x: pos.x, y: pos.y, width: size, height: size,
    transparent: true, frame: false, resizable: false, maximizable: false, minimizable: false,
    fullscreenable: false, skipTaskbar: true, hasShadow: false, show: false, focusable: true,
    alwaysOnTop: true, backgroundColor: '#00000000', webPreferences: web
  });
  floatBtn.setAlwaysOnTop(true, 'screen-saver');
  // the button needs clicks, but shouldn't keep focus away from the app you're using
  floatBtn.on('focus', () => setTimeout(() => { if (floatBtn && !floatBtn.isDestroyed() && !floatDragging) floatBtn.blur(); }, 250));
  floatBtn.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  floatBtn.loadFile(path.join(__dirname, 'float.html'));
  floatBtn.webContents.once('did-finish-load', () => { pushState(); if (cfg.showFloat) { floatBtn.showInactive(); raiseControls(); } });
}

function openPanel() {
  if (panel && !panel.isDestroyed()) { panel.show(); panel.focus(); raiseControls(); return; }
  const wa = screen.getPrimaryDisplay().workArea;
  const W = 380, H = 800;
  panel = new BrowserWindow({
    width: W, height: Math.min(H, wa.height - 40),
    x: wa.x + wa.width - W - 24, y: wa.y + Math.max(20, (wa.height - H) / 2),
    frame: false, resizable: false, maximizable: false, fullscreenable: false,
    backgroundColor: '#0f131c', title: 'Shade', show: false,
    icon: path.join(__dirname, 'icon.png'), webPreferences: web
  });
  panel.setAlwaysOnTop(true, 'screen-saver');
  panel.loadFile(path.join(__dirname, 'panel.html'));
  panel.webContents.once('did-finish-load', () => { pushState(); panel.show(); panel.focus(); raiseControls(); });
  panel.on('closed', () => { panel = null; });
}

// ---------- state ----------
function state() {
  return {
    enabled: cfg.enabled, blackout: cfg.blackout, mode: cfg.mode, size: cfg.size, dark: curDark(), style: cfg.style, blur: cfg.blur,
    toggleKey: KEYS.toggle, toggleChoices: TOGGLE_CHOICES, keyOk: { ...keyOk },
    showFloat: cfg.showFloat, login: app.getLoginItemSettings().openAtLogin, firstRun: !cfg.seenWelcome,
    keys: { ...KEYS }
  };
}
function pushCfg(w) {
  if (w.isDestroyed()) return;
  w.webContents.send('cfg', { enabled: cfg.enabled, mode: cfg.mode, size: cfg.size, dark: curDark(), blackout: cfg.blackout, style: cfg.style, blur: cfg.blur });
}
function pushState() {
  const s = state();
  [panel, floatBtn].forEach(w => { if (w && !w.isDestroyed()) w.webContents.send('state', s); });
}
function changed() { overlays.forEach(pushCfg); pushState(); saveCfg(); buildMenu(); }

function banner(text, ms = 2600) {
  overlays.forEach(w => { if (!w.isDestroyed()) w.webContents.send('banner', { text, ms }); });
}

let offTimer = null;
function setEnabled(on, quiet) {
  cfg.enabled = on;
  clearTimeout(offTimer);
  if (!on) cfg.blackout = false;
  changed();
  if (on) {
    overlays.forEach(w => { if (!w.isDestroyed()) { w.showInactive(); fitTo(w); } });
    raiseControls();
    last = { x: -1, y: -1 };
    if (!quiet) banner(`Shade is ON  ·  ${KEYS.toggle} or the round button to turn off`);
  } else {
    banner('Shade is OFF', 1200);
    offTimer = setTimeout(() => overlays.forEach(w => { if (!w.isDestroyed()) w.hide(); }), 1300);
  }
  log('enabled', on);
}
function toggle() { setEnabled(!cfg.enabled); }
function setBlackout(v) {
  if (!cfg.enabled) setEnabled(true, true);
  cfg.blackout = typeof v === 'boolean' ? v : !cfg.blackout;
  changed();
  if (cfg.blackout) banner(`Blackout  ·  ${KEYS.black} or the round button to return`, 1800);
}
function setMode(m) { cfg.mode = m; changed(); }
function setSize(n) { cfg.size = Math.max(1, Math.min(10, n)); changed(); }
const curDark = () => cfg.style === 'blur' ? cfg.blurDark : cfg.dark;
function setDark(v) {
  if (cfg.style === 'blur') cfg.blurDark = Math.max(0, Math.min(0.9, v));
  else cfg.dark = Math.max(0.3, Math.min(0.98, v));
  changed();
}
function setStyle(s) { cfg.style = s === 'blur' ? 'blur' : 'dark'; changed(); log('style', cfg.style); }
function setBlur(px) { cfg.blur = Math.max(2, Math.min(40, Math.round(px))); changed(); }

// blur: give each screen's layer the capture source for its own screen
ipcMain.handle('sourceId', async e => {
  try {
    const w = BrowserWindow.fromWebContents(e.sender);
    const srcs = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } });
    const idx = screen.getAllDisplays().findIndex(d => w && w.display && d.id === w.display.id);
    const hit = srcs.find(s => w && w.display && String(s.display_id) === String(w.display.id)) || srcs[idx] || srcs[0];
    return hit ? hit.id : null;
  } catch (err) { log('source error', err.message); return null; }
});
ipcMain.on('blurStarted', () => log('blur started'));
ipcMain.on('blurFailed', (_e, msg) => {
  log('blur failed', msg);
  if (cfg.style === 'blur') { cfg.style = 'dark'; changed(); banner("Blur isn't available on this PC. Switched back to Dark.", 3500); }
});
function setShowFloat(v) {
  cfg.showFloat = v; changed();
  if (floatBtn && !floatBtn.isDestroyed()) { v ? (floatBtn.showInactive(), raiseControls()) : floatBtn.hide(); }
}

// ---------- shortcuts ----------
const MAC = process.platform === 'darwin';
const K = MAC ? '⌘⌥⇧' : 'Ctrl+Alt+Shift+';
const KEYS = { toggle: 'Alt+Q', black: K + 'B', mode: K + 'M', up: K + '↑', down: K + '↓' };
const ACCEL = { toggle: 'Alt+Q', black: 'CommandOrControl+Alt+Shift+B', mode: 'CommandOrControl+Alt+Shift+M', up: 'CommandOrControl+Alt+Shift+Up', down: 'CommandOrControl+Alt+Shift+Down' };
const keyOk = {};
const toAccel = k => k.replace(/^Ctrl\+/, 'CommandOrControl+');

function applyToggleKey(k) {
  try { globalShortcut.unregister(ACCEL.toggle); } catch {}
  ACCEL.toggle = toAccel(k); KEYS.toggle = k;
  let ok = false;
  try { ok = globalShortcut.register(ACCEL.toggle, toggle); } catch (e) { log('hotkey error', k, e.message); }
  keyOk.toggle = ok;
  log('on/off key', k, ok ? 'ok' : 'TAKEN by another app');
  return ok;
}
function chooseToggleKey(k) {
  const prev = KEYS.toggle;
  if (applyToggleKey(k)) { cfg.toggleKey = k; banner(`On/off key is now ${k}`, 2000); }
  else { applyToggleKey(prev); banner(`${k} is used by another app. Keeping ${prev}.`, 3000); }
  changed();
}
function registerKeys() {
  const wanted = [cfg.toggleKey, ...TOGGLE_CHOICES.filter(k => k !== cfg.toggleKey)];
  for (const k of wanted) { if (applyToggleKey(k)) { cfg.toggleKey = k; break; } }
  const fns = { black: () => setBlackout(), mode: () => setMode(cfg.mode === 'spot' ? 'band' : 'spot'), up: () => setSize(cfg.size + 1), down: () => setSize(cfg.size - 1) };
  for (const [name, fn] of Object.entries(fns)) {
    let ok = false;
    try { ok = globalShortcut.register(ACCEL[name], fn); } catch (e) { log('hotkey error', name, e.message); }
    keyOk[name] = ok;
    log('hotkey', ACCEL[name], ok ? 'ok' : 'TAKEN by another app');
  }
}

// ---------- tray ----------
function buildMenu() {
  if (!tray) return;
  const menu = Menu.buildFromTemplate([
    { label: cfg.enabled ? 'Privacy is ON' : 'Privacy is OFF', enabled: false },
    { label: `Turn ${cfg.enabled ? 'off' : 'on'}    ${KEYS.toggle}`, click: toggle },
    { label: 'Open controls', click: openPanel },
    { type: 'separator' },
    { label: 'Quit Shade', click: () => app.quit() }
  ]);
  tray.setContextMenu(menu);
  tray.setToolTip(cfg.enabled ? 'Shade: privacy on' : 'Shade: privacy off');
}

// ---------- messages from the panel and the floating button ----------
ipcMain.on('action', (_e, a) => {
  switch (a.type) {
    case 'toggle': toggle(); break;
    case 'enabled': setEnabled(!!a.value); break;
    case 'blackout': setBlackout(a.value); break;
    case 'mode': setMode(a.value); break;
    case 'size': setSize(+a.value); break;
    case 'dark': setDark(+a.value); break;
    case 'style': setStyle(a.value); break;
    case 'blur': setBlur(+a.value); break;
    case 'key': chooseToggleKey(a.value); break;
    case 'showFloat': setShowFloat(!!a.value); break;
    case 'login': app.setLoginItemSettings({ openAtLogin: !!a.value }); pushState(); break;
    case 'openPanel': openPanel(); break;
    case 'hidePanel': if (panel && !panel.isDestroyed()) panel.hide(); break;
    case 'minPanel': if (panel && !panel.isDestroyed()) panel.minimize(); break;
    case 'quit': app.quit(); break;
    case 'welcomeDone': cfg.seenWelcome = true; saveCfg(); pushState(); break;
    case 'floatClick': cfg.blackout ? setBlackout(false) : toggle(); break;
  }
});
// dragging the floating button
let dragFrom = null, floatDragging = false;
ipcMain.on('floatDrag', (_e, d) => {
  if (!floatBtn || floatBtn.isDestroyed()) return;
  if (d.phase === 'start') { const [x, y] = floatBtn.getPosition(); dragFrom = { x, y, sx: d.sx, sy: d.sy }; floatDragging = true; }
  else if (d.phase === 'move' && dragFrom) floatBtn.setPosition(Math.round(dragFrom.x + d.sx - dragFrom.sx), Math.round(dragFrom.y + d.sy - dragFrom.sy));
  else if (d.phase === 'end') {
    floatDragging = false;
    if (dragFrom) {
      // keep the button fully on a screen
      let [x, y] = floatBtn.getPosition();
      const wa = screen.getDisplayNearestPoint({ x: x + 32, y: y + 32 }).workArea;
      x = Math.min(Math.max(x, wa.x), wa.x + wa.width - 64);
      y = Math.min(Math.max(y, wa.y), wa.y + wa.height - 64);
      floatBtn.setPosition(x, y);
      cfg.floatPos = { x, y }; saveCfg();
    }
    dragFrom = null;
  }
});
ipcMain.on('floatLog', (_e, m) => log('button', m));

// ---------- cursor tracking ----------
function tick() {
  const p = screen.getCursorScreenPoint();
  if (p.x === last.x && p.y === last.y) return;
  last = p;
  overlays.forEach(w => {
    if (w.isDestroyed()) return;
    const b = w.bounds0;
    const inside = p.x >= b.x && p.x < b.x + b.width && p.y >= b.y && p.y < b.y + b.height;
    w.webContents.send('cursor', inside ? { x: p.x - b.x, y: p.y - b.y } : null);
  });
}

// ---------- start ----------
app.on('second-instance', () => {
  log('opened again while running');
  if (!cfg.enabled) setEnabled(true);
  openPanel();
});

app.whenReady().then(() => {
  if (process.platform === 'win32') app.setAppUserModelId('com.shade.screen');
  if (MAC && app.dock) app.dock.hide();
  loadCfg();
  cfg.enabled = true;   // opening the app always turns privacy on
  log('start', app.getVersion(), process.platform, process.arch, 'displays', screen.getAllDisplays().length);
  tray = new Tray(nativeImage.createFromPath(path.join(__dirname, 'tray.png')).resize({ width: 16, height: 16 }));
  tray.on('click', openPanel);
  tray.on('double-click', toggle);
  registerKeys();
  buildMenu();
  createOverlays();
  createFloat();
  openPanel();
  setTimeout(() => banner(`Shade is ON  ·  ${KEYS.toggle} or the round button to turn off`, 4000), 700);
  timer = setInterval(tick, 16);
  // screens plugged in, unplugged, or zoom changed: rebuild the layers (debounced)
  let rebuild = null;
  ['display-added', 'display-removed', 'display-metrics-changed'].forEach(e =>
    screen.on(e, () => { clearTimeout(rebuild); rebuild = setTimeout(() => { log('screens changed'); createOverlays(); last = { x: -1, y: -1 }; }, 400); }));
});

app.on('window-all-closed', e => e.preventDefault());
app.on('will-quit', () => { globalShortcut.unregisterAll(); clearInterval(timer); });

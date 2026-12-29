'use strict';
// 拾音 — Electron 主进程
const { app, BrowserWindow, ipcMain, dialog, shell, Tray, Menu } = require('electron');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const services = require('./services');
const dlManager = require('./downloads');
const mediaCache = require('./cache');
const wallpapers = require('./wallpapers');
const recommend = require('./recommend');

let win = null;
let tray = null;
let quitting = false;

// ---------- 数据目录：下载与缓存统一放 E:\zcode\workspace\Melody ----------
// SHIYIN_DATA_ROOT 只用于隔离测试；正常启动仍固定 E 盘数据目录
const DATA_ROOT = process.env.SHIYIN_DATA_ROOT || 'E:/zcode/workspace/Melody';
const HAS_DATA_DRIVE = fs.existsSync('E:/');
if (HAS_DATA_DRIVE) {
  const cacheDir = path.join(DATA_ROOT, '缓存');
  try {
    fs.mkdirSync(cacheDir, { recursive: true });
    app.setPath('userData', cacheDir);
    // 旧版用户数据（收藏/设置）迁移到新目录（遍历历史 userData 目录名）
    const newStore = path.join(cacheDir, 'melody-store.json');
    if (!fs.existsSync(newStore)) {
      for (const legacy of ['Melody 拾音', 'shiyin', 'melody-music']) {
        const oldStore = path.join(app.getPath('appData'), legacy, 'melody-store.json');
        if (fs.existsSync(oldStore)) {
          try { fs.copyFileSync(oldStore, newStore); } catch {}
          break;
        }
      }
    }
  } catch (e) {
    console.error('userData redirect failed:', e.message);
  }
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
}

// ---------- 简单 JSON 存储（收藏 / 最近播放 / 设置） ----------
const storePath = () => path.join(app.getPath('userData'), 'melody-store.json');
const DEFAULT_SETTINGS = {
  platform: 'kuwo',
  volume: 0.8,
  mode: 'list',
  theme: 'dark',
  cacheLimitMB: 2048,
  wpBlur: 12,
  wpDim: 0.4,
  wpMotion: true,
  customAccent: '',
  wallpaper: null,
  customWallpapers: [],
};
let store = {
  favorites: [],
  playlists: [],
  recent: [],
  playStats: {},
  daily: null,
  settings: { ...DEFAULT_SETTINGS },
};

function loadStore() {
  try {
    const data = JSON.parse(fs.readFileSync(storePath(), 'utf-8'));
    store = {
      ...store,
      ...data,
      settings: { ...DEFAULT_SETTINGS, ...(store.settings || {}), ...(data.settings || {}) },
    };
  } catch {
    /* 首次运行 */
  }
}
function saveStore() {
  try {
    fs.mkdirSync(path.dirname(storePath()), { recursive: true });
    fs.writeFileSync(storePath(), JSON.stringify(store, null, 2), 'utf-8');
  } catch (e) {
    console.error('store save failed:', e.message);
  }
}

// ---------- 播放缓存：默认放在 userData/media，和「下载」目录分开 ----------
function defaultCacheDir() {
  return path.join(app.getPath('userData'), 'media');
}
function getCacheDir() {
  return store.settings.cacheDir || defaultCacheDir();
}
function initCache() {
  mediaCache.setRoot(getCacheDir(), store.settings.cacheLimitMB);
}

// ---------- 窗口 ----------
function createWindow() {
  win = new BrowserWindow({
    width: 1180,
    height: 780,
    minWidth: 980,
    minHeight: 640,
    frame: false,
    show: false,
    backgroundColor: '#16161b',
    title: '拾音',
    icon: path.join(__dirname, 'assets', 'icon-v4.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.once('ready-to-show', () => win.show());
  win.on('maximize', () => win.webContents.send('win:maximized', true));
  win.on('unmaximize', () => win.webContents.send('win:maximized', false));
  // 关窗隐藏到托盘，后台继续播放；托盘菜单“退出”才真正退出
  win.on('close', (e) => {
    if (!quitting) {
      e.preventDefault();
      win.hide();
    }
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });
}

function createTray() {
  try {
    tray = new Tray(path.join(__dirname, 'assets', 'icon-v4.ico'));
    tray.setToolTip('拾音 — 后台播放中');
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: '显示主界面', click: () => { if (win) { win.show(); win.focus(); } } },
      { label: '退出', click: () => { quitting = true; app.quit(); } },
    ]));
    tray.on('double-click', () => { if (win) { win.show(); win.focus(); } });
  } catch (e) {
    console.error('tray init failed:', e.message);
  }
}

app.whenReady().then(() => {
  loadStore();
  initCache();
  createWindow();
  dlManager.setWin(win);
  createTray();
});
app.on('before-quit', () => {
  quitting = true;
});
app.on('second-instance', () => {
  if (win) {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  }
});
app.on('window-all-closed', () => app.quit());

// ---------- 窗口控制 ----------
ipcMain.handle('win:minimize', () => win.minimize());
ipcMain.handle('win:maximize', () => (win.isMaximized() ? win.unmaximize() : win.maximize()));
ipcMain.handle('win:close', () => win.close());

// ---------- 音乐 API ----------
function fixUrl(u) {
  // 网易 CDN http → https（避免任何加载限制）
  if (u && u.startsWith('http://') && /music\.126\.net/.test(u)) return u.replace('http://', 'https://');
  return u;
}

ipcMain.handle('music:search', async (e, { platform, keyword, page, pageSize }) => {
  try {
    const svc = services.platforms[platform];
    if (!svc) throw new Error('未知平台 ' + platform);
    const r = await svc.search(keyword, page || 1, pageSize || 30);
    return { ok: true, ...r };
  } catch (err) {
    return { ok: false, error: err.message, tracks: [], total: 0 };
  }
});

ipcMain.handle('music:resolve', async (e, track) => {
  try {
    const cacheKey = mediaCache.keyFor(track);
    // 封面：已有缓存就用本地文件，没有就后台补；绝不为封面阻塞起播
    const cachedCover = mediaCache.findCover(track.cover);
    const cover = cachedCover ? pathToFileURL(cachedCover).href : track.cover;
    if (track.cover) mediaCache.ensureCover(track.cover).catch(() => {});
    const hit = mediaCache.findAudio(cacheKey);
    if (hit) {
      const meta = mediaCache.readMeta(cacheKey);
      return {
        ok: true,
        url: pathToFileURL(hit.path).href,
        via: (meta && meta.via) || track.platform,
        track,
        cached: true,
        cacheKey,
        cover,
      };
    }
    const svc = services.platforms[track.platform];
    let primary = null;
    if (svc) {
      const r = await svc.resolveUrl(track);
      primary = await services.validateResolution(track, r);
    }
    const finish = (url, via, finalTrack, clip) => {
      // 在线播放的同时后台落缓存，下次直接走本地文件
      mediaCache
        .ensureAudio(track, url, {
          via,
          platform: finalTrack.platform || track.platform,
          title: finalTrack.title || track.title,
          artist: finalTrack.artist || track.artist,
        })
        .then((href) => {
          if (href && win && !win.isDestroyed()) win.webContents.send('cache:ready', { key: cacheKey, ok: true });
        })
        .catch(() => {});
      return {
        ok: true,
        url: fixUrl(url),
        via,
        track: finalTrack,
        clip: !!clip,
        cacheKey,
        cover: cover || track.cover,
      };
    };
    if (primary && !primary.clip) {
      return finish(primary.url, track.platform, track);
    }
    // 本源不可播 / 试听片段 → 跨平台兜底
    const fb = await services.resolveWithFallback(track);
    if (fb && fb.url) return finish(fb.url, fb.platform, fb);
    if (primary) return finish(primary.url, track.platform, track, true);
    return { ok: false, error: '各音源均取不到可播放链接' };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

// 歌词获取（本平台 → 全平台互备），歌词视图与下载共用
async function fetchLyricWithFallback(track) {
  const tryLyric = async (platform, t) => {
    const svc = services.platforms[platform];
    if (!svc || !svc.lyric) return null;
    const r = await svc.lyric(t);
    return r && r.lyric ? r : null;
  };
  const own = await tryLyric(track.platform, track).catch(() => null);
  if (own) return own;
  const order = ['netease', 'kuwo', 'migu', 'kugou'].filter((p) => p !== track.platform);
  const kw = `${track.artist ? track.artist.split('/')[0] + ' ' : ''}${track.title}`;
  for (const p of order) {
    try {
      const { tracks } = await services.platforms[p].search(kw, 1, 5);
      const hit = services.matchTrack(tracks, track);
      if (!hit) continue;
      const r = await tryLyric(p, hit);
      if (r) return r;
    } catch {
      /* 尝试下一平台 */
    }
  }
  return { lyric: '', trans: '' };
}

ipcMain.handle('music:lyric', async (e, track) => {
  try {
    const r = await fetchLyricWithFallback(track);
    return { ok: true, ...r };
  } catch {
    return { ok: true, lyric: '', trans: '' };
  }
});

// ---------- 热榜 ----------
const chartCache = new Map();
const CHART_LIST_TTL = 10 * 60 * 1000;
const CHART_SONGS_TTL = 5 * 60 * 1000;

async function withChartCache(key, ttl, fn) {
  const hit = chartCache.get(key);
  if (hit && Date.now() - hit.at < ttl) return hit.data;
  const data = await fn();
  chartCache.set(key, { at: Date.now(), data });
  return data;
}

ipcMain.handle('charts:list', async (e, platform) => {
  try {
    const svc = services.platforms[platform];
    if (!svc || !svc.chartList) throw new Error('未知平台 ' + platform);
    const r = await withChartCache(`list:${platform}`, CHART_LIST_TTL, () => svc.chartList());
    return { ok: true, platform, charts: r.charts || [] };
  } catch (err) {
    return { ok: false, error: err.message, charts: [] };
  }
});

ipcMain.handle('charts:songs', async (e, payload = {}) => {
  const { platform, id } = payload;
  try {
    const svc = services.platforms[platform];
    if (!svc || !svc.chartSongs) throw new Error('未知平台 ' + platform);
    if (!id) throw new Error('缺少榜单 ID');
    const limit = Math.min(Math.max(Number(payload.limit) || 100, 1), 300);
    const r = await withChartCache(`songs:${platform}:${id}:${limit}`, CHART_SONGS_TTL, () =>
      svc.chartSongs(id, limit)
    );
    return { ok: true, platform, ...r };
  } catch (err) {
    return { ok: false, error: err.message, tracks: [] };
  }
});

// ---------- 每日推荐 ----------
function todayStr() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

let dailyJob = null;

ipcMain.handle('recommend:daily', async (e, opts = {}) => {
  const today = todayStr();
  const force = !!opts.force;
  if (
    !force &&
    store.daily &&
    store.daily.date === today &&
    Array.isArray(store.daily.tracks) &&
    store.daily.tracks.length
  ) {
    return { ok: true, cached: true, ...store.daily };
  }
  if (dailyJob) return dailyJob;

  const prevVariant = (store.daily && Number(store.daily.variant)) || 0;
  const variant = force ? prevVariant + 1 : prevVariant;
  dailyJob = recommend
    .buildDaily(
      {
        favorites: store.favorites || [],
        recent: store.recent || [],
        playStats: store.playStats || {},
      },
      { variant }
    )
    .then((data) => {
      store.daily = data;
      saveStore();
      return { ok: true, cached: false, ...data };
    })
    .catch((err) => ({ ok: false, error: err.message }))
    .finally(() => {
      dailyJob = null;
    });
  return dailyJob;
});

// ---------- 播放统计（推荐画像用） ----------
ipcMain.handle('play:record', (e, payload = {}) => {
  const track = payload.track || payload;
  const completed = !!payload.completed;
  if (!track || !track.id || !track.title) return { ok: false };
  const key = `${track.platform || 'unknown'}:${track.id}`;
  const cur = store.playStats[key] || { count: 0, completed: 0 };
  if (completed) cur.completed = (cur.completed || 0) + 1;
  else cur.count = (cur.count || 0) + 1;
  Object.assign(cur, {
    platform: track.platform || '',
    id: String(track.id),
    title: track.title,
    artist: track.artist || '',
    album: track.album || '',
    cover: track.cover || '',
    durationMs: Number(track.durationMs) || 0,
    lastAt: Date.now(),
  });
  store.playStats[key] = cur;

  const keys = Object.keys(store.playStats);
  if (keys.length > 600) {
    keys.sort((a, b) => (store.playStats[a].lastAt || 0) - (store.playStats[b].lastAt || 0));
    for (const k of keys.slice(0, keys.length - 500)) delete store.playStats[k];
  }
  saveStore();
  return { ok: true };
});

// ---------- 下载队列 ----------
function getDownloadDir() {
  if (store.settings.downloadDir) return store.settings.downloadDir;
  if (HAS_DATA_DRIVE) return path.join(DATA_ROOT, '下载');
  return path.join(app.getPath('music'), '拾音');
}

ipcMain.handle('download:enqueue', async (e, { track, url }) => {
  const localPath = mediaCache.findAudio(mediaCache.keyFor(track));
  if (!url && !localPath) return { ok: false, error: '无下载链接' };
  const dir = getDownloadDir();
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch {}
  let lyric = '';
  try {
    const r = await fetchLyricWithFallback(track);
    lyric = r.lyric || '';
  } catch {}
  const item = dlManager.enqueue({
    track,
    url,
    dir,
    lyric,
    cover: track.cover || '',
    localPath: localPath ? localPath.path : null,
    coverPath: mediaCache.findCover(track.cover),
  });
  return { ok: !!item, id: item && item.id, dir };
});

ipcMain.handle('download:list', () => dlManager.list());
ipcMain.handle('download:cancel', (e, id) => dlManager.cancel(id));
ipcMain.handle('download:retry', (e, id) => dlManager.retry(id));
ipcMain.handle('download:clearFinished', () => dlManager.clearFinished());
ipcMain.handle('download:info', () => ({ dir: getDownloadDir() }));
ipcMain.handle('download:openDir', async () => {
  const dir = getDownloadDir();
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch {}
  return shell.openPath(dir);
});
ipcMain.handle('download:showItem', (e, p) => {
  if (p && fs.existsSync(p)) shell.showItemInFolder(p);
  return true;
});
ipcMain.handle('download:chooseDir', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: '选择下载目录',
    properties: ['openDirectory', 'createDirectory'],
  });
  if (r.canceled || !r.filePaths.length) return { ok: false };
  store.settings.downloadDir = r.filePaths[0];
  saveStore();
  return { ok: true, dir: r.filePaths[0] };
});

// ---------- 存储 ----------
ipcMain.handle('store:get', () => store);
ipcMain.handle('store:set', (e, { key, value }) => {
  if (key === 'settings' && value && typeof value === 'object') {
    // 渲染层只上报它自己维护的字段，主进程维护的目录/上限等不能被覆盖掉
    store.settings = { ...store.settings, ...value };
  } else {
    store[key] = value;
  }
  saveStore();
  return true;
});

// ---------- 播放缓存 ----------
ipcMain.handle('cache:info', () => mediaCache.info());
ipcMain.handle('cache:clear', () => mediaCache.clear());
ipcMain.handle('cache:invalidate', (e, key) => mediaCache.invalidate(key));
ipcMain.handle('cache:openDir', async () => {
  const dir = getCacheDir();
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch {}
  return shell.openPath(dir);
});
ipcMain.handle('cache:chooseDir', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: '选择播放缓存目录',
    defaultPath: getCacheDir(),
    properties: ['openDirectory', 'createDirectory'],
  });
  if (r.canceled || !r.filePaths.length) return { ok: false };
  store.settings.cacheDir = r.filePaths[0];
  saveStore();
  mediaCache.setRoot(store.settings.cacheDir, store.settings.cacheLimitMB);
  return { ok: true, dir: store.settings.cacheDir };
});
ipcMain.handle('cache:setLimit', (e, mb) => {
  const n = Math.max(0, Math.round(Number(mb) || 0));
  store.settings.cacheLimitMB = n;
  saveStore();
  mediaCache.setLimit(n);
  return { ok: true, limitMB: n };
});

// ---------- 壁纸 ----------
ipcMain.handle('wallpaper:list', (e, opts) => {
  try {
    const base = wallpapers.list(opts || {});
    const locals = (store.settings.customWallpapers || [])
      .map((p) => wallpapers.uploadedEntry(p))
      .filter(Boolean);
    const seen = new Set(base.wallpapers.map((w) => w.id));
    const items = [...locals.filter((w) => !seen.has(w.id)), ...base.wallpapers];
    return {
      ...base,
      wallpapers: items,
      counts: { ...base.counts, local: locals.length },
    };
  } catch (err) {
    console.error('wallpaper scan failed:', err.message);
    return { wallpapers: [], counts: { we: 0, desktop: 0, builtin: 0, local: 0 }, engineFound: false, error: err.message };
  }
});
ipcMain.handle('wallpaper:palette', (e, filePath) => wallpapers.paletteFor(filePath));
ipcMain.handle('wallpaper:chooseFile', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: '添加本地壁纸',
    properties: ['openFile'],
    filters: [
      { name: '图片或视频', extensions: ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'mp4', 'webm', 'mov', 'mkv'] },
    ],
  });
  if (r.canceled || !r.filePaths.length) return { ok: false };
  const item = wallpapers.uploadedEntry(r.filePaths[0]);
  if (!item) return { ok: false, error: '不支持的文件格式' };
  const list = Array.isArray(store.settings.customWallpapers) ? store.settings.customWallpapers : [];
  if (!list.includes(item.path)) {
    list.push(item.path);
    store.settings.customWallpapers = list;
    saveStore();
  }
  const pal = item.type === 'image' ? wallpapers.paletteFor(item.path) : null;
  return { ok: true, item, palette: pal };
});

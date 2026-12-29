'use strict';
// 壁纸来源：Wallpaper Engine（Steam 创意工坊 + 本地工程）、Windows 当前桌面壁纸、内置壁纸
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { nativeImage } = require('electron');
const { pathToFileURL } = require('url');

const WORKSHOP_ID = '431960';
const IMAGE_EXT = /\.(jpe?g|png|webp|gif|bmp)$/i;
const VIDEO_EXT = /\.(mp4|webm|mov|mkv)$/i;
const hash = (s) => crypto.createHash('sha1').update(String(s)).digest('hex').slice(0, 12);
const isFile = (p) => {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
};

function regValue(root, name) {
  try {
    const out = execFileSync('reg.exe', ['query', root, '/v', name], { encoding: 'utf8', windowsHide: true });
    for (const line of String(out).split(/\r?\n/)) {
      if (!line.includes(name)) continue;
      const parts = line.split(/\s+REG_\w+\s+/);
      if (parts.length > 1) return parts.slice(1).join(' ').trim();
    }
  } catch {}
  return '';
}

function expandEnv(p) {
  return String(p || '')
    .replace(/^"|"$/g, '')
    .replace(/%([^%]+)%/g, (m, name) => process.env[name] || m);
}

function steamRoots() {
  const roots = new Set();
  const candidates = [
    regValue('HKCU\\Software\\Valve\\Steam', 'SteamPath'),
    regValue('HKLM\\SOFTWARE\\WOW6432Node\\Valve\\Steam', 'InstallPath'),
    regValue('HKLM\\SOFTWARE\\Valve\\Steam', 'InstallPath'),
    'C:\\Program Files (x86)\\Steam',
    'C:\\Program Files\\Steam',
    'D:\\Steam',
    'D:\\SteamLibrary',
    'E:\\Steam',
    'E:\\SteamLibrary',
    'F:\\Steam',
    'G:\\Steam',
  ];
  for (const raw of candidates) {
    const p = expandEnv(raw).replace(/\//g, '\\');
    if (p && fs.existsSync(p)) roots.add(path.resolve(p));
  }
  return [...roots];
}

function libraryRoots(steam) {
  const roots = new Set([steam]);
  const vdf = path.join(steam, 'steamapps', 'libraryfolders.vdf');
  try {
    const text = fs.readFileSync(vdf, 'utf8');
    for (const m of text.matchAll(/"path"\s+"([^"]+)"/gi)) {
      const p = m[1].replace(/\\\\/g, '\\');
      if (p && fs.existsSync(p)) roots.add(path.resolve(p));
    }
  } catch {}
  return [...roots];
}

function readProject(dir, source, subtypeHint) {
  const pj = path.join(dir, 'project.json');
  let p;
  try {
    p = JSON.parse(fs.readFileSync(pj, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }
  const type = String(p.type || subtypeHint || '').toLowerCase();
  if (type === 'application') return null;
  const filePath = p.file ? path.join(dir, String(p.file)) : null;
  const previewPath = p.preview ? path.join(dir, String(p.preview)) : null;
  const fileOk = filePath && isFile(filePath);
  const previewOk = previewPath && isFile(previewPath);
  let src = null;
  let kind = null;
  let thumb = null;
  if (type === 'video' && fileOk && VIDEO_EXT.test(filePath)) {
    src = filePath;
    kind = 'video';
    thumb = previewOk && IMAGE_EXT.test(previewPath) ? previewPath : null;
  } else if (fileOk && IMAGE_EXT.test(filePath) && ['picture', 'image', 'img'].includes(type)) {
    src = filePath;
    kind = 'image';
    thumb = previewOk && IMAGE_EXT.test(previewPath) ? previewPath : filePath;
  } else if (previewOk && IMAGE_EXT.test(previewPath)) {
    // 场景 / 网页 / 视频缺文件：用预览图作为静态壁纸
    src = previewPath;
    kind = 'image';
    thumb = previewPath;
  }
  if (!src) return null;
  const title = String(p.title || path.basename(dir)).replace(/\s+/g, ' ').trim() || path.basename(dir);
  return {
    id: 'we:' + hash(src),
    title,
    subtitle: type,
    type: kind,
    source,
    path: src,
    url: pathToFileURL(src).href,
    thumbPath: thumb,
    thumbUrl: thumb ? pathToFileURL(thumb).href : '',
  };
}

function scanProjectDir(dir, source, out, seen) {
  const item = readProject(dir, source);
  if (!item) return;
  const dedupe = item.path.toLowerCase();
  if (seen.has(dedupe)) return;
  seen.add(dedupe);
  try {
    item.addedAt = fs.statSync(path.join(dir, 'project.json')).mtimeMs;
  } catch {
    item.addedAt = 0;
  }
  out.push(item);
}

function collectWallpaperEngine(out, seen) {
  let engine = 0;
  for (const steam of steamRoots()) {
    for (const lib of libraryRoots(steam)) {
      const workshop = path.join(lib, 'steamapps', 'workshop', 'content', WORKSHOP_ID);
      try {
        for (const id of fs.readdirSync(workshop)) {
          const dir = path.join(workshop, id);
          try {
            if (!fs.statSync(dir).isDirectory()) continue;
          } catch {
            continue;
          }
          if (isFile(path.join(dir, 'project.json'))) {
            scanProjectDir(dir, 'we', out, seen);
            engine += 1;
          }
        }
      } catch {}
      const projects = path.join(lib, 'steamapps', 'common', 'wallpaper_engine', 'projects');
      for (const sub of ['myprojects', 'defaultprojects']) {
        const base = path.join(projects, sub);
        try {
          for (const name of fs.readdirSync(base)) {
            const dir = path.join(base, name);
            try {
              if (!fs.statSync(dir).isDirectory()) continue;
            } catch {
              continue;
            }
            if (isFile(path.join(dir, 'project.json'))) {
              scanProjectDir(dir, 'we', out, seen);
              engine += 1;
            }
          }
        } catch {}
      }
    }
  }
  return engine;
}

function desktopWallpaper() {
  let p = expandEnv(regValue('HKCU\\Control Panel\\Desktop', 'Wallpaper'));
  if (p && isFile(p) && IMAGE_EXT.test(p)) {
    return {
      id: 'desktop:' + hash(p),
      title: path.basename(p),
      subtitle: 'desktop',
      type: 'image',
      source: 'desktop',
      path: p,
      url: pathToFileURL(p).href,
      thumbPath: p,
      thumbUrl: pathToFileURL(p).href,
    };
  }
  const trans = path.join(process.env.APPDATA || '', 'Microsoft', 'Windows', 'Themes', 'TranscodedWallpaper');
  if (isFile(trans)) {
    return {
      id: 'desktop:current',
      title: '当前桌面壁纸',
      subtitle: 'desktop',
      type: 'image',
      source: 'desktop',
      path: trans,
      url: pathToFileURL(trans).href,
      thumbPath: trans,
      thumbUrl: pathToFileURL(trans).href,
    };
  }
  return null;
}

function builtinWallpapers() {
  const out = [];
  const base = path.join(__dirname, 'assets', 'wallpapers');
  let manifest = [];
  try {
    manifest = JSON.parse(fs.readFileSync(path.join(base, 'manifest.json'), 'utf8'));
  } catch {}
  for (const it of manifest) {
    const p = path.join(base, it.file);
    if (!isFile(p)) continue;
    const thumb = it.thumb ? path.join(base, it.thumb) : p;
    out.push({
      id: 'builtin:' + it.id,
      title: it.title,
      subtitle: 'builtin',
      type: 'image',
      source: 'builtin',
      path: p,
      url: pathToFileURL(p).href,
      thumbPath: thumb,
      thumbUrl: pathToFileURL(thumb).href,
    });
  }
  return out;
}

let cache = null;
let cacheAt = 0;

function list({ force = false } = {}) {
  if (!force && cache && Date.now() - cacheAt < 60 * 1000) return cache;
  const seen = new Set();
  const we = [];
  const engine = collectWallpaperEngine(we, seen);
  we.sort((a, b) => b.addedAt - a.addedAt);
  const desktop = desktopWallpaper();
  const builtin = builtinWallpapers();
  const wallpapers = [];
  if (desktop) wallpapers.push(desktop);
  wallpapers.push(...we, ...builtin);
  cache = {
    wallpapers,
    counts: { we: we.length, desktop: desktop ? 1 : 0, builtin: builtin.length },
    engineFound: engine > 0 || we.length > 0,
  };
  cacheAt = Date.now();
  return cache;
}

function uploadedEntry(filePath) {
  if (!isFile(filePath)) return null;
  const isVideo = VIDEO_EXT.test(filePath);
  if (!isVideo && !IMAGE_EXT.test(filePath)) return null;
  return {
    id: 'local:' + hash(filePath),
    title: path.basename(filePath),
    subtitle: isVideo ? 'video' : 'image',
    type: isVideo ? 'video' : 'image',
    source: 'local',
    path: filePath,
    url: pathToFileURL(filePath).href,
    thumbPath: isVideo ? null : filePath,
    thumbUrl: isVideo ? '' : pathToFileURL(filePath).href,
  };
}

/* ---------------- 取色 ---------------- */
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

function rgbToHsl(r, g, b) {
  r /= 255;
  g /= 255;
  b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  let h = 0;
  let s = 0;
  const l = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h /= 6;
  }
  return [h, s, l];
}

function hslToHex(h, s, l) {
  const hue2rgb = (p, q, t) => {
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  let r;
  let g;
  let b;
  if (s === 0) {
    r = g = b = l;
  } else {
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    r = hue2rgb(p, q, h + 1 / 3);
    g = hue2rgb(p, q, h);
    b = hue2rgb(p, q, h - 1 / 3);
  }
  const to = (v) =>
    Math.round(clamp(v, 0, 1) * 255)
      .toString(16)
      .padStart(2, '0');
  return '#' + to(r) + to(g) + to(b);
}

function luminance(hex) {
  const v = hex.replace('#', '');
  const r = parseInt(v.slice(0, 2), 16) / 255;
  const g = parseInt(v.slice(2, 4), 16) / 255;
  const b = parseInt(v.slice(4, 6), 16) / 255;
  const f = (c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

function paletteFor(filePath) {
  try {
    const img = nativeImage.createFromPath(String(filePath || ''));
    if (!img || img.isEmpty()) return null;
    const small = img.resize({ width: 48, height: 48, quality: 'good' });
    const { width, height } = small.getSize();
    if (!width || !height) return null;
    const buf = small.toBitmap(); // BGRA
    const buckets = new Map();
    for (let i = 0; i < buf.length; i += 4) {
      const b = buf[i];
      const g = buf[i + 1];
      const r = buf[i + 2];
      const a = buf[i + 3];
      if (a < 128) continue;
      const [h, s, l] = rgbToHsl(r, g, b);
      if (s < 0.16 || l < 0.1 || l > 0.92) continue;
      const weight = s * (1 - Math.abs(l - 0.56));
      const key = Math.round(h * 12) % 12;
      const cur = buckets.get(key) || { w: 0, r: 0, g: 0, b: 0 };
      cur.w += weight;
      cur.r += r * weight;
      cur.g += g * weight;
      cur.b += b * weight;
      buckets.set(key, cur);
    }
    let best = null;
    for (const v of buckets.values()) {
      if (!best || v.w > best.w) best = v;
    }
    let accent;
    let accentOn;
    if (best && best.w > 0) {
      const avg = [best.r / best.w, best.g / best.w, best.b / best.w];
      const [h, s] = rgbToHsl(avg[0], avg[1], avg[2]);
      accent = hslToHex(h, clamp(s, 0.45, 0.72), 0.63);
      accentOn = luminance(accent) > 0.35 ? '#101320' : '#ffffff';
    } else {
      accent = '#7f9bff';
      accentOn = '#101320';
    }
    return { accent, accentOn };
  } catch {
    return null;
  }
}

module.exports = { list, uploadedEntry, paletteFor };

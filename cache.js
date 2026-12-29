'use strict';
// 播放媒体缓存（主进程）：在线播放的音频与封面落到缓存目录，和「下载」彻底分开
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { net } = require('electron');
const { pathToFileURL } = require('url');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const AUDIO_EXTS = ['.mp3', '.m4a', '.flac', '.aac', '.ogg', '.wav', '.mp4'];
const CONTENT_EXT = {
  'audio/mpeg': '.mp3',
  'audio/mp3': '.mp3',
  'audio/mp4': '.m4a',
  'audio/x-m4a': '.m4a',
  'audio/flac': '.flac',
  'audio/x-flac': '.flac',
  'audio/aac': '.aac',
  'audio/ogg': '.ogg',
  'audio/wav': '.wav',
  'audio/x-wav': '.wav',
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
};

const sha1 = (s) => crypto.createHash('sha1').update(String(s)).digest('hex');
const urlExt = (url) => {
  try {
    const clean = new URL(url).pathname;
    const m = /\.([a-z0-9]{2,5})$/i.exec(clean);
    if (m) {
      const ext = '.' + m[1].toLowerCase();
      if (AUDIO_EXTS.includes(ext) || ['.jpg', '.jpeg', '.png', '.webp', '.gif'].includes(ext)) return ext;
    }
  } catch {}
  return '';
};

class MediaCache {
  constructor() {
    this.root = null;
    this.audioDir = null;
    this.coverDir = null;
    this.limitMB = 2048;
    this.inflight = new Map();
  }

  setRoot(root, limitMB) {
    this.root = root;
    this.audioDir = path.join(root, 'audio');
    this.coverDir = path.join(root, 'covers');
    if (Number.isFinite(limitMB) && limitMB >= 0) this.limitMB = limitMB;
    for (const d of [this.audioDir, this.coverDir]) {
      try {
        fs.mkdirSync(d, { recursive: true });
      } catch (e) {
        console.error('cache dir failed:', e.message);
      }
    }
  }

  setLimit(mb) {
    this.limitMB = Number(mb) || 0;
    this.enforceLimit();
  }

  keyFor(track) {
    if (!track) return '';
    if (track.__cacheKey) return String(track.__cacheKey);
    const id = `${track.platform || ''}:${track.id || ''}:${track.title || ''}:${track.artist || ''}`;
    return sha1(id).slice(0, 24);
  }

  findAudio(key) {
    if (!key || !this.audioDir) return null;
    for (const ext of AUDIO_EXTS) {
      const p = path.join(this.audioDir, key + ext);
      try {
        const st = fs.statSync(p);
        if (st.size > 10 * 1024) return { path: p, size: st.size };
      } catch {}
    }
    return null;
  }

  async ensureAudio(track, url, meta) {
    const key = this.keyFor(track);
    if (!key || !url || !this.audioDir) return null;
    const hit = this.findAudio(key);
    if (hit) return pathToFileURL(hit.path).href;
    if (this.inflight.has(key)) return this.inflight.get(key).catch(() => null);

    const job = this.downloadAudio(key, url, meta)
      .catch((e) => {
        console.warn('cache audio failed:', e.message);
        return null;
      })
      .finally(() => this.inflight.delete(key));
    this.inflight.set(key, job);
    const href = await job;
    return href;
  }

  readMeta(key) {
    if (!key || !this.audioDir) return null;
    try {
      return JSON.parse(fs.readFileSync(path.join(this.audioDir, key + '.json'), 'utf8'));
    } catch {
      return null;
    }
  }

  async downloadAudio(key, url, meta) {
    const res = await net.fetch(url, { headers: { 'User-Agent': UA }, redirect: 'follow' });
    if (!res.ok && res.status !== 206) throw new Error('HTTP ' + res.status);
    const ct = String(res.headers.get('content-type') || '').toLowerCase();
    if (ct.includes('text/html') || ct.includes('application/json')) throw new Error('非音频响应：' + ct);
    const ext = CONTENT_EXT[ct.split(';')[0].trim()] || urlExt(url) || '.mp3';
    const finalPath = path.join(this.audioDir, key + ext);
    const tmp = finalPath + '.part';
    const sink = fs.createWriteStream(tmp);
    let received = 0;
    try {
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        await new Promise((resolve, reject) => sink.write(Buffer.from(value), (err) => (err ? reject(err) : resolve())));
        received += value.length;
      }
      await new Promise((r) => sink.end(r));
      if (received < 10 * 1024) throw new Error('缓存文件过小');
      fs.renameSync(tmp, finalPath);
      if (meta) {
        try {
          fs.writeFileSync(path.join(this.audioDir, key + '.json'), JSON.stringify({ ...meta, cachedAt: Date.now() }), 'utf8');
        } catch {}
      }
    } catch (e) {
      try {
        sink.destroy();
      } catch {}
      try {
        fs.unlinkSync(tmp);
      } catch {}
      throw e;
    }
    this.enforceLimit(finalPath);
    return pathToFileURL(finalPath).href;
  }

  async ensureCover(url) {
    if (!url || !/^https?:/i.test(url) || !this.coverDir) return null;
    const key = sha1(url).slice(0, 24);
    const hit = this.findCover(url);
    if (hit) return pathToFileURL(hit).href;
    if (this.inflight.has('cover:' + key)) return this.inflight.get('cover:' + key).catch(() => null);
    const job = this.downloadCover(key, url)
      .catch(() => null)
      .finally(() => this.inflight.delete('cover:' + key));
    this.inflight.set('cover:' + key, job);
    return job;
  }

  findCover(url) {
    if (!url || !/^https?:/i.test(url) || !this.coverDir) return null;
    const key = sha1(url).slice(0, 24);
    const ext0 = urlExt(url);
    const candidates = ext0 ? [ext0, ...['.jpg', '.png', '.webp', '.gif'].filter((e) => e !== ext0)] : ['.jpg', '.png', '.webp', '.gif'];
    for (const ext of candidates) {
      const p = path.join(this.coverDir, key + ext);
      try {
        if (fs.statSync(p).size > 512) return p;
      } catch {}
    }
    return null;
  }

  async downloadCover(key, url) {
    const res = await net.fetch(url, { headers: { 'User-Agent': UA }, redirect: 'follow' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const ct = String(res.headers.get('content-type') || '').toLowerCase();
    if (!ct.startsWith('image/')) throw new Error('非图片响应');
    const ext = CONTENT_EXT[ct.split(';')[0].trim()] || urlExt(url) || '.jpg';
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length < 512) throw new Error('图片过小');
    const finalPath = path.join(this.coverDir, key + ext);
    fs.writeFileSync(finalPath, buf);
    return pathToFileURL(finalPath).href;
  }

  invalidate(trackOrKey) {
    const key = typeof trackOrKey === 'string' ? trackOrKey : this.keyFor(trackOrKey);
    if (!key || !this.audioDir) return false;
    let removed = false;
    for (const ext of [...AUDIO_EXTS, '.json']) {
      try {
        fs.unlinkSync(path.join(this.audioDir, key + ext));
        removed = true;
      } catch {}
    }
    return removed;
  }

  dirSize(dir, exts) {
    let count = 0;
    let bytes = 0;
    try {
      for (const name of fs.readdirSync(dir)) {
        const lower = name.toLowerCase();
        if (exts && !exts.some((e) => lower.endsWith(e))) continue;
        try {
          const st = fs.statSync(path.join(dir, name));
          if (st.isFile()) {
            count += 1;
            bytes += st.size;
          }
        } catch {}
      }
    } catch {}
    return { count, bytes };
  }

  info() {
    const audio = this.dirSize(this.audioDir, AUDIO_EXTS);
    const covers = this.dirSize(this.coverDir, ['.jpg', '.jpeg', '.png', '.webp', '.gif']);
    return {
      dir: this.root,
      audioCount: audio.count,
      audioBytes: audio.bytes,
      coverCount: covers.count,
      coverBytes: covers.bytes,
      totalBytes: audio.bytes + covers.bytes,
      limitMB: this.limitMB,
    };
  }

  clear() {
    let removed = 0;
    let bytes = 0;
    for (const dir of [this.audioDir, this.coverDir]) {
      try {
        for (const name of fs.readdirSync(dir)) {
          const p = path.join(dir, name);
          try {
            const st = fs.statSync(p);
            if (st.isFile()) {
              fs.unlinkSync(p);
              removed += 1;
              bytes += st.size;
            }
          } catch {}
        }
      } catch {}
    }
    return { removed, bytes };
  }

  enforceLimit(keepPath) {
    if (!this.limitMB || !this.audioDir) return;
    const limit = this.limitMB * 1024 * 1024;
    let files = [];
    let total = 0;
    try {
      for (const name of fs.readdirSync(this.audioDir)) {
        const p = path.join(this.audioDir, name);
        try {
          if (name.endsWith('.part') || name.endsWith('.json')) continue;
          const st = fs.statSync(p);
          if (!st.isFile()) continue;
          files.push({ p, size: st.size, mtime: st.mtimeMs });
          total += st.size;
        } catch {}
      }
    } catch {
      return;
    }
    if (total <= limit) return;
    files.sort((a, b) => a.mtime - b.mtime);
    for (const f of files) {
      if (total <= limit * 0.9) break;
      if (keepPath && path.resolve(f.p) === path.resolve(keepPath)) continue;
      try {
        fs.unlinkSync(f.p);
        total -= f.size;
      } catch {}
    }
  }
}

module.exports = new MediaCache();

'use strict';
// 咪咕音乐
const { fetchJson } = require('./http');

async function search(keyword, page = 1, pageSize = 30) {
  const url =
    `https://pd.musicapp.migu.cn/MIGUM3.0/v1.0/content/search_all.do?text=${encodeURIComponent(keyword)}` +
    `&pageNo=${page}&pageSize=${pageSize}&searchSwitch=${encodeURIComponent('{song:1}')}`;
  const json = await fetchJson(url);
  const result = (json.songResultData && json.songResultData.result) || [];
  const total = (json.songResultData && json.songResultData.totalCount) || result.length;
  const tracks = result.map((s) => ({
    platform: 'migu',
    id: s.copyrightId || s.contentId || '',
    copyrightId: s.copyrightId || '',
    contentId: s.contentId || s.content_id || '',
    songId: s.songId || '',
    albumId: s.albumId || (s.albums && s.albums[0] && s.albums[0].id) || '',
    title: s.name || s.songName || '',
    artist: (s.singers || s.artists || []).map((a) => a.name).join(' / '),
    album: s.album || (s.albums && s.albums[0] && s.albums[0].name) || '',
    durationMs: parseDur(s.duration || s.length || (s.tones && s.tones[0] && s.tones[0].duration)),
    cover: (s.imgItems && s.imgItems[0] && s.imgItems[0].img) || '',
    vip: s.payInfo ? true : false,
  }));
  return { tracks, total };
}

function parseDur(d) {
  const n = Number(d);
  if (!n) return 0;
  // 咪咕可能是秒或毫秒，按量级判断
  return n < 10000 ? n * 1000 : n;
}

// 播放直链：安卓端 listen-url 接口（HQ 优先，PQ 兜底），参考 music-lib 的公开实现
const MIGU_LISTEN_URL = 'https://c.musicapp.migu.cn/MIGUM2.0/v2.1/content/listen-url';
const MIGU_HEADERS = {
  'User-Agent': 'Android_migu/7.41.13 okhttp/3.12.13',
  channel: '0146832',
  version: '7.41.13',
  Referer: 'https://music.migu.cn/',
};
async function fetchListenUrl(track, toneFlag) {
  const cid = track.copyrightId || track.id;
  const params = new URLSearchParams({
    netType: '01',
    resourceType: '2',
    contentId: track.contentId || '',
    toneFlag,
    copyrightId: cid,
  });
  if (track.songId) params.set('songId', track.songId);
  if (track.albumId) params.set('albumId', track.albumId);
  const json = await fetchJson(`${MIGU_LISTEN_URL}?${params}`, { headers: MIGU_HEADERS });
  const url = json && json.data && json.data.url;
  if (!url) {
    const msg = (json.data && json.data.dialogInfo && json.data.dialogInfo.text) || json.info || '';
    throw new Error(msg || 'empty url');
  }
  return normalizeMiguUrl(url);
}

function normalizeMiguUrl(raw) {
  raw = String(raw).trim();
  if (raw.startsWith('//')) return 'https:' + raw;
  if (raw.startsWith('ftp://218.200.160.122:21/')) {
    return 'https://freetyst.nf.migu.cn/' + raw.slice('ftp://218.200.160.122:21/'.length);
  }
  return raw;
}

async function resolveUrl(track) {
  // 无损优先（SQ flac）→ 320k → 128k（借鉴 music-dl 音质策略）
  for (const tone of ['SQ', 'HQ', 'PQ', 'LQ']) {
    try {
      const url = await fetchListenUrl(track, tone);
      if (url) return { url, size: 0 };
    } catch {
      /* 尝试更低音质 */
    }
  }
  return { url: null, size: 0 };
}

// ---------- 排行榜 ----------
const MIGU_RANK_INDEX = 'https://app.u.nf.migu.cn/bmw/rank/rank-index/v2.0';
const MIGU_RANK_INDEX_PC = 'https://app.c.nf.migu.cn/pc/bmw/rank/rank-index/v1.0';
const MIGU_RANK_INFO = 'https://app.c.nf.migu.cn/bmw/rank/rank-info/v1.0';
const MIGU_RANK_HEADERS = { Referer: 'https://music.migu.cn/' };

async function chartList() {
  let lastErr = null;
  for (const url of [MIGU_RANK_INDEX, MIGU_RANK_INDEX_PC]) {
    try {
      const json = await fetchJson(url, { headers: MIGU_RANK_HEADERS, timeoutMs: 12000 });
      if (json.code !== '000000' || !json.data) continue;
      const seen = new Set();
      const charts = [];
      for (const g of json.data.contents || []) {
        const group = g.style || '咪咕榜单';
        for (const c of g.contents || []) {
          const id = String(c.rankId || '');
          if (!id || !c.rankName || seen.has(id)) continue;
          seen.add(id);
          charts.push({
            id,
            name: c.rankName,
            cover: c.imageUrl || '',
            description: '咪咕音乐 · ' + group,
            updateFrequency: '',
            trackCount: 0,
            group,
          });
        }
      }
      if (charts.length) return { charts };
      lastErr = new Error('咪咕榜单目录为空');
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error('咪咕榜单目录不可用');
}

async function chartSongs(chartId, limit = 100) {
  const max = Math.min(Math.max(Number(limit) || 100, 1), 300);
  const pages = Math.max(1, Math.ceil(max / 50));
  const tracks = [];
  let meta = {};
  for (let pageNo = 1; pageNo <= pages; pageNo++) {
    const json = await fetchJson(
      `${MIGU_RANK_INFO}?pageNo=${pageNo}&rankId=${encodeURIComponent(chartId)}`,
      { headers: MIGU_RANK_HEADERS, timeoutMs: 12000 }
    );
    if (json.code !== '000000') break;
    const d = json.data || {};
    meta = {
      name: d.title || meta.name || '',
      description: d.desc || meta.description || '',
      updateFrequency: d.updateTime || meta.updateFrequency || '',
      trackCount: Number(d.totalCount) || meta.trackCount || 0,
    };
    let added = 0;
    for (const item of d.contents || []) {
      let sd = {};
      try {
        sd = JSON.parse(item.songData || '{}');
      } catch {
        sd = {};
      }
      const title = sd.songName || item.txt || '';
      const artist =
        (sd.singerList || []).map((a) => a.name).filter(Boolean).join(' / ') || item.txt2 || '';
      const copyrightId = item.copyrightId || sd.copyrightId || '';
      const contentId = item.contentId || sd.contentId || '';
      if (!title || !artist || !copyrightId) continue;
      tracks.push({
        platform: 'migu',
        id: String(copyrightId),
        copyrightId: String(copyrightId),
        contentId: String(contentId),
        songId: String(sd.songId || item.songId || ''),
        albumId: String(sd.albumId || ''),
        title,
        artist,
        album: sd.album || '',
        durationMs: parseDur(sd.duration),
        cover: item.img || sd.img1 || sd.img2 || '',
        vip: !!item.vip,
      });
      added++;
      if (tracks.length >= max) break;
    }
    if (!added || tracks.length >= max) break;
  }
  return {
    chart: {
      id: String(chartId),
      name: meta.name || '',
      cover: '',
      description: meta.description || '',
      updateFrequency: meta.updateFrequency || '',
      trackCount: meta.trackCount || tracks.length,
    },
    tracks,
  };
}

async function lyric(track) {
  try {
    const json = await fetchJson(
      `https://c.musicapp.migu.cn/MIGUM2.0/v1.0/content/lyric.do?copyrightId=${track.copyrightId || track.id}`
    );
    const raw = json.wapLyric || json.lyric || '';
    if (!raw) return { lyric: '', trans: '' };
    const text = Buffer.from(raw, 'base64').toString('utf-8');
    return { lyric: text.includes('[') ? text : '', trans: '' };
  } catch {
    return { lyric: '', trans: '' };
  }
}

module.exports = { search, resolveUrl, lyric, chartList, chartSongs };

'use strict';
// 网易云音乐（weapi 加密算法为社区公开方案，参考开源项目 musicn）
const { fetchJson } = require('./http');
const { createCipheriv, publicEncrypt, randomBytes, constants } = require('node:crypto');

const UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/60.0.3112.90 Safari/537.36';
const UA_HEADERS = { 'User-Agent': UA };

// ---- weapi 加密（公开算法）----
const IV = Buffer.from('0102030405060708');
const PRESET_KEY = Buffer.from('0CoJUm6Qyw8W8jud');
const BASE62 = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const PUBLIC_KEY =
  '-----BEGIN PUBLIC KEY-----\nMIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQDgtQn2JZ34ZC28NWYpAUd98iZ37BUrX/aKzmFbt7clFSs6sXqHauqKWqdtLkF2KexO40H1YTX8z2lSgBBOAxLsvaklV8k4cBFK9snQXE9/DDaFt6Rr7iVZMldczhC0JNgTz+SHXT6CBHuX3e9SdB1Ua44oncaTWz7OBGLbCiK45wIDAQAB\n-----END PUBLIC KEY-----';

const aesCbc = (buf, key) => {
  const c = createCipheriv('aes-128-cbc', key, IV);
  return Buffer.concat([c.update(buf), c.final()]);
};

function weapi(obj) {
  const text = JSON.stringify(obj);
  const secret = randomBytes(16).map((n) => BASE62.charCodeAt(n % 62));
  const params = aesCbc(Buffer.from(aesCbc(Buffer.from(text), PRESET_KEY).toString('base64')), secret).toString('base64');
  const padded = Buffer.concat([Buffer.alloc(128 - secret.length), secret]);
  const encSecKey = publicEncrypt({ key: PUBLIC_KEY, padding: constants.RSA_NO_PADDING }, padded.reverse()).toString('hex');
  return { params, encSecKey };
}

const https = (u) => (u && u.startsWith('http://') ? 'https://' + u.slice(7) : u || '');

async function search(keyword, page = 1, pageSize = 30) {
  // 匿名搜索接口；相关度由渲染层 relevanceSort 兜底
  const offset = (page - 1) * pageSize;
  // 旧版 /web 接口会触发“操作频繁”风控；不带 /web 的同一接口稳定得多
  const url =
    `https://music.163.com/api/search/get?s=${encodeURIComponent(keyword)}` +
    `&type=1&limit=${pageSize}&offset=${offset}`;
  const json = await fetchJson(url, { headers: { Referer: 'https://music.163.com' } });
  const songs = (json.result && json.result.songs) || [];
  const total = (json.result && json.result.songCount) || songs.length;

  // 批量补封面（album.picUrl）
  let coverMap = {};
  if (songs.length) {
    try {
      const ids = songs.map((s) => s.id).filter(Boolean);
      const dUrl =
        `https://music.163.com/api/song/detail/?id=${songs[0].id}` +
        `&ids=${encodeURIComponent(JSON.stringify(ids))}`;
      const detail = await fetchJson(dUrl, { headers: { Referer: 'https://music.163.com' } });
      coverMap = Object.fromEntries(
        (detail.songs || []).map((s) => [s.id, (s.album && s.album.picUrl) || ''])
      );
    } catch {
      coverMap = {};
    }
  }

  const tracks = songs.map((s) => ({
    platform: 'netease',
    id: String(s.id),
    title: s.name,
    artist: (s.artists || []).map((a) => a.name).join(' / '),
    artistIds: (s.artists || []).map((a) => a.id).filter(Boolean),
    album: (s.album && s.album.name) || '',
    albumId: (s.album && s.album.id) || '',
    durationMs: Number(s.duration) || 0,
    cover: https(coverMap[s.id] || (s.album && s.album.picUrl) || ''),
    vip: s.fee === 1,
  }));
  return { tracks, total };
}

// ---------- 排行榜 ----------
const REFERER = { Referer: 'https://music.163.com' };

function trackFrom(s) {
  const artists = s.artists || s.ar || [];
  const album = s.album || s.al || null;
  return {
    platform: 'netease',
    id: String(s.id),
    title: s.name || '',
    artist: artists.map((a) => a.name).join(' / '),
    artistIds: artists.map((a) => a.id).filter(Boolean),
    album: (album && album.name) || '',
    albumId: (album && album.id) || '',
    durationMs: Number(s.duration || s.dt) || 0,
    cover: https((album && album.picUrl) || ''),
    vip: s.fee === 1,
    fee: s.fee,
    popularity: Number(s.popularity || s.pop) || 0,
  };
}

async function chartList() {
  const json = await fetchJson('https://music.163.com/api/toplist/detail', { headers: REFERER });
  const charts = (json.list || [])
    .filter((c) => c.id && c.name)
    .map((c) => ({
      id: String(c.id),
      name: c.name,
      cover: https(c.coverImgUrl),
      description: c.description || '',
      updateFrequency: c.updateFrequency || '',
      trackCount: Number(c.trackCount) || 0,
      playCount: Number(c.playCount) || 0,
      group: neteaseChartGroup(c.name),
    }));
  return { charts };
}

function neteaseChartGroup(name) {
  const n = String(name || '');
  if (/^(飙升榜|新歌榜|原创榜|热歌榜)$/.test(n)) return '官方榜单';
  if (/说唱|摇滚|民谣|电音|国风|ACG|古典|R&B|慢摇|BEAT/i.test(n)) return '风格榜单';
  if (/欧美|日语|韩语|俄语|越南语|泰语|粤语/i.test(n)) return '语言/地区';
  if (/Billboard|Oricon|UK|NRJ|俄罗斯|Beatport/i.test(n)) return '全球榜单';
  return '其他榜单';
}

async function chartSongs(chartId, limit = 100) {
  const json = await fetchJson(
    `https://music.163.com/api/playlist/detail?id=${encodeURIComponent(chartId)}`,
    { headers: REFERER }
  );
  const r = json.result || {};
  const tracks = (r.tracks || []).slice(0, limit).map(trackFrom);
  return {
    chart: {
      id: String(chartId),
      name: r.name || '',
      cover: https(r.coverImgUrl),
      description: r.description || '',
      updateFrequency: r.updateFrequency || '',
      trackCount: Number(r.trackCount) || tracks.length,
    },
    tracks,
  };
}

// ---------- 歌手 / 相似歌曲（每日推荐用） ----------
async function searchArtists(name, limit = 5) {
  const json = await fetchJson(
    `https://music.163.com/api/search/get?s=${encodeURIComponent(name)}&type=100&limit=${limit}&offset=0`,
    { headers: REFERER }
  );
  const artists = (json.result && json.result.artists) || [];
  return artists.map((a) => ({
    id: String(a.id),
    name: a.name,
    albumSize: Number(a.albumSize) || 0,
    musicSize: Number(a.musicSize) || 0,
  }));
}

async function artistInfo(artistId) {
  const json = await fetchJson(`https://music.163.com/api/v1/artist/${artistId}`, { headers: REFERER });
  const artist = json.artist || {};
  return {
    id: String(artist.id || artistId),
    name: artist.name || '',
    briefDesc: artist.briefDesc || '',
    musicSize: Number(artist.musicSize) || 0,
    albumSize: Number(artist.albumSize) || 0,
    hotSongs: (json.hotSongs || []).map(trackFrom),
  };
}

async function artistSongs(artistId, limit = 50, offset = 0) {
  const json = await fetchJson(
    `https://music.163.com/api/v1/artist/songs?id=${artistId}&limit=${limit}&offset=${offset}`,
    { headers: REFERER }
  );
  return (json.songs || []).map(trackFrom);
}

async function similarSongs(songId, limit = 40, offset = 0) {
  const json = await fetchJson(
    `https://music.163.com/api/discovery/simiSong?songid=${encodeURIComponent(songId)}&limit=${limit}&offset=${offset}`,
    { headers: REFERER }
  );
  return (json.songs || []).map(trackFrom);
}

// 拿播放直链（匿名可取部分歌曲；VIP/灰色返回 null）
async function resolveUrl(track) {
  const url =
    `https://music.163.com/api/song/enhance/player/url/v1?id=${track.id}` +
    `&ids=[${track.id}]&level=standard&encodeType=mp3`;
  const json = await fetchJson(url, { headers: { Referer: 'https://music.163.com', ...UA_HEADERS } });
  const d = (json.data && json.data[0]) || {};
  if (!d.url || !d.size) return { url: null, size: 0 };
  return { url: d.url, size: d.size };
}

async function lyric(track) {
  const json = await fetchJson(
    `https://music.163.com/api/song/lyric?id=${track.id}&lv=1&kv=1&tv=-1`,
    { headers: UA_HEADERS }
  );
  return { lyric: json.lrc && json.lrc.lyric || '', trans: json.tlyric && json.tlyric.lyric || '' };
}

module.exports = {
  search,
  resolveUrl,
  lyric,
  chartList,
  chartSongs,
  searchArtists,
  artistInfo,
  artistSongs,
  similarSongs,
};

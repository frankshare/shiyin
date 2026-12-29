'use strict';
// 酷狗音乐
const { fetchJson, md5 } = require('./http');

async function search(keyword, page = 1, pageSize = 30) {
  if (!keyword) return { tracks: [], total: 0 };
  const url =
    `http://msearchcdn.kugou.com/api/v3/search/song?pagesize=${pageSize}` +
    `&keyword=${encodeURIComponent(keyword)}&page=${page}`;
  const json = await fetchJson(url);
  const info = (json.data && json.data.info) || [];
  const tracks = info.map((s) => {
    const parsed = String(s.filename || '').replace(/、/g, ' / ');
    const idx = parsed.indexOf(' - ');
    const artist = idx > -1 ? parsed.slice(0, idx) : '';
    const title = idx > -1 ? parsed.slice(idx + 3) : parsed;
    return {
      platform: 'kugou',
      id: s.hash,
      hash: s.hash,
      title: title.replace(/\.(mp3|flac|m4a|ape)$/i, ''),
      artist,
      album: s.album_name || '',
      durationMs: (Number(s.duration) || 0) * 1000,
      cover: pickCover(s),
      vip: false,
      // 酷狗会标注语种（国语/粤语/英语/日语/韩语），推荐画像用
      lang: (s.trans_param && s.trans_param.language) || '',
    };
  });
  return { tracks, total: (json.data && json.data.total) || tracks.length };
}

function pickCover(s) {
  return (
    s.sizable_cover ||
    s.album_sizable_cover ||
    s.cover ||
    s.albumcover ||
    ''
  );
}

// 播放直链：getSongInfo → 三种 tracker 变体（参考 music-lib 公开实现）
async function resolveUrl(track) {
  const hash = (track.hash || track.id || '').toUpperCase();
  // 1) m.kugou getSongInfo（部分歌曲返回空 url）
  try {
    const json = await fetchJson(
      `http://m.kugou.com/app/i/getSongInfo.php?cmd=playInfo&hash=${hash}`
    );
    const url = json && json.url;
    if (url && /^https?:\/\//.test(url)) return { url, size: Number(json.fileSize) || 0 };
  } catch {
    /* 落到下一个 */
  }
  // 2) tracker 变体
  const variants = [
    `https://trackercdn.kugou.com/i/v2/?cdnBackup=1&behavior=download&pid=1&cmd=21&appid=1001&hash=${hash}&key=${md5(hash + 'kgcloudv2')}`,
    `http://trackercdnbj.kugou.com/i/v2/?cmd=23&pid=1&behavior=download&hash=${hash}&key=${md5(hash + 'kgcloudv2')}`,
    `http://trackercdn.kugou.com/i/?cmd=4&pid=1&forceDown=0&vip=1&hash=${hash}&key=${md5(hash + 'kgcloud')}`,
  ];
  for (const u of variants) {
    try {
      const json = await fetchJson(u, { timeoutMs: 7000 });
      const list = Array.isArray(json && json.url) ? json.url : json && json.url ? [json.url] : [];
      if (list.length && list[0]) {
        return {
          url: list.find((x) => x.startsWith('https')) || list[0],
          size: Number(json.fileSize) || 0,
        };
      }
    } catch {
      /* 尝试下一个变体 */
    }
  }
  return { url: null, size: 0 };
}

// ---------- 排行榜 ----------
const KUGOU_RANK_BASE = 'http://mobilecdn.kugou.com/api/v3/rank';
const KUGOU_RANK_GROUP = {
  1: '热门榜单',
  2: '语言/地区',
  3: '特色榜单',
  4: '全球榜单',
  5: '风格榜单',
};

const coverUrl = (u, size = 400) =>
  String(u || '')
    .replace('{size}', String(size))
    .replace(/^http:/, 'https:');

async function chartList() {
  const json = await fetchJson(
    `${KUGOU_RANK_BASE}/list?version=9108&plat=0&showtype=2&parentid=0&apiver=2&area_code=1` +
      `&withsong=1&with_res_tag=0&page=1&pagesize=100`,
    { timeoutMs: 12000 }
  );
  if (Number(json.status) !== 1 || Number(json.errcode) !== 0) {
    throw new Error(json.error || '酷狗榜单接口错误');
  }
  const info = (json.data && json.data.info) || [];
  const charts = info
    .filter((x) => x.rankid && x.rankname)
    .map((x) => ({
      id: String(x.rankid),
      name: x.rankname,
      cover: coverUrl(x.img_9 || x.album_img_9 || x.img_cover, 400),
      description: String(x.intro || '').replace(/\s+/g, ' ').trim(),
      updateFrequency: x.update_frequency || '',
      trackCount: Number(x.extra && x.extra.resp && x.extra.resp.all_total) || 0,
      playCount: Number(x.play_times) || 0,
      group: KUGOU_RANK_GROUP[Number(x.classify)] || '其他榜单',
    }));
  return { charts };
}

async function chartSongs(chartId, limit = 100) {
  const pagesize = Math.min(Math.max(Number(limit) || 100, 1), 300);
  const json = await fetchJson(
    `${KUGOU_RANK_BASE}/song?version=9108&plat=0&ranktype=0&area_code=1` +
      `&rankid=${encodeURIComponent(chartId)}&page=1&pagesize=${pagesize}&with_res_tag=0`,
    { timeoutMs: 12000 }
  );
  if (Number(json.status) !== 1 || Number(json.errcode) !== 0) {
    throw new Error(json.error || '酷狗榜单歌曲接口错误');
  }
  const info = (json.data && json.data.info) || [];
  const tracks = info
    .map((s) => {
      const hash = s.hash || s.sqhash || s['320hash'] || s.hash_high || '';
      const filename = String(s.filename || '');
      const idx = filename.indexOf(' - ');
      const title = s.songname || (idx > -1 ? filename.slice(idx + 3) : filename);
      const artist =
        (s.authors || []).map((a) => a.author_name).filter(Boolean).join(' / ') ||
        (idx > -1 ? filename.slice(0, idx) : '');
      return {
        platform: 'kugou',
        id: String(hash),
        hash: String(hash),
        title: String(title || '').replace(/\.(mp3|flac|m4a|ape)$/i, ''),
        artist,
        album: s.remark || '',
        durationMs: (Number(s.duration) || 0) * 1000,
        cover: coverUrl(s.album_sizable_cover || (s.trans_param && s.trans_param.union_cover), 240),
        vip: false,
        lang: (s.trans_param && s.trans_param.language) || '',
      };
    })
    .filter((t) => t.id && t.title);
  return {
    chart: {
      id: String(chartId),
      name: '',
      cover: '',
      description: '',
      updateFrequency: '',
      trackCount: Number(json.data && json.data.total) || tracks.length,
    },
    tracks,
  };
}

async function lyric(track) {
  const hash = track.hash || track.id;
  const s = await fetchJson(
    `http://lyrics.kugou.com/search?ver=1&man=yes&client=pc&hash=${hash}`
  );
  const cand = (s.candidates && s.candidates[0]) || null;
  if (!cand) return { lyric: '', trans: '' };
  const d = await fetchJson(
    `http://lyrics.kugou.com/download?ver=1&client=pc&id=${cand.id}&fmt=lrc`
  );
  const content = d && d.content;
  if (!content) return { lyric: '', trans: '' };
  return { lyric: Buffer.from(content, 'base64').toString('utf-8'), trans: '' };
}

module.exports = { search, resolveUrl, lyric, chartList, chartSongs };

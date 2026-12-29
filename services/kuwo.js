'use strict';
// 酷我音乐
const { fetchJson, fetchText } = require('./http');

async function search(keyword, page = 1, pageSize = 30) {
  const url =
    `https://search.kuwo.cn/r.s?client=kt&all=${encodeURIComponent(keyword)}` +
    `&pn=${page - 1}&rn=${pageSize}&vipver=1&ft=music&encoding=utf8&rformat=json&mobi=1`;
  const json = await fetchJson(url, { headers: { Referer: 'https://www.kuwo.cn/' } });
  const list = json.abslist || [];
  const tracks = list.map((it) => ({
    platform: 'kuwo',
    id: String(it.DC_TARGETID || it.id || ''),
    title: it.NAME || it.name || '',
    artist: (it.ARTIST || it.artist || '').replace(/&/g, ' / '),
    album: it.ALBUM || it.album || '',
    durationMs: (Number(it.DURATION) || 0) * 1000,
    cover: pickCover(it),
    vip: it.isListenLimit === 1 || it.payInfo ? true : false,
  }));
  return { tracks, total: Number(json.TOTAL) || tracks.length };
}

function pickCover(it) {
  const c =
    it.web_albumpic_short ||
    it.albumpic ||
    it.hts_AVARTM ||
    (it.web_albumpic && it.web_albumpic.replace('_120', '_500')) ||
    '';
  if (!c) return '';
  return c.startsWith('http') ? c : 'https://img4.kuwo.cn/star/albumcover/' + c;
}

// 播放直链：antiserver 返回纯文本直链；www 接口需登录态，仅作尝试
async function resolveUrl(track) {
  // 1) antiserver（纯文本 mp3 直链，实测可用）
  try {
    const r = await fetch(
      `https://antiserver.kuwo.cn/anti.s?type=convert_url&rid=${track.id}&format=mp3|aac&response=url`,
      { headers: { 'User-Agent': UA_KUWO } }
    );
    const text = (await r.text()).trim();
    if (r.ok && /^https?:\/\//.test(text)) return { url: text, size: 0 };
  } catch {
    /* 落到下一个 */
  }
  // 2) www 接口
  try {
    const json = await fetchJson(
      `https://www.kuwo.cn/api/v1/www/music/playUrl?mid=${track.id}&type=1`,
      {
        headers: { Referer: 'https://www.kuwo.cn/', Origin: 'https://www.kuwo.cn' },
        timeoutMs: 7000,
      }
    );
    const url = json && json.data && json.data.url;
    if (url) return { url, size: 0 };
  } catch {
    /* 全部失败 */
  }
  return { url: null, size: 0 };
}

const UA_KUWO =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

// ---------- 排行榜 ----------
const KUWO_CHART_PAGE = 'http://www.kuwo.cn/rankList';
const KUWO_CHART_SONGS = 'http://kbangserver.kuwo.cn/ksong.s';
const KUWO_CHART_BY_NAME = { 酷我热歌榜: '16' };

function jsString(raw) {
  try {
    return JSON.parse('"' + String(raw || '').replace(/"/g, '\\"') + '"');
  } catch {
    return String(raw || '').replace(/\\u002F/g, '/');
  }
}

function kuwoChartGroup(name) {
  const n = String(name || '');
  if (/华语|粤语|欧美|韩语|日语/.test(n)) return '语言/地区';
  if (/Billboard|UK|公信榜|YouTube|Space Shower|beatport|百大DJ/i.test(n)) return '全球榜单';
  if (/古风|电音|说唱|流行|怀旧|影视|网红|综艺|热评/.test(n)) return '特色榜单';
  return '官方榜单';
}

async function chartList() {
  const html = await fetchText(KUWO_CHART_PAGE, {
    headers: { Referer: 'http://www.kuwo.cn/' },
    timeoutMs: 12000,
  });
  const seen = new Set();
  const charts = [];
  for (const m of html.matchAll(/\{([^{}]*?)\}/g)) {
    const body = m[1];
    if (!body.includes('sourceid:') || !body.includes('name:')) continue;
    const name = jsString((body.match(/\bname:"([^"]*)"/) || [])[1]);
    let id =
      (body.match(/\bsourceid:"(\d+)"/) || [])[1] ||
      (body.match(/\bsourceid:(\d+)/) || [])[1] ||
      KUWO_CHART_BY_NAME[name];
    if (!id || !name || seen.has(id)) continue;
    seen.add(id);
    const pic = jsString((body.match(/\bpic:"([^"]*)"/) || [])[1]);
    const desc = jsString((body.match(/\bintro:"([^"]*)"/) || [])[1]);
    charts.push({
      id: String(id),
      name,
      cover: pic.replace(/^http:/, 'https:'),
      description: desc,
      updateFrequency: '',
      trackCount: 0,
      group: kuwoChartGroup(name),
    });
  }
  if (!charts.length) throw new Error('酷我榜单目录解析失败');
  return { charts };
}

async function chartSongs(chartId, limit = 100) {
  const rn = Math.min(Math.max(Number(limit) || 100, 1), 300);
  const json = await fetchJson(
    `${KUWO_CHART_SONGS}?from=pc&fmt=json&pn=0&rn=${rn}&type=bang&data=content&id=${encodeURIComponent(chartId)}` +
      `&show_copyright_off=1&pcmp4=1`,
    { headers: { Referer: 'http://www.kuwo.cn/' }, timeoutMs: 12000 }
  );
  const tracks = (json.musiclist || []).map((it) => ({
    platform: 'kuwo',
    id: String(it.id || ''),
    title: it.name || '',
    artist: (it.artist || '').replace(/&/g, ' / '),
    album: it.album || '',
    durationMs: (Number(it.song_duration || it.duration) || 0) * 1000,
    // 旧榜单接口不带封面，渲染层回退到占位图
    cover: '',
    vip: !!(it.payInfo && it.payInfo.listen_fragment === '1'),
  }));
  return {
    chart: {
      id: String(chartId),
      name: json.name || '',
      cover: (json.pic || '').replace(/^http:/, 'https:'),
      description: json.info || '',
      updateFrequency: json.pub || '',
      trackCount: Number(json.num) || tracks.length,
    },
    tracks,
  };
}

async function lyric(track) {
  const json = await fetchJson(
    `https://m.kuwo.cn/newh5/singles/songinfoandlrc?musicId=${track.id}`
  );
  const rows = (json.data && json.data.lrclist) || [];
  const lrc = rows
    .map((r) => {
      const t = Number(r.time) || 0;
      const m = String(Math.floor(t / 60)).padStart(2, '0');
      const s = String(Math.floor(t % 60)).padStart(2, '0');
      const cs = String(Math.round((t % 1) * 100)).padStart(2, '0');
      return `[${m}:${s}.${cs}]${r.lineLyric}`;
    })
    .join('\n');
  return { lyric: lrc, trans: '' };
}

module.exports = { search, resolveUrl, lyric, chartList, chartSongs };

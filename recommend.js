'use strict';
// 拾音 — 每日推荐
// 从收藏 / 最近播放 / 播放次数里提炼「语言 · 风格 · 歌手」画像，
// 用网易云相似歌曲扩散，再以歌手热歌、风格榜和四平台热榜兜底，选出 15 首。
const { platforms } = require('./services');

const netease = platforms.netease;
const DAILY_COUNT = 15;
const DAY_MS = 86400000;

const normText = (s) =>
  String(s || '')
    .toLowerCase()
    .replace(/[（(【\[].*?[)）\]】]/g, '')
    .replace(/[\s'"·,，。.\-—_&/]+/g, '');

const firstArtist = (s) => String(s || '').split(/\s*\/\s*|,|，|&|、/)[0].trim();
const normArtist = (s) => normText(firstArtist(s));
const trackKey = (t) => normText(t && t.title) + '|' + normArtist(t && t.artist);

/* ---------------- 语言 / 风格识别 ---------------- */
function detectLanguage(text) {
  const s = String(text || '');
  if (/[\u3040-\u30ff]/.test(s)) return '日语';
  if (/[\uac00-\ud7af]/.test(s)) return '韩语';
  if (/[\u0400-\u04ff]/.test(s)) return '俄语';
  if (/[\u0e00-\u0e7f]/.test(s)) return '泰语';
  if (/[\u4e00-\u9fff]/.test(s)) return '华语';
  return '欧美';
}

// 顺序有优先级：越靠前的标签越具体
const GENRE_RULES = [
  ['说唱', /说唱|嘻哈|饶舌|rap|hip[- ]?hop/i],
  ['电音', /电音|电子音乐|电子舞曲|EDM|DJ|电子乐/i],
  ['摇滚', /摇滚|rock|乐队|band/i],
  ['民谣', /民谣|folk/i],
  ['国风', /国风|古风|中国风/i],
  ['ACG', /ACG|二次元|动漫|动画|游戏音乐|VOCALOID/i],
  ['古典', /古典|classical|交响|钢琴家|小提琴|室内乐/i],
  ['R&B', /R&B|节奏布鲁斯|灵魂乐|soul/i],
  ['爵士', /爵士|jazz/i],
  ['金属', /金属|metal/i],
  ['朋克', /朋克|punk/i],
  ['独立', /独立音乐|indie/i],
  ['流行', /流行|pop/i],
];

const LANG_RULES = [
  ['粤语', /粤语|香港|广东|广州|Cantopop/i],
  ['日语', /日本|日语|J-?Pop/i],
  ['韩语', /韩国|韩语|K-?Pop/i],
  ['欧美', /欧美|美国|英国|英语|English|American|British/i],
  ['华语', /华语|国语|普通话|台湾|内地|大陆|Chinese/i],
];

// 酷狗/榜单接口的语种标注 → 画像里的语言
const LANG_HINT = {
  国语: '华语',
  华语: '华语',
  粤语: '粤语',
  英语: '欧美',
  日语: '日语',
  韩语: '韩语',
  闽南语: '华语',
};

// 简介往往很长（会聊到别人的风格、地区），只取第一句作为歌手的主身份
function briefHead(brief) {
  const s = String(brief || '').replace(/\s+/g, ' ').trim();
  if (!s) return '';
  const m = s.match(/^.{8,}?[。！？!?]/);
  return (m ? m[0] : s.slice(0, 160)).slice(0, 200);
}

function parseArtistTags(brief) {
  const text = briefHead(brief);
  const genres = [];
  const languages = [];
  for (const [name, re] of GENRE_RULES) if (re.test(text)) genres.push(name);
  for (const [name, re] of LANG_RULES) if (re.test(text)) languages.push(name);
  return { genres, languages };
}

// 候选歌曲自己的语言优先；中文歌再沿用种子/歌手的粤语、华语标签
function candidateLanguages(track, inherited) {
  const own = detectLanguage(`${track.title || ''} ${track.artist || ''}`);
  if (own !== '华语') return [own];
  const langs = (inherited || []).filter((l) => l === '粤语' || l === '华语');
  return langs.length ? langs : ['华语'];
}

/* ---------------- 小工具 ---------------- */
function addWeight(map, key, weight) {
  if (!key || !(weight > 0)) return;
  map.set(key, (map.get(key) || 0) + weight);
}

function sortedWeights(map, total) {
  return [...map.entries()]
    .map(([name, weight]) => ({ name, weight, share: total ? weight / total : 0 }))
    .sort((a, b) => b.weight - a.weight);
}

async function mapLimit(list, limit, fn) {
  const out = new Array(list.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, list.length) }, async () => {
    while (true) {
      const i = cursor++;
      if (i >= list.length) return;
      try {
        out[i] = await fn(list[i], i);
      } catch {
        out[i] = null;
      }
    }
  });
  await Promise.all(workers);
  return out;
}

function todayStr(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/* ---------------- 收听画像 ---------------- */
function collectSeeds({ favorites = [], recent = [], playStats = {} } = {}) {
  const map = new Map();
  const add = (t, weight, at) => {
    if (!t || !t.title || !(weight > 0)) return;
    const key = trackKey(t);
    if (!key.replace('|', '')) return;
    const cur = map.get(key);
    if (cur) {
      cur.weight += weight;
      cur.lastAt = Math.max(cur.lastAt, at || 0);
      if ((t.platform === 'netease' && cur.platform !== 'netease') || !cur.platform) {
        cur.platform = t.platform || cur.platform;
        cur.id = t.id || cur.id;
      }
    } else {
      map.set(key, {
        title: t.title,
        artist: t.artist || '',
        album: t.album || '',
        platform: t.platform || '',
        id: t.id || '',
        weight,
        lastAt: at || 0,
      });
    }
  };

  for (const f of favorites) add(f, 5, Number(f.likedAt) || 0);
  const now = Date.now();
  for (const r of recent) {
    const days = Math.max(0, now - (Number(r.playedAt) || 0)) / DAY_MS;
    add(r, days <= 3 ? 1.6 : days <= 14 ? 1.0 : 0.5, Number(r.playedAt) || 0);
  }
  for (const s of Object.values(playStats || {})) {
    if (!s || !s.title) continue;
    const weight =
      Math.min(Number(s.count) || 0, 5) * 1.1 + Math.min(Number(s.completed) || 0, 3) * 0.7;
    add(s, weight, Number(s.lastAt) || 0);
  }
  return [...map.values()].sort((a, b) => b.weight - a.weight);
}

// 歌手资料缓存（简介里的“粤语/摇滚/说唱…”是风格标签来源）
const artistCache = new Map();
const ARTIST_OK_TTL = 6 * 3600 * 1000;
const ARTIST_FAIL_TTL = 30 * 1000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 歌手热歌排序：独唱优先，避开 Live/翻唱/伴奏，让相似种子更贴近歌手本色
function seedSongScore(t) {
  let s = 0;
  const artists = String(t.artist || '')
    .split('/')
    .map((x) => x.trim())
    .filter(Boolean).length;
  if (artists <= 1) s += 24;
  else if (artists === 2) s += 12;
  else s -= artists * 2;
  if (/live|演唱会|现场/i.test(t.title)) s -= 40;
  if (/伴奏|纯音乐|铃声|试听/i.test(t.title)) s -= 120;
  s += Math.min(Number(t.popularity) || 0, 100) * 0.08;
  if (!t.vip) s += 4;
  return s;
}

async function getArtistInfo(name) {
  const key = normText(name);
  if (!key) return null;
  const hit = artistCache.get(key);
  if (hit && Date.now() - hit.at < (hit.data ? ARTIST_OK_TTL : ARTIST_FAIL_TTL)) return hit.data;

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const list = await netease.searchArtists(name, 5);
      const match =
        list.find((a) => normText(a.name) === key) ||
        list.find((a) => normText(a.name).includes(key)) ||
        null;
      if (!match) {
        artistCache.set(key, { at: Date.now(), data: null });
        return null;
      }
      const [info, songs] = await Promise.all([
        netease.artistInfo(match.id),
        netease.artistSongs(match.id, 50).catch(() => []),
      ]);
      const merged = [];
      const seen = new Set();
      for (const t of [...songs, ...(info.hotSongs || [])]) {
        if (!t || !t.id || seen.has(String(t.id))) continue;
        seen.add(String(t.id));
        merged.push(t);
      }
      merged.sort((a, b) => seedSongScore(b) - seedSongScore(a));
      const data = {
        id: match.id,
        name: info.name || name,
        briefDesc: info.briefDesc || '',
        hotSongs: merged,
        tags: parseArtistTags(info.briefDesc),
      };
      artistCache.set(key, { at: Date.now(), data });
      return data;
    } catch {
      if (attempt === 0) await sleep(250);
    }
  }
  artistCache.set(key, { at: Date.now(), data: null });
  return null;
}

const langCache = new Map();

// 用酷狗的语种标注校正单曲语言（网易云歌手简介只能说明歌手，不能说明这首歌）
async function lookupLanguage(seed) {
  const key = trackKey(seed);
  if (langCache.has(key)) return langCache.get(key);
  try {
    const kw = `${firstArtist(seed.artist)} ${seed.title}`.trim();
    const r = await platforms.kugou.search(kw, 1, 10);
    const hit = r.tracks.find(
      (x) =>
        normText(x.title) === normText(seed.title) &&
        normArtist(x.artist).includes(normArtist(seed.artist))
    );
    const lang = (hit && LANG_HINT[hit.lang]) || '';
    langCache.set(key, lang);
    return lang;
  } catch {
    return '';
  }
}

async function buildTaste(input) {
  const seeds = collectSeeds(input);
  const artistMap = new Map();
  for (const s of seeds) {
    const a = firstArtist(s.artist);
    if (!a) continue;
    const k = normText(a);
    const cur = artistMap.get(k) || { name: a, weight: 0 };
    cur.weight += s.weight;
    artistMap.set(k, cur);
  }
  const rankedArtists = [...artistMap.values()].sort((a, b) => b.weight - a.weight).slice(0, 6);
  const withInfo = await mapLimit(rankedArtists, 3, async (a) => ({
    ...a,
    info: await getArtistInfo(a.name),
  }));

  const infoByArtist = new Map();
  for (const a of withInfo) if (a.info) infoByArtist.set(normText(a.name), a.info);

  // 单曲语种优先用酷狗标注（国语/粤语/英语…），查不到再看歌手标签
  const hints = await mapLimit(seeds, 3, async (s) => ({
    key: trackKey(s),
    lang: await lookupLanguage(s),
  }));
  const hintByKey = new Map(hints.map((h) => [h.key, h.lang]));

  const langW = new Map();
  const genreW = new Map();
  for (const s of seeds) {
    const info = infoByArtist.get(normText(firstArtist(s.artist)));
    const tags = info ? info.tags : { genres: [], languages: [] };
    const hint = hintByKey.get(trackKey(s));
    s.languages = hint
      ? [hint]
      : tags.languages && tags.languages.length
        ? tags.languages.slice()
        : [detectLanguage(`${s.title} ${s.artist}`)];
    s.genres = tags.genres ? tags.genres.slice() : [];
    for (const l of s.languages) addWeight(langW, l, s.weight);
    for (const g of s.genres) addWeight(genreW, g, s.weight);
  }

  const langTotal = [...langW.values()].reduce((a, b) => a + b, 0);
  const genreTotal = [...genreW.values()].reduce((a, b) => a + b, 0);
  const languages = sortedWeights(langW, langTotal);
  const genres = sortedWeights(genreW, genreTotal);
  const artistWeights = new Map();
  let maxArtistWeight = 0;
  for (const a of withInfo) {
    artistWeights.set(normText(a.name), a.weight);
    maxArtistWeight = Math.max(maxArtistWeight, a.weight);
  }

  return {
    seeds,
    seedCount: seeds.length,
    coldStart: seeds.length < 3,
    topArtists: withInfo,
    artistWeights,
    maxArtistWeight: maxArtistWeight || 1,
    languages,
    genres,
    langShare: new Map(languages.map((l) => [l.name, l.share])),
    genreShare: new Map(genres.map((g) => [g.name, g.share])),
  };
}

/* ---------------- 候选歌曲 ---------------- */
const matchCache = new Map();

async function matchSeed(seed) {
  if (seed.platform === 'netease' && seed.id) return { id: String(seed.id) };
  const key = trackKey(seed);
  if (matchCache.has(key)) return matchCache.get(key);
  try {
    const kw = `${firstArtist(seed.artist)} ${seed.title}`.trim();
    const r = await netease.search(kw, 1, 25);
    // 只认标题 + 歌手都命中的原曲，避免拿翻唱去扩散相似歌曲
    const hit = r.tracks.find(
      (x) =>
        normText(x.title) === normText(seed.title) &&
        normArtist(x.artist).includes(normArtist(seed.artist))
    );
    const data = hit ? { id: String(hit.id) } : null;
    matchCache.set(key, data);
    return data;
  } catch {
    return null;
  }
}

const GENRE_CHARTS = {
  摇滚: '5059633707',
  民谣: '5059661515',
  电音: '1978921795',
  说唱: '991319590',
  国风: '5059642708',
  ACG: '71385702',
  古典: '71384707',
  'R&B': '12225155968',
};

// 口味语言的榜单：粤语/华语/欧美/日语/韩语
const LANG_CHARTS = {
  粤语: [
    ['kuwo', '182', '酷我粤语榜', 80],
    ['migu', '23189800', '咪咕港台榜', 50],
  ],
  华语: [
    ['kuwo', '104', '酷我华语榜', 80],
    ['migu', '23189399', '咪咕内地榜', 50],
  ],
  欧美: [['kuwo', '22', '酷我欧美榜', 80]],
  日语: [['kuwo', '183', '酷我日语榜', 80]],
  韩语: [['kuwo', '184', '酷我韩语榜', 80]],
};

function hashStr(s) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return Math.abs(h);
}

async function tasteCandidates(taste, variant) {
  const out = [];
  const v = Math.max(0, Number(variant) || 0);

  // 1) 用户听过的歌：同名只留最有代表性的那一版（原曲/歌手权重高、标签更全）
  const byTitle = new Map();
  const represent = (x) =>
    (taste.artistWeights.get(normArtist(x.artist)) || 0) * 2 +
    (x.genres || []).length +
    (x.languages || []).length +
    (Number(x.weight) || 0) * 0.1;
  for (const s of taste.seeds) {
    const t = normText(s.title);
    if (!t) continue;
    const prev = byTitle.get(t);
    if (!prev || represent(s) > represent(prev)) byTitle.set(t, s);
  }
  const userSeeds = [...byTitle.values()].sort((a, b) => b.weight - a.weight).slice(0, 5);

  const matched = await mapLimit(userSeeds, 2, async (s) => {
    const m = await matchSeed(s);
    return m ? { seed: s, songId: m.id } : null;
  });

  const seedIds = new Set();
  const seedList = [];
  for (const m of matched) {
    if (!m || !m.songId || seedIds.has(m.songId)) continue;
    seedIds.add(m.songId);
    seedList.push(m);
  }

  // 2) 常听歌手再取几首热歌做相似种子（simiSong 每次只给 5 首，多种子才能铺开）
  for (const a of taste.topArtists.slice(0, 4)) {
    if (!a.info || !a.info.hotSongs.length) continue;
    let added = 0;
    for (let i = 0; i < a.info.hotSongs.length && added < 3; i++) {
      const t = a.info.hotSongs[i];
      if (!t || seedIds.has(String(t.id))) continue;
      seedIds.add(String(t.id));
      seedList.push({
        seed: {
          title: t.title,
          artist: t.artist,
          languages: candidateLanguages(t, a.info.tags.languages),
          genres: a.info.tags.genres.slice(),
          weight: 1,
        },
        songId: String(t.id),
      });
      added++;
    }
    if (seedList.length >= 12) break;
  }

  // 3) 相似歌曲扩散：每个种子取 5 首，最多 12 个种子
  const simi = await mapLimit(seedList.slice(0, 12), 2, async (m) => {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const list = await netease.similarSongs(m.songId, 5, 0);
        if (list.length) return { seed: m.seed, list };
      } catch {
        /* 重试一次 */
      }
    }
    return { seed: m.seed, list: [] };
  });
  if (process.env.DEBUG_RECOMMEND) {
    for (const s of simi) console.log('[simi]', s.seed.artist, '-', s.seed.title, '=>', s.list.length);
  }
  for (const { seed, list } of simi) {
    list.forEach((t, i) => {
      out.push({
        ...t,
        base: 120 - i * 1.5,
        reason: `和《${seed.title}》相似`,
        languages: candidateLanguages(t, seed.languages),
        genres: seed.genres || [],
      });
    });
  }

  // 4) 常听歌手的其他热歌
  for (const a of taste.topArtists.slice(0, 4)) {
    if (!a.info) continue;
    for (const t of a.info.hotSongs.slice(0, 20)) {
      out.push({
        ...t,
        base: 68,
        reason: `你常听的歌手 · ${a.name}`,
        languages: candidateLanguages(t, a.info.tags.languages),
        genres: a.info.tags.genres.slice(),
      });
    }
  }

  // 5) 口味语言的榜单（粤语榜/华语榜…），补足相似歌曲覆盖不到的新歌
  const langPicks = taste.languages.filter((l) => LANG_CHARTS[l.name]).slice(0, 2);
  const langResults = await mapLimit(langPicks, 2, async (l) => {
    const defs = LANG_CHARTS[l.name];
    const lists = await mapLimit(defs, 2, async ([platform, chartId, label, limit]) => {
      try {
        const r = await platforms[platform].chartSongs(chartId, limit);
        return { lang: l.name, label, tracks: r.tracks };
      } catch {
        return null;
      }
    });
    return lists.filter(Boolean);
  });
  for (const group of langResults) {
    if (!group) continue;
    for (const r of group) {
      r.tracks.forEach((t, i) => {
        const langs =
          r.label.includes('粤语')
            ? ['粤语']
            : r.label.includes('华语') || r.label.includes('内地')
              ? candidateLanguages(t, ['华语'])
              : [detectLanguage(`${t.title} ${t.artist}`)];
        out.push({
          ...t,
          base: 58 - i * 0.25,
          reason: `${r.label} · 榜单精选`,
          languages: langs,
          genres: [],
        });
      });
    }
  }

  // 6) 风格榜补同风格新歌
  const genrePicks = taste.genres.filter((g) => GENRE_CHARTS[g.name]).slice(0, 2);
  const genreResults = await mapLimit(genrePicks, 2, async (g) => {
    try {
      return { genre: g.name, ...(await netease.chartSongs(GENRE_CHARTS[g.name], 60)) };
    } catch {
      return null;
    }
  });
  for (const r of genreResults) {
    if (!r) continue;
    r.tracks.slice(0, 40).forEach((t, i) => {
      out.push({
        ...t,
        base: 48 - i * 0.2,
        reason: `${r.genre} · 榜单精选`,
        languages: [detectLanguage(`${t.title} ${t.artist}`)],
        genres: [r.genre],
      });
    });
  }

  // 「换一批」时加一点确定性扰动，避免每批完全一样
  if (v > 0) {
    for (const c of out) c.base += (hashStr(`${c.platform}:${c.id}:${v}`) % 9) * 0.8;
  }
  return out;
}

const hotCache = new Map();
const HOT_TTL = 10 * 60 * 1000;

async function hotCandidates(cold) {
  const key = cold ? 'cold' : 'fill';
  const hit = hotCache.get(key);
  if (hit && Date.now() - hit.at < HOT_TTL) return hit.data;

  const jobs = cold
    ? [
        ['migu', '83048887', '咪咕全网热歌榜', 100],
        ['netease', '3778678', '网易云热歌榜', 100],
        ['netease', '19723756', '网易云飙升榜', 100],
        ['kuwo', '16', '酷我热歌榜', 100],
        ['kugou', '8888', '酷狗TOP500', 100],
      ]
    : [
        ['netease', '3778678', '网易云热歌榜', 100],
        ['migu', '83048887', '咪咕全网热歌榜', 80],
        ['kuwo', '16', '酷我热歌榜', 80],
      ];

  const settled = await Promise.allSettled(
    jobs.map(([platform, chartId, label, limit]) =>
      platforms[platform]
        .chartSongs(chartId, limit)
        .then((r) => ({ platform, label, tracks: r.tracks }))
    )
  );
  const lists = settled
    .filter((r) => r.status === 'fulfilled' && r.value && r.value.tracks.length)
    .map((r) => r.value);
  const out = [];
  let slot = 0;
  const maxLen = Math.max(0, ...lists.map((l) => l.tracks.length));
  for (let i = 0; i < maxLen; i++) {
    for (const l of lists) {
      const t = l.tracks[i];
      if (!t) continue;
      const hint = LANG_HINT[t.lang] || '';
      out.push({
        ...t,
        // 榜单曲不参与“热度”加分，否则网易云会压过其他平台
        popularity: 0,
        // 按“轮转位次”给基础分，冷启动时四平台自然混排
        base: (cold ? 62 : 58) - slot * 0.3,
        reason: l.label,
        languages: hint ? [hint] : [detectLanguage(`${t.title} ${t.artist}`)],
        genres: [],
      });
      slot++;
    }
  }
  hotCache.set(key, { at: Date.now(), data: out });
  return out;
}

/* ---------------- 打分与挑选 ---------------- */
function scoreOf(c, taste) {
  let s = Number(c.base) || 0;
  const aw = taste.artistWeights.get(normArtist(c.artist));
  if (aw) s += 60 * (aw / taste.maxArtistWeight);
  const langs = c.languages && c.languages.length ? c.languages : [detectLanguage(`${c.title} ${c.artist}`)];
  for (const l of new Set(langs)) s += 26 * (taste.langShare.get(l) || 0);
  for (const g of c.genres || []) s += 34 * (taste.genreShare.get(g) || 0);
  s += Math.min(Number(c.popularity) || 0, 100) * 0.1;
  if (c.fee === 0) s += 6;
  if (c.durationMs && c.durationMs < 60000) s -= 150;
  if (/伴奏|纯音乐|钢琴版|八音盒|铃声|试听版|片段/i.test(c.title)) s -= 100;
  if (/原唱|翻自|cover/i.test(c.title)) s -= 25;
  if (/[+＋]|串烧|联唱|mashup|medley/i.test(c.title)) s -= 60;
  if (/live|演唱会|现场/i.test(c.title)) s -= 18;
  const artistCount = String(c.artist || '')
    .split('/')
    .map((x) => x.trim())
    .filter(Boolean).length;
  if (artistCount > 4) s -= (artistCount - 4) * 2;
  return s;
}

function selectTracks(candidates, taste, known, count = DAILY_COUNT) {
  const seenKey = new Set();
  const sorted = candidates
    .filter((c) => c && c.id && c.title && !known.has(trackKey(c)))
    .map((c) => ({
      ...c,
      _score: scoreOf(c, taste),
      _key: trackKey(c),
      _langs: new Set(
        c.languages && c.languages.length
          ? c.languages
          : [detectLanguage(`${c.title} ${c.artist}`)]
      ),
    }))
    .filter((c) => {
      if (seenKey.has(c._key)) return false;
      seenKey.add(c._key);
      return true;
    })
    .sort((a, b) => b._score - a._score);

  const picked = [];
  const pickedSet = new Set();
  const artistCount = new Map();
  const langCount = new Map();
  const genreCount = new Map();
  const languages = taste.languages || [];
  const multiLang = languages.length > 1;
  const langCaps = new Map(
    languages.map((l) => [l.name, Math.min(count, Math.max(5, Math.ceil(count * l.share) + 4))])
  );

  const accept = (c, artistCap, genreCap) => {
    if (pickedSet.has(c)) return false;
    const a = normArtist(c.artist);
    if ((artistCount.get(a) || 0) >= artistCap) return false;
    const langs = new Set(
      c.languages && c.languages.length ? c.languages : [detectLanguage(`${c.title} ${c.artist}`)]
    );
    if (multiLang) {
      for (const l of langs) {
        const cap = langCaps.get(l);
        if (cap && (langCount.get(l) || 0) >= cap) return false;
      }
    }
    const g = (c.genres || [])[0];
    if (g && (genreCount.get(g) || 0) >= genreCap) return false;
    picked.push(c);
    pickedSet.add(c);
    artistCount.set(a, (artistCount.get(a) || 0) + 1);
    for (const l of langs) langCount.set(l, (langCount.get(l) || 0) + 1);
    if (g) genreCount.set(g, (genreCount.get(g) || 0) + 1);
    return true;
  };

  const genreCap = (taste.genres || []).length > 1 ? 7 : count;
  for (const c of sorted) {
    if (picked.length >= count) break;
    accept(c, 2, genreCap);
  }
  for (const c of sorted) {
    if (picked.length >= count) break;
    accept(c, 3, count);
  }
  for (const c of sorted) {
    if (picked.length >= count) break;
    if (!pickedSet.has(c)) {
      picked.push(c);
      pickedSet.add(c);
    }
  }

  // 语言配额：少数语言至少留出 2 首，避免被主导语言挤满
  const minByLang = new Map();
  const minorities = languages.filter((l) => l.share >= 0.03 && l.share < 0.5);
  for (const l of minorities) minByLang.set(l.name, Math.max(2, Math.floor(count * l.share)));
  const sumMin = [...minByLang.values()].reduce((a, b) => a + b, 0);
  if (sumMin > count - 4) {
    const scale = Math.max(0, (count - 4) / sumMin);
    for (const [k, v] of [...minByLang]) minByLang.set(k, Math.max(1, Math.floor(v * scale)));
  }
  const countLang = (arr, lang) => arr.filter((x) => x._langs.has(lang)).length;
  for (const [lang, min] of minByLang) {
    let guard = 0;
    while (countLang(picked, lang) < min && guard++ < count) {
      const cand = sorted.find((c) => !pickedSet.has(c) && c._langs.has(lang));
      if (!cand) break;
      let victimIdx = -1;
      for (let i = picked.length - 1; i >= 0; i--) {
        const p = picked[i];
        const safe = [...p._langs].every((l) => {
          const m = minByLang.get(l) || 0;
          return m === 0 || countLang(picked, l) > m;
        });
        if (safe) {
          victimIdx = i;
          break;
        }
      }
      if (victimIdx < 0) break;
      const victim = picked[victimIdx];
      picked.splice(victimIdx, 1);
      pickedSet.delete(victim);
      picked.push(cand);
      pickedSet.add(cand);
    }
  }
  return picked;
}

function publicTrack(c) {
  const t = {
    platform: c.platform,
    id: String(c.id),
    title: c.title,
    artist: c.artist,
    album: c.album || '',
    durationMs: c.durationMs || 0,
    cover: c.cover || '',
    vip: !!c.vip,
    __reason: c.reason || '',
  };
  for (const k of ['hash', 'copyrightId', 'contentId', 'songId', 'albumId', 'artistIds']) {
    if (c[k] != null && c[k] !== '') t[k] = c[k];
  }
  return t;
}

function publicProfile(taste) {
  return {
    seedCount: taste.seedCount,
    coldStart: taste.coldStart,
    artists: taste.topArtists.slice(0, 4).map((a) => ({
      name: a.name,
      weight: Math.round(a.weight * 10) / 10,
    })),
    genres: taste.genres.slice(0, 4).map((g) => ({
      name: g.name,
      share: Math.round(g.share * 100) / 100,
    })),
    languages: taste.languages.slice(0, 4).map((l) => ({
      name: l.name,
      share: Math.round(l.share * 100) / 100,
    })),
  };
}

/* ---------------- 入口 ---------------- */
async function buildDaily(input, opts = {}) {
  const variant = Math.max(0, Number(opts.variant) || 0);
  const taste = await buildTaste(input || {});

  const known = new Set();
  for (const t of [...(input.favorites || []), ...(input.recent || [])]) known.add(trackKey(t));

  let candidates = taste.coldStart ? [] : await tasteCandidates(taste, variant);
  let picked = taste.coldStart ? [] : selectTracks(candidates, taste, known);


  if (picked.length < DAILY_COUNT) {
    const hot = await hotCandidates(!!taste.coldStart);
    candidates = candidates.concat(hot);
    picked = selectTracks(candidates, taste, known);
  }

  if (picked.length < DAILY_COUNT) {
    // 网络受限时不再挑语言/风格，直接按分数补满
    const seen = new Set();
    for (const c of candidates.slice().sort((a, b) => scoreOf(b, taste) - scoreOf(a, taste))) {
      if (picked.length >= DAILY_COUNT) break;
      const k = trackKey(c);
      if (known.has(k) || seen.has(k) || !c.id || !c.title) continue;
      seen.add(k);
      picked.push(c);
    }
  }

  if (!picked.length) throw new Error('推荐生成失败，请检查网络后重试');

  return {
    date: todayStr(),
    generatedAt: Date.now(),
    tracks: picked.slice(0, DAILY_COUNT).map(publicTrack),
    profile: publicProfile(taste),
    coldStart: taste.coldStart,
    variant,
  };
}

module.exports = {
  buildDaily,
  buildTaste,
  tasteCandidates,
  selectTracks,
  scoreOf,
  detectLanguage,
  parseArtistTags,
  DAILY_COUNT,
};

'use strict';
/* 拾音 — 渲染层逻辑 */
const $ = (sel) => document.querySelector(sel);
const audio = $('#audio');

const PLATFORM_NAMES = { netease: '网易云', kuwo: '酷我', kugou: '酷狗', migu: '咪咕' };

// 封面加载失败时的占位图（内联 SVG 音符）
const PLACEHOLDER_COVER =
  'data:image/svg+xml;utf8,' +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 84 84"><rect width="84" height="84" rx="10" fill="#26262e"/><path d="M52 20v29.5a9.5 9.5 0 1 1-4-7.75V28l-14 4v25.5a9.5 9.5 0 1 1-4-7.75V26l22-6z" fill="#4a4a56"/></svg>`
  );
window.PLACEHOLDER_COVER = PLACEHOLDER_COVER;

// 封面加载失败统一换占位图（捕获阶段，CSP 友好）
document.addEventListener(
  'error',
  (e) => {
    const img = e.target;
    if (
      img &&
      img.tagName === 'IMG' &&
      (img.classList.contains('r-cover') || img.classList.contains('cover-fallback')) &&
      !img.src.startsWith('data:')
    ) {
      img.src = PLACEHOLDER_COVER;
    }
  },
  true
);

const state = {
  platform: 'kuwo',
  keyword: '',
  page: 1,
  results: [],          // 当前搜索结果
  hasMore: false,
  view: 'daily',
  queue: [],
  queueIndex: -1,
  current: null,        // 正在播放的 track（可能被兜底替换过）
  playing: false,
  loadingTrack: false,
  mode: localStorage.getItem('melody-mode') || 'list', // list | single | shuffle
  favorites: [],
  playlists: [],
  playlistSel: null,
  modal: null,
  recent: [],
  lyric: [],            // [{t, text}]
  lyricIndex: -1,
  viewBeforeLyrics: 'search',
  seekLock: false,
  theme: 'dark',
  wallpaper: null,
  wallpapers: [],
  wallpaperPalette: null,
  wpBlur: 12,
  wpDim: 0.4,
  wpMotion: true,
  customAccent: '',
  // 每日推荐 / 热榜
  daily: [],
  dailyProfile: null,
  dailyDate: '',
  dailyColdStart: false,
  dailyLoading: false,
  dailyError: '',
  chartPlatform: 'netease',
  chartCharts: [],
  chartLoading: false,
  chartSel: null,
  chartSongs: [],
  chartSongsLoading: false,
};

/* ---------------- 工具 ---------------- */
const keyOf = (t) => `${t.platform}:${t.id}`;
const fmtTime = (s) => {
  if (!Number.isFinite(s) || s < 0) s = 0;
  const m = Math.floor(s / 60);
  const ss = Math.floor(s % 60);
  return `${m}:${String(ss).padStart(2, '0')}`;
};
const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function toast(msg, isError = false, ms = 2600) {
  const el = document.createElement('div');
  el.className = 'toast' + (isError ? ' error' : '');
  el.textContent = msg;
  $('#toasts').appendChild(el);
  setTimeout(() => el.remove(), ms);
}

function updateRangeFill(input) {
  const pct = ((input.value - input.min) / (input.max - input.min)) * 100;
  input.style.setProperty('--fill', pct + '%');
}

/* ---------------- 存储 ---------------- */
async function loadStore() {
  const s = await window.melody.storeGet();
  state.favorites = s.favorites || [];
  state.playlists = normalizePlaylists(s.playlists);
  state.recent = s.recent || [];
  if (s.daily && Array.isArray(s.daily.tracks)) {
    state.daily = s.daily.tracks;
    state.dailyProfile = s.daily.profile || null;
    state.dailyDate = s.daily.date || '';
    state.dailyColdStart = !!s.daily.coldStart;
  }
  const set = s.settings || {};
  state.platform = set.platform || 'netease';
  if (typeof set.volume === 'number') audio.volume = set.volume;
  state.theme = set.theme || 'dark';
  state.wallpaper = set.wallpaper || null;
  state.wpBlur = Number.isFinite(set.wpBlur) ? set.wpBlur : 12;
  state.wpDim = Number.isFinite(set.wpDim) ? set.wpDim : 0.4;
  state.wpMotion = set.wpMotion !== false;
  state.customAccent = set.customAccent || '';
  $('#volume').value = Math.round(audio.volume * 100);
  updateRangeFill($('#volume'));
  renderBadges();
  await restoreTheme();
}
const persist = {
  favorites: () => window.melody.storeSet('favorites', state.favorites),
  playlists: () => window.melody.storeSet('playlists', state.playlists),
  recent: () => window.melody.storeSet('recent', state.recent),
  settings: () =>
    window.melody.storeSet('settings', {
      platform: state.platform,
      volume: audio.volume,
      mode: state.mode,
      theme: state.theme || 'dark',
      wallpaper: state.wallpaper || null,
      wpBlur: state.wpBlur,
      wpDim: state.wpDim,
      wpMotion: state.wpMotion,
      customAccent: state.customAccent,
    }),
};

function renderBadges() {
  $('#fav-count').textContent = state.favorites.length || '';
  const pc = $('#playlist-count');
  if (pc) pc.textContent = state.playlists.length || '';
}

/* ---------------- 视图切换 ---------------- */
document.querySelectorAll('.nav-item').forEach((el) => {
  el.addEventListener('click', () => {
    if (el.dataset.view === 'playlists') state.playlistSel = null;
    switchView(el.dataset.view);
  });
});
function switchView(view) {
  // 歌词是独立"正在播放"视图：记住来路，便于返回
  if (view !== 'lyrics' && view !== state.view) state.viewBeforeLyrics = view;
  state.view = view;
  const navView = view === 'lyrics' ? state.viewBeforeLyrics || 'search' : view;
  document.querySelectorAll('.nav-item').forEach((el) => el.classList.toggle('active', el.dataset.view === navView));
  document.querySelectorAll('.view').forEach((el) => el.classList.remove('active'));
  $(`#view-${view}`).classList.add('active');
  $('#btn-lyric').classList.toggle('active', view === 'lyrics');
  if (view === 'daily') loadDaily(false);
  if (view === 'charts') loadCharts();
  if (view === 'queue') renderQueue();
  if (view === 'fav') renderFav();
  if (view === 'playlists') renderPlaylistsView();
  if (view === 'recent') renderRecent();
  if (view === 'dl') { renderDl(); refreshDlInfo(); }
  if (view === 'settings') {
    $('#main').scrollTop = 0;
    refreshSettingsView();
  }
  if (view === 'lyrics') tickLyric(audio.currentTime, true);
  $('#empty-hint').hidden = !(view === 'search' && !state.results.length);
}

/* ---------------- 搜索 ---------------- */
$('#search-input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') doSearch(true);
});
$('#platform-chips').addEventListener('click', (e) => {
  const chip = e.target.closest('.chip');
  if (!chip) return;
  document.querySelectorAll('#platform-chips .chip').forEach((c) => c.classList.remove('active'));
  chip.classList.add('active');
  state.platform = chip.dataset.platform;
  persist.settings();
  if (state.keyword) doSearch(true);
});
$('#load-more').addEventListener('click', () => doSearch(false));

/* 相关度排序：精确标题 + 歌手命中置顶，其余保持平台原序 */
function relevanceSort(tracks, keyword) {
  const toks = String(keyword).toLowerCase().split(/\s+/).filter(Boolean);
  if (!toks.length) return tracks;
  const score = (t) => {
    const title = String(t.title || '').toLowerCase();
    const artist = String(t.artist || '').toLowerCase();
    let s = 0;
    if (toks[0]) {
      if (title === toks[0]) s += 4;
      else if (title.includes(toks[0])) s += 2;
    }
    if (toks[1] && artist.includes(toks[1])) s += 2;
    return -s;
  };
  return tracks
    .map((t, i) => [t, i])
    .sort((a, b) => score(a[0]) - score(b[0]) || a[1] - b[1])
    .map((x) => x[0]);
}

async function doSearch(reset) {
  const kw = $('#search-input').value.trim();
  if (!kw) return;
  if (reset) {
    state.keyword = kw;
    state.page = 1;
    state.results = [];
  }
  $('#load-more').hidden = true;
  $('#result-meta').textContent = '搜索中…';
  try {
    if (state.platform === 'all') {
      const names = Object.keys(PLATFORM_NAMES);
      const settled = await Promise.allSettled(
        names.map((p) => window.melody.search({ platform: p, keyword: state.keyword, page: state.page, pageSize: 20 }))
      );
      let merged = [];
      const errors = [];
      settled.forEach((r, i) => {
        if (r.status === 'fulfilled' && r.value.ok) merged = merged.concat(r.value.tracks);
        else errors.push(PLATFORM_NAMES[names[i]]);
      });
      // 全部模式下去重：同平台同 id
      const seen = new Set();
      merged = merged.filter((t) => (seen.has(keyOf(t)) ? false : (seen.add(keyOf(t)), true)));
      merged = relevanceSort(merged, state.keyword);
      state.results = reset ? merged : state.results.concat(merged);
      state.hasMore = false;
      $('#result-meta').textContent = errors.length
        ? `「${state.keyword}」${errors.join('、')}源暂不可用，其余共 ${state.results.length} 条`
        : `「${state.keyword}」共 ${state.results.length} 条`;
    } else {
      const r = await window.melody.search({ platform: state.platform, keyword: state.keyword, page: state.page, pageSize: 30 });
      if (!r.ok) throw new Error(r.error);
      const sorted = relevanceSort(r.tracks, state.keyword);
      state.results = reset ? sorted : state.results.concat(sorted);
      state.hasMore = state.results.length < Math.min(r.total, 500);
      $('#result-meta').textContent = `「${state.keyword}」${PLATFORM_NAMES[state.platform]} 共 ${r.total} 条`;
    }
    state.page += 1;
    renderSearch();
  } catch (err) {
    $('#result-meta').textContent = '';
    toast('搜索失败：' + err.message, true);
  }
  $('#empty-hint').hidden = !(state.view === 'search' && !state.results.length);
}

const ACT_ICONS = {
  heart:
    '<path d="M12 21s-7.5-4.7-10-9.3C.5 8 2.5 4.5 6 4.5c2.2 0 4 1.3 6 3.6 2-2.3 3.8-3.6 6-3.6 3.5 0 5.5 3.5 4 7.2C19.5 16.3 12 21 12 21z"/>',
  download: '<path d="M12 4v10m0 0l-4-4m4 4l4-4M5 19h14"/>',
  add: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M12 11v4M10 13h4"/>',
  move: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M9 13h7m0 0l-2.5-2.5M16 13l-2.5 2.5"/>',
  trash: '<path d="M4 7h16M9 7V5h6v2M7 7l1 12h8l1-12M10 11v5M14 11v5"/>',
};

function rowHTML(t, i, opts = {}) {
  const listName = opts.listName || 'search';
  const liked = state.favorites.some((f) => keyOf(f) === keyOf(t));
  const playing = state.current && keyOf(state.current) === keyOf(t);
  const platTag = opts.showPlatform && t.__via ? `<span class="plat-tag">${t.__via}</span>` : '';
  const thirdCol =
    opts.reason && t.__reason
      ? `<div class="r-album"><span class="r-reason">${esc(t.__reason)}</span></div>`
      : `<div class="r-album">${esc(t.album)}</div>`;
  const isFav = listName === 'fav';
  const isPlaylist = listName === 'playlist';
  const acts = [];
  if (!isFav) {
    acts.push(
      `<button class="icon-btn act-like ${liked ? 'liked' : ''}" title="我喜欢"><svg viewBox="0 0 24 24">${ACT_ICONS.heart}</svg></button>`
    );
  }
  if (isFav || isPlaylist) {
    acts.push(
      `<button class="icon-btn act-move" title="移动到其他歌单"><svg viewBox="0 0 24 24">${ACT_ICONS.move}</svg></button>`
    );
  } else {
    acts.push(
      `<button class="icon-btn act-add" title="添加到歌单"><svg viewBox="0 0 24 24">${ACT_ICONS.add}</svg></button>`
    );
  }
  if (isFav || isPlaylist) {
    acts.push(
      `<button class="icon-btn act-del" title="${isFav ? '从我喜欢移除' : '从歌单移除'}"><svg viewBox="0 0 24 24">${ACT_ICONS.trash}</svg></button>`
    );
  }
  acts.push(
    `<button class="icon-btn act-dl" title="下载"><svg viewBox="0 0 24 24">${ACT_ICONS.download}</svg></button>`
  );
  return `
  <div class="row ${playing ? 'playing' : ''} ${liked ? 'liked-row' : ''}" data-i="${opts.realIndex ?? i}" data-list="${listName}">
    <div class="r-idx">${i + 1}</div>
    <img class="r-cover" src="${esc(t.cover || PLACEHOLDER_COVER)}" alt="" loading="lazy" />
    <div class="r-main">
      <div class="r-title">${esc(t.title)}${platTag}</div>
      <div class="r-artist">${esc(t.artist) || '未知歌手'}</div>
    </div>
    ${thirdCol}
    <div class="r-dur">${t.durationMs ? fmtTime(t.durationMs / 1000) : '--:--'}</div>
    <div class="r-actions">${acts.join('')}</div>
  </div>`;
}

function renderSearch() {
  $('#search-list').innerHTML = state.results
    .map((t, i) => rowHTML(t, i, { showPlatform: true, realIndex: i }))
    .join('');
  $('#load-more').hidden = !state.hasMore;
}

/* 列表事件代理（双击播放 / 收藏 / 歌单 / 下载） */
function bindList(selector, getList) {
  $(selector).addEventListener('click', (e) => {
    const row = e.target.closest('.row');
    if (!row) return;
    const list = getList();
    const track = list[Number(row.dataset.i)];
    if (!track) return;
    if (e.target.closest('.act-like')) return toggleFav(track);
    if (e.target.closest('.act-add')) return openPlaylistPicker('add', track, row.dataset.list);
    if (e.target.closest('.act-move')) return openPlaylistPicker('move', track, row.dataset.list);
    if (e.target.closest('.act-del')) return deleteRowTrack(row, track);
    if (e.target.closest('.act-dl')) return downloadTrack(track);
  });
  $(selector).addEventListener('dblclick', (e) => {
    const row = e.target.closest('.row');
    if (!row) return;
    const list = getList();
    const track = list[Number(row.dataset.i)];
    if (track) playFromList(list, Number(row.dataset.i));
  });
}
bindList('#search-list', () => state.results);
bindList('#queue-list', () => state.queue);
bindList('#fav-list', () => state.favorites);
bindList('#recent-list', () => state.recent);
bindList('#daily-list', () => state.daily);
bindList('#chart-song-list', () => state.chartSongs);
bindList('#playlist-song-list', () => currentPlaylistTracks());

const listByName = (name) =>
  ({
    search: state.results,
    queue: state.queue,
    fav: state.favorites,
    recent: state.recent,
    daily: state.daily,
    chart: state.chartSongs,
    playlist: currentPlaylistTracks(),
  })[name] || [];

/* ---------------- 每日推荐 ---------------- */
const WEEK_CN = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
function todayLocal() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function dateLabel() {
  const d = new Date();
  return `${d.getMonth() + 1}月${d.getDate()}日 · ${WEEK_CN[d.getDay()]}`;
}

function renderDailyLoading() {
  $('#daily-date').textContent = dateLabel() + ' · DAILY MIX';
  $('#daily-sub').textContent = '正在根据你的收听口味挑选 15 首…';
  $('#daily-tags').innerHTML = '<span class="taste-chip muted">正在分析风格 / 语言 / 常听歌手</span>';
  $('#daily-list').innerHTML =
    '<div class="daily-loading">' + Array(6).fill('<div class="sk-row"></div>').join('') + '</div>';
}

function renderDaily() {
  const p = state.dailyProfile;
  $('#daily-date').textContent = dateLabel() + ' · DAILY MIX';
  const tags = [];
  if (state.dailyColdStart) {
    tags.push('<span class="taste-chip muted">刚开始听 · 先从四平台热榜里挑</span>');
  } else if (p) {
    for (const l of (p.languages || []).slice(0, 2)) {
      tags.push(
        `<span class="taste-chip"><b>${esc(l.name)}</b> ${Math.round((l.share || 0) * 100)}%</span>`
      );
    }
    for (const g of (p.genres || []).slice(0, 2)) {
      tags.push(
        `<span class="taste-chip">${esc(g.name)} ${Math.round((g.share || 0) * 100)}%</span>`
      );
    }
    if ((p.artists || []).length) {
      tags.push(
        `<span class="taste-chip muted">常听：${esc(
          p.artists
            .slice(0, 3)
            .map((a) => a.name)
            .join('、')
        )}</span>`
      );
    }
  }
  $('#daily-tags').innerHTML = tags.join('');
  $('#daily-sub').textContent = state.dailyColdStart
    ? '还没有足够的收听记录，先从四平台热榜里选了 15 首；多听几首，推荐会越来越贴近你。'
    : `根据你最近 ${p ? p.seedCount : 0} 首歌的收听记录挑选 · 每天 15 首`;
  if (state.daily.length) {
    $('#daily-list').innerHTML = state.daily
      .map((t, i) => rowHTML(t, i, { reason: true, realIndex: i, listName: 'daily' }))
      .join('');
    markLikeUI();
    highlightPlaying();
  } else {
    $('#daily-list').innerHTML = `<div class="daily-error">${esc(
      state.dailyError || '今天还没有推荐'
    )}<br><button class="btn-ghost" id="daily-retry">重新生成</button></div>`;
  }
}

async function loadDaily(force = false) {
  if (state.dailyLoading) return;
  if (!force && state.daily.length && state.dailyDate === todayLocal()) {
    renderDaily();
    return;
  }
  state.dailyLoading = true;
  state.dailyError = '';
  const stale = state.daily.length > 0 && state.dailyDate !== todayLocal();
  if (!state.daily.length) renderDailyLoading();
  else if (force || stale) {
    $('#daily-refresh').textContent = '生成中…';
    if (stale) $('#daily-sub').textContent = '正在更新今天的推荐…';
  }
  try {
    const r = await window.melody.dailyRecommend({ force });
    if (!r.ok) throw new Error(r.error || '推荐生成失败');
    state.daily = r.tracks || [];
    state.dailyProfile = r.profile || null;
    state.dailyDate = r.date || '';
    state.dailyColdStart = !!r.coldStart;
    state.dailyLoading = false;
    if (force) toast('已换一批');
    renderDaily();
  } catch (e) {
    state.dailyLoading = false;
    state.dailyError = e.message;
    if (state.daily.length) toast('换一批失败：' + e.message, true);
    renderDaily();
  } finally {
    $('#daily-refresh').textContent = '换一批';
  }
}

$('#daily-play-all').addEventListener('click', () => {
  if (state.daily.length) playFromList(state.daily, 0);
  else toast('推荐还没准备好', true);
});
$('#daily-refresh').addEventListener('click', () => loadDaily(true));
$('#daily-list').addEventListener('click', (e) => {
  if (e.target.closest('#daily-retry')) loadDaily(true);
});
// 跨过凌晨时自动换成新一天
setInterval(() => {
  if (state.view === 'daily' && state.dailyDate && state.dailyDate !== todayLocal()) loadDaily(false);
}, 60 * 1000);

/* ---------------- 热榜 ---------------- */
const CHART_GROUP_ORDER = [
  '官方榜单',
  '热门榜单',
  '咪咕特色榜',
  '咪咕尖叫榜',
  '精选榜单',
  '特色榜单',
  '风格榜单',
  '语言/地区',
  '全球榜单',
  '其他榜单',
];
const CHART_ICON =
  '<svg viewBox="0 0 24 24"><path d="M5 20V10M12 20V4M19 20v-6"/></svg>';

function chartCardHTML(c) {
  const cover = c.cover
    ? `<img class="cover-fallback" src="${esc(c.cover)}" alt="" loading="lazy" />`
    : `<div class="wp-ph">${CHART_ICON}</div>`;
  const sub = [c.updateFrequency, c.trackCount ? `${c.trackCount}首` : ''].filter(Boolean).join(' · ');
  return `<div class="chart-card" data-id="${esc(c.id)}">
    <div class="chart-cover">${cover}</div>
    <div class="chart-name" title="${esc(c.name)}">${esc(c.name)}</div>
    <div class="chart-sub">${esc(sub || '排行榜')}</div>
  </div>`;
}

function renderCharts() {
  const groups = new Map();
  for (const c of state.chartCharts) {
    const g = c.group || '其他榜单';
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(c);
  }
  const ordered = [...groups.entries()].sort((a, b) => {
    const ia = CHART_GROUP_ORDER.indexOf(a[0]);
    const ib = CHART_GROUP_ORDER.indexOf(b[0]);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
  });
  $('#chart-groups').innerHTML = ordered
    .map(
      ([name, list]) => `<section class="chart-group">
        <div class="chart-group-title">${esc(name)} <em>${list.length} 个榜单</em></div>
        <div class="chart-grid">${list.map((c) => chartCardHTML(c)).join('')}</div>
      </section>`
    )
    .join('');
}

async function loadCharts(force = false) {
  if (state.chartLoading) return;
  if (!force && state.chartCharts.length) {
    renderCharts();
    return;
  }
  state.chartLoading = true;
  $('#chart-groups').innerHTML = '<div class="chart-loading">正在抓取榜单…</div>';
  const platform = state.chartPlatform;
  try {
    const r = await window.melody.chartList(platform);
    if (platform !== state.chartPlatform) return;
    if (!r.ok) throw new Error(r.error || '榜单获取失败');
    state.chartCharts = (r.charts || []).map((c) => ({ ...c, platform }));
    state.chartLoading = false;
    renderCharts();
  } catch (e) {
    if (platform !== state.chartPlatform) return;
    state.chartLoading = false;
    $('#chart-groups').innerHTML = `<div class="daily-error">${esc(
      e.message
    )}<br><button class="btn-ghost" id="chart-retry">重试</button></div>`;
  }
}

function showChartIndex() {
  $('#chart-detail').hidden = true;
  $('#chart-index').hidden = false;
  state.chartSel = null;
  state.chartSongs = [];
}

function renderChartSongs() {
  $('#chart-song-list').innerHTML = state.chartSongs.length
    ? state.chartSongs
        .map((t, i) => rowHTML(t, i, { realIndex: i, listName: 'chart' }))
        .join('')
    : '<div class="daily-error">这个榜单暂时没有取到歌曲</div>';
  markLikeUI();
  highlightPlaying();
}

async function openChart(chart) {
  state.chartSel = chart;
  state.chartSongs = [];
  state.chartSongsLoading = true;
  $('#chart-index').hidden = true;
  $('#chart-detail').hidden = false;
  $('#chart-detail-cover').src = chart.cover || PLACEHOLDER_COVER;
  $('#chart-detail-platform').textContent = `${PLATFORM_NAMES[chart.platform] || ''} · 热榜`;
  $('#chart-detail-name').textContent = chart.name || '';
  $('#chart-detail-desc').textContent = chart.description || '';
  $('#chart-detail-desc').hidden = !chart.description;
  $('#chart-detail-meta').textContent = [
    chart.updateFrequency,
    chart.trackCount ? `${chart.trackCount} 首` : '',
  ]
    .filter(Boolean)
    .join(' · ');
  $('#chart-song-list').innerHTML = '<div class="chart-loading">正在取榜单歌曲…</div>';
  $('#main').scrollTop = 0;
  try {
    const r = await window.melody.chartSongs({
      platform: chart.platform,
      id: chart.id,
      limit: 100,
    });
    if (state.chartSel !== chart) return;
    if (!r.ok) throw new Error(r.error || '榜单歌曲获取失败');
    state.chartSongs = r.tracks || [];
    state.chartSongsLoading = false;
    const meta = r.chart || {};
    if (meta.name) $('#chart-detail-name').textContent = meta.name;
    if (meta.description) {
      $('#chart-detail-desc').textContent = meta.description;
      $('#chart-detail-desc').hidden = false;
    }
    if (meta.cover) $('#chart-detail-cover').src = meta.cover;
    const count = meta.trackCount || chart.trackCount;
    $('#chart-detail-meta').textContent = [
      meta.updateFrequency || chart.updateFrequency,
      count ? `${count} 首` : '',
      state.chartSongs.length ? `显示前 ${state.chartSongs.length} 首` : '',
    ]
      .filter(Boolean)
      .join(' · ');
    renderChartSongs();
  } catch (e) {
    if (state.chartSel !== chart) return;
    state.chartSongsLoading = false;
    $('#chart-song-list').innerHTML = `<div class="daily-error">${esc(
      e.message
    )}<br><button class="btn-ghost" id="chart-songs-retry">重试</button></div>`;
  }
}

$('#chart-back').addEventListener('click', showChartIndex);
$('#chart-play-all').addEventListener('click', () => {
  if (state.chartSongs.length) playFromList(state.chartSongs, 0);
  else toast('榜单歌曲还没准备好', true);
});
$('#chart-platforms').addEventListener('click', (e) => {
  const chip = e.target.closest('.chip');
  if (!chip) return;
  const platform = chip.dataset.platform;
  if (platform === state.chartPlatform && state.chartCharts.length) return;
  state.chartPlatform = platform;
  state.chartCharts = [];
  state.chartLoading = false;
  document
    .querySelectorAll('#chart-platforms .chip')
    .forEach((c) => c.classList.toggle('active', c === chip));
  showChartIndex();
  loadCharts(true);
});
$('#chart-groups').addEventListener('click', (e) => {
  if (e.target.closest('#chart-retry')) return loadCharts(true);
  const card = e.target.closest('.chart-card');
  if (!card) return;
  const chart = state.chartCharts.find((c) => String(c.id) === card.dataset.id);
  if (chart) openChart(chart);
});
$('#chart-song-list').addEventListener('click', (e) => {
  if (e.target.closest('#chart-songs-retry') && state.chartSel) openChart(state.chartSel);
});

/* ---------------- 收藏 / 最近 ---------------- */
function toggleFav(track) {
  const i = state.favorites.findIndex((f) => keyOf(f) === keyOf(track));
  if (i > -1) {
    state.favorites.splice(i, 1);
    toast('已从「我喜欢」移除');
  } else {
    state.favorites.unshift({ ...cleanTrack(track), likedAt: Date.now() });
    toast('已加入「我喜欢」');
  }
  persist.favorites();
  renderBadges();
  markLikeUI();
  if (state.view === 'fav') renderFav();
  syncPlayerFavBtn();
}

function markLikeUI() {
  document.querySelectorAll('.row').forEach((row) => {
    const t = listByName(row.dataset.list)[Number(row.dataset.i)];
    if (!t) return;
    const liked = state.favorites.some((f) => keyOf(f) === keyOf(t));
    row.classList.toggle('liked-row', liked);
    const btn = row.querySelector('.act-like');
    if (btn) btn.classList.toggle('liked', liked);
  });
}

function pushRecent(track) {
  state.recent = [{ ...track, playedAt: Date.now() }, ...state.recent.filter((t) => keyOf(t) !== keyOf(track))].slice(0, 100);
  persist.recent();
}

function renderFav() {
  $('#fav-list').innerHTML = state.favorites.length
    ? state.favorites
        .map((t, i) => rowHTML(t, i, { showPlatform: true, listName: 'fav' }))
        .join('')
    : emptyRow('还没有喜欢的歌曲，双击任意歌曲开始听');
  markLikeUI();
}
function renderRecent() {
  $('#recent-list').innerHTML = state.recent.length
    ? state.recent
        .map((t, i) => rowHTML(t, i, { showPlatform: true, listName: 'recent' }))
        .join('')
    : emptyRow('暂无播放记录');
  markLikeUI();
}
function renderQueue() {
  $('#queue-list').innerHTML = state.queue.length
    ? state.queue
        .map((t, i) => rowHTML(t, i, { showPlatform: true, listName: 'queue' }))
        .join('')
    : emptyRow('队列为空，去搜索页双击歌曲吧');
  markLikeUI();
}
const emptyRow = (text) => `<div class="r-empty" style="text-align:center;color:var(--text-3);padding:60px 0">${esc(text)}</div>`;

/* ---------------- 自定义歌单 / 收藏夹管理 ---------------- */
const PL_ICON_PATH =
  '<path d="M4 6h11M4 11h11M4 16h7"/><circle cx="18" cy="16" r="2.5"/><path d="M20.5 16V8l-3 1"/>';
const PL_ICON = `<svg viewBox="0 0 24 24">${PL_ICON_PATH}</svg>`;
const PENCIL_ICON =
  '<svg viewBox="0 0 24 24"><path d="M4 20h4L19 9l-4-4L4 16v4z"/><path d="M13.5 6.5l4 4"/></svg>';

function normalizePlaylists(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const p of raw) {
    if (!p || typeof p !== 'object') continue;
    let id = String(p.id || '');
    if (!id || seen.has(id)) {
      id = `pl_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    }
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      name: String(p.name || '未命名歌单').trim() || '未命名歌单',
      tracks: Array.isArray(p.tracks) ? p.tracks.filter((t) => t && t.id && t.title) : [],
      createdAt: Number(p.createdAt) || Date.now(),
      updatedAt: Number(p.updatedAt) || Date.now(),
    });
  }
  return out;
}

function cleanTrack(t) {
  const out = {};
  for (const k of [
    'platform',
    'id',
    'title',
    'artist',
    'album',
    'durationMs',
    'cover',
    'vip',
    'copyrightId',
    'contentId',
    'songId',
    'albumId',
    'hash',
    'artistIds',
  ]) {
    if (t[k] !== undefined && t[k] !== null && t[k] !== '') out[k] = t[k];
  }
  return out;
}

const getPlaylist = (id) => state.playlists.find((p) => p.id === id) || null;
const currentPlaylist = () => (state.playlistSel ? getPlaylist(state.playlistSel) : null);
const currentPlaylistTracks = () => {
  const p = currentPlaylist();
  return p ? p.tracks : [];
};
const targetName = (target) =>
  target === 'fav' ? '我喜欢' : (getPlaylist(target) && getPlaylist(target).name) || '歌单';

function targetHas(target, track) {
  if (target === 'fav') return state.favorites.some((t) => keyOf(t) === keyOf(track));
  const p = getPlaylist(target);
  return !!p && p.tracks.some((t) => keyOf(t) === keyOf(track));
}

function ensureFavorite(track) {
  if (state.favorites.some((f) => keyOf(f) === keyOf(track))) return false;
  state.favorites.unshift({ ...cleanTrack(track), likedAt: Date.now() });
  return true;
}

function ensurePlaylistTrack(pl, track) {
  if (!pl) return false;
  if (pl.tracks.some((t) => keyOf(t) === keyOf(track))) return false;
  pl.tracks.unshift({ ...cleanTrack(track), addedAt: Date.now() });
  pl.updatedAt = Date.now();
  return true;
}

function removeFavoriteTrack(track) {
  const i = state.favorites.findIndex((f) => keyOf(f) === keyOf(track));
  if (i < 0) return false;
  state.favorites.splice(i, 1);
  return true;
}

function removePlaylistTrack(pl, track) {
  if (!pl) return false;
  const i = pl.tracks.findIndex((t) => keyOf(t) === keyOf(track));
  if (i < 0) return false;
  pl.tracks.splice(i, 1);
  pl.updatedAt = Date.now();
  return true;
}

function addTrackToTarget(target, track) {
  if (target === 'fav') {
    if (!ensureFavorite(track)) return { ok: false, error: '已在「我喜欢」中' };
    persist.favorites();
    return { ok: true, name: '我喜欢' };
  }
  const pl = getPlaylist(target);
  if (!pl) return { ok: false, error: '歌单不存在' };
  if (!ensurePlaylistTrack(pl, track)) return { ok: false, error: `已在「${pl.name}」中` };
  persist.playlists();
  return { ok: true, name: pl.name };
}

function moveTrackToTarget(source, target, track) {
  if (!source) return { ok: false, error: '当前列表不支持移动' };
  if (source === target) return { ok: false, error: '不能移动到当前歌单' };
  let added = false;
  if (target === 'fav') {
    added = ensureFavorite(track);
  } else {
    const dst = getPlaylist(target);
    if (!dst) return { ok: false, error: '目标歌单不存在' };
    added = ensurePlaylistTrack(dst, track);
  }
  let removed = false;
  if (source === 'fav') {
    removed = removeFavoriteTrack(track);
  } else {
    const src = getPlaylist(source);
    if (src) removed = removePlaylistTrack(src, track);
  }
  if (!added && !removed) return { ok: false, error: '歌曲不在当前歌单中' };
  if (source === 'fav' || target === 'fav') persist.favorites();
  if (source !== 'fav' || target !== 'fav') persist.playlists();
  return { ok: true, name: targetName(target) };
}

function deleteRowTrack(row, track) {
  const listName = row.dataset.list;
  if (listName === 'fav') {
    if (!removeFavoriteTrack(track)) return;
    persist.favorites();
    refreshAfterLibraryChange();
    toast('已从「我喜欢」移除');
  } else if (listName === 'playlist') {
    const pl = currentPlaylist();
    if (!pl || !removePlaylistTrack(pl, track)) return;
    persist.playlists();
    refreshAfterLibraryChange();
    toast(`已从「${pl.name}」移除`);
  }
}

function refreshAfterLibraryChange() {
  renderBadges();
  if (state.view === 'fav') renderFav();
  else if (state.view === 'playlists') renderPlaylistsView();
  else if (state.view === 'recent') renderRecent();
  else if (state.view === 'queue') renderQueue();
  markLikeUI();
  syncPlayerFavBtn();
}

function createPlaylist(name) {
  const n = String(name || '').trim();
  if (!n) return { ok: false, error: '歌单名称不能为空' };
  if (n.length > 40) return { ok: false, error: '歌单名称最多 40 个字' };
  if (state.playlists.some((p) => p.name.toLowerCase() === n.toLowerCase())) {
    return { ok: false, error: '已有同名歌单' };
  }
  const pl = {
    id: `pl_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
    name: n,
    tracks: [],
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
  state.playlists.unshift(pl);
  persist.playlists();
  return { ok: true, playlist: pl };
}

function renamePlaylist(pl, name) {
  const n = String(name || '').trim();
  if (!n) return { ok: false, error: '歌单名称不能为空' };
  if (n.length > 40) return { ok: false, error: '歌单名称最多 40 个字' };
  if (state.playlists.some((p) => p.id !== pl.id && p.name.toLowerCase() === n.toLowerCase())) {
    return { ok: false, error: '已有同名歌单' };
  }
  pl.name = n;
  pl.updatedAt = Date.now();
  persist.playlists();
  return { ok: true };
}

function deletePlaylist(pl) {
  const i = state.playlists.findIndex((p) => p.id === pl.id);
  if (i < 0) return;
  state.playlists.splice(i, 1);
  if (state.playlistSel === pl.id) state.playlistSel = null;
  persist.playlists();
}

/* ---------------- 歌单视图 ---------------- */
function playlistMosaic(pl) {
  const covers = [];
  for (const t of pl.tracks || []) {
    if (t.cover && !covers.includes(t.cover)) covers.push(t.cover);
    if (covers.length >= 4) break;
  }
  if (!covers.length) return `<div class="pl-mosaic empty">${PL_ICON}</div>`;
  const cls = covers.length === 1 ? 'one' : covers.length === 2 ? 'two' : '';
  const cells = covers.length === 3 ? [...covers, covers[0]] : covers;
  return `<div class="pl-mosaic ${cls}">${cells
    .map((c) => `<img class="cover-fallback" src="${esc(c)}" alt="" loading="lazy" />`)
    .join('')}</div>`;
}

function renderPlaylistIndex() {
  $('#playlist-head').hidden = false;
  $('#playlist-index').hidden = false;
  $('#playlist-detail').hidden = true;
  const cards = [
    `<div class="pl-card" data-kind="fav" title="我喜欢">
      <div class="pl-mosaic fav"><svg viewBox="0 0 24 24">${ACT_ICONS.heart}</svg></div>
      <div class="pl-card-name">我喜欢</div>
      <div class="pl-card-sub">${state.favorites.length} 首歌曲</div>
    </div>`,
  ];
  for (const p of state.playlists) {
    cards.push(`<div class="pl-card" data-id="${esc(p.id)}">
      ${playlistMosaic(p)}
      <div class="pl-card-menu">
        <button class="icon-btn pl-rename" title="重命名" data-id="${esc(p.id)}">${PENCIL_ICON}</button>
        <button class="icon-btn pl-delete" title="删除歌单" data-id="${esc(p.id)}"><svg viewBox="0 0 24 24">${ACT_ICONS.trash}</svg></button>
      </div>
      <div class="pl-card-name" title="${esc(p.name)}">${esc(p.name)}</div>
      <div class="pl-card-sub">${p.tracks.length} 首歌曲</div>
    </div>`);
  }
  if (!state.playlists.length) {
    cards.push(
      '<div class="pl-empty-hint">还没有自定义歌单，点右上角「新建歌单」创建一个吧。</div>'
    );
  }
  $('#playlist-grid').innerHTML = cards.join('');
}

function renderPlaylistDetail(pl) {
  $('#playlist-head').hidden = true;
  $('#playlist-index').hidden = true;
  $('#playlist-detail').hidden = false;
  $('#playlist-detail-art').innerHTML = playlistMosaic(pl);
  $('#playlist-detail-name').textContent = pl.name;
  const d = new Date(pl.createdAt || Date.now());
  $('#playlist-detail-meta').textContent = `${pl.tracks.length} 首歌曲 · 创建于 ${d.getFullYear()}/${
    d.getMonth() + 1
  }/${d.getDate()}`;
  $('#playlist-song-list').innerHTML = pl.tracks.length
    ? pl.tracks
        .map((t, i) => rowHTML(t, i, { showPlatform: true, listName: 'playlist' }))
        .join('')
    : emptyRow('这个歌单还是空的 — 在搜索、每日推荐或热榜里点「添加到歌单」加入歌曲');
  markLikeUI();
  highlightPlaying();
}

function renderPlaylistsView() {
  const pl = currentPlaylist();
  if (pl) renderPlaylistDetail(pl);
  else renderPlaylistIndex();
}

function openPlaylist(id) {
  state.playlistSel = id;
  renderPlaylistsView();
  $('#main').scrollTop = 0;
}

$('#playlist-new').addEventListener('click', () => openCreatePlaylistModal());
$('#playlist-grid').addEventListener('click', (e) => {
  const renameBtn = e.target.closest('.pl-rename');
  if (renameBtn) {
    const pl = getPlaylist(renameBtn.dataset.id);
    if (pl) openRenamePrompt(pl);
    return;
  }
  const deleteBtn = e.target.closest('.pl-delete');
  if (deleteBtn) {
    const pl = getPlaylist(deleteBtn.dataset.id);
    if (pl) openDeletePlaylistConfirm(pl);
    return;
  }
  const card = e.target.closest('.pl-card');
  if (!card) return;
  if (card.dataset.kind === 'fav') return switchView('fav');
  if (card.dataset.id) openPlaylist(card.dataset.id);
});
$('#playlist-back').addEventListener('click', () => {
  state.playlistSel = null;
  renderPlaylistsView();
});
$('#playlist-rename').addEventListener('click', () => {
  const pl = currentPlaylist();
  if (pl) openRenamePrompt(pl);
});
$('#playlist-delete').addEventListener('click', () => {
  const pl = currentPlaylist();
  if (pl) openDeletePlaylistConfirm(pl);
});
$('#playlist-play-all').addEventListener('click', () => {
  const pl = currentPlaylist();
  if (pl && pl.tracks.length) playFromList(pl.tracks, 0);
  else toast('歌单还是空的', true);
});
$('#fav-play-all').addEventListener('click', () => {
  if (state.favorites.length) playFromList(state.favorites, 0);
  else toast('还没有喜欢的歌曲', true);
});

/* ---------------- 歌单弹窗（添加 / 移动 / 输入 / 确认） ---------------- */
function closeModal() {
  state.modal = null;
  document.body.classList.remove('modal-open');
  const root = $('#modal-root');
  if (root) root.innerHTML = '';
}

function openPlaylistPicker(mode, track, source) {
  if (!track) return;
  const sourceId =
    mode === 'move' ? (source === 'fav' ? 'fav' : source === 'playlist' ? state.playlistSel : '') : '';
  if (mode === 'move' && !sourceId) return;
  state.modal = { type: 'picker', mode, track: cleanTrack(track), sourceId };
  renderModal();
}

function pickerHTML(m) {
  const track = m.track;
  const targets = [];
  if (m.mode === 'add' || m.sourceId !== 'fav') {
    targets.push({
      id: 'fav',
      name: '我喜欢',
      count: state.favorites.length,
      isFav: true,
      has: targetHas('fav', track),
    });
  }
  for (const p of state.playlists) {
    if (m.mode === 'move' && m.sourceId === p.id) continue;
    targets.push({
      id: p.id,
      name: p.name,
      count: p.tracks.length,
      isFav: false,
      has: targetHas(p.id, track),
    });
  }
  const items = targets.length
    ? targets
        .map(
          (t) => `<button class="picker-item" data-target="${esc(t.id)}">
            <span class="pk-ico ${t.isFav ? 'fav' : ''}"><svg viewBox="0 0 24 24">${
              t.isFav ? ACT_ICONS.heart : PL_ICON_PATH
            }</svg></span>
            <span class="pk-name">${esc(t.name)}</span>
            <span class="pk-count">${t.count} 首</span>
            ${t.has ? `<span class="pk-badge">${m.mode === 'add' ? '已添加' : '已在其中'}</span>` : ''}
          </button>`
        )
        .join('')
    : `<div class="picker-empty">${
        m.mode === 'move'
          ? '没有其他歌单可以移动，直接在下方新建一个吧。'
          : '还没有歌单，直接在下方新建一个吧。'
      }</div>`;
  const isAdd = m.mode === 'add';
  return `<div class="modal-mask">
    <div class="modal-card picker-card" role="dialog" aria-modal="true">
      <div class="modal-head">
        <div>
          <div class="modal-kicker">${isAdd ? 'ADD TO PLAYLIST' : 'MOVE TO PLAYLIST'}</div>
          <h3>${isAdd ? '添加到歌单' : '移动到歌单'}</h3>
          <div class="pk-artist" style="margin-top:4px">${
            isAdd ? '选择要加入的歌单' : '选择目标歌单，歌曲会从当前歌单移除'
          }</div>
        </div>
        <button class="icon-btn modal-close" title="关闭"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button>
      </div>
      <div class="picker-track">
        <img class="cover-fallback" src="${esc(track.cover || PLACEHOLDER_COVER)}" alt="" />
        <div style="min-width:0">
          <div class="pk-title">${esc(track.title)}</div>
          <div class="pk-artist">${esc(track.artist || '未知歌手')}</div>
        </div>
      </div>
      <div class="picker-list">${items}</div>
      <div class="picker-new">
        <input id="picker-new-name" class="modal-input" type="text" maxlength="40" placeholder="新歌单名称…" />
        <button class="btn-primary" id="picker-new-btn">新建并${isAdd ? '添加' : '移动'}</button>
      </div>
    </div>
  </div>`;
}

function promptHTML(m) {
  return `<div class="modal-mask">
    <div class="modal-card prompt-card" role="dialog" aria-modal="true">
      <div class="modal-head">
        <div>
          <div class="modal-kicker">${esc(m.kicker || 'PLAYLIST')}</div>
          <h3>${esc(m.title || '')}</h3>
        </div>
        <button class="icon-btn modal-close" title="关闭"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button>
      </div>
      <div class="modal-body">
        ${m.subtitle ? `<p>${esc(m.subtitle)}</p>` : ''}
        <input id="modal-input" class="modal-input" type="text" maxlength="40" value="${esc(
          m.value || ''
        )}" placeholder="${esc(m.placeholder || '')}" />
      </div>
      <div class="modal-foot">
        <button class="btn-ghost" id="modal-cancel">取消</button>
        <button class="btn-primary" id="modal-confirm">${esc(m.confirmText || '确定')}</button>
      </div>
    </div>
  </div>`;
}

function confirmHTML(m) {
  return `<div class="modal-mask">
    <div class="modal-card confirm-card" role="dialog" aria-modal="true">
      <div class="modal-head">
        <div>
          <div class="modal-kicker">${esc(m.kicker || '确认')}</div>
          <h3>${esc(m.title || '')}</h3>
        </div>
        <button class="icon-btn modal-close" title="关闭"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button>
      </div>
      <div class="modal-body"><p>${esc(m.message || '')}</p></div>
      <div class="modal-foot">
        <button class="btn-ghost" id="modal-cancel">取消</button>
        <button class="btn-primary ${m.danger ? 'danger' : ''}" id="modal-confirm">${esc(
          m.confirmText || '确定'
        )}</button>
      </div>
    </div>
  </div>`;
}

function renderModal() {
  const root = $('#modal-root');
  const m = state.modal;
  if (!m) {
    root.innerHTML = '';
    document.body.classList.remove('modal-open');
    return;
  }
  document.body.classList.add('modal-open');
  if (m.type === 'picker') root.innerHTML = pickerHTML(m);
  else if (m.type === 'prompt') root.innerHTML = promptHTML(m);
  else if (m.type === 'confirm') root.innerHTML = confirmHTML(m);

  const mask = root.querySelector('.modal-mask');
  if (mask) mask.addEventListener('click', (e) => { if (e.target === mask) closeModal(); });
  root.querySelector('.modal-close')?.addEventListener('click', closeModal);

  if (m.type === 'picker') {
    root.querySelectorAll('.picker-item').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = btn.dataset.target;
        if (m.mode === 'add') {
          const r = addTrackToTarget(target, m.track);
          if (!r.ok) return toast(r.error, true);
          closeModal();
          refreshAfterLibraryChange();
          toast(`已添加到「${r.name}」`);
        } else {
          const r = moveTrackToTarget(m.sourceId, target, m.track);
          if (!r.ok) return toast(r.error, true);
          closeModal();
          refreshAfterLibraryChange();
          toast(`已移动到「${r.name}」`);
        }
      });
    });
    const input = root.querySelector('#picker-new-name');
    const createBtn = root.querySelector('#picker-new-btn');
    const submit = () => {
      const c = createPlaylist(input ? input.value : '');
      if (!c.ok) {
        toast(c.error, true);
        if (input) input.focus();
        return;
      }
      const pl = c.playlist;
      if (m.mode === 'add') {
        ensurePlaylistTrack(pl, m.track);
        persist.playlists();
        closeModal();
        refreshAfterLibraryChange();
        toast(`已添加到「${pl.name}」`);
      } else {
        const r = moveTrackToTarget(m.sourceId, pl.id, m.track);
        if (!r.ok) {
          deletePlaylist(pl);
          renderBadges();
          toast(r.error, true);
          if (input) input.focus();
          return;
        }
        closeModal();
        refreshAfterLibraryChange();
        toast(`已移动到「${pl.name}」`);
      }
    };
    createBtn?.addEventListener('click', submit);
    input?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        submit();
      }
    });
  } else if (m.type === 'prompt') {
    const input = root.querySelector('#modal-input');
    const submit = () => {
      const ok = m.onConfirm ? m.onConfirm(input ? input.value : '') : true;
      if (ok === false) {
        if (input) input.focus();
        return;
      }
      closeModal();
    };
    root.querySelector('#modal-confirm')?.addEventListener('click', submit);
    root.querySelector('#modal-cancel')?.addEventListener('click', closeModal);
    input?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        submit();
      }
    });
    setTimeout(() => {
      if (input) {
        input.focus();
        input.select();
      }
    }, 0);
  } else if (m.type === 'confirm') {
    root.querySelector('#modal-confirm')?.addEventListener('click', () => {
      if (m.onConfirm) m.onConfirm();
      closeModal();
    });
    root.querySelector('#modal-cancel')?.addEventListener('click', closeModal);
  }
}

function openPromptModal(opts) {
  state.modal = { type: 'prompt', ...opts };
  renderModal();
}

function openConfirmModal(opts) {
  state.modal = { type: 'confirm', ...opts };
  renderModal();
}

function openCreatePlaylistModal() {
  openPromptModal({
    kicker: 'NEW PLAYLIST',
    title: '新建歌单',
    subtitle: '给歌单起个名字，之后可以在搜索、每日推荐和热榜里把歌加进来。',
    value: '',
    placeholder: '例如：深夜粤语、通勤循环',
    confirmText: '创建',
    onConfirm: (val) => {
      const r = createPlaylist(val);
      if (!r.ok) {
        toast(r.error, true);
        return false;
      }
      renderBadges();
      if (state.view === 'playlists') {
        state.playlistSel = r.playlist.id;
        renderPlaylistsView();
      }
      toast(`已创建歌单「${r.playlist.name}」`);
      return true;
    },
  });
}

function openRenamePrompt(pl) {
  openPromptModal({
    kicker: 'RENAME PLAYLIST',
    title: '重命名歌单',
    value: pl.name,
    placeholder: '歌单名称',
    confirmText: '保存',
    onConfirm: (val) => {
      const r = renamePlaylist(pl, val);
      if (!r.ok) {
        toast(r.error, true);
        return false;
      }
      if (state.view === 'playlists') renderPlaylistsView();
      toast('歌单已重命名');
      return true;
    },
  });
}

function openDeletePlaylistConfirm(pl) {
  openConfirmModal({
    kicker: 'DELETE PLAYLIST',
    title: '删除歌单',
    danger: true,
    confirmText: '删除',
    message: `确定删除歌单「${pl.name}」？其中的 ${pl.tracks.length} 首歌曲只会从歌单移除，不会影响「我喜欢」和其他歌单。`,
    onConfirm: () => {
      deletePlaylist(pl);
      renderBadges();
      if (state.view === 'playlists') renderPlaylistsView();
      toast(`已删除歌单「${pl.name}」`);
    },
  });
}

$('#clear-queue').addEventListener('click', () => {
  state.queue = state.current ? [state.current] : [];
  state.queueIndex = state.current ? 0 : -1;
  renderQueue();
  toast('队列已清空');
});

/* ---------------- 播放 ---------------- */
function playFromList(list, index) {
  state.queue = list.slice();
  state.queueIndex = index;
  playCurrent(list[index]);
}

async function playCurrent(track) {
  if (!track) return;
  if (state.loadingTrack) return;
  state.loadingTrack = true;
  state.current = track;
  updatePlayerMeta(track, '加载中…');
  highlightPlaying();
  try {
    const r = await window.melody.resolve(track);
    if (!r.ok) throw new Error(r.error || '无法播放');
    const finalTrack = r.track && keyOf(r.track) !== keyOf(track) ? r.track : track;
    finalTrack.__via = PLATFORM_NAMES[r.via] || r.via;
    finalTrack.__playUrl = r.url;
    finalTrack.__cacheKey = r.cacheKey || '';
    finalTrack.cover = r.cover || finalTrack.cover;
    finalTrack.__coverRemote = track.cover || '';
    if (keyOf(finalTrack) !== keyOf(track)) {
      finalTrack.__fallbackFrom = PLATFORM_NAMES[track.platform] || track.platform;
    }
    state.current = finalTrack;
    // 替换队列中的条目，保持队列指针正确
    const qi = state.queue.findIndex((t) => keyOf(t) === keyOf(track));
    if (qi > -1) {
      state.queue[qi] = finalTrack;
      state.queueIndex = qi;
    }
    setCacheBadge(r.cached ? '本地缓存' : '缓存中', !!r.cached);
    audio.src = finalTrack.__playUrl;
    await audio.play();
    updatePlayerMeta(finalTrack);
    pushRecent(finalTrack);
    window.melody.recordPlay(finalTrack, false).catch(() => {});
    syncPlayerFavBtn();
    highlightPlaying();
    loadLyric(finalTrack);
    persist.settings();
  } catch (err) {
    updatePlayerMeta(state.current, '播放失败');
    setCacheBadge('');
    toast('播放失败：' + err.message, true);
  } finally {
    state.loadingTrack = false;
  }
}

function setCacheBadge(text, local = false) {
  const el = $('#pl-cache');
  if (!el) return;
  el.hidden = !text;
  el.textContent = text || '';
  el.classList.toggle('local', !!text && local);
}

function updatePlayerMeta(track, sub) {
  $('#pl-title').textContent = track.title || '未在播放';
  $('#pl-artist').textContent =
    sub || [track.artist, track.__via ? `${track.__via}音源` : ''].filter(Boolean).join(' · ') || '拾音';
  $('#pl-cover').src = track.cover || '';
  $('#now-mini').hidden = false;
  $('#now-mini-cover').src = track.cover || '';
  $('#now-mini-title').textContent = track.title || '';
  $('#now-mini-artist').textContent = track.artist || '';
  $('#ly-title').textContent = track.title || '';
  $('#ly-artist').textContent = track.artist || '';
  $('#ly-cover').src = track.cover || '';
  const srcEl = $('#ly-src');
  if (srcEl) srcEl.textContent = track.__via ? `音源：${track.__via}` : '';
  document.title = track.title ? `${track.title} - 拾音` : '拾音';
  // 系统媒体浮层（MediaSession）
  if ('mediaSession' in navigator) {
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: track.title || '',
        artist: track.artist || '',
        album: track.album || '',
        artwork: track.cover ? [{ src: track.cover, sizes: '512x512' }] : [],
      });
    } catch {}
  }
}

if ('mediaSession' in navigator) {
  try {
    navigator.mediaSession.setActionHandler('play', () => audio.play());
    navigator.mediaSession.setActionHandler('pause', () => audio.pause());
    navigator.mediaSession.setActionHandler('previoustrack', () => nextTrack(false, true));
    navigator.mediaSession.setActionHandler('nexttrack', () => nextTrack(false));
  } catch {}
}

function highlightPlaying() {
  document.querySelectorAll('.row').forEach((row) => {
    const t = listByName(row.dataset.list)[Number(row.dataset.i)];
    row.classList.toggle('playing', !!t && !!state.current && keyOf(t) === keyOf(state.current));
  });
  if (state.view === 'queue') renderQueue();
}

function syncPlayerFavBtn() {
  const liked = state.current && state.favorites.some((f) => keyOf(f) === keyOf(state.current));
  $('#btn-fav-player').classList.toggle('liked', !!liked);
}

/* ---------------- 音频事件 ---------------- */
audio.addEventListener('play', () => {
  state.playing = true;
  $('#ic-play').style.display = 'none';
  $('#ic-pause').style.display = '';
});
audio.addEventListener('pause', () => {
  state.playing = false;
  $('#ic-play').style.display = '';
  $('#ic-pause').style.display = 'none';
});
audio.addEventListener('ended', () => {
  if (state.current) window.melody.recordPlay(state.current, true).catch(() => {});
  nextTrack(true);
});
audio.addEventListener('playing', () => {
  failStreak = 0;
  retryDone = false;
});

// 播放链接失效自动重取一次；仍失败则自动跳下一首
let retryDone = false;
let failStreak = 0;
function autoSkip() {
  failStreak += 1;
  if (state.queue.length > 1 && failStreak <= state.queue.length) {
    toast('这首播不了，自动切下一首');
    setTimeout(() => nextTrack(false), 900);
  } else {
    toast('播放失败', true);
  }
}
audio.addEventListener('error', () => {
  if (!audio.src || !state.current || state.loadingTrack) return;
  if (!retryDone) {
    retryDone = true;
    const at = audio.currentTime || 0;
    const t = state.current;
    toast('播放链接失效，重新获取…');
    const key = t.__cacheKey;
    Promise.resolve(key ? window.melody.cacheInvalidate(key) : null)
      .then(() => window.melody.resolve(t))
      .then((r) => {
        if (r.ok) {
          t.__cacheKey = r.cacheKey || '';
          if (r.cover) {
            t.cover = r.cover;
            updatePlayerMeta(t);
          }
          setCacheBadge(r.cached ? '本地缓存' : '缓存中', !!r.cached);
          audio.src = r.url;
          audio.currentTime = at;
          audio.play().catch(autoSkip);
        } else {
          autoSkip();
        }
      })
      .catch(autoSkip);
  } else {
    autoSkip();
  }
});
audio.addEventListener('timeupdate', () => {
  if (state.seekLock) return;
  const d = audio.duration || 0;
  $('#time-cur').textContent = fmtTime(audio.currentTime);
  $('#time-total').textContent = fmtTime(d);
  const p = d ? (audio.currentTime / d) * 1000 : 0;
  $('#progress').value = p;
  updateRangeFill($('#progress'));
  tickLyric(audio.currentTime);
});

$('#btn-play').addEventListener('click', () => {
  if (!audio.src) {
    if (state.results.length) playFromList(state.results, 0);
    return;
  }
  audio.paused ? audio.play() : audio.pause();
});
$('#btn-prev').addEventListener('click', () => nextTrack(false, true));
$('#btn-next').addEventListener('click', () => nextTrack(false));
$('#btn-fav-player').addEventListener('click', () => state.current && toggleFav(state.current));
$('#btn-dl').addEventListener('click', () => state.current && downloadTrack(state.current));

$('#progress').addEventListener('input', (e) => {
  state.seekLock = true;
  updateRangeFill(e.target);
  $('#time-cur').textContent = fmtTime((e.target.value / 1000) * (audio.duration || 0));
});
$('#progress').addEventListener('change', (e) => {
  if (audio.duration) audio.currentTime = (e.target.value / 1000) * audio.duration;
  state.seekLock = false;
});
$('#volume').addEventListener('input', (e) => {
  audio.volume = e.target.value / 100;
  updateRangeFill(e.target);
  persist.settings();
});

/* 播放模式 */
const MODE_ICONS = {
  list: '<path d="M4 7h11M4 12h11M4 17h7" /><path d="M18 8v8l4-4z" fill="currentColor" stroke="none"/>',
  single: '<circle cx="12" cy="12" r="3.2"/><path d="M12 2.5a9.5 9.5 0 1 0 9.5 9.5"/><path d="M21.5 12V7m0 5h-5" transform="rotate(45 12 12)"/>',
  shuffle: '<path d="M3 7h4l10 10h4M3 17h4M17 7h4"/><path d="M19 5l2 2-2 2M19 15l2 2-2 2"/>',
};
function renderModeIcon() {
  $('#ic-mode').innerHTML = MODE_ICONS[state.mode] || MODE_ICONS.list;
  $('#btn-mode').title = { list: '列表循环', single: '单曲循环', shuffle: '随机播放' }[state.mode];
}
$('#btn-mode').addEventListener('click', () => {
  state.mode = { list: 'single', single: 'shuffle', shuffle: 'list' }[state.mode];
  localStorage.setItem('melody-mode', state.mode);
  renderModeIcon();
  toast({ list: '列表循环', single: '单曲循环', shuffle: '随机播放' }[state.mode]);
});

function nextTrack(auto = false, prev = false) {
  if (!state.queue.length) return;
  if (auto && state.mode === 'single') {
    audio.currentTime = 0;
    audio.play();
    return;
  }
  let idx;
  if (state.mode === 'shuffle' && state.queue.length > 1) {
    do {
      idx = Math.floor(Math.random() * state.queue.length);
    } while (idx === state.queueIndex);
  } else {
    idx = prev ? state.queueIndex - 1 : state.queueIndex + 1;
    if (idx >= state.queue.length) idx = 0;
    if (idx < 0) idx = state.queue.length - 1;
  }
  state.queueIndex = idx;
  playCurrent(state.queue[idx]);
}

/* ---------------- 正在播放 / 歌词视图 ---------------- */
function toggleLyricsView() {
  switchView(state.view === 'lyrics' ? state.viewBeforeLyrics || 'search' : 'lyrics');
}
$('#btn-lyric').addEventListener('click', toggleLyricsView);
$('#ly-back').addEventListener('click', toggleLyricsView);
$('#pl-cover').addEventListener('click', () => switchView('lyrics'));
document.querySelector('.pl-meta').addEventListener('click', () => switchView('lyrics'));

// 点击歌词跳转到该句
$('#ly-scroll').addEventListener('click', (e) => {
  const line = e.target.closest('.ly-line');
  if (!line || line.classList.contains('empty-lyric')) return;
  const l = state.lyric[Number(line.dataset.i)];
  if (l && Number.isFinite(l.t) && audio.duration && l.t <= audio.duration) {
    audio.currentTime = l.t;
    tickLyric(l.t, true);
  }
});

async function loadLyric(track) {
  state.lyric = [];
  state.lyricIndex = -1;
  $('#ly-scroll').innerHTML = '<div class="ly-line">歌词加载中…</div>';
  try {
    const r = await window.melody.lyric(track);
    const raw = r.lyric || '';
    const lines = parseLRC(raw);
    state.lyric = lines;
    $('#ly-scroll').innerHTML = lines.length
      ? lines.map((l, i) => `<div class="ly-line" data-i="${i}">${esc(l.text) || '&nbsp;'}</div>`).join('')
      : '<div class="ly-line empty-lyric">暂无歌词</div>';
  } catch {
    $('#ly-scroll').innerHTML = '<div class="ly-line empty-lyric">暂无歌词</div>';
  }
}

function parseLRC(text) {
  const out = [];
  for (const line of String(text).split('\n')) {
    const times = [...line.matchAll(/\[(\d{1,2}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g)];
    if (!times.length) continue;
    const content = line.replace(/\[[^\]]*\]/g, '').trim();
    for (const m of times) {
      const t = parseInt(m[1], 10) * 60 + parseInt(m[2], 10) + (m[3] ? parseInt(m[3].padEnd(3, '0'), 10) / 1000 : 0);
      out.push({ t, text: content });
    }
  }
  return out.sort((a, b) => a.t - b.t);
}

function tickLyric(cur, force = false) {
  if (!state.lyric.length) return;
  if (state.view !== 'lyrics' && !force) return;
  let idx = -1;
  for (let i = 0; i < state.lyric.length; i++) {
    if (state.lyric[i].t <= cur + 0.2) idx = i;
    else break;
  }
  if (idx === state.lyricIndex && !force) return;
  state.lyricIndex = idx;
  document.querySelectorAll('.ly-line').forEach((el) => {
    const i = Number(el.dataset.i);
    el.classList.toggle('active', i === idx);
    el.classList.toggle('past', i < idx);
  });
  const active = $(`.ly-line[data-i="${idx}"]`);
  if (active) {
    const box = $('#ly-scroll');
    box.scrollTo({ top: active.offsetTop - box.clientHeight * 0.35, behavior: 'smooth' });
  }
}

/* ---------------- 下载队列 ---------------- */
state.downloads = [];
const DL_STATUS = { queued: '排队中', downloading: '下载中', done: '已完成', failed: '失败', canceled: '已取消' };
const prevStatus = new Map();

function renderDl() {
  const box = $('#dl-list');
  if (!box) return;
  if (!state.downloads.length) {
    box.innerHTML = emptyRow('队列为空 — 在歌曲上点下载按钮即可加入队列');
    return;
  }
  box.innerHTML = state.downloads
    .map((d) => {
      const pct = d.total ? Math.min(100, (d.received / d.total) * 100) : d.status === 'done' ? 100 : 0;
      const sizeTxt = d.total
        ? `${(d.received / 1048576).toFixed(1)} / ${(d.total / 1048576).toFixed(1)}MB`
        : d.status === 'done'
          ? '已完成'
          : '';
      const errTxt = d.status === 'failed' && d.error ? ` · ${esc(d.error)}` : '';
      const actions =
        d.status === 'downloading' || d.status === 'queued'
          ? `<button class="icon-btn dl-cancel" data-id="${d.id}" title="取消"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button>`
          : d.status === 'failed' || d.status === 'canceled'
            ? `<button class="icon-btn dl-retry" data-id="${d.id}" title="重试"><svg viewBox="0 0 24 24"><path d="M20 12a8 8 0 1 1-2.3-5.6M20 4v4h-4"/></svg></button>`
            : `<button class="icon-btn dl-show" data-id="${d.id}" title="在文件夹中显示"><svg viewBox="0 0 24 24"><path d="M3 8a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg></button>`;
      return `
      <div class="dl-item">
        <img src="${esc(d.cover)}" alt="" />
        <div class="dl-main">
          <div class="dl-title">${esc(d.title)}</div>
          <div class="dl-sub">${esc(d.artist)}${d.platform ? ' · ' + esc(d.platform) : ''}</div>
        </div>
        <div class="dl-progress">
          <div class="dl-bar"><i style="width:${pct}%"></i></div>
          <div class="dl-status ${d.status}">${DL_STATUS[d.status] || d.status}${sizeTxt ? ' · ' + sizeTxt : ''}${errTxt}</div>
        </div>
        <div class="dl-actions">${actions}</div>
      </div>`;
    })
    .join('');
  // 状态变化 toast
  for (const d of state.downloads) {
    const prev = prevStatus.get(d.id);
    if (prev && prev !== 'done' && d.status === 'done') toast(`已下载：${d.artist} - ${d.title}`);
    prevStatus.set(d.id, d.status);
  }
  const active = state.downloads.filter((d) => ['queued', 'downloading'].includes(d.status)).length;
  $('#dl-count').textContent = active || '';
}

function bindDlList() {
  $('#dl-list').addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;
    if (btn.classList.contains('dl-cancel')) window.melody.downloadCancel(btn.dataset.id);
    else if (btn.classList.contains('dl-retry')) window.melody.downloadRetry(btn.dataset.id);
    else if (btn.classList.contains('dl-show')) {
      const d = state.downloads.find((x) => x.id === btn.dataset.id);
      if (d) window.melody.downloadShowItem(d.filePath);
    }
  });
}
window.melody.onDownloadState((items) => {
  state.downloads = items || [];
  renderDl();
});

async function downloadTrack(track) {
  let url = track.__playUrl;
  if (!url) {
    toast('解析下载链接…');
    const r = await window.melody.resolve(track).catch(() => null);
    if (!r || !r.ok) {
      toast('取不到下载链接：' + ((r && r.error) || ''), true);
      return;
    }
    url = r.url;
  }
  const { ok, error } = await window.melody.downloadEnqueue({
    track: { title: track.title, artist: track.artist, cover: track.cover, platform: track.platform },
    url,
  });
  toast(ok ? '已加入下载队列' : '加入失败：' + (error || ''), !ok);
}

async function refreshDlInfo() {
  const { dir } = await window.melody.downloadInfo();
  const el = $('#dl-dir-row');
  if (el) el.textContent = '下载目录：' + dir;
}
$('#dl-open').addEventListener('click', () => window.melody.downloadOpenDir());
$('#dl-dir').addEventListener('click', async () => {
  const r = await window.melody.downloadChooseDir();
  if (r.ok) refreshDlInfo();
});
$('#dl-clear').addEventListener('click', () => window.melody.downloadClearFinished());
bindDlList();

/* ---------------- 窗口控制 / 快捷键 ---------------- */
$('#wc-close').addEventListener('click', () => window.melody.win('close'));
$('#wc-min').addEventListener('click', () => window.melody.win('minimize'));
$('#wc-max').addEventListener('click', () => window.melody.win('maximize'));
$('#titlebar').addEventListener('dblclick', (e) => {
  if (!e.target.closest('.wc-btn')) window.melody.win('maximize');
});
window.melody.onMaximized((maxed) => {
  $('#ic-max').style.display = maxed ? 'none' : '';
  $('#ic-restore').style.display = maxed ? '' : 'none';
});

/* ---------------- 主题 / 壁纸 ---------------- */
const THEMES = [
  { id: 'dark', name: '星空', color: '#7f9bff' },
  { id: 'caramel', name: '焦糖', color: '#eab56a' },
  { id: 'cocoa', name: '可可', color: '#e8a79f' },
  { id: 'terracotta', name: '赭石', color: '#d9693f' },
  { id: 'latte', name: '拿铁', color: '#f3ece1' },
  { id: 'celadon', name: '青瓷', color: '#74c6a9' },
];
const CUSTOM_THEME = { id: 'custom', name: '自定义壁纸', color: '#8fa7ff' };
const THEME_BY_ID = {};
[...THEMES, CUSTOM_THEME].forEach((t) => (THEME_BY_ID[t.id] = t));

function hexToRgba(hex, a) {
  const v = String(hex || '').replace('#', '');
  if (v.length !== 6) return `rgba(143, 167, 255, ${a})`;
  return `rgba(${parseInt(v.slice(0, 2), 16)}, ${parseInt(v.slice(2, 4), 16)}, ${parseInt(v.slice(4, 6), 16)}, ${a})`;
}
function contrastInk(hex) {
  const v = String(hex || '').replace('#', '');
  if (v.length !== 6) return '#10131a';
  const c = [parseInt(v.slice(0, 2), 16), parseInt(v.slice(2, 4), 16), parseInt(v.slice(4, 6), 16)].map((n) => n / 255);
  const f = (x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);
  const lum = 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]);
  return lum > 0.34 ? '#10131a' : '#ffffff';
}

function renderThemeDots() {
  $('#theme-row').innerHTML =
    THEMES.map(
      (t) => `<button class="theme-dot" data-theme="${t.id}" title="${t.name}" style="background:${t.color}"></button>`
    ).join('') + '<button class="theme-dot theme-custom" data-theme="custom" title="自定义壁纸"></button>';
  updateCustomDot();
}

function updateCustomDot() {
  const dot = document.querySelector('.theme-dot.theme-custom');
  if (!dot) return;
  const thumb = state.wallpaper && (state.wallpaper.thumbUrl || state.wallpaper.url);
  dot.style.backgroundImage = thumb ? `url("${String(thumb).replace(/"/g, '%22')}")` : '';
}

function buildSettingsThemes() {
  const box = $('#set-themes');
  if (!box) return;
  const thumb = state.wallpaper && (state.wallpaper.thumbUrl || state.wallpaper.url);
  box.innerHTML = [...THEMES, CUSTOM_THEME]
    .map((t) => {
      let swatch;
      if (t.id === 'custom') {
        swatch = thumb
          ? `background-image:url('${String(thumb).replace(/'/g, '%27')}')`
          : 'background:conic-gradient(from 210deg,#7f9bff,#74c6a9,#eab56a,#e8a79f,#7f9bff)';
      } else {
        swatch = `background:${t.color}`;
      }
      return `<button class="set-theme-chip" data-theme="${t.id}"><i style="${swatch}"></i>${t.name}</button>`;
    })
    .join('');
  document.querySelectorAll('.set-theme-chip').forEach((el) => el.classList.toggle('active', el.dataset.theme === state.theme));
}

function clearCustomVars() {
  for (const v of ['--accent', '--accent-soft', '--accent-on']) document.body.style.removeProperty(v);
  document.body.style.setProperty('--wp-blur', state.wpBlur + 'px');
  document.body.style.setProperty('--wp-dim', String(state.wpDim));
}

function applyCustomVars() {
  const accent = state.customAccent || (state.wallpaperPalette && state.wallpaperPalette.accent) || '#8fa7ff';
  const on = state.customAccent
    ? contrastInk(state.customAccent)
    : (state.wallpaperPalette && state.wallpaperPalette.accentOn) || contrastInk(accent);
  const b = document.body.style;
  b.setProperty('--accent', accent);
  b.setProperty('--accent-soft', hexToRgba(accent, 0.2));
  b.setProperty('--accent-on', on);
  b.setProperty('--wp-blur', state.wpBlur + 'px');
  b.setProperty('--wp-dim', String(state.wpDim));
  const input = $('#set-accent');
  if (input) input.value = accent;
}

function stopWallpaperVideo() {
  const video = $('#wp-video');
  if (!video) return;
  try {
    video.pause();
  } catch {}
  video.removeAttribute('src');
  try {
    video.load();
  } catch {}
}

function applyWallpaperLayer() {
  const wp = state.wallpaper;
  const img = $('#wp-img');
  const video = $('#wp-video');
  if (!wp || !img || !video) return;
  if (wp.type === 'video') {
    img.hidden = true;
    img.removeAttribute('src');
    video.hidden = false;
    if (video.src !== wp.url) video.src = wp.url;
    if (state.wpMotion) video.play().catch(() => {});
    else video.pause();
  } else {
    stopWallpaperVideo();
    video.hidden = true;
    img.hidden = false;
    if (img.src !== wp.url) img.src = wp.url;
  }
}

function setTheme(id, { persist: doPersist = true } = {}) {
  if (id !== 'custom' && !THEMES.some((t) => t.id === id)) id = 'dark'; // 旧主题 id 兜底
  if (id === 'custom' && !state.wallpaper) id = 'dark';
  state.theme = id;
  document.body.dataset.theme = id;
  const isCustom = id === 'custom';
  const layer = $('#wallpaper-layer');
  if (layer) layer.hidden = !isCustom;
  if (isCustom) {
    applyWallpaperLayer();
    applyCustomVars();
  } else {
    clearCustomVars();
    stopWallpaperVideo();
  }
  document.querySelectorAll('.theme-dot, .set-theme-chip').forEach((el) => {
    el.classList.toggle('active', el.dataset.theme === id);
  });
  if (doPersist) persist.settings();
}

async function loadPalette(wp) {
  state.wallpaperPalette = null;
  if (!wp) return;
  try {
    const file = wp.thumbPath || wp.path;
    if (file) state.wallpaperPalette = await window.melody.wallpaperPalette(file);
  } catch {}
}

function syncAppearanceControls() {
  const blur = $('#set-wp-blur');
  if (!blur) return;
  blur.value = state.wpBlur;
  $('#set-wp-blur-val').textContent = state.wpBlur + 'px';
  $('#set-wp-dim').value = Math.round(state.wpDim * 100);
  $('#set-wp-dim-val').textContent = Math.round(state.wpDim * 100) + '%';
  $('#set-wp-motion').checked = !!state.wpMotion;
  const accent = state.customAccent || (state.wallpaperPalette && state.wallpaperPalette.accent) || '#8fa7ff';
  $('#set-accent').value = accent;
  document.body.style.setProperty('--wp-blur', state.wpBlur + 'px');
  document.body.style.setProperty('--wp-dim', String(state.wpDim));
}

const WP_VIDEO_ICON =
  '<svg viewBox="0 0 24 24"><rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><path d="M10 9l5 3-5 3z" fill="currentColor" stroke="none"/></svg>';
const WP_SOURCE_LABEL = { we: 'WE', desktop: '桌面', builtin: '内置', local: '本地' };

function renderWallpaperGrid() {
  const grid = $('#wp-grid');
  if (!grid) return;
  if (!state.wallpapers.length) {
    grid.innerHTML = '<div class="wp-loading">没有找到壁纸</div>';
    return;
  }
  grid.innerHTML = state.wallpapers
    .map((w, i) => {
      const thumb = w.thumbUrl
        ? `<img src="${esc(w.thumbUrl)}" alt="" loading="lazy" />`
        : `<div class="wp-ph">${WP_VIDEO_ICON}</div>`;
      const selected = state.wallpaper && state.wallpaper.id === w.id ? 'selected' : '';
      const src = WP_SOURCE_LABEL[w.source] || w.source;
      return `<div class="wp-card ${selected}" data-i="${i}" title="${esc(w.title)}">
        ${thumb}<span class="wp-src">${esc(src)}</span><span class="wp-name">${esc(w.title)}</span>
      </div>`;
    })
    .join('');
}

async function loadWallpapers(force = false) {
  const grid = $('#wp-grid');
  if (grid) grid.innerHTML = '<div class="wp-loading">正在识别壁纸…</div>';
  const r = await window.melody.wallpaperList({ force });
  state.wallpapers = r.wallpapers || [];
  renderWallpaperGrid();
  const c = r.counts || {};
  const parts = [];
  if (c.we) parts.push(`Wallpaper Engine ${c.we} 张`);
  if (c.desktop) parts.push('当前桌面壁纸');
  if (c.local) parts.push(`本地添加 ${c.local} 张`);
  parts.push(`内置 ${c.builtin || 0} 张`);
  if (r.engineFound) {
    $('#wp-hint').textContent = `已自动识别：${parts.join(' · ')}。视频壁纸会循环播放，场景壁纸使用其预览图。`;
  } else {
    $('#wp-hint').textContent = `未检测到 Wallpaper Engine，使用${parts.join(' · ')}。可以添加本地图片或视频作为壁纸。`;
  }
  return r;
}

async function selectWallpaper(wp) {
  if (!wp) return;
  state.wallpaper = wp;
  state.customAccent = '';
  await loadPalette(wp);
  updateCustomDot();
  buildSettingsThemes();
  syncAppearanceControls();
  setTheme('custom', { persist: false });
  persist.settings();
  renderWallpaperGrid();
  toast('已应用壁纸：' + wp.title);
}

async function restoreTheme() {
  renderThemeDots();
  buildSettingsThemes();
  syncAppearanceControls();
  if (state.theme === 'custom') {
    if (!state.wallpaper) {
      const r = await loadWallpapers(false);
      state.wallpaper = (r.wallpapers || []).find((w) => w.source === 'builtin') || (r.wallpapers || [])[0] || null;
    }
    if (state.wallpaper) {
      await loadPalette(state.wallpaper);
      updateCustomDot();
      buildSettingsThemes();
      syncAppearanceControls();
      setTheme('custom', { persist: false });
      return;
    }
    state.theme = 'dark';
  }
  setTheme(state.theme || 'dark', { persist: false });
}

async function refreshSettingsView() {
  syncAppearanceControls();
  buildSettingsThemes();
  refreshStorageInfo();
  if (!state.wallpapers.length) await loadWallpapers(false);
  else renderWallpaperGrid();
}

function fmtBytes(n) {
  n = Number(n) || 0;
  if (n >= 1073741824) return (n / 1073741824).toFixed(2) + ' GB';
  if (n >= 1048576) return (n / 1048576).toFixed(1) + ' MB';
  if (n >= 1024) return (n / 1024).toFixed(0) + ' KB';
  return n + ' B';
}

async function refreshStorageInfo() {
  try {
    const [c, dl] = await Promise.all([window.melody.cacheInfo(), window.melody.downloadInfo()]);
    $('#set-cache-dir').textContent = c.dir || '';
    $('#set-cache-size').textContent = `音频 ${c.audioCount} 首 · ${fmtBytes(c.audioBytes)}　封面 ${c.coverCount} 张 · ${fmtBytes(c.coverBytes)}`;
    $('#set-cache-limit').value = String(Number.isFinite(c.limitMB) ? c.limitMB : 2048);
    $('#set-dl-dir').textContent = dl.dir || '';
  } catch {}
}

async function activateCustomTheme() {
  if (!state.wallpaper) {
    const r = state.wallpapers.length ? { wallpapers: state.wallpapers } : await loadWallpapers(false);
    const first = (r.wallpapers || [])[0];
    if (first) return selectWallpaper(first);
    toast('没有可用壁纸', true);
    return;
  }
  setTheme('custom');
  toast('已切换主题：自定义壁纸');
}

$('#theme-row').addEventListener('click', (e) => {
  const dot = e.target.closest('.theme-dot');
  if (!dot) return;
  const id = dot.dataset.theme;
  if (id === 'custom') return activateCustomTheme();
  setTheme(id);
  toast('已切换主题：' + (THEME_BY_ID[id] ? THEME_BY_ID[id].name : id));
});

$('#set-themes').addEventListener('click', (e) => {
  const chip = e.target.closest('.set-theme-chip');
  if (!chip) return;
  if (chip.dataset.theme === 'custom') return activateCustomTheme();
  setTheme(chip.dataset.theme);
});

$('#wp-grid').addEventListener('click', (e) => {
  const card = e.target.closest('.wp-card');
  if (!card) return;
  const wp = state.wallpapers[Number(card.dataset.i)];
  if (wp) selectWallpaper(wp);
});

$('#wp-refresh').addEventListener('click', async () => {
  await loadWallpapers(true);
  toast('已重新识别壁纸');
});
$('#wp-add').addEventListener('click', async () => {
  const r = await window.melody.wallpaperChooseFile();
  if (!r.ok) {
    if (r.error) toast(r.error, true);
    return;
  }
  state.wallpapers = [r.item, ...state.wallpapers.filter((w) => w.id !== r.item.id)];
  await selectWallpaper(r.item);
});

$('#set-wp-blur').addEventListener('input', (e) => {
  state.wpBlur = Number(e.target.value) || 0;
  $('#set-wp-blur-val').textContent = state.wpBlur + 'px';
  document.body.style.setProperty('--wp-blur', state.wpBlur + 'px');
  persist.settings();
});
$('#set-wp-dim').addEventListener('input', (e) => {
  const pct = Number(e.target.value) || 0;
  state.wpDim = pct / 100;
  $('#set-wp-dim-val').textContent = pct + '%';
  document.body.style.setProperty('--wp-dim', String(state.wpDim));
  persist.settings();
});
$('#set-wp-motion').addEventListener('change', (e) => {
  state.wpMotion = e.target.checked;
  if (state.theme === 'custom') applyWallpaperLayer();
  persist.settings();
});
$('#set-accent').addEventListener('input', (e) => {
  state.customAccent = e.target.value;
  if (state.theme === 'custom') applyCustomVars();
  persist.settings();
});
$('#set-accent-auto').addEventListener('click', () => {
  state.customAccent = '';
  applyCustomVars();
  persist.settings();
  toast('强调色已跟随壁纸');
});

$('#set-cache-open').addEventListener('click', () => window.melody.cacheOpenDir());
$('#set-cache-choose').addEventListener('click', async () => {
  const r = await window.melody.cacheChooseDir();
  if (r.ok) {
    refreshStorageInfo();
    toast('缓存目录已更改');
  }
});
$('#set-cache-clear').addEventListener('click', async () => {
  if (!confirm('确定清空播放缓存？已下载的文件不受影响。')) return;
  const r = await window.melody.cacheClear();
  refreshStorageInfo();
  toast(`缓存已清空（${fmtBytes(r.bytes)}）`);
});
$('#set-cache-limit').addEventListener('change', async (e) => {
  await window.melody.cacheSetLimit(Number(e.target.value) || 0);
  refreshStorageInfo();
  toast('缓存上限已更新');
});
$('#set-dl-open').addEventListener('click', () => window.melody.downloadOpenDir());
$('#set-dl-choose').addEventListener('click', async () => {
  const r = await window.melody.downloadChooseDir();
  if (r.ok) {
    refreshStorageInfo();
    refreshDlInfo();
    toast('下载目录已更改');
  }
});

window.melody.onCacheReady(({ key, ok }) => {
  if (!ok || !state.current) return;
  if (state.current.__cacheKey === key) setCacheBadge('已缓存', true);
});

let wpFallbackBusy = false;
async function fallbackWallpaper() {
  if (wpFallbackBusy || state.theme !== 'custom') return;
  wpFallbackBusy = true;
  try {
    const r = await window.melody.wallpaperList({});
    const first = (r.wallpapers || []).find((w) => w.source === 'builtin') || (r.wallpapers || [])[0];
    if (first) {
      state.wallpapers = r.wallpapers || state.wallpapers;
      state.wallpaper = first;
      await loadPalette(first);
      updateCustomDot();
      buildSettingsThemes();
      setTheme('custom', { persist: false });
      persist.settings();
      renderWallpaperGrid();
      toast('壁纸文件不可用，已切换内置壁纸', true);
    }
  } finally {
    setTimeout(() => (wpFallbackBusy = false), 1500);
  }
}
$('#wp-img').addEventListener('error', () => {
  if (!$('#wp-img').getAttribute('src') || !state.wallpaper || state.wallpaper.type !== 'image') return;
  fallbackWallpaper();
});
$('#wp-video').addEventListener('error', () => {
  if (!$('#wp-video').getAttribute('src') || !state.wallpaper || state.wallpaper.type !== 'video') return;
  fallbackWallpaper();
});

function syncWallpaperMotion() {
  const video = $('#wp-video');
  if (!video || state.theme !== 'custom' || !state.wallpaper || state.wallpaper.type !== 'video') return;
  if (document.hidden || !document.hasFocus()) video.pause();
  else if (state.wpMotion) video.play().catch(() => {});
}
document.addEventListener('visibilitychange', syncWallpaperMotion);
window.addEventListener('blur', syncWallpaperMotion);
window.addEventListener('focus', syncWallpaperMotion);

renderThemeDots();

document.addEventListener('keydown', (e) => {
  if (state.modal) {
    if (e.code === 'Escape') closeModal();
    return;
  }
  if (e.target.tagName === 'INPUT') return;
  if (e.code === 'Escape' && state.view === 'lyrics') {
    switchView(state.viewBeforeLyrics || 'search');
    return;
  }
  if (e.code === 'Space') {
    e.preventDefault();
    $('#btn-play').click();
  } else if (e.code === 'ArrowLeft' && audio.duration) {
    audio.currentTime = Math.max(0, audio.currentTime - 5);
  } else if (e.code === 'ArrowRight' && audio.duration) {
    audio.currentTime = Math.min(audio.duration, audio.currentTime + 5);
  } else if (e.code === 'ArrowUp') {
    audio.volume = Math.min(1, audio.volume + 0.05);
    $('#volume').value = audio.volume * 100;
    updateRangeFill($('#volume'));
  } else if (e.code === 'ArrowDown') {
    audio.volume = Math.max(0, audio.volume - 0.05);
    $('#volume').value = audio.volume * 100;
    updateRangeFill($('#volume'));
  }
});

/* ---------------- 启动 ---------------- */
(async () => {
  await loadStore();
  renderModeIcon();
  updateRangeFill($('#progress'));
  document
    .querySelectorAll('#platform-chips .chip')
    .forEach((c) => c.classList.toggle('active', c.dataset.platform === state.platform));
  switchView('daily');
})();

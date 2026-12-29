'use strict';
// 渲染层安全桥
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('melody', {
  search: (p) => ipcRenderer.invoke('music:search', p),
  resolve: (track) => ipcRenderer.invoke('music:resolve', track),
  lyric: (track) => ipcRenderer.invoke('music:lyric', track),
  // 每日推荐 / 热榜 / 播放统计
  dailyRecommend: (opts) => ipcRenderer.invoke('recommend:daily', opts || {}),
  chartList: (platform) => ipcRenderer.invoke('charts:list', platform),
  chartSongs: (payload) => ipcRenderer.invoke('charts:songs', payload),
  recordPlay: (track, completed) => ipcRenderer.invoke('play:record', { track, completed: !!completed }),
  storeGet: () => ipcRenderer.invoke('store:get'),
  storeSet: (key, value) => ipcRenderer.invoke('store:set', { key, value }),
  win: (action) => ipcRenderer.invoke('win:' + action),
  onMaximized: (cb) => ipcRenderer.on('win:maximized', (e, v) => cb(v)),
  // 下载队列
  downloadEnqueue: (payload) => ipcRenderer.invoke('download:enqueue', payload),
  downloadList: () => ipcRenderer.invoke('download:list'),
  downloadCancel: (id) => ipcRenderer.invoke('download:cancel', id),
  downloadRetry: (id) => ipcRenderer.invoke('download:retry', id),
  downloadClearFinished: () => ipcRenderer.invoke('download:clearFinished'),
  downloadInfo: () => ipcRenderer.invoke('download:info'),
  downloadChooseDir: () => ipcRenderer.invoke('download:chooseDir'),
  downloadOpenDir: () => ipcRenderer.invoke('download:openDir'),
  downloadShowItem: (p) => ipcRenderer.invoke('download:showItem', p),
  onDownloadState: (cb) => ipcRenderer.on('download:state', (e, items) => cb(items)),
  // 播放缓存
  cacheInfo: () => ipcRenderer.invoke('cache:info'),
  cacheClear: () => ipcRenderer.invoke('cache:clear'),
  cacheInvalidate: (key) => ipcRenderer.invoke('cache:invalidate', key),
  cacheChooseDir: () => ipcRenderer.invoke('cache:chooseDir'),
  cacheOpenDir: () => ipcRenderer.invoke('cache:openDir'),
  cacheSetLimit: (mb) => ipcRenderer.invoke('cache:setLimit', mb),
  onCacheReady: (cb) => ipcRenderer.on('cache:ready', (e, payload) => cb(payload)),
  // 壁纸主题
  wallpaperList: (opts) => ipcRenderer.invoke('wallpaper:list', opts),
  wallpaperPalette: (p) => ipcRenderer.invoke('wallpaper:palette', p),
  wallpaperChooseFile: () => ipcRenderer.invoke('wallpaper:chooseFile'),
});

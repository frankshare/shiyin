'use strict';
// 每日推荐生成测试：node scripts/test-recommend.js [storePath] [variant]
const fs = require('fs');
const path = require('path');
const { buildDaily } = require('../recommend');

const storePath =
  process.argv[2] || path.join('E:/zcode/workspace/Melody/缓存', 'melody-store.json');
const variant = Number(process.argv[3]) || 0;

(async () => {
  const store = JSON.parse(fs.readFileSync(storePath, 'utf-8'));
  console.log('收藏', (store.favorites || []).length, '最近', (store.recent || []).length, '播放统计', Object.keys(store.playStats || {}).length);
  const t0 = Date.now();
  const daily = await buildDaily(
    { favorites: store.favorites || [], recent: store.recent || [], playStats: store.playStats || {} },
    { variant }
  );
  console.log(`\n生成 ${daily.tracks.length} 首，用时 ${Date.now() - t0}ms，冷启动=${daily.coldStart}，variant=${daily.variant}`);
  console.log('画像:', JSON.stringify(daily.profile));
  console.log('');
  daily.tracks.forEach((t, i) => {
    console.log(
      `${String(i + 1).padStart(2)}. ${t.title} - ${t.artist} [${t.platform}] ${t.__reason}${t.vip ? ' (vip)' : ''}`
    );
  });
})();

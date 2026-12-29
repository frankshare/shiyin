'use strict';
// 四平台榜单连通性测试：node scripts/test-charts.js
const services = require('../services');

(async () => {
  for (const name of Object.keys(services.platforms)) {
    const svc = services.platforms[name];
    console.log('\n========== ' + services.platformNames[name] + ' ==========');
    if (!svc.chartList) { console.log('无榜单接口'); continue; }
    try {
      const t0 = Date.now();
      const { charts } = await svc.chartList();
      console.log(`榜单 ${charts.length} 个，用时 ${Date.now() - t0}ms`);
      const groups = {};
      for (const c of charts) (groups[c.group || '其他'] ||= []).push(c);
      for (const [g, list] of Object.entries(groups)) {
        console.log(`  [${g}] ${list.length} 个：` + list.slice(0, 8).map((c) => c.name).join('、') + (list.length > 8 ? '…' : ''));
      }
      const first = charts.find((c) => /热歌|TOP500|热歌榜/i.test(c.name)) || charts[0];
      const t1 = Date.now();
      const r = await svc.chartSongs(first.id, 5);
      console.log(`  示例榜单「${first.name}」(${first.id}) 取到 ${r.tracks.length} 首，用时 ${Date.now() - t1}ms`);
      r.tracks.slice(0, 5).forEach((t, i) => {
        console.log(`   ${i + 1}. ${t.title} - ${t.artist} | ${t.album} | ${Math.round((t.durationMs || 0) / 1000)}s | ${t.cover ? 'cover' : 'no-cover'} | ${t.vip ? 'vip' : 'free'}`);
      });
    } catch (e) {
      console.log('  失败：' + e.message);
    }
  }
})();

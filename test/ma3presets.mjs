// MA3 Preset 整合測試：node test/ma3presets.mjs
import fs from 'fs';
import { setVenue } from '../js/venue.js';
import { buildFixtures, positionsFor, posDir, posFamily, posInfo, compile, ensureLook, stateAt, syncMA } from '../js/engine.js';
import { pluginFiles } from '../js/export.js';
import { maAim, maDir } from '../js/ma3.js';
const V = JSON.parse(fs.readFileSync(new URL('../venues/meihe/venue.json', import.meta.url))); setVenue(V);
let bad = 0; const ok = (c, m) => { console.log(c ? '  ✓' : '  ✗', m); if (!c) bad++; };
const rig = JSON.parse(JSON.stringify(V.rig)), F = buildFixtures(rig);
for (const g of rig.filter(g => ['spot', 'wash', 'beam'].includes(g.type))) {
  const ma = positionsFor(g).filter(k => k.startsWith('ma:'));
  console.log(g.id, 'MA3 Preset：', ma.map(k => `${k.slice(3)} ${posInfo(k).name}(${posFamily(k)})`).join('、'));
}
ok(positionsFor(rig[0]).includes('ma:2.1'), 'A5 吊架可選 2.1 CT');
// CT 落點（舞台面 y=1.22）
for (const gid of ['a5t', 'q4t']) {
  const pts = F.filter(f => f.gid === gid).map(f => { const d = posDir('ma:2.1', f), t = (1.22 - f.y) / d[1]; return [f.x + d[0] * t, -(f.z + d[2] * t)]; });
  console.log(gid, 'CT 落點 (X,Y)：', pts.slice(0, 5).map(p => p.map(v => v.toFixed(2)).join(',')).join('  '));
}
// 內建位置反解後真的打得到、方向一致
let worst = 0; for (const f of F.filter(f => f.ma)) for (const k of ['center', 'down', 'skyFan', 'front']) {
  const d = posDir(k, f), a = maAim(f, d); if (a) worst = Math.max(worst, Math.hypot(...maDir(f, a.pan, a.tilt).map((v, i) => v - d[i])));
}
ok(worst < 1e-6, '內建位置都換成燈具實際打得到的 Pan/Tilt');
// 編譯＋匯出
const p = { song: { duration: 40, bpm: 120, beats: Array.from({ length: 80 }, (_, i) => i * 0.5), bars: Array.from({ length: 20 }, (_, i) => i * 2), meter: 4 }, venueId: 'meihe', rig,
  mapping: { colors: {}, positions: { center: '2.4' }, effects: {} }, stage: { ledWall: true }, export: { seq: 101, name: '測試', trig: 'time' },
  sections: [{ id: 'a', start: 0, end: 20, label: 'A', type: '主歌' }, { id: 'b', start: 20, end: 40, label: 'B', type: '副歌' }] };
p.sections.forEach(s => ensureLook(s, rig));
Object.assign(p.sections[0].look.a5t, { on: true, dim: 80, pos: 'ma:2.1', fx: { type: 'circle', rate: 4, phase: 'flow', size: 50 } });
Object.assign(p.sections[1].look.a5t, { on: true, dim: 80, pos: 'center' });
Object.assign(p.sections[1].look.r20, { on: true, dim: 80, pos: 'ma:2.9' });
const c = compile(p); const pf = pluginFiles(p); const all = pf.cues.flatMap(q => q.cmds).join(' | ');
ok(all.includes('At Preset 2.1'), '匯出：MA3 Preset 直接寫 At Preset 2.1');
ok(all.includes('At Preset 2.4'), '匯出：內建「集中中央」對應 2.4 → At Preset 2.4');
ok(all.includes('At Preset 2.9'), '匯出：20R 用 2.9 SKY');
// 3D：對應到 2.4 的內建位置要用 2.4 的實際數值
const f1 = F.find(f => f.fid === 1); syncMA(p, F);
const dC = posDir('center', f1), d24 = posDir('ma:2.4', f1);
ok(Math.hypot(...dC.map((v, i) => v - d24[i])) < 1e-9, '3D：「集中中央」對應 2.4 後，方向＝ 2.4 的實際 Pan/Tilt');
// 效果在 Pan/Tilt 上
const st = stateAt(c, F, 5); const d5 = st.find((s, i) => F[i].fid === 1).dir, d0 = posDir('ma:2.1', f1);
ok(Math.hypot(...d5.map((v, i) => v - d0[i])) > 0.01, '畫圓效果在 Pan/Tilt 上擺動');
// 燈型光學資料（#PHOT）：亮度比例、Zoom 範圍、柔邊都來自 show
{
  const { parseMA3Export: P2, applyPhot } = await import('../js/ma3.js');
  const fs2 = await import('fs');
  const E2 = P2(fs2.readFileSync(new URL('../tools/data/meihe_20261126_MA3_CueStudio_Export.txt', import.meta.url), 'utf8'));
  ok(Object.keys(E2.phot).length >= 9, `讀到 ${Object.keys(E2.phot).length} 種燈型的光學資料`);
  const R2 = [{ id: 'a', type: 'spot', fixtures: [{ fid: 1 }] }, { id: 'q', type: 'wash', fixtures: [{ fid: 101 }] }, { id: 'lp', type: 'blinder', fixtures: [{ fid: 601 }] }, { id: 'r', type: 'beam', fixtures: [{ fid: 801 }] }];
  ok(applyPhot(R2, E2) === 4, '四組燈都套到光學資料（含光束放在燈型最上層的 LP2304）');
  ok(Math.abs(R2[1].lum / R2[0].lum - 16150 / 13000) < 0.01, 'Q4／A5 亮度比 = show 裡的 16150／13000');
  ok(R2[0].beam[0] === 6.5 && R2[0].beam[1] === 54 && R2[1].beam[1] === 60 && R2[3].beam[0] === 2, 'Zoom 範圍來自燈型（A5 6.5–54、Q4 4–60、20R 2–46）');
  ok(R2[1].soft > 0.5 && R2[0].soft < 0.3 && R2[1].bf === 0.5, 'Wash 柔邊、Spot 硬邊，Q4 光束角／Field 角 = 0.5');
}
console.log(bad ? `${bad} 項失敗` : '全部通過'); process.exit(bad ? 1 : 0);

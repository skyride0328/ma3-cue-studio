// 美河堂內建場館：直接讀 MA3 外掛（plugin/CueStudio_Export.lua）匯出的檔案 → venues/meihe/venue.json
// 用法：node tools/build_meihe_venue.mjs <MA3_CueStudio_Export.txt>
// 燈位、燈型運動參數、Position Preset 都來自 show；分組、光束角、舞台範圍在這裡指定（2026-12-07 v7 現場量測版）
import fs from 'fs';
import { parseMA3Export, fixtureFromMA, setKinTypes, setPresets, presetPT, maDir, applyPhot } from '../js/ma3.js';

const SRC = process.argv[2];
const OUT = new URL('../venues/meihe/venue.json', import.meta.url);
const E = parseMA3Export(fs.readFileSync(SRC, 'utf8'));
const byFid = new Map(E.fixtures.map(r => [r.fid, r]));
const used = new Set();

function grp(id, name, type, fids, kw = {}) {
  const list = fids.filter(f => byFid.has(f));
  const fixtures = list.map(f => { const o = fixtureFromMA(byFid.get(f), E.kin); if (o.ma) used.add(o.ma.k); return o; });
  if (['bar', 'blinder', 'par', 'strobe'].includes(type)) fixtures.forEach(f => delete f.ma);
  const a = Math.min(...list), b = Math.max(...list);
  const sel = list.length === b - a + 1 ? `Fixture ${a} Thru ${b}` : 'Fixture ' + list.join(' + ');
  return { id, name, type, count: fixtures.length, sel, fixtures, ...kw };
}
const R = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
const rig = [
  grp('a5t', 'A5 吊架 Spot', 'spot', R(1, 9), { hang: true, beam: [6.5, 54], k: 0.7 }),
  grp('a5c', 'A5 立柱 Spot', 'spot', R(10, 17), { hang: true, beam: [6.5, 54], k: 0.7 }),
  grp('q4t', 'Q4 吊架', 'wash', R(101, 112), { hang: true, beam: [4, 60], k: 0.45, pref: { pos: 'down', zoom: 15, dimMax: 60 } }),
  grp('q4c', 'Q4 立柱', 'wash', R(113, 120), { hang: true, beam: [4, 60], k: 0.45, role: 'beam', pref: { zoom: 5, dimMax: 70 } }),
  grp('r5', '5R 地燈光束', 'beam', R(201, 208), { hang: false, beam: [3.8, 5], k: 1.4 }),
  grp('r20', '20R 側牆光束', 'beam', R(801, 804), { hang: true, posSet: 'air', noStage: true, beam: [2.5, 8], k: 1.4 }),
  grp('lp', 'LP2304 觀眾燈', 'blinder', R(601, 608), { hang: true, k: 0.35 }),
  grp('bar18', 'BAR18 立柱條燈', 'bar', R(301, 316), { hang: false, beam: [14.5, 26.4], k: 0.3 }),
  grp('ledbar', 'LED Bar 環境', 'bar', R(401, 412), { hang: false, beam: [17, 33], k: 0.3 }),
];
const nPh = applyPhot(rig, E);
const maKin = Object.fromEntries([...used].map(k => [k, E.kin[k]]));
// 校正用 CAL 2.181–2.185 不放進設計用的位置
const presets = E.presets.filter(p => !/^CAL\b/i.test(p.name)).map(p => ({ no: p.no, name: p.name, v: p.v }));

const venue = {
  id: 'meihe', name: '美河堂', model: 'venues/meihe/model.glb', version: 'v7.1 2026-12-07',
  note: 'Z=0＝觀眾席地板、舞台面 1.22 m（2026-12-07 現場量測 v7）；燈位、燈型 Pan/Tilt 幾何、Position Preset、各燈型 3D 亮度與 Zoom 範圍由 MA3 外掛從 show 匯出。AM1 面光不列入設計。',
  frame: { floorY: 1.22, zFront: -2.7, zBack: -11.2, zCenter: -6.8, halfW: 11, wallZ: -11.9, skyY: 8.0 },
  room: { xMin: -21.2, xMax: 21.6, yMin: 0, yMax: 10.85, zMin: -11.95, zMax: 39.9 },
  stageZone: { x0: -11, x1: 11, z0: -11.9, z1: -2.66 },
  audience: [{ x0: -4.22, x1: 4.22, z0: -0.6, z1: 18.2, h: 1.7 },
             { x0: -21, x1: -4.22, z0: -3.3, z1: 18.2, h: 1.7 }, { x0: 4.22, x1: 21, z0: -3.3, z1: 18.2, h: 1.7 },
             { x0: -21, x1: 21, z0: 18.2, z1: 35, h: 6.0 }],
  cameras: { audience: [[0, 3.3, 12], [0, 4.8, -6.5]], side: [[19, 6.8, 3], [0, 3.9, -6.5]],
             top: [[0, 36, 2], [0, 0, -6.5]], stage: [[-2, 2.9, -8.5], [0, 4.5, 12]] },
  fog: [34, 90], beamLen: 34, ledMesh: 'LED_', hideAbove: ['Ceiling'],
  performers: [[0, -4.8], [-3.2, -6.4], [3.2, -6.4], [-1.6, -8.6], [1.6, -8.6]],
  maKin, presets, rig,
};

// 自我檢查：CAL 1–5 每台燈的光束要收斂到校正點（MA3 座標 → 網頁座標）
setKinTypes(E.kin);
const all = rig.flatMap(g => g.fixtures);
const calFx = E.fixtures.map(r => fixtureFromMA(r, E.kin)).filter(f => f.ma);
setPresets(E.presets, calFx);
const T = { '2.181': [0, 6.95, 1.22], '2.182': [-5, 9.45, 1.22], '2.183': [5, 9.45, 1.22], '2.184': [-7, 1.95, 0], '2.185': [7, 1.95, 0] };
const errs = [];
for (const [no, [X, Y, Z]] of Object.entries(T)) for (const f of calFx) {
  const pt = presetPT(no, f); if (!pt) continue;
  const d = maDir(f, pt.pan, pt.tilt), w = [X - f.x, Z - f.y, -Y - f.z], t = w[0] * d[0] + w[1] * d[1] + w[2] * d[2];
  errs.push(Math.hypot(w[0] - d[0] * t, w[1] - d[1] * t, w[2] - d[2] * t));
}
errs.sort((a, b) => a - b);
const worst = errs[errs.length - 1];
console.log(`CAL 自我檢查：${errs.length} 道光束，中位 ${(errs[errs.length >> 1] * 100).toFixed(1)} cm，最大 ${(worst * 100).toFixed(1)} cm`);
if (!(worst < 0.1)) { console.error('CAL 收斂超過 10 cm，運動模型或資料有問題，不寫檔'); process.exit(1); }

fs.writeFileSync(OUT, JSON.stringify(venue));
console.log(rig.length, '組', all.length, '盞；搖頭燈帶運動參數', all.filter(f => f.ma).length, '盞；Preset', presets.map(p => `${p.no} ${p.name}`).join('、'));
console.log('光學資料套用', nPh, '組');
for (const g of rig) console.log(' ', g.id, g.sel, 'lum', g.lum, 'soft', g.soft, 'bf', g.bf, 'beam', JSON.stringify(g.beam), g.phSrc);

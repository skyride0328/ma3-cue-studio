// 場館：舞台範圍、房間邊界、觀眾區、鏡頭、內建燈具（3D、規則檢查、位置計算共用）
// 座標（three.js）：x 往右、y 往上、z 往觀眾（MA3 的 X, Z, -Y）
import { DEFAULT_RIG } from './library.js';
import { setKinTypes, setPresets } from './ma3.js';

export const GENERIC_FRAME = { floorY: 0, zFront: 4.2, zBack: -4.5, zCenter: 0.5, halfW: 7, wallZ: -4.7, skyY: 9 };

export const GENERIC = {
  id: 'generic', name: '通用舞台（12×9 米）', model: null,
  frame: GENERIC_FRAME,
  room: { xMin: -40, xMax: 40, yMin: -1, yMax: 40, zMin: -4.7, zMax: 60 },
  stageZone: { x0: -7, x1: 7, z0: -4.75, z1: 4.2 },
  audience: [{ x0: -14, x1: 14, z0: 4.9, z1: 40, h: 1.7, floor: -1 }],
  cameras: { audience: [[0, 2.2, 19.5], [0, 5.4, -1]], side: [[17, 4.5, 4], [0, 3, 0]], top: [[0, 20, 6], [0, 0, 0.5]], stage: [[-5, 1.7, 3.5], [2, 4, 10]] },
  fog: [18, 42], beamLen: 22,
  rig: DEFAULT_RIG,
};

let CUR = GENERIC;
export const venue = () => CUR;
export const frame = () => CUR.frame || GENERIC_FRAME;
export function setVenue(v) {
  CUR = v || GENERIC;
  setKinTypes(CUR.maKin || {});
  setPresets(CUR.presets || [], (CUR.rig || []).flatMap(g => g.fixtures || []));
}

const VCACHE = {};
export async function loadBuiltinVenue(id) {
  if (id === 'generic') return GENERIC;
  if (VCACHE[id]) return VCACHE[id];
  const r = await fetch(`venues/${id}/venue.json`); if (!r.ok) throw new Error('venue ' + id);
  return (VCACHE[id] = await r.json());
}
export const BUILTIN_VENUES = [{ id: 'meihe', name: '美河堂' }, { id: 'generic', name: '通用舞台' }];

// 通用舞台座標 → 目前場館（給沒有實際燈位的燈組用）
export function mapGeneric([x, y, z]) {
  const F = frame(), G = GENERIC_FRAME;
  return [x * F.halfW / G.halfW, y + F.floorY, F.zBack + (z - G.zBack) * (F.zFront - F.zBack) / (G.zFront - G.zBack)];
}

// 光束射線碰到房間的哪裡：回傳 { t, n:[法線], kind:'stage'|'floor'|'wall'|'ceil' }
export function castRoom(p, d, maxT = 80) {
  const V = CUR, R = V.room, Z = V.stageZone, F = frame();
  let best = { t: maxT, n: null, kind: null };
  const tryHit = (t, n, kind, ok) => { if (t > 1e-3 && t < best.t && ok()) best = { t, n, kind }; };
  if (d[1] < -1e-4) {
    const ts = (F.floorY - p[1]) / d[1];
    tryHit(ts, [0, 1, 0], 'stage', () => { const x = p[0] + d[0] * ts, z = p[2] + d[2] * ts; return x > Z.x0 && x < Z.x1 && z > Z.z0 && z < Z.z1; });
    const tf = (R.yMin - p[1]) / d[1]; tryHit(tf, [0, 1, 0], 'floor', () => true);
  }
  if (d[1] > 1e-4) tryHit((R.yMax - p[1]) / d[1], [0, -1, 0], 'ceil', () => true);
  if (d[2] < -1e-4) tryHit((R.zMin - p[2]) / d[2], [0, 0, 1], 'wall', () => true);
  if (d[2] > 1e-4) tryHit((R.zMax - p[2]) / d[2], [0, 0, -1], 'wall', () => true);
  if (d[0] < -1e-4) tryHit((R.xMin - p[0]) / d[0], [1, 0, 0], 'wall', () => true);
  if (d[0] > 1e-4) tryHit((R.xMax - p[0]) / d[0], [-1, 0, 0], 'wall', () => true);
  return best;
}

// 這條光束會不會打進觀眾區（逐段取樣，碰到房間邊界就停）
export function rayHitsAudience(p, d) {
  const end = castRoom(p, d).t;
  for (let t = 0.3; t <= end; t += 0.25) {
    const x = p[0] + d[0] * t, y = p[1] + d[1] * t, z = p[2] + d[2] * t;
    for (const a of CUR.audience) if (x > a.x0 && x < a.x1 && z > a.z0 && z < a.z1 && y < a.h && y > (a.floor ?? CUR.room.yMin) - 0.1) return true;
  }
  return false;
}
// 落在舞台面上嗎（20R 這種不准打舞台的燈）
export function rayLandsOnStage(p, d) { return castRoom(p, d).kind === 'stage'; }
export function inAudienceXZ(x, z) { return CUR.audience.some(a => x > a.x0 && x < a.x1 && z > a.z0 && z < a.z1); }

// ---------- 匯入場館：燈位表（MA3 Patch 匯出，X/Y/Z 公尺、Z 朝上）----------
const TYPE_RULES = [
  [/dimmer|haze|hazer|fog|smoke|universal|audience|house/i, null],
  [/blind|thunder|2304|molefay|4 ?lite|audience ?blind/i, 'blinder'],
  [/strobe|atomic|jdc|x-?5/i, 'strobe'],
  [/bar|flandina|batten|strip|sunstrip/i, 'bar'],
  [/wash|q-?4|aura|b-?eye|lyre|zoom ?wash|par ?zoom/i, 'wash'],
  [/beam|sharpy|20r|5r|200b|230|spartan|hybrid|pointe|mega ?pointe/i, 'beam'],
  [/spot|aeco|profile|bmfl|viper|encore|esprite|forte/i, 'spot'],
  [/par|pixel|cob/i, 'par'],
];
export function guessType(name) { for (const [re, t] of TYPE_RULES) if (re.test(name)) return t; return 'spot'; }

export function parseFixtureTable(text) {
  const lines = text.replace(/^﻿/, '').split(/\r?\n/).filter(l => l.trim());
  if (!lines.length) return [];
  const sep = lines[0].includes('\t') ? '\t' : lines[0].includes(';') ? ';' : ',';
  const split = l => l.split(sep).map(s => s.trim().replace(/^"|"$/g, ''));
  const head = split(lines[0]).map(h => h.toLowerCase());
  const col = (...names) => head.findIndex(h => names.some(n => h === n || h.replace(/[\s_]/g, '') === n));
  const c = { fid: col('fid', 'fixtureid', 'fixture', 'id'), name: col('name', 'label'), type: col('fixturetype', 'type', 'model'),
    x: col('x', 'posx'), y: col('y', 'posy'), z: col('z', 'posz'), rx: col('rotx', 'rx'), ry: col('roty', 'ry'), rz: col('rotz', 'rz') };
  if (c.x < 0 || c.y < 0 || c.z < 0) throw new Error('燈位表要有 X、Y、Z 欄位');
  const out = [];
  for (const l of lines.slice(1)) {
    const v = split(l), num = i => i >= 0 ? parseFloat(v[i]) : 0;
    const fid = c.fid >= 0 ? parseInt(v[c.fid], 10) : NaN;
    out.push({ fid: Number.isFinite(fid) ? fid : null, name: c.name >= 0 ? v[c.name] : '', type: c.type >= 0 ? v[c.type] : '',
      X: num(c.x), Y: num(c.y), Z: num(c.z), rx: num(c.rx), ry: num(c.ry), rz: num(c.rz) });
  }
  return out.filter(r => [r.X, r.Y, r.Z].every(Number.isFinite));
}

function rotMA([rx, ry, rz], v) {
  [rx, ry, rz] = [rx, ry, rz].map(a => (a || 0) * Math.PI / 180);
  let [x, y, z] = v;
  [y, z] = [y * Math.cos(rx) - z * Math.sin(rx), y * Math.sin(rx) + z * Math.cos(rx)];
  [x, z] = [x * Math.cos(ry) + z * Math.sin(ry), -x * Math.sin(ry) + z * Math.cos(ry)];
  [x, y] = [x * Math.cos(rz) - y * Math.sin(rz), x * Math.sin(rz) + y * Math.cos(rz)];
  return [x, y, z];
}
const r3 = v => Math.round(v * 1000) / 1000;
export function selString(fids) {
  const s = [...fids].sort((a, b) => a - b); if (!s.length) return '';
  const parts = []; let a = s[0], b = s[0];
  for (const f of s.slice(1).concat([null])) { if (f === b + 1) { b = f; continue; } parts.push(a === b ? `${a}` : `${a} Thru ${b}`); a = b = f; }
  return 'Fixture ' + parts.join(' + ');
}
// 依燈型分組 → 燈組
export function rigFromTable(rows) {
  const by = new Map();
  for (const r of rows) { if (r.fid == null) continue; const k = r.type || r.name.replace(/\s*\d+$/, '') || '燈具'; if (!by.has(k)) by.set(k, []); by.get(k).push(r); }
  const rig = []; let n = 0;
  for (const [k, list] of by) {
    const type = guessType(k + ' ' + (list[0].name || '')); if (!type) continue;
    list.sort((a, b) => a.fid - b.fid);
    const statik = ['bar', 'blinder', 'par', 'strobe'].includes(type);
    const fixtures = list.map(r => {
      const o = { fid: r.fid, x: r3(r.X), y: r3(r.Z), z: r3(-r.Y) };
      if (statik) { const d = rotMA([r.rx, r.ry, r.rz], [0, 0, -1]); o.aim = [r3(d[0]), r3(d[2]), r3(-d[1])]; }
      return o;
    });
    const avgY = fixtures.reduce((a, f) => a + f.y, 0) / fixtures.length;
    rig.push({ id: 'v' + (++n), name: k.replace(/^\d+\s+(\d+\s+)?/, '').slice(0, 24), type, count: fixtures.length, sel: selString(list.map(r => r.fid)), fixtures, hang: avgY > 3 });
  }
  return rig;
}
// 由燈位與模型外框估計舞台範圍
export function guessFrame(rig, bbox) {
  const movers = rig.flatMap(g => g.fixtures || []).filter(f => f.y > 3);
  const floorY = Math.max(0, bbox ? bbox.min[1] : 0);
  if (!movers.length) {
    const cx = bbox ? (bbox.min[0] + bbox.max[0]) / 2 : 0, zb = bbox ? bbox.min[2] + 1 : -5;
    return { floorY, zBack: zb, zFront: zb + 8, zCenter: zb + 4, halfW: 6, wallZ: zb - 0.5, skyY: 8, cx };
  }
  // 舞台上方的燈大多集中在一起；排除離群的（例如吊在觀眾席上方的面光）
  const zsAll = movers.map(f => f.z).sort((a, b) => a - b), med = zsAll[zsAll.length >> 1];
  const core = movers.filter(f => f.z <= med + 5);
  const zs = core.map(f => f.z), xs = core.map(f => Math.abs(f.x)).sort((a, b) => a - b);
  const zBack = Math.min(...zs) - 0.5, zFront = Math.max(...zs) + 3;
  const half = xs[Math.floor(xs.length * 0.9)] ?? 6;
  return { floorY, zBack: r3(zBack), zFront: r3(zFront), zCenter: r3((zBack + zFront) / 2), halfW: r3(Math.max(4, half + 1)), wallZ: r3(bbox ? bbox.min[2] + 0.1 : zBack - 0.5), skyY: 8 };
}
// 由舞台範圍補齊其他場館欄位
export function completeVenue(v, bbox) {
  const F = v.frame;
  const B = bbox || { min: [-20, 0, F.wallZ], max: [20, 12, F.zFront + 30] };
  v.room = v.room || { xMin: B.min[0], xMax: B.max[0], yMin: B.min[1], yMax: Math.max(F.floorY + 6, B.max[1] - 0.3), zMin: F.wallZ, zMax: B.max[2] };
  v.stageZone = { x0: -F.halfW, x1: F.halfW, z0: F.zBack, z1: F.zFront };
  v.audience = [{ x0: B.min[0] + 0.2, x1: B.max[0] - 0.2, z0: F.zFront + 0.6, z1: B.max[2], h: v.room.yMin + 1.7 }];
  const depth = Math.max(10, B.max[2] - F.zFront);
  v.cameras = { audience: [[0, F.floorY + 2.6, F.zFront + Math.min(depth * 0.6, 22)], [0, F.floorY + 4, F.zCenter]],
    side: [[B.max[0] - 1, F.floorY + 5, F.zFront + 2], [0, F.floorY + 3, F.zCenter]],
    top: [[0, Math.max(30, B.max[1] + 20), F.zCenter + 6], [0, F.floorY, F.zCenter]],
    stage: [[-2, F.floorY + 1.7, F.zCenter - 1], [0, F.floorY + 3.5, F.zFront + 15]] };
  v.fog = [30, Math.max(70, depth * 2)]; v.beamLen = Math.max(24, Math.min(45, depth));
  v.performers = [[0, F.zCenter + 1.5], [-3, F.zCenter], [3, F.zCenter], [-1.5, F.zCenter - 2], [1.5, F.zCenter - 2]];
  v.hideAbove = ['ceil', 'Ceiling', 'roof', '天花'];
  return v;
}

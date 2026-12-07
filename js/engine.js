// 燈光狀態引擎：燈具配置 → 段落編成 Cue（含暗中換位、閃一下）→ 任意時間點的每台燈狀態
// 3D 預覽、硬規則檢查、MA3 匯出都吃同一份 compile() 結果，確保看到的＝匯出的
import { FIXTURE_TYPES, MOUNTS, POSITIONS, DEFAULT_POS, EFFECTS, COLORS, colorById } from './library.js';
import { frame, mapGeneric, venue } from './venue.js';
import { hasMA, maDir, maAim, presetPT, isMaKey, maKeyNo, maFamily, presetsForFids, presetByNo, posMapNo, setKinTypes, setPresets, setPosMap } from './ma3.js';

const norm = v => { const l = Math.hypot(...v) || 1; return v.map(a => a / l); };
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

// ---------- 燈具配置 ----------
export const groupHang = g => g.hang ?? (MOUNTS[g.mount] || {}).hang ?? true;
export function buildFixtures(rig) {
  const out = [];
  for (const g of rig) {
    const base = { gid: g.id, type: g.type, beam: g.beam, lum: g.lum, soft: g.soft, bf: g.bf };
    if (g.fixtures?.length) {
      const n = g.fixtures.length;
      g.fixtures.forEach((f, i) => out.push({ ...base, i, n, fid: f.fid, x: f.x, y: f.y, z: f.z, aim: f.aim, ma: f.ma, hang: g.hang ?? f.y > 3, mount: g.mount }));
      continue;
    }
    const m = MOUNTS[g.mount] || MOUNTS.back, n = Math.max(1, g.count | 0);
    for (let i = 0; i < n; i++) {
      let x, y = m.y, z = m.z;
      if (m.side) { const left = i < Math.ceil(n / 2), k = left ? i : i - Math.ceil(n / 2), kn = left ? Math.ceil(n / 2) : n - Math.ceil(n / 2);
        x = left ? -m.width / 2 : m.width / 2; y = 1.2 + (kn > 1 ? k / (kn - 1) : 0.5) * 4; z = -2.5 + (kn > 1 ? k / (kn - 1) : 0.5) * 4; }
      else x = n > 1 ? -m.width / 2 + m.width * i / (n - 1) : 0;
      [x, y, z] = mapGeneric([x, y, z]);
      out.push({ ...base, i, n, x, y, z, hang: m.hang, mount: g.mount, side: !!m.side });
    }
  }
  return out;
}

export function isMover(g) { return FIXTURE_TYPES[g.type]?.mover; }
export function posFamily(key) { return isMaKey(key) ? maFamily(key) : POSITIONS[key]?.air ? 'sky' : 'stage'; }
// 位置名稱（內建畫面或 MA3 Preset）
export function posInfo(key) {
  if (isMaKey(key)) { const p = presetByNo(maKeyNo(key)); return { name: p ? p.name : 'Preset ' + maKeyNo(key), hint: `MA3 Position Preset ${maKeyNo(key)}（show 裡的實際數值）`, ma: true }; }
  return POSITIONS[key] || { name: key, hint: '' };
}

// 不會動的燈具固定方向
export function fixedDir(fx) {
  if (fx.aim) return fx.aim;
  switch (fx.type) {
    case 'bar': return fx.mount === 'wall' ? norm([0, 1, -0.05]) : fx.hang ? norm([0, -1, 0.15]) : norm([0, 1, -0.3]);
    case 'par': return fx.hang ? norm([fx.x * -0.05, -1, 0.35]) : norm([0, 1, -0.6]);
    case 'blinder': return fx.hang ? norm([0, -0.4, 1]) : norm([0, -0.05, 1]);
    case 'strobe': return fx.hang ? norm([0, -1, 0.3]) : norm([0, 0.3, 1]);
    default: return fx.hang ? [0, -1, 0] : [0, 1, 0];
  }
}

// MA3 實際 Pan/Tilt：MA3 Preset、或已對應到 Preset 的內建位置（燈具要有運動參數）
export function posPT(key, fx) {
  if (!key || !hasMA(fx)) return null;
  const no = isMaKey(key) ? maKeyNo(key) : posMapNo(key);
  if (no) { const v = presetPT(no, fx); if (v) return v; }
  return null;
}
// 光束方向：有 show 的燈具運動參數就用真的 Pan/Tilt 算（內建位置反解成燈打得到的 Pan/Tilt）
export function posDir(key, fx, F = frame()) {
  const pt = posPT(key, fx); if (pt) return maDir(fx, pt.pan, pt.tilt);
  const p = POSITIONS[key] || POSITIONS[fx.hang ? DEFAULT_POS.hang : DEFAULT_POS.floor];
  const d = p.dir(fx, F);
  if (hasMA(fx)) { const a = maAim(fx, d); if (a) return maDir(fx, a.pan, a.tilt); }
  return d;
}
function basePT(key, fx, d) {
  if (!hasMA(fx)) return null;
  return posPT(key, fx) || maAim(fx, d);
}

export function positionsFor(g) {
  const fids = (g.fixtures || []).filter(f => f.ma).map(f => f.fid);
  const ma = fids.length && fids.length === (g.fixtures || []).length ? presetsForFids(fids) : [];
  if (g.posSet === 'air') return [...ma.filter(k => maFamily(k) === 'sky'), ...Object.entries(POSITIONS).filter(([, p]) => p.air).map(([k]) => k)];
  const hang = groupHang(g);
  return [...ma, ...Object.entries(POSITIONS).filter(([, p]) => p.for === 'any' || (p.for === 'hang' && hang)).map(([k]) => k)];
}

// ---------- 預設燈光 ----------
export function emptyGroupLook(g) {
  const hang = groupHang(g);
  return { on: false, dim: 80, color: 'white', color2: 'blue', pos: g.posSet === 'air' ? 'skyFan' : hang ? DEFAULT_POS.hang : DEFAULT_POS.floor, zoom: 40, fx: { type: 'none', rate: 4, phase: 'sync', size: 50 } };
}
export function ensureLook(sec, rig) {
  sec.look = sec.look || {};
  for (const g of rig) if (!sec.look[g.id]) sec.look[g.id] = emptyGroupLook(g);
  sec.trans = sec.trans || { fadeBeats: 2, posMode: 'auto' };
  sec.accent = sec.accent || { hit: false, build: false };
  return sec;
}

// ---------- 編成 Cue ----------
// 回傳 { cues:[{no,t,fade,name,kind,secIdx,st:{gid:{dim,color,color2,pos,zoom,fx,dimFade?,posFade?}}}], beat, warnings:[] }
// 專案的 MA3 資料（從 show 匯入的燈型參數／Preset 優先，否則用場館內建）
export function syncMA(project, fixtures) {
  const v = venue();
  setKinTypes({ ...(v.maKin || {}), ...(project?.maKin || {}) });
  setPresets(project?.maPresets || v.presets || [], fixtures || buildFixtures(project?.rig || v.rig || []));
  setPosMap(project?.mapping?.positions);
}
export function compile(project) {
  syncMA(project);
  const { song, rig, sections } = project;
  const beat = 60 / (song.bpm || 120), bar = beat * (song.meter || 4);
  const movers = new Set(rig.filter(isMover).map(g => g.id));
  const groupById = Object.fromEntries(rig.map(g => [g.id, g]));
  const cues = [];
  const warnings = [];
  const lookState = (sec, g) => {
    const L = sec.look?.[g.id] || emptyGroupLook(g);
    return { dim: L.on ? L.dim : 0, color: L.color, color2: L.color2, pos: L.pos, zoom: L.zoom, fx: L.on && L.fx && L.fx.type !== 'none' ? { ...L.fx } : null };
  };
  // 主 cue
  sections.forEach((s, k) => {
    const st = {};
    for (const g of rig) st[g.id] = lookState(s, g);
    cues.push({ no: k + 1, t: s.start, fade: +(clamp((s.trans?.fadeBeats ?? 2) * beat, 0, 20)).toFixed(2), name: s.label, kind: 'main', secIdx: k, st });
  });
  // 閃一下（Blinder／頻閃在段落第一拍）
  sections.forEach((s, k) => {
    if (!s.accent?.hit) return;
    const hitGroups = rig.filter(g => g.type === 'blinder' || g.type === 'strobe');
    if (!hitGroups.length) { warnings.push(`「${s.label}」設了閃一下，但燈具設定裡沒有 Blinder／頻閃燈`); return; }
    const c = cues.find(c => c.kind === 'main' && c.secIdx === k);
    for (const g of hitGroups) { c.st[g.id] = { ...c.st[g.id], dim: 100, dimFade: 0, fx: null }; }
    const after = { no: k + 1 + 0.1, t: s.start + Math.min(0.25, beat / 2), fade: 1.2, name: '閃後收', kind: 'hitOff', secIdx: k, st: clone(c.st) };
    for (const g of hitGroups) after.st[g.id] = { ...lookState(s, g) };
    cues.push(after);
  });
  // 段落尾頻閃堆疊（最後一小節）
  sections.forEach((s, k) => {
    if (!s.accent?.build) return;
    const sg = rig.filter(g => g.type === 'strobe' || g.type === 'blinder');
    if (!sg.length) return;
    const t = s.end - bar; if (t <= s.start + 0.5) return;
    const base = clone(cues.find(c => c.kind === 'main' && c.secIdx === k).st);
    for (const g of sg) base[g.id] = { ...base[g.id], dim: 100, dimFade: 0, fx: { type: 'strobe', rate: 0.5, phase: 'sync', size: 100 } };
    cues.push({ no: k + 1 + 0.8, t, fade: 0, name: '堆疊頻閃', kind: 'build', secIdx: k, st: base });
  });
  cues.sort((a, b) => a.t - b.t || a.no - b.no);

  // 暗中換位（move in dark）與亮著換位
  for (const g of rig) {
    if (!movers.has(g.id)) continue;
    for (let i = 0; i < cues.length; i++) {
      const c = cues[i], s = c.st[g.id];
      if (s.dim > 0) continue;
      // 找下一個這組會亮的 cue
      let j = i + 1; while (j < cues.length && cues[j].st[g.id].dim <= 0) j++;
      if (j >= cues.length) continue;
      const nx = cues[j].st[g.id];
      const prevLit = i > 0 && cues[i - 1].st[g.id].dim > 0;
      if (!prevLit) { Object.assign(s, { pos: nx.pos, color: nx.color, color2: nx.color2, zoom: nx.zoom }); }
      else { s.pos = cues[i - 1].st[g.id].pos; s.color = cues[i - 1].st[g.id].color; s.zoom = cues[i - 1].st[g.id].zoom; s._mibTo = { pos: nx.pos, color: nx.color, color2: nx.color2, zoom: nx.zoom }; }
    }
  }
  // 亮著要換位置：依段落設定決定亮著移動或暗中換位
  const extra = [];
  cues.forEach((c, i) => {
    if (c.kind !== 'main' || i === 0) return;
    const sec = sections[c.secIdx], mode = sec.trans?.posMode || 'auto';
    const prev = cues[i - 1];
    const dark = [];
    for (const g of rig) {
      if (!movers.has(g.id)) continue;
      const a = prev.st[g.id], b = c.st[g.id];
      if (a.dim > 0 && b.dim > 0 && a.pos !== b.pos) {
        const crossFamily = posFamily(a.pos) !== posFamily(b.pos);
        const useDark = mode === 'dark' || (mode === 'auto' && crossFamily);
        if (useDark) dark.push(g.id);
        else if (mode === 'auto' && c.fade < bar * 0.99) b.posFade = +bar.toFixed(2); // 亮著移動：用一整小節慢慢滑過去
      }
    }
    if (dark.length) {
      const st0 = clone(c.st);
      for (const gid of dark) { c.st[gid] = { ...prev.st[gid], dim: 0, dimFade: 0.25, fx: null }; }
      const st1 = clone(c.st); for (const gid of dark) st1[gid] = { ...st0[gid], dim: 0, fx: null, posFade: 0 };
      const st2 = clone(st0);
      extra.push({ no: c.no + 0.3, t: c.t + 0.3, fade: 0, name: '暗中換位', kind: 'mib', secIdx: c.secIdx, st: st1 });
      extra.push({ no: c.no + 0.6, t: c.t + bar, fade: +beat.toFixed(2), name: '換位後亮回', kind: 'mibUp', secIdx: c.secIdx, st: st2 });
      // 這一小節內原本就有的輔助 cue（閃後收等）也要維持暗
      for (const o of cues) if (o !== c && o.t > c.t && o.t < c.t + bar) for (const gid of dark) o.st[gid] = { ...st1[gid] };
    }
  });
  // 熄燈後換位（move in dark）
  cues.forEach((c, i) => {
    const moves = rig.filter(g => c.st[g.id]._mibTo);
    if (!moves.length) return;
    const st = clone(c.st);
    for (const g of moves) { Object.assign(st[g.id], st[g.id]._mibTo, { posFade: 0 }); delete st[g.id]._mibTo; delete c.st[g.id]._mibTo; }
    const nextT = (cues[i + 1] || { t: Infinity }).t;
    const t = c.t + c.fade + 0.3;
    if (t < nextT - 0.2) extra.push({ no: c.no + 0.5, t, fade: 0, name: '熄燈後換位', kind: 'mib', secIdx: c.secIdx, st });
    else { for (const g of moves) Object.assign(c.st[g.id], st[g.id]); } // 時間不夠就直接在這個 cue 換
  });
  cues.push(...extra);
  // 後續 cue 繼承暗中換位後的位置
  cues.sort((a, b) => a.t - b.t || a.no - b.no);
  // 收光
  const endT = project.export?.endTime ?? guessEnd(song);
  if (sections.length) cues.push({ no: sections.length + 1, t: endT, fade: project.export?.endFade ?? 3, name: '收光', kind: 'end', secIdx: sections.length - 1, st: Object.fromEntries(rig.map(g => [g.id, { ...lastState(cues, g.id), dim: 0, fx: null }])) });
  // 重新編號：主 cue 整數，輔助 cue 依時間用小數
  cues.sort((a, b) => a.t - b.t || a.no - b.no);
  let base = 0, sub = 0;
  for (const c of cues) {
    if (c.kind === 'main' || c.kind === 'end') { base = Math.max(base + 1, Math.round(c.no)); c.no = base; sub = 0; }
    else { sub++; c.no = +(base + Math.min(0.9, sub / 10)).toFixed(1); }
  }
  return { cues, beat, bar, warnings };
}
function lastState(cues, gid) { for (let i = cues.length - 1; i >= 0; i--) if (cues[i].st[gid]) return cues[i].st[gid]; return {}; }
function clone(o) { return JSON.parse(JSON.stringify(o)); }
export function guessEnd(song) {
  const e = song.energy || [], step = song.energyStep || 0.25;
  let i = e.length - 1; while (i > 0 && e[i] < 0.08) i--;
  return Math.max(0, Math.min(song.duration - 0.5, i * step - 0.5));
}

// ---------- 某個時間點每台燈的狀態 ----------
const RAINBOW = ['red', 'amber', 'green', 'cyan', 'blue', 'magenta'].map(id => colorById(id).hex);
function hex2rgb(h) { const n = parseInt(h.slice(1), 16); return [(n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255]; }
const mix = (a, b, f) => a.map((v, i) => v + (b[i] - v) * f);

function phaseOffset(mode, fx) {
  const u = fx.n > 1 ? fx.i / (fx.n - 1) : 0;
  if (mode === 'flow') return fx.n > 1 ? fx.i / fx.n : 0;
  if (mode === 'mirror') return Math.abs(u - 0.5);
  if (mode === 'odd') return (fx.i % 2) * 0.5;
  return 0;
}
// 單一 cue 狀態在時間 t 的值（含效果）
function evalGroupState(s, fx, t, beat, beat0) {
  const out = { dim: s.dim / 100, rgb: hex2rgb(colorById(s.color).hex), dir: s.pos ? posDir(s.pos, fx) : fixedDir(fx), zoom: s.zoom ?? 40, dYaw: 0, dPitch: 0 };
  if (s.pos) out.pt = basePT(s.pos, fx, out.dir);
  const e = s.fx; if (!e || !EFFECTS[e.type]) return out;
  const P = (e.rate || 4) * beat; const ph = (((t - beat0) / P + phaseOffset(e.phase, fx)) % 1 + 1) % 1;
  const size = (e.size ?? 50) / 100;
  switch (e.type) {
    case 'breath': out.dim *= (1 - size) + size * (0.5 - 0.5 * Math.cos(2 * Math.PI * ph)); break;
    case 'chase': out.dim *= Math.pow(0.5 + 0.5 * Math.cos(2 * Math.PI * ph), 2); break;
    case 'pulse': out.dim *= Math.exp(-ph * 4.5); break;
    case 'strobe': out.dim *= ph < 0.25 ? 1 : 0; break;
    case 'circle': out.dYaw = 35 * size * Math.cos(2 * Math.PI * ph); out.dPitch = 35 * size * Math.sin(2 * Math.PI * ph); break;
    case 'panSway': out.dYaw = 45 * size * Math.sin(2 * Math.PI * ph); break;
    case 'tiltSway': out.dPitch = 30 * size * Math.sin(2 * Math.PI * ph); break;
    case 'colorSwap': out.rgb = ph < 0.5 ? out.rgb : hex2rgb(colorById(s.color2).hex); break;
    case 'rainbow': { const k = ph * RAINBOW.length, a = Math.floor(k) % RAINBOW.length, b = (a + 1) % RAINBOW.length; out.rgb = mix(hex2rgb(RAINBOW[a]), hex2rgb(RAINBOW[b]), k - Math.floor(k)); break; }
  }
  return out;
}

// 依燈具 Pan／Tilt 軸旋轉（Pan 繞垂直軸；Tilt 繞 yoke 的水平軸）
function rodrigues(v, k, ang) {
  const c = Math.cos(ang), s = Math.sin(ang), d = k[0] * v[0] + k[1] * v[1] + k[2] * v[2];
  const cx = [k[1] * v[2] - k[2] * v[1], k[2] * v[0] - k[0] * v[2], k[0] * v[1] - k[1] * v[0]];
  return [0, 1, 2].map(i => v[i] * c + cx[i] * s + k[i] * d * (1 - c));
}
export function rotateDir(d, dYaw, dPitch) {
  if (!dYaw && !dPitch) return d;
  const h = Math.hypot(d[0], d[2]);
  const yaw = h > 0.2 ? Math.atan2(d[0], d[2]) : 0;
  let v = d;
  if (dPitch) v = rodrigues(v, [Math.cos(yaw), 0, -Math.sin(yaw)], dPitch * Math.PI / 180);
  if (dYaw) v = rodrigues(v, [0, 1, 0], dYaw * Math.PI / 180);
  return norm(v);
}
function slerpDir(a, b, f) {
  if (f >= 1) return b; if (f <= 0) return a;
  const dot = clamp(a[0] * b[0] + a[1] * b[1] + a[2] * b[2], -1, 1), th = Math.acos(dot);
  if (th < 1e-4) return b;
  const s = Math.sin(th), wa = Math.sin((1 - f) * th) / s, wb = Math.sin(f * th) / s;
  return norm([a[0] * wa + b[0] * wb, a[1] * wa + b[1] * wb, a[2] * wa + b[2] * wb]);
}

export function cueIndexAt(compiled, t) {
  const c = compiled.cues; let k = -1;
  for (let i = 0; i < c.length; i++) if (c[i].t <= t + 1e-6) k = i; else break;
  return k;
}

// 回傳每台燈 { dim 0..1, rgb, dir, zoom }
export function stateAt(compiled, fixtures, t, beat0 = 0) {
  const k = cueIndexAt(compiled, t), cues = compiled.cues, beat = compiled.beat;
  return fixtures.map(fx => {
    if (k < 0) return { dim: 0, rgb: [1, 1, 1], dir: fixedDir(fx), zoom: 40 };
    const cur = cues[k], s = cur.st[fx.gid];
    const prevS = k > 0 ? cues[k - 1].st[fx.gid] : { ...s, dim: 0 };
    const B = evalGroupState(s, fx, t, beat, beat0);
    const A = evalGroupState(prevS, fx, t, beat, beat0);
    const dt = t - cur.t;
    const fDim = s.dimFade != null ? (s.dimFade <= 0 ? 1 : clamp(dt / s.dimFade, 0, 1)) : cur.fade <= 0 ? 1 : clamp(dt / cur.fade, 0, 1);
    const fPos = s.posFade != null ? (s.posFade <= 0 ? 1 : clamp(dt / s.posFade, 0, 1)) : cur.fade <= 0 ? 1 : clamp(dt / cur.fade, 0, 1);
    const fCol = cur.fade <= 0 ? 1 : clamp(dt / cur.fade, 0, 1);
    const ease = f => f * f * (3 - 2 * f);
    const mover = FIXTURE_TYPES[fx.type]?.mover;
    let dirA, dirB, dir;
    if (mover && A.pt && B.pt) {
      // 跟 MA3 一樣：在 Pan/Tilt 數值上淡入、效果疊在 Pan/Tilt 上
      const pa = A.pt.pan + A.dYaw, ta = A.pt.tilt + A.dPitch, pb = B.pt.pan + B.dYaw, tb = B.pt.tilt + B.dPitch, f = ease(fPos);
      dirA = maDir(fx, pa, ta); dirB = maDir(fx, pb, tb); dir = f >= 1 ? dirB : maDir(fx, pa + (pb - pa) * f, ta + (tb - ta) * f);
    } else {
      dirA = rotateDir(A.dir, A.dYaw, A.dPitch); dirB = rotateDir(B.dir, B.dYaw, B.dPitch); dir = slerpDir(dirA, dirB, ease(fPos));
    }
    return {
      dim: A.dim + (B.dim - A.dim) * ease(fDim),
      rgb: mix(A.rgb, B.rgb, ease(fCol)),
      dir: mover ? dir : fixedDir(fx),
      zoom: A.zoom + (B.zoom - A.zoom) * ease(fCol),
      moving: fPos < 1 && A.dim > 0.02 && B.dim > 0.02 && dirA.some((v, i) => Math.abs(v - dirB[i]) > 0.05),
    };
  });
}

export function beamAngle(fx, zoom) {
  const r = fx.beam || FIXTURE_TYPES[fx.type]?.beam || [10, 10];
  return r[0] + (r[1] - r[0]) * (zoom ?? 40) / 100;
}

// MA3 燈具運動模型＋Position Preset：用 show 裡的燈型幾何（Pan/Tilt 軸）與實際 Preset 角度算光束方向，跟 MA3 3D 一樣
// MA3 座標（X 右、Y 往舞台後、Z 上）→ 網頁 three.js（x, z, -y）
// 光束方向 = R燈具 · R1 · Rz(pan+offsetPan) · R2 · Rx(tilt+offsetTilt) · c
// 樞紐點   = 燈具位置 + R燈具 · (t1 + R1 · Rz(pan) · t2)

const D2R = Math.PI / 180;
const toWeb = v => [v[0], v[2], -v[1]];
const toMA = v => [v[0], -v[2], v[1]];
const norm = v => { const l = Math.hypot(...v) || 1; return v.map(a => a / l); };

export function rotM(rx, ry, rz) { // R = Rz·Ry·Rx
  const [a, b, c] = [rx, ry, rz].map(x => (x || 0) * D2R);
  const ca = Math.cos(a), sa = Math.sin(a), cb = Math.cos(b), sb = Math.sin(b), cc = Math.cos(c), sc = Math.sin(c);
  return [cc * cb, cc * sb * sa - sc * ca, cc * sb * ca + sc * sa,
          sc * cb, sc * sb * sa + cc * ca, sc * sb * ca - cc * sa,
          -sb, cb * sa, cb * ca];
}
const mv = (A, v) => [A[0] * v[0] + A[1] * v[1] + A[2] * v[2], A[3] * v[0] + A[4] * v[1] + A[5] * v[2], A[6] * v[0] + A[7] * v[1] + A[8] * v[2]];
const mtv = (A, v) => [A[0] * v[0] + A[3] * v[1] + A[6] * v[2], A[1] * v[0] + A[4] * v[1] + A[7] * v[2], A[2] * v[0] + A[5] * v[1] + A[8] * v[2]];
const rz = (a, v) => { a *= D2R; const c = Math.cos(a), s = Math.sin(a); return [c * v[0] - s * v[1], s * v[0] + c * v[1], v[2]]; };
const rx = (a, v) => { a *= D2R; const c = Math.cos(a), s = Math.sin(a); return [v[0], c * v[1] - s * v[2], s * v[1] + c * v[2]]; };

// ---------- 燈型運動鏈（#KIN） ----------
// kin = { pan:[min,max], tilt:[min,max], R1:[9], t1:[3], R2:[9], t2:[3], c:[3] }
let TYPES = {};
export function setKinTypes(t) { TYPES = t || {}; }
export const kinTypes = () => TYPES;
const RC = new WeakMap();
const Rof = m => { let R = RC.get(m); if (!R) { R = rotM(...(m.r || [0, 0, 0])); RC.set(m, R); } return R; };
const kinOf = fx => fx.ma && (fx.ma.kin || TYPES[fx.ma.k]);
export const hasMA = fx => !!kinOf(fx);

function sign(fx, pan, tilt) {
  const m = fx.ma;
  return [(m.ip ? -pan : pan) + (m.op || 0), (m.it ? -tilt : tilt) + (m.ot || 0)];
}
// MA 座標下的方向（燈具本體）
function dirMA(fx, pan, tilt) {
  const K = kinOf(fx), m = fx.ma; const [p, t] = sign(fx, pan, tilt);
  let v = rx(t, mv(K.R2, K.c));
  v = mv(K.R1, rz(p, v));
  return mv(Rof(m), v);
}
export function maDir(fx, pan, tilt) { return norm(toWeb(dirMA(fx, pan, tilt))); }
// 樞紐點（網頁座標）
export function maPivot(fx, pan = 0) {
  const K = kinOf(fx), m = fx.ma; const p = sign(fx, pan, 0)[0];
  const local = K.t1.map((v, i) => v + mv(K.R1, rz(p, K.t2))[i]);
  const w = mv(Rof(m), local);
  return toWeb([m.p[0] + w[0], m.p[1] + w[1], m.p[2] + w[2]]);
}
// 反解：要往網頁方向 d 打，Pan/Tilt 要多少（取 |pan| 最小、tilt 在範圍內的一組）
export function maAim(fx, d) {
  const K = kinOf(fx), m = fx.ma;
  let v = mtv(Rof(m), toMA(norm(d)));
  v = mtv(K.R1, v); // 到 pan 軸座標（pan 前）
  // 要找 p、t 使 Rz(p)·R2·Rx(t)·c = v
  // 先解 t：R2·Rx(t)·c 的 z 分量（Rz 不改 z）要等於 v.z
  const best = [];
  const f = t => mv(K.R2, rx(t, K.c));
  // z(t) = A cos t + B sin t + C
  const z0 = f(0)[2], z90 = f(90)[2], z180 = f(180)[2];
  const C = (z0 + z180) / 2, A = z0 - C, B = z90 - C, Rr = Math.hypot(A, B);
  if (Rr < 1e-9) return null;
  const phi = Math.atan2(B, A), q = Math.max(-1, Math.min(1, (v[2] - C) / Rr)), base = Math.acos(q);
  for (const tt of [phi + base, phi - base]) {
    let t = tt / D2R; t = ((t + 180) % 360 + 360) % 360 - 180;
    for (const t2 of [t, t - 360, t + 360]) {
      const w = f(t2); const p = (Math.atan2(v[1], v[0]) - Math.atan2(w[1], w[0])) / D2R;
      for (const p2 of [p, p - 360, p + 360, p - 720, p + 720]) {
        // 轉回使用者 Pan/Tilt 值（扣掉 Offset、反轉）
        let pan = p2 - (m.op || 0), tilt = t2 - (m.ot || 0);
        if (m.ip) pan = -pan; if (m.it) tilt = -tilt;
        if (pan < K.pan[0] - 1e-6 || pan > K.pan[1] + 1e-6 || tilt < K.tilt[0] - 1e-6 || tilt > K.tilt[1] + 1e-6) continue;
        best.push({ pan, tilt });
      }
    }
  }
  if (!best.length) return null;
  best.sort((a, b) => Math.abs(a.pan) - Math.abs(b.pan) || Math.abs(a.tilt) - Math.abs(b.tilt));
  return best[0];
}

// ---------- Position Preset ----------
// presets = [{ no:'2.1', name:'CT', v:{ fid:[pan,tilt] } }]
let PRESETS = [], BYNO = {}, FAMILY = {};
export function setPresets(list, fixtures = []) {
  PRESETS = list || []; BYNO = {}; FAMILY = {};
  for (const p of PRESETS) BYNO[p.no] = p;
  const byFid = new Map(fixtures.filter(hasMA).map(f => [f.fid, f]));
  for (const p of PRESETS) {
    let up = 0, n = 0;
    for (const [fid, pt] of Object.entries(p.v)) { const fx = byFid.get(+fid); if (!fx) continue; up += maDir(fx, pt[0], pt[1])[1]; n++; }
    FAMILY[p.no] = n && up / n > 0.25 ? 'sky' : 'stage';
  }
}
export const presets = () => PRESETS;
export const presetByNo = no => BYNO[no];
export const isMaKey = k => typeof k === 'string' && k.startsWith('ma:');
export const maKeyNo = k => k.slice(3);
export const maFamily = k => FAMILY[maKeyNo(k)] || 'stage';
// 這台燈在 Preset 裡的 Pan/Tilt（沒有就 null）
export function presetPT(no, fx) { const p = BYNO[no]; const v = p && fx.fid != null && p.v[fx.fid]; return v ? { pan: v[0], tilt: v[1] } : null; }
// 這組燈可以用哪些 Preset（組內每台燈都有存值才算）
export function presetsForFids(fids) {
  if (!fids.length) return [];
  return PRESETS.filter(p => fids.every(f => p.v[f])).map(p => 'ma:' + p.no);
}

// 內建位置 → 使用者填的 Preset 編號（「位置 → Position Preset」對應）
let POSMAP = {};
export function setPosMap(m) { POSMAP = m || {}; }
export function posMapNo(key) { const v = POSMAP[key]; return v && /^\d+\.\d+$/.test(String(v).trim()) ? String(v).trim() : null; }

// ---------- 讀 MA3 外掛輸出的檔案 ----------
export function parseMA3Export(text) {
  const lines = text.replace(/^﻿/, '').split(/\r?\n/);
  const head = lines[0].split('\t').map(s => s.trim().toLowerCase());
  const col = n => head.indexOf(n.toLowerCase());
  const C = { fid: col('FID'), name: col('Name'), ft: col('FixtureType'), x: col('X'), y: col('Y'), z: col('Z'), rx: col('RotX'), ry: col('RotY'), rz: col('RotZ'),
    mode: col('Mode'), op: col('OffsetPan'), ot: col('OffsetTilt'), ip: col('Inv3DPan'), it: col('Inv3DTilt'), kin: col('Kin'), ph: col('Phot') };
  if (C.fid < 0 || C.x < 0 || C.kin < 0) throw new Error('不是燈 Cue 工作台外掛匯出的檔案（缺 FID／X／Kin 欄）');
  const fixtures = [], kin = {}, presets = [], byNo = {}, phot = {}; let show = null;
  const n = v => { const x = parseFloat(v); return Number.isFinite(x) ? x : 0; };
  const yes = v => /^(yes|true|1|on)$/i.test((v || '').trim());
  for (const l of lines.slice(1)) {
    if (!l.trim()) continue;
    const v = l.split('\t');
    if (v[0] === '#KIN') {
      const a = v.slice(3).map(n);
      kin[v[1]] = { name: v[2], pan: [a[0], a[1]], tilt: [a[2], a[3]], R1: a.slice(4, 13), t1: a.slice(13, 16), R2: a.slice(16, 25), t2: a.slice(25, 28), c: a.slice(28, 31) };
    } else if (v[0] === '#PHOT') {
      const zf = parseFloat(v[11]), zt = parseFloat(v[12]);
      phot[v[1]] = { ft: v[2], mode: v[3], lum: n(v[4]), n: n(v[5]), beam: n(v[6]), field: n(v[7]), type: (v[8] || '').trim(), cct: n(v[9]), r: n(v[10]),
        zoom: Number.isFinite(zf) && Number.isFinite(zt) && zt > zf ? [zf, zt] : null, dimMax: n(v[13]) };
    } else if (v[0] === '#PRESET') { byNo[v[1]] = { no: v[1], name: v[2] || v[1], v: {} }; presets.push(byNo[v[1]]); }
    else if (v[0] === '#PV') { const p = byNo[v[1]]; if (p && v[3] !== '' && v[4] !== '') p.v[+v[2]] = [n(v[3]), n(v[4])]; }
    else if (v[0] === '#SHOW') show = { name: v[1], date: v[2] };
    else if (!v[0].startsWith('#')) {
      const fid = parseInt(v[C.fid], 10); if (!Number.isFinite(fid)) continue;
      fixtures.push({ fid, name: v[C.name] || '', type: v[C.ft] || '', X: n(v[C.x]), Y: n(v[C.y]), Z: n(v[C.z]), rx: n(v[C.rx]), ry: n(v[C.ry]), rz: n(v[C.rz]),
        mode: v[C.mode] || '', op: n(v[C.op]), ot: n(v[C.ot]), ip: yes(v[C.ip]), it: yes(v[C.it]), kin: v[C.kin] || '', ph: C.ph >= 0 ? (v[C.ph] || '').trim() : '' });
    }
  }
  return { fixtures, kin, phot, presets: presets.filter(p => Object.keys(p.v).length), show };
}
// 外掛的燈 → 網頁燈具（搖頭燈帶運動參數；位置＝樞紐點）
const r3 = v => Math.round(v * 1000) / 1000;
export function fixtureFromMA(r, kin) {
  const o = { fid: r.fid, x: r3(r.X), y: r3(r.Z), z: r3(-r.Y) };
  if (r.kin && kin[r.kin]) {
    o.ma = { k: r.kin, p: [r.X, r.Y, r.Z], r: [r.rx, r.ry, r.rz] };
    if (r.op) o.ma.op = r.op; if (r.ot) o.ma.ot = r.ot; if (r.ip) o.ma.ip = true; if (r.it) o.ma.it = true;
    const save = TYPES; TYPES = kin; const pv = maPivot(o); TYPES = save;
    [o.x, o.y, o.z] = pv.map(r3);
  } else {
    const d = mv(rotM(r.rx, r.ry, r.rz), [0, 0, -1]);
    o.aim = toWeb(d).map(r3);
  }
  return o;
}

// 燈型光學資料 → 燈組的 3D 參數：相對亮度 lum（以 show 裡搖頭燈的中位數 = 1）、柔邊 soft、光束角／Field 角比 bf、Zoom 範圍 beam
// MA3 3D 的光束亮度＝燈型所有 Beam 的 LuminousIntensity 加總 × Dimmer 物理上限（倍率）
export function applyPhot(rig, E) {
  const P = E.phot || {}, byFid = new Map(E.fixtures.map(r => [r.fid, r]));
  const eff = ph => ph.lum * (ph.dimMax > 0 ? ph.dimMax : 1);
  const movers = [...new Set(E.fixtures.filter(r => r.kin && P[r.ph]).map(r => r.ph))].map(k => eff(P[k])).filter(x => x > 0).sort((a, b) => a - b);
  const all = Object.values(P).map(eff).filter(x => x > 0).sort((a, b) => a - b);
  const pool = movers.length ? movers : all; if (!pool.length) return 0;
  const ref = pool[pool.length >> 1];
  let n = 0;
  for (const g of rig) {
    const r = (g.fixtures || []).map(f => byFid.get(f.fid)).find(r => r && P[r.ph]); if (!r) continue;
    const ph = P[r.ph];
    g.lum = Math.round(eff(ph) / ref * 1000) / 1000;
    const t = ph.type.toLowerCase();
    g.soft = t === 'wash' ? 0.9 : t === 'spot' ? 0.15 : t === 'beam' ? 0.05 : t === 'pc' || t === 'fresnel' ? 0.6 : g.soft;
    if (ph.beam > 1.5 && ph.field > ph.beam * 1.05) g.bf = Math.round(ph.beam / ph.field * 100) / 100;
    if (ph.zoom) g.beam = ph.zoom.map(x => Math.round(x * 10) / 10);
    else if (ph.beam > 1.5) g.beam = [Math.round(ph.beam * 10) / 10, Math.round(ph.beam * 10) / 10];
    g.cct = ph.cct || undefined; g.phSrc = ph.ft;
    delete g.k; n++;
  }
  return n;
}

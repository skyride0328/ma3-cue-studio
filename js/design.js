// 自動建議（給起始草稿，使用者再改）與硬規則檢查
import { MOUNTS, FIXTURE_TYPES, RULES, POSITIONS } from './library.js';
import { compile, buildFixtures, stateAt, ensureLook, isMover, posFamily, posDir, rotateDir, groupHang, positionsFor } from './engine.js';
import { rayHitsAudience, rayLandsOnStage, frame } from './venue.js';

export const PALETTES = [
  { id: 'warmgold', name: '暖金', p: 'amber', s: 'warm', a: 'blue' },
  { id: 'coolblue', name: '冷藍', p: 'blue', s: 'cyan', a: 'white' },
  { id: 'deep', name: '深邃紫藍', p: 'congo', s: 'violet', a: 'lavender' },
  { id: 'romance', name: '粉紫', p: 'pink', s: 'lavender', a: 'warm' },
  { id: 'fire', name: '紅與琥珀', p: 'red', s: 'amber', a: 'white' },
  { id: 'fresh', name: '青綠', p: 'cyan', s: 'green', a: 'white' },
  { id: 'white', name: '純白', p: 'white', s: 'warm', a: 'blue' },
];
export function autoPalette(song) {
  const major = song.key?.mode !== 'minor', fast = (song.bpm || 100) >= 110;
  if (major && fast) return 'warmgold';
  if (major) return 'romance';
  return fast ? 'fire' : 'deep';
}

const baseType = t => (t || '').replace(/\s*\d+$/, '');
// 每一種段落的「角色配方」：每個燈具角色 → [亮度係數, 位置, 色角色, 效果]
function recipe(type, fast) {
  const sway = fast ? { type: 'panSway', rate: 8, phase: 'mirror', size: 35 } : null;
  const R = {
    '前奏':   { wash: [0.35, 'front', 's'], spot: [0.5, 'center', 'p'], beam: [0.45, 'skyStraight', 'p'], floorBeam: null, bar: [0.5, null, 'p'] },
    '主歌':   { wash: [0.75, 'front', 's'], spot: [0.55, 'center', 'p'], beam: null, floorBeam: null, bar: [0.45, null, 'p'] },
    '導歌':   { wash: [0.8, 'front', 's'], spot: [0.65, 'fanDown', 'p'], beam: [0.6, 'skyFan', 'p', { type: 'breath', rate: 4, phase: 'flow', size: 50 }], floorBeam: [0.5, 'skyStraight', 'a'], bar: [0.6, null, 'p'] },
    '副歌':   { wash: [0.9, 'front', 's'], spot: [0.85, 'fanDown', 'a'], beam: [0.9, 'skyFan', 'p', sway], floorBeam: [0.8, 'skyFan', 'a'], bar: [0.85, null, 'p', { type: 'colorSwap', rate: 8, phase: 'flow', size: 100, c2: 'a' }] },
    '副歌（高潮）': { wash: [1, 'front', 'a'], spot: [1, 'fanDown', 'a'], beam: [1, 'skyCross', 'p', fast ? { type: 'chase', rate: 2, phase: 'flow', size: 100 } : sway], floorBeam: [1, 'skyFan', 'a'], bar: [1, null, 'a', { type: 'colorSwap', rate: 4, phase: 'flow', size: 100, c2: 'p' }] },
    '間奏':   { wash: [0.3, 'front', 's'], spot: [0.75, 'fanDown', 'p', { type: 'circle', rate: 8, phase: 'flow', size: 40 }], beam: [0.75, 'skyFan', 'a', { type: 'tiltSway', rate: 8, phase: 'flow', size: 40 }], floorBeam: null, bar: [0.7, null, 'p'] },
    '橋段':   { wash: [0.7, 'front', 's'], spot: [0.7, 'center', 'a'], beam: [0.7, 'skyFan', 'a'], floorBeam: [0.6, 'skyCross', 'p'], bar: [0.6, null, 'a'] },
    '尾奏':   { wash: [0.5, 'front', 's'], spot: [0.4, 'center', 'p'], beam: [0.35, 'skyStraight', 'p'], floorBeam: null, bar: [0.4, null, 'p'] },
    '安靜段': { wash: [0.6, 'front', 's'], spot: [0.4, 'center', 'p'], beam: null, floorBeam: null, bar: [0.35, null, 'p'] },
  };
  return R[type] || R['主歌'];
}
function roleOf(g) {
  if (g.role) return g.role;
  const hang = groupHang(g);
  if (g.posSet === 'air') return 'beam';
  if (g.type === 'beam') return hang ? 'beam' : 'floorBeam';
  if (g.type === 'spot') return hang ? 'spot' : 'floorBeam';
  if (g.type === 'wash' || g.type === 'par') return hang ? 'wash' : 'bar';
  if (g.type === 'bar') return 'bar';
  return g.type; // blinder / strobe
}

export function suggestSection(project, sec, k) {
  const { rig, song } = project;
  ensureLook(sec, rig);
  const pal = PALETTE(project);
  const fast = (song.bpm || 100) >= 105;
  const type = sec.type || baseType(sec.label);
  const R = recipe(type, fast);
  const e = Math.max(0.35, Math.min(1, 0.55 + 0.6 * ((sec.energy ?? 0.5) - 0.5)));
  const col = r => r === 'p' ? pal.p : r === 's' ? pal.s : pal.a;
  for (const g of rig) {
    const L = sec.look[g.id], role = roleOf(g), spec = R[role];
    if (g.type === 'blinder' || g.type === 'strobe') { L.on = false; continue; }
    if (!spec) { L.on = false; continue; }
    const [k1, pos, c, fx] = spec;
    L.on = true; L.dim = Math.round(Math.min(g.pref?.dimMax ?? 100, 100 * k1 * (role === 'wash' ? 1 : e)) / 5) * 5;
    L.color = role === 'wash' && c === 's' ? (pal.p === 'white' ? 'warm' : 'warm') : col(c);
    if (pos && isMover(g)) { const ok = positionsFor(g), want = (role === 'wash' && g.pref?.pos) || pos; L.pos = ok.includes(want) ? want : ok.includes('center') ? 'center' : 'skyFan'; }
    L.zoom = g.pref?.zoom ?? (g.type === 'wash' ? 60 : g.type === 'spot' ? 25 : 10);
    if (fx) { L.fx = { type: fx.type, rate: fx.rate, phase: fx.phase, size: fx.size }; if (fx.c2) L.color2 = col(fx.c2); }
    else L.fx = { type: 'none', rate: 4, phase: 'sync', size: 50 };
  }
  sec.trans.fadeBeats = { '前奏': 4, '主歌': 2, '導歌': 2, '副歌': fast ? 0 : 1, '副歌（高潮）': 0, '間奏': 2, '橋段': 2, '尾奏': 4, '安靜段': 4 }[type] ?? 2;
  sec.trans.posMode = 'auto';
  sec.accent.hit = type === '副歌（高潮）';
  const next = project.sections[k + 1];
  sec.accent.build = !!(next && (next.type === '副歌（高潮）') && fast);
}
function PALETTE(project) {
  return PALETTES.find(p => p.id === (project.palette || 'warmgold')) || PALETTES[0];
}
export function suggestAll(project) { project.sections.forEach((s, k) => suggestSection(project, s, k)); }

// ---------- 硬規則檢查 ----------
function hitsAudience(fx, dir) {
  if (fx.type === 'blinder') return false;
  if (rayHitsAudience([fx.x, fx.y, fx.z], dir)) return true;
  const F = frame();
  if (dir[2] > 0.45 && dir[1] > -0.2) return true;            // 明顯朝觀眾方向打（會直射眼睛）
  if (dir[2] > 0.25 && dir[1] > 0 && fx.z > F.zCenter + 1) return true;
  return false;
}
function weightedLevel(project, fixtures, states) {
  let s = 0, w = 0;
  fixtures.forEach((fx, i) => { const k = fx.type === 'blinder' || fx.type === 'strobe' ? 0 : fx.type === 'bar' ? 0.5 : 1; s += k * states[i].dim; w += k; });
  return w ? s / w : 0;
}

export function checkRules(project, compiled = compile(project)) {
  const out = [];
  const add = (level, t, msg, secIdx) => out.push({ level, t, msg, secIdx });
  const { song, rig, sections } = project;
  const fixtures = buildFixtures(rig);
  const cues = compiled.cues;
  if (!sections.length) return out;
  const beat0 = song.beats?.[0] || 0;
  // 1. 開頭全暗
  const musicStart = (() => { const e = song.energy || []; let i = 0; while (i < e.length && e[i] < 0.06) i++; return i * (song.energyStep || 0.25); })();
  const first = cues.find(c => Object.values(c.st).some(s => s.dim > 0));
  if (!first) add('error', 0, '整首歌都沒有任何燈亮', 0);
  else if (first.t - musicStart > RULES.maxDarkStart) add('error', first.t, `音樂開始後 ${(first.t - musicStart).toFixed(1)} 秒才有燈（開頭全暗太久）`, first.secIdx);
  // 2. 結尾收光
  const end = cues[cues.length - 1];
  if (!end || end.kind !== 'end') add('error', song.duration, '結尾沒有收光', sections.length - 1);
  // 逐 cue 檢查
  const groupById = Object.fromEntries(rig.map(g => [g.id, g]));
  let liveMoves = 0;
  cues.forEach((c, i) => {
    // 3. 打觀眾（含位置效果的極值）
    const bad = new Set();
    fixtures.forEach(fx => {
      const s = c.st[fx.gid]; if (!s || s.dim <= 0 || !isMover(groupById[fx.gid]) || !s.pos) return;
      const d = posDir(s.pos, fx);
      const ex = s.fx && ['circle', 'panSway', 'tiltSway'].includes(s.fx.type) ? [[35, 0], [-35, 0], [0, 35], [0, -35]].map(([a, b]) => rotateDir(d, a * (s.fx.size || 50) / 100 * (s.fx.type === 'tiltSway' ? 0 : 1.3), b * (s.fx.size || 50) / 100 * (s.fx.type === 'panSway' ? 0 : 1))) : [];
      if ([d, ...ex].some(v => hitsAudience(fx, v))) bad.add(groupById[fx.gid].name);
    });
    const onStage = new Set();
    fixtures.forEach(fx => {
      const g = groupById[fx.gid], s = c.st[fx.gid]; if (!g?.noStage || !s || s.dim <= 0 || !s.pos) return;
      if (rayLandsOnStage([fx.x, fx.y, fx.z], posDir(s.pos, fx))) onStage.add(g.name);
    });
    if (onStage.size) add('error', c.t, `Cue ${c.no}「${c.name}」：${[...onStage].join('、')} 落點在舞台上（這組燈現場照不到舞台，只能往空中或橫切）`, c.secIdx);
    if (bad.size) add('error', c.t, `Cue ${c.no}「${c.name}」：${[...bad].join('、')} 的光束會打到觀眾${c.st && Object.values(c.st).some(s => s.fx) ? '（含效果擺動範圍）' : ''}`, c.secIdx);
    // 4. 亮著換位置
    if (i > 0 && c.kind === 'main') {
      const p = cues[i - 1];
      const mv = rig.filter(g => isMover(g) && p.st[g.id].dim > 0 && c.st[g.id].dim > 0 && p.st[g.id].pos !== c.st[g.id].pos);
      const fast = mv.filter(g => (c.st[g.id].posFade ?? c.fade) < compiled.bar * 0.95);
      const cross = mv.filter(g => posFamily(p.st[g.id].pos) !== posFamily(c.st[g.id].pos));
      liveMoves += mv.length ? 1 : 0;
      if (cross.length) add('error', c.t, `Cue ${c.no}「${c.name}」：${cross.map(g => g.name).join('、')} 亮著在「天空」和「舞台」之間移動，光束會掃過觀眾。請改「暗中換位」`, c.secIdx);
      else if (fast.length) add('warn', c.t, `Cue ${c.no}「${c.name}」：${fast.map(g => g.name).join('、')} 亮著快速換位置（不到一小節，會看到光束甩過去）。可改「暗中換位」或把淡入拉長`, c.secIdx);
    }
  });
  // 5. 換色盤感
  sections.forEach((s, k) => {
    const set = new Set();
    for (const g of rig) { const L = s.look?.[g.id]; if (!L?.on || !FIXTURE_TYPES[g.type]?.color) continue; set.add(L.color); if (L.fx && ['colorSwap'].includes(L.fx.type)) set.add(L.color2); if (L.fx?.type === 'rainbow') ['r', 'a', 'g', 'c', 'b', 'm'].forEach(x => set.add('rb' + x)); }
    set.delete('white'); set.delete('warm');
    if (set.size > RULES.maxColorsPerSection) add('warn', s.start, `「${s.label}」同時用了 ${set.size} 種顏色，容易像在換色盤；建議一段 2–3 色`, k);
  });
  const songColors = new Set(); sections.forEach(s => rig.forEach(g => { const L = s.look?.[g.id]; if (L?.on) songColors.add(L.color); }));
  songColors.delete('white'); songColors.delete('warm');
  if (songColors.size > 5) add('warn', 0, `整首歌用了 ${songColors.size} 種主色，建議收斂成一個色彩方案（主色＋副色＋點綴色）`, 0);
  // 6. 地排往上打擋背景 LED
  if (project.stage?.ledWall) {
    const floorSky = sections.filter(s => rig.some(g => isMover(g) && !groupHang(g) && s.look?.[g.id]?.on && posFamily(s.look[g.id].pos) === 'sky'));
    if (floorSky.length > Math.max(2, sections.length * 0.5)) add('info', floorSky[0].start, `地排光束往上打的段落有 ${floorSky.length} 段，會擋到背景 LED 畫面；建議只留在副歌／高潮`, project.sections.indexOf(floorSky[0]));
  }
  // 7. 轉場近全黑
  const mainLv = cues.filter(c => c.kind === 'main').map(c => {
    const st = stateAt(compiled, fixtures, c.t + c.fade + 0.05, beat0); return { c, lv: weightedLevel(project, fixtures, st) };
  });
  for (let i = 1; i < mainLv.length; i++) {
    const a = mainLv[i - 1], b = mainLv[i];
    const lo = Math.min(a.lv, b.lv);
    for (let t = b.c.t - 0.5; t <= b.c.t + b.c.fade + 0.6; t += 0.1) {
      const lv = weightedLevel(project, fixtures, stateAt(compiled, fixtures, t, beat0));
      if (lv < lo * 0.4 && lo > 0.08) { add('warn', t, `Cue ${b.c.no} 換場時舞台暗到前後畫面的 ${Math.round(100 * lv / lo)}%（接近全黑）`, b.c.secIdx); break; }
    }
    if (b.lv < 0.05 && b.c.kind === 'main' && i < mainLv.length - 1) add('warn', b.c.t, `「${b.c.name}」整段幾乎全暗`, b.c.secIdx);
  }
  if (liveMoves > Math.max(3, sections.length * 0.4)) add('info', 0, `有 ${liveMoves} 次換場是燈亮著移動位置，畫面可能太忙；可以讓同一組燈在相鄰段落維持同一個位置`, 0);
  compiled.warnings.forEach(w => add('warn', 0, w, 0));
  return out.sort((a, b) => ({ error: 0, warn: 1, info: 2 }[a.level] - { error: 0, warn: 1, info: 2 }[b.level]) || a.t - b.t);
}

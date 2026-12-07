import { FIXTURE_TYPES, MOUNTS, DEFAULT_RIG, COLORS, colorById, POSITIONS, EFFECTS, RATES, PHASES, SECTION_TYPES, TYPE_COLORS } from './library.js';
import { buildFixtures, compile, stateAt, ensureLook, emptyGroupLook, positionsFor, isMover, posDir, fixedDir, cueIndexAt, guessEnd, groupHang, posInfo, syncMA } from './engine.js';
import { parseMA3Export, fixtureFromMA, applyPhot, presets as maPresets } from './ma3.js';
import { venue, setVenue, loadBuiltinVenue, GENERIC, GENERIC_FRAME, BUILTIN_VENUES, parseFixtureTable, rigFromTable, guessFrame, completeVenue } from './venue.js';
import { LedContent, LED_GENS } from './led.js';
import { PALETTES, autoPalette, suggestAll, suggestSection, checkRules } from './design.js';
import { pluginFiles, cueSheetCSV, buildMA3, selCmd } from './export.js';
import { Stage3D } from './stage3d.js';
import { Timeline } from './timeline.js';

const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const mmss = (t, d = 1) => `${Math.floor(t / 60)}:${(t % 60).toFixed(d).padStart(d ? 3 + d : 2, '0')}`;
const clone = o => JSON.parse(JSON.stringify(o));
const uid = () => Math.random().toString(36).slice(2, 8);

const S = { project: null, sel: -1, compiled: null, fixtures: [], rules: [], clip: null, undo: [], playing: false, t: 0, audioReady: false };

// ---------- 3D 與時間軸 ----------
const stage = new Stage3D($('#stage'));
const tl = new Timeline($('#tl'), $('#tlScroll'), {
  selected: () => S.sel,
  select: i => selectSection(i, true),
  seek: t => seek(t),
  changed: () => { snapshot(); relabelBars(); commit(); },
});
const audio = $('#audio');
const led = new LedContent();
window.__cs = { S, stage, tl, led, get switchVenue() { return switchVenue; }, get patchExportPlugin() { return patchExportPlugin; } };

// ---------- 小工具 ----------
function toast(msg, ms = 2600) { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toast._h); toast._h = setTimeout(() => t.classList.remove('show'), ms); }
function download(name, data, type = 'application/octet-stream') {
  const blob = data instanceof Blob ? data : new Blob([data], { type });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}
function progress(p, text) { const el = $('#progress'); if (p == null) { el.hidden = true; return; } el.hidden = false; $('#progBar').style.width = (p * 100).toFixed(0) + '%'; $('#progText').textContent = text || ''; }

// ---------- 儲存 ----------
const LS = 'ma3cue.project.v1';
function save() { try { localStorage.setItem(LS, JSON.stringify(S.project)); } catch (e) { /* 容量不足就略過 */ } }
function idb() { return new Promise((res, rej) => { const r = indexedDB.open('ma3cue', 1); r.onupgradeneeded = () => r.result.createObjectStore('audio'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); }
async function saveAudio(blob, name) { try { const db = await idb(); db.transaction('audio', 'readwrite').objectStore('audio').put({ blob, name }, 'last'); } catch (e) {} }
async function idbPut(key, val) { try { const db = await idb(); db.transaction('audio', 'readwrite').objectStore('audio').put(val, key); } catch (e) {} }
async function idbGet(key) { try { const db = await idb(); return await new Promise(r => { const q = db.transaction('audio').objectStore('audio').get(key); q.onsuccess = () => r(q.result); q.onerror = () => r(null); }); } catch (e) { return null; } }
async function idbDel(key) { try { const db = await idb(); db.transaction('audio', 'readwrite').objectStore('audio').delete(key); } catch (e) {} }
async function loadAudioBlob() { try { const db = await idb(); return await new Promise(r => { const q = db.transaction('audio').objectStore('audio').get('last'); q.onsuccess = () => r(q.result); q.onerror = () => r(null); }); } catch (e) { return null; } }

// ---------- 復原 ----------
function snapshot() {
  if (!S.project) return;
  const { song, ...rest } = S.project;
  S.undo.push(JSON.stringify({ ...rest, song: { bpm: song.bpm, beats: song.beats, bars: song.bars, meter: song.meter } }));
  if (S.undo.length > 60) S.undo.shift();
}
function undo() {
  const s = S.undo.pop(); if (!s) return toast('沒有可以復原的動作');
  const o = JSON.parse(s); const song = { ...S.project.song, ...o.song };
  S.project = { ...o, song }; S.sel = Math.min(S.sel, S.project.sections.length - 1); commit(true); toast('已復原');
}

// ---------- 編譯／重繪 ----------
let rulesTimer;
function commit(full = false) {
  const p = S.project; if (!p) return;
  p.led = p.led || { def: 'auto', clips: [] };
  p.sections.forEach(s => ensureLook(s, p.rig));
  S.fixtures = buildFixtures(p.rig);
  syncMA(p, S.fixtures);
  if (full) stage.setFixtures(S.fixtures);
  S.compiled = compile(p);
  tl.setProject(p); tl.setCues(S.compiled.cues);
  renderSections(); if (full) { renderAnalysis(); renderPalettes(); renderLed(); }
  renderInspector();
  save();
  clearTimeout(rulesTimer); rulesTimer = setTimeout(runRules, 250);
}
function runRules() {
  if (!S.project) return;
  S.rules = checkRules(S.project, S.compiled);
  const e = S.rules.filter(r => r.level === 'error').length, w = S.rules.filter(r => r.level === 'warn').length;
  const b = $('#ruleBadge'); b.textContent = e ? e : w ? w : '✓'; b.className = 'badge ' + (e ? 'err' : w ? 'warn' : 'ok');
}

// ---------- 載入音訊 ----------
const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
function analyzeMono(mono, sr) {
  return new Promise((res, rej) => {
    worker.onmessage = e => { const m = e.data; if (m.type === 'progress') progress(0.2 + 0.8 * m.p, m.text); else if (m.type === 'done') res(m.result); else if (m.type === 'error') rej(new Error(m.error)); };
    worker.postMessage({ type: 'analyze', x: mono, sr }, [mono.buffer]);
  });
}
async function toMono22k(buf) {
  const sr = 22050, len = Math.ceil(buf.duration * sr);
  const oc = new OfflineAudioContext(1, len, sr); const src = oc.createBufferSource(); src.buffer = buf; src.connect(oc.destination); src.start();
  const r = await oc.startRendering(); return r.getChannelData(0).slice();
}
async function loadSong(blob, name) {
  try {
    const isVideo = isVideoFile(blob, name);
    progress(0.03, isVideo ? '從影片取出音樂…' : '讀取音訊…');
    const ab = await blob.arrayBuffer();
    const ac = new (window.AudioContext || window.webkitAudioContext)();
    let buf;
    try { buf = await ac.decodeAudioData(ab.slice(0)); } catch (e) { throw new Error(isVideo ? '這個影片的音軌讀不出來（建議轉成 MP4／AAC 再試）' : (e.message || '格式不支援')); }
    ac.close?.();
    progress(0.12, '轉換取樣率…');
    const mono = await toMono22k(buf);
    const res = await analyzeMono(mono, 22050);
    setAudio(blob, name); saveAudio(blob, name);
    if (S.project?.song?.duration && !S.hadAudio && Math.abs(S.project.song.duration - res.duration) < 1.5) {
      S.hadAudio = true; progress(null); renderLed(); toast('已接上音檔，燈光設定保留不變'); return;
    }
    newProject(res, name);
    progress(null);
    toast(isVideo ? '分析完成：影片的音樂已辨識，影片會顯示在 LED 螢幕上' : '分析完成，已依段落自動配好「草稿燈光」，請逐段調整', 4200);
  } catch (e) {
    console.error(e); progress(null);
    toast('無法讀取這個音訊檔：' + (e.message || e), 5000);
  }
}
function isVideoFile(blob, name = '') { return /^video\//.test(blob.type || '') || /\.(mp4|mov|m4v|webm|mkv)$/i.test(name); }
function setAudio(blob, name) {
  if (audio.src) URL.revokeObjectURL(audio.src);
  const url = URL.createObjectURL(blob);
  audio.src = url; S.audioReady = true; S.hadAudio = true;
  led.setSongVideo(isVideoFile(blob, name) ? url : null);
}
function newProject(res, name) {
  const old = S.project;
  const p = {
    v: 1,
    song: { name: name.replace(/\.[^.]+$/, ''), duration: res.duration, bpm: res.bpm, bpmAlts: res.bpmAlts, tempoConf: res.tempoConf, meter: res.meter, key: res.key, genre: res.genre, feel: res.feel,
      beats: res.beats, bars: res.bars, downbeats: res.downbeats, energy: res.energy, energyStep: res.energyStep, peaks: res.peaks, peakStep: res.peakStep },
    venueId: old?.venueId || S.venueId || 'meihe', customVenue: old?.customVenue,
    venueVer: old ? old.venueVer : venue().version, maPresets: old?.maPresets, maKin: old?.maKin, maSource: old?.maSource,
    rig: old?.rig || clone(venue().rig), mapping: old?.mapping || { colors: {}, positions: {}, effects: {} }, stage: old?.stage || { ledWall: true },
    led: old?.led || { def: 'auto', clips: [] },
    palette: null,
    sections: res.sections.map(s => ({ id: uid(), start: s.start, end: s.end, bars: s.bars, label: s.label, type: s.type, energy: s.energy })),
    export: { seq: old?.export?.seq || 101, name: name.replace(/\.[^.]+$/, '').slice(0, 40), trig: 'time', replace: true },
  };
  p.palette = autoPalette(p.song);
  if (p.sections.length) p.sections[0].start = 0;
  p.sections.forEach(s => ensureLook(s, p.rig));
  suggestAll(p);
  S.project = p; S.undo = []; S.sel = 0; S.t = 0; audio.currentTime = 0;
  $('#drop').classList.add('hide');
  enableUI(); commit(true); seek(0);
}
function enableUI() { ['#btnAuto', '#btnRules', '#btnExport'].forEach(s => $(s).disabled = !S.project); $('#timeDur').textContent = '/ ' + mmss(S.project?.song?.duration || 0, 0); $('#songName').textContent = S.project ? `${S.project.song.name}　·　${mmss(S.project.song.duration, 0)}` : '尚未載入歌曲'; }

// ---------- 示範歌曲（程式合成，無版權問題） ----------
async function makeDemo() {
  const bpm = 124, beat = 60 / bpm, sr = 44100;
  const plan = [['intro', 4], ['verse', 8], ['pre', 4], ['chorus', 8], ['verse', 8], ['pre', 4], ['chorus', 8], ['bridge', 8], ['chorus', 8], ['outro', 4]];
  const bars = plan.reduce((a, [, n]) => a + n, 0), dur = bars * 4 * beat + 3;
  const oc = new OfflineAudioContext(2, Math.ceil(dur * sr), sr);
  const master = oc.createGain(); master.gain.value = 0.55; master.connect(oc.destination);
  const noise = oc.createBuffer(1, sr, sr); const nd = noise.getChannelData(0); for (let i = 0; i < sr; i++) nd[i] = Math.random() * 2 - 1;
  const chords = [[48, 52, 55], [43, 47, 50], [45, 48, 52], [41, 45, 48]]; // C G Am F
  const f = m => 440 * Math.pow(2, (m - 69) / 12);
  const env = (g, t, a, peak, d) => { g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(peak, t + a); g.gain.exponentialRampToValueAtTime(0.0001, t + a + d); };
  const kick = (t, v = 1) => { const o = oc.createOscillator(), g = oc.createGain(); o.frequency.setValueAtTime(150, t); o.frequency.exponentialRampToValueAtTime(45, t + 0.12); env(g, t, 0.003, 0.9 * v, 0.28); o.connect(g).connect(master); o.start(t); o.stop(t + 0.35); };
  const nz = (t, type, freq, peak, d) => { const s = oc.createBufferSource(); s.buffer = noise; const fl = oc.createBiquadFilter(); fl.type = type; fl.frequency.value = freq; const g = oc.createGain(); env(g, t, 0.002, peak, d); s.connect(fl).connect(g).connect(master); s.start(t, Math.random() * 0.5); s.stop(t + d + 0.05); };
  const snare = (t, v = 1) => { nz(t, 'bandpass', 1800, 0.5 * v, 0.18); const o = oc.createOscillator(), g = oc.createGain(); o.frequency.value = 190; env(g, t, 0.002, 0.25 * v, 0.1); o.connect(g).connect(master); o.start(t); o.stop(t + 0.15); };
  const hat = (t, v = 1) => nz(t, 'highpass', 8000, 0.12 * v, 0.05);
  const crash = t => nz(t, 'highpass', 5000, 0.35, 1.8);
  const pad = (t, notes, d, v) => notes.forEach(m => [0, 7].forEach(det => { const o = oc.createOscillator(); o.type = 'sawtooth'; o.frequency.value = f(m + 12); o.detune.value = det; const fl = oc.createBiquadFilter(); fl.type = 'lowpass'; fl.frequency.value = 900 + v * 1800; const g = oc.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(0.035 * v, t + 0.25); g.gain.setValueAtTime(0.035 * v, t + d - 0.2); g.gain.linearRampToValueAtTime(0.0001, t + d); o.connect(fl).connect(g).connect(master); o.start(t); o.stop(t + d + 0.05); }));
  const bass = (t, m, d, v = 1) => { const o = oc.createOscillator(); o.type = 'triangle'; o.frequency.value = f(m - 12); const g = oc.createGain(); env(g, t, 0.01, 0.38 * v, d); o.connect(g).connect(master); o.start(t); o.stop(t + d + 0.05); };
  let bar = 0;
  for (const [part, n] of plan) {
    for (let b = 0; b < n; b++, bar++) {
      const t0 = 0.5 + bar * 4 * beat, ch = chords[bar % 4], last = b === n - 1;
      const v = { intro: 0.45, verse: 0.6, pre: 0.75, chorus: 1, bridge: 0.5, outro: 0.4 }[part];
      pad(t0, ch, 4 * beat, v);
      if (part === 'chorus' && b === 0) crash(t0);
      for (let k = 0; k < 4; k++) {
        const t = t0 + k * beat;
        if (part === 'intro' || part === 'outro') { if (k % 2 === 0) hat(t, 0.6); continue; }
        if (part === 'bridge') { if (k === 0) kick(t, 0.8); if (k === 2) snare(t, 0.5); bass(t, ch[0], beat * 0.9, 0.6); continue; }
        if (part === 'chorus') kick(t); else if (k === 0 || k === 2) kick(t, 0.85);
        if (k === 1 || k === 3) snare(t, part === 'chorus' ? 1 : 0.75);
        hat(t + beat / 2, part === 'chorus' ? 1 : 0.7); if (part !== 'verse') hat(t, 0.6);
        bass(t, ch[0], beat * 0.45, v); bass(t + beat / 2, ch[0], beat * 0.4, v * 0.8);
        if (part === 'pre' && last) { snare(t + beat / 4, 0.6); snare(t + beat * 3 / 4, 0.8); }
      }
    }
  }
  const buf = await oc.startRendering();
  return wavBlob(buf);
}
function wavBlob(buf) {
  const ch = buf.numberOfChannels, len = buf.length, sr = buf.sampleRate, out = new DataView(new ArrayBuffer(44 + len * ch * 2));
  const w = (o, s) => [...s].forEach((c, i) => out.setUint8(o + i, c.charCodeAt(0)));
  w(0, 'RIFF'); out.setUint32(4, 36 + len * ch * 2, true); w(8, 'WAVEfmt '); out.setUint32(16, 16, true); out.setUint16(20, 1, true); out.setUint16(22, ch, true);
  out.setUint32(24, sr, true); out.setUint32(28, sr * ch * 2, true); out.setUint16(32, ch * 2, true); out.setUint16(34, 16, true); w(36, 'data'); out.setUint32(40, len * ch * 2, true);
  const data = [...Array(ch)].map((_, c) => buf.getChannelData(c)); let o = 44;
  for (let i = 0; i < len; i++) for (let c = 0; c < ch; c++) { const v = Math.max(-1, Math.min(1, data[c][i])); out.setInt16(o, v * 32767, true); o += 2; }
  return new Blob([out], { type: 'audio/wav' });
}
async function loadDemo() { progress(0.02, '合成示範歌曲…'); const b = await makeDemo(); await loadSong(b, '示範歌曲（124 BPM 合成）.wav'); }

// ---------- 左欄：分析 ----------
function renderAnalysis() {
  const p = S.project, s = p.song, g = s.genre || { top: [], rhythm: [] };
  const alts = [...new Set([+(s.bpm * 2).toFixed(1), +(s.bpm / 2).toFixed(1), ...(s.bpmAlts || [])])].filter(v => Math.abs(v - s.bpm) > 1 && v >= 40 && v <= 240).slice(0, 4);
  $('#analysisCard').innerHTML = `<h3>歌曲分析 <small>可手動修正</small></h3>
  <div class="stats">
    <div class="stat"><div class="k">速度 BPM</div><div class="v">${s.bpm.toFixed(1)}</div>
      <div class="bpmfix">${alts.map(v => `<button data-bpm="${v}" title="改成 ${v} BPM">${v}</button>`).join('')}</div></div>
    <div class="stat"><div class="k">拍號</div><div class="v"><select id="meterSel" style="font:600 15px var(--mono);padding:1px 4px">${[3, 4].map(m => `<option value="${m}" ${m === s.meter ? 'selected' : ''}>${m}/4</option>`).join('')}</select></div></div>
    <div class="stat"><div class="k">調性</div><div class="v zh">${esc(s.key?.name || '—')}</div></div>
    <div class="stat"><div class="k">情緒</div><div class="v zh">${esc(g.mood || '—')}</div></div>
    <div class="stat wide"><div class="k">節奏類型</div><div class="tags">${(g.rhythm || []).map(r => `<span class="tag">${esc(r)}</span>`).join('')}</div></div>
    <div class="stat wide"><div class="k">曲風推估</div><div class="genre">${(g.top || []).map(x => `<div class="g"><span>${esc(x.name)}<i style="width:${x.p}%"></i></span><b style="font:11px var(--mono);color:var(--dim)">${x.p}%</b></div>`).join('')}</div></div>
  </div>`;
}
$('#analysisCard').addEventListener('click', e => {
  const b = e.target.closest('[data-bpm]'); if (!b) return;
  snapshot(); retime(+b.dataset.bpm); commit(true); toast(`速度改成 ${b.dataset.bpm} BPM（拍點已重算）`);
});
$('#analysisCard').addEventListener('change', e => { if (e.target.id === 'meterSel') { snapshot(); S.project.song.meter = +e.target.value; rebar(); commit(true); } });
function retime(newBpm) {
  const s = S.project.song, r = newBpm / s.bpm;
  let beats = s.beats;
  if (r > 1.6) { const nb = []; for (let i = 0; i < beats.length; i++) { nb.push(beats[i]); if (i + 1 < beats.length) nb.push((beats[i] + beats[i + 1]) / 2); } beats = nb; }
  else if (r < 0.65) beats = beats.filter((_, i) => i % 2 === 0);
  else { const t0 = beats[0], per = 60 / newBpm; beats = []; for (let t = t0; t < s.duration; t += per) beats.push(+t.toFixed(3)); }
  s.beats = beats; s.bpm = newBpm; rebar();
}
function rebar() {
  const s = S.project.song, first = s.bars?.[0] ?? s.beats[0];
  let ph = s.beats.findIndex(b => Math.abs(b - first) < 0.08); if (ph < 0) ph = 0;
  s.bars = s.beats.filter((_, i) => ((i - ph) % s.meter + s.meter) % s.meter === 0);
  relabelBars();
}
function relabelBars() { const s = S.project.song; S.project.sections.forEach(sec => { sec.bars = s.bars.filter(b => b >= sec.start - 0.05 && b < sec.end - 0.05).length; }); }

function renderPalettes() {
  $('#paletteCard').hidden = false;
  $('#palettes').innerHTML = PALETTES.map(p => `<div class="pal ${p.id === S.project.palette ? 'on' : ''}" data-pal="${p.id}"><span class="sw">${[p.p, p.s, p.a].map(c => `<i style="background:${colorById(c).hex}"></i>`).join('')}</span>${p.name}</div>`).join('');
}
$('#palettes').addEventListener('click', e => {
  const el = e.target.closest('[data-pal]'); if (!el) return;
  S.project.palette = el.dataset.pal; renderPalettes(); save();
  toast('已選色彩方案。按「✨ 自動配燈」才會套用到各段落');
});

// ---------- 左欄：段落列表 ----------
function renderSections() {
  const p = S.project; $('#sectionsCard').hidden = false; $('#secCount').textContent = `${p.sections.length} 段`;
  const now = p.sections.findIndex(s => S.t >= s.start && S.t < s.end);
  $('#secList').innerHTML = p.sections.map((s, i) => `<li data-i="${i}" class="${i === S.sel ? 'sel' : ''}">
    <span class="c" style="background:${TYPE_COLORS[s.type] || '#777'}"></span>
    <span><div class="n">${esc(s.label)}${i === now ? '<span class="live"></span>' : ''}</div><div class="t">${mmss(s.start)} · ${s.bars ?? '?'} 小節</div></span>
    <span class="e" title="能量"><i style="width:${Math.round((s.energy ?? 0.5) * 100)}%"></i></span></li>`).join('');
}
$('#secList').addEventListener('click', e => { const li = e.target.closest('li'); if (li) selectSection(+li.dataset.i, true); });
function selectSection(i, seekTo) {
  S.sel = i; renderSections(); renderInspector(); tl.draw();
  const s = S.project.sections[i];
  if (seekTo && !S.playing && s) { const beat = 60 / S.project.song.bpm; seek(Math.min(s.end - 0.05, s.start + (s.trans?.fadeBeats ?? 2) * beat + 0.3)); tl.setTime(S.t, true); }
}

// ---------- LED 畫面 ----------
function shortSel(g) {
  const v = selCmd(g); if (!v) return '未對應';
  return v.replace(/^Group\s+/, 'G').replace(/^Fixture\s+/, 'F').replace(/\s*Thru\s*/g, '–').replace(/\s*\+\s*/g, ',');
}
function ledName(v) {
  if (!v || v === 'auto') return led.hasSongVideo() ? '歌曲影片' : '不亮';
  if (v === 'song') return '歌曲影片'; if (v === 'none') return '關閉';
  if (LED_GENS[v]) return LED_GENS[v].replace('內建：', '');
  const c = S.project?.led?.clips?.find(c => 'clip:' + c.id === v); return c ? c.name : v;
}
function ledOptions(cur, inherit) {
  const p = S.project, o = [];
  if (inherit) o.push(['', `跟全曲預設（${ledName(p.led?.def)}）`]); else o.push(['auto', '自動（影片就播畫面，純音檔就不亮）']);
  if (led.hasSongVideo() || cur === 'song') o.push(['song', '歌曲影片（跟音樂同步）']);
  for (const [k, n] of Object.entries(LED_GENS)) o.push([k, n]);
  for (const c of p.led?.clips || []) o.push(['clip:' + c.id, (c.kind === 'image' ? '圖片：' : 'VJ：') + c.name]);
  o.push(['none', '關閉（黑畫面）']);
  return o.map(([v, n]) => `<option value="${v}" ${v === cur ? 'selected' : ''}>${esc(n)}</option>`).join('');
}
function renderLed() {
  const p = S.project; $('#ledCard').hidden = !p; if (!p) return;
  $('#ledDef').innerHTML = ledOptions(p.led.def || 'auto', false);
  $('#ledClips').innerHTML = (p.led.clips || []).map(c => `<li><span title="${esc(c.name)}">${c.kind === 'image' ? '🖼' : '🎞'} ${esc(c.name)}</span><button data-delclip="${c.id}" title="移除">✕</button></li>`).join('');
}
function updateLed(p) {
  const si = p.sections.findIndex(s => S.t >= s.start && S.t < s.end);
  const src = (si >= 0 && p.sections[si].led) || p.led?.def || 'auto';
  const b = p.song.beats || [], br = p.song.bars || [], beat = 60 / (p.song.bpm || 120);
  let bi = -1; for (let lo = 0, hi = b.length - 1; lo <= hi;) { const m = (lo + hi) >> 1; if (b[m] <= S.t) { bi = m; lo = m + 1; } else hi = m - 1; }
  let ba = -1; for (let lo = 0, hi = br.length - 1; lo <= hi;) { const m = (lo + hi) >> 1; if (br[m] <= S.t) { ba = m; lo = m + 1; } else hi = m - 1; }
  const pal = PALETTES.find(x => x.id === p.palette) || PALETTES[0];
  const r = led.frame(src, { t: S.t, playing: S.playing, beatPh: bi >= 0 ? Math.min(1, (S.t - b[bi]) / beat) : 1, barPh: ba >= 0 ? Math.min(1, (S.t - br[ba]) / (beat * (p.song.meter || 4))) : 0,
    energy: (p.song.energy || [])[Math.floor(S.t / (p.song.energyStep || 0.25))] ?? 0.5, colors: [pal.p, pal.s, pal.a].map(c => colorById(c).hex) });
  stage.setLedContent(r.tex, r.aspect, 0.6, r.color);
}
$('#ledDef').onchange = e => { const p = S.project; if (!p) return; snapshot(); p.led.def = e.target.value; save(); renderInspector(); };
$('#btnLedAdd').onclick = () => { if (!S.project) return toast('請先載入歌曲'); $('#ledIn').click(); };
$('#ledIn').onchange = async e => {
  const p = S.project, files = [...e.target.files]; e.target.value = ''; if (!p || !files.length) return;
  for (const f of files) {
    const id = uid(), kind = /^image\//.test(f.type) || /\.(jpe?g|png|gif|webp)$/i.test(f.name) ? 'image' : 'video', name = f.name.replace(/\.[^.]+$/, '');
    led.addClip(id, name, URL.createObjectURL(f), kind);
    p.led.clips.push({ id, name, kind }); idbPut('clip:' + id, { blob: f, name, kind });
  }
  if (files.length === 1 && S.sel >= 0 && p.sections[S.sel]) { snapshot(); p.sections[S.sel].led = 'clip:' + p.led.clips[p.led.clips.length - 1].id; }
  save(); renderLed(); renderInspector();
  toast(files.length === 1 ? `已匯入，並放到目前選的段落「${p.sections[S.sel]?.label || ''}」；其他段落可在右側「LED 畫面」選` : `已匯入 ${files.length} 個 LED 素材，可在每段右側「LED 畫面」選`, 4500);
};
$('#ledClips').onclick = e => {
  const id = e.target.closest('[data-delclip]')?.dataset.delclip, p = S.project; if (!id || !p) return;
  if (!confirm('從專案移除這個 LED 素材？')) return;
  led.removeClip(id); idbDel('clip:' + id); p.led.clips = p.led.clips.filter(c => c.id !== id);
  if (p.led.def === 'clip:' + id) p.led.def = 'auto';
  p.sections.forEach(s => { if (s.led === 'clip:' + id) delete s.led; });
  save(); renderLed(); renderInspector();
};

// ---------- 場館 ----------
async function useVenue(id, custom) {
  let v = GENERIC, url = null;
  try {
    if (id === 'custom' && custom) { v = custom; const rec = await idbGet('venueModel'); if (rec?.blob) url = URL.createObjectURL(rec.blob); }
    else v = await loadBuiltinVenue(id);
  } catch (e) { console.warn(e); v = GENERIC; id = 'generic'; }
  setVenue(v); S.venueId = id;
  try { await stage.setVenue(v, url); }
  catch (e) { console.error(e); toast('場館 3D 模型載入失敗，先用簡單舞台顯示'); await stage.setVenue({ ...v, model: null }); }
  return v;
}
async function switchVenue(id, custom) {
  progress(0.4, '載入場館…');
  await useVenue(id, custom);
  progress(null);
  const p = S.project;
  if (p) {
    p.venueId = id; if (custom) p.customVenue = custom; p.venueVer = venue().version;
    delete p.maPresets; delete p.maKin; delete p.maSource;
    p.rig = clone(venue().rig);
    p.sections.forEach(s => { s.look = {}; ensureLook(s, p.rig); });
    if (p.sections.length) { suggestAll(p); commit(true); }
    else { S.fixtures = buildFixtures(p.rig); stage.setFixtures(S.fixtures); }
  } else { S.fixtures = buildFixtures(venue().rig); stage.setFixtures(S.fixtures); }
  toast(`已切換到「${venue().name}」` + (p?.sections.length ? '，並依新燈具重新自動配燈（⌘Z 可復原）' : ''), 4000);
}
async function patchExportPlugin() {
  // 跟網頁同一支外掛（plugin/CueStudio_Export.lua）：燈位＋燈型 Pan/Tilt 幾何＋所有 Position Preset，只讀取不改 show
  const lua = await (await fetch('plugin/CueStudio_Export.lua', { cache: 'no-cache' })).text();
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<GMA3 DataVersion="2.4.2.2">\n\t<Plugin Name="CueStudio_Export" Version="2.0.0" Path="">\n\t\t<ComponentLua Name="CueStudio_Export" FileName="CueStudio_Export.lua"/>\n\t</Plugin>\n</GMA3>\n`;
  return { lua, xml };
}

// ---------- 右欄：段落燈光檢視器 ----------
function posSVG(key, g) {
  const hang = g ? groupHang(g) : true, n = 5;
  const P = (x, y, z) => [40 + x * 3.6 + z * 0.9, 41 - y * 4.2 + z * 0.9];
  let lines = '';
  // 有實際燈位（含 MA3 運動參數）就取組內 5 盞真的燈算方向，畫面用示意位置
  const real = (g?.fixtures || []).filter(f => f.ma), mx = Math.max(1, ...real.map(f => Math.abs(f.x)));
  const pick = real.length ? Array.from({ length: Math.min(n, real.length) }, (_, i) => real[Math.round(i * (real.length - 1) / Math.max(1, Math.min(n, real.length) - 1))]) : null;
  for (let i = 0; i < (pick ? pick.length : n); i++) {
    const f = pick?.[i];
    const fx = { x: f ? (f.x / mx) * 4 : -4 + 2 * i, y: hang ? 7.2 : 0.4, z: hang ? -0.8 : -2, i, n, hang, type: g?.type || 'spot' };
    const d = f ? posDir(key, { ...f, i, n, hang, type: g.type }) : posDir(key, fx, GENERIC_FRAME); let L = 8; if (d[1] < -0.01) L = Math.min(L, fx.y / -d[1]);
    const [x1, y1] = P(fx.x, fx.y, fx.z), [x2, y2] = P(fx.x + d[0] * L, fx.y + d[1] * L, fx.z + d[2] * L);
    lines += `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="url(#bg)" stroke-width="2.2" stroke-linecap="round"/><circle cx="${x1}" cy="${y1}" r="1.8" fill="#fff"/>`;
  }
  return `<svg viewBox="0 0 80 46"><defs><linearGradient id="bg" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="0" y2="46"><stop offset="0" stop-color="#ffd27a"/><stop offset="1" stop-color="#ffb020" stop-opacity=".35"/></linearGradient></defs><rect x="2" y="40.5" width="76" height="1" fill="#3a4152"/>${lines}</svg>`;
}
const FXPATH = {
  breath: 'M4 22 C 12 22, 12 6, 20 6 S 28 22, 36 22 S 44 6, 52 6', pulse: 'M4 22 L6 5 Q 10 21 18 22 L20 5 Q 24 21 32 22 L34 5 Q 38 21 46 22 L48 5 Q 52 21 56 22',
  strobe: 'M4 22 V6 H9 V22 H18 V6 H23 V22 H32 V6 H37 V22 H46 V6 H51 V22 H56', circle: 'M30 4 A 10 10 0 1 1 29.9 4', panSway: 'M8 18 Q 30 4 52 18 Q 30 4 8 18', tiltSway: 'M30 4 Q 44 14 30 25 Q 44 14 30 4',
};
function fxSVG(type, L) {
  if (type === 'none') return `<svg viewBox="0 0 60 28"><circle cx="30" cy="14" r="8" fill="none" stroke="#6b7180" stroke-width="2"/><line x1="24" y1="20" x2="36" y2="8" stroke="#6b7180" stroke-width="2"/></svg>`;
  if (type === 'chase') return `<svg viewBox="0 0 60 28">${[0, 1, 2, 3, 4].map(i => `<circle cx="${8 + i * 11}" cy="14" r="4" fill="#ffb020"><animate attributeName="opacity" values="1;.15;.15;.15;.15;1" dur="1.2s" begin="${i * 0.24}s" repeatCount="indefinite"/></circle>`).join('')}</svg>`;
  if (type === 'colorSwap') return `<svg viewBox="0 0 60 28"><rect x="8" y="6" width="22" height="16" rx="3" fill="${colorById(L?.color || 'red').hex}"><animate attributeName="opacity" values="1;.25;1" dur="1.4s" repeatCount="indefinite"/></rect><rect x="30" y="6" width="22" height="16" rx="3" fill="${colorById(L?.color2 || 'blue').hex}"><animate attributeName="opacity" values=".25;1;.25" dur="1.4s" repeatCount="indefinite"/></rect></svg>`;
  if (type === 'rainbow') return `<svg viewBox="0 0 60 28"><defs><linearGradient id="rbw"><stop offset="0" stop-color="#ff1a1a"/><stop offset=".2" stop-color="#ffa020"/><stop offset=".4" stop-color="#22e05a"/><stop offset=".6" stop-color="#19e0ff"/><stop offset=".8" stop-color="#2257ff"/><stop offset="1" stop-color="#ff1fb4"/></linearGradient></defs><rect x="6" y="8" width="48" height="12" rx="3" fill="url(#rbw)"/></svg>`;
  const d = FXPATH[type];
  return `<svg viewBox="0 0 60 28"><path d="${d}" fill="none" stroke="#ffb020" stroke-width="1.8" stroke-linejoin="round"/><circle r="2.8" fill="#fff"><animateMotion dur="1.6s" repeatCount="indefinite" path="${d}"/></circle></svg>`;
}
function allowedFx(g) {
  const T = FIXTURE_TYPES[g.type];
  return Object.entries(EFFECTS).filter(([k, e]) => !e.kind || e.kind === 'dim' || (e.kind === 'pos' && T.mover) || (e.kind === 'color' && T.color)).map(([k]) => k);
}
function renderInspector() {
  const el = $('#inspector'), p = S.project, s = p?.sections[S.sel];
  if (!s) { el.innerHTML = '<div class="empty-hint pad">選一個段落（左邊清單或下方時間軸）來設定燈光。</div>'; return; }
  const beat = 60 / p.song.bpm;
  const sameType = p.sections.filter(x => x.type === s.type).length;
  const head = `<div class="insp-head">
    <div class="row"><input class="name" data-f="label" value="${esc(s.label)}"><select data-f="type">${SECTION_TYPES.map(t => `<option ${t === s.type ? 'selected' : ''}>${t}</option>`).join('')}</select></div>
    <div class="insp-meta"><span>${mmss(s.start)} – ${mmss(s.end)}</span><span>${s.bars ?? '?'} 小節</span><span>能量 <span class="ebar"><i style="width:${Math.round((s.energy ?? .5) * 100)}%"></i></span></span></div>
    <div class="field"><span>淡入</span><span class="seg" data-f="fade">${[0, 0.5, 1, 2, 4, 8].map(v => `<button data-v="${v}" class="${s.trans.fadeBeats === v ? 'on' : ''}">${v === 0 ? '切' : v === 0.5 ? '½' : v}${v ? '' : ''}</button>`).join('')}</span><small>拍（≈${(s.trans.fadeBeats * beat).toFixed(1)} 秒）</small></div>
    <div class="field"><span>換位置</span><span class="seg" data-f="posMode">${[['auto', '自動'], ['live', '亮著移動'], ['dark', '暗中換位']].map(([v, n]) => `<button data-v="${v}" class="${s.trans.posMode === v ? 'on' : ''}">${n}</button>`).join('')}</span></div>
    <div class="field"><span>LED 畫面</span><select data-f="led" style="flex:1;min-width:0">${ledOptions(s.led ?? '', true)}</select></div>
    <div class="field"><span>重點</span><label class="chk2"><input type="checkbox" data-f="hit" ${s.accent.hit ? 'checked' : ''}> 第一拍閃一下</label><label class="chk2"><input type="checkbox" data-f="build" ${s.accent.build ? 'checked' : ''}> 段尾頻閃堆疊</label></div>
    <div class="tools">
      <button class="btn sm" data-act="suggest">✨ 自動建議這段</button>
      <button class="btn sm" data-act="copy">複製燈光</button>
      <button class="btn sm" data-act="paste" ${S.clip ? '' : 'disabled'}>貼上</button>
      <button class="btn sm" data-act="applyType" ${sameType > 1 ? '' : 'disabled'} title="把這段的燈光套到所有同類型段落">套用到全部「${esc(s.type)}」(${sameType})</button>
      <button class="btn sm" data-act="allOff">全關</button>
    </div></div>`;
  const cards = p.rig.map(g => {
    const L = s.look[g.id], T = FIXTURE_TYPES[g.type] || {};
    const fxDef = EFFECTS[L.fx?.type || 'none'];
    const dotCol = T.color ? colorById(L.color).hex : '#fff';
    let body = '';
    if (L.on) {
      body += `<div class="dimrow"><span>亮度</span><input type="range" min="0" max="100" step="5" value="${L.dim}" data-g="${g.id}" data-f="dim"><b>${L.dim}%</b></div>`;
      if (T.color) body += `<div><div class="lbl">顏色</div><div class="swatches">${COLORS.map(c => `<button title="${c.name}" style="background:${c.hex}" data-g="${g.id}" data-f="color" data-v="${c.id}" class="${L.color === c.id ? 'on' : ''}"></button>`).join('')}</div></div>`;
      if (T.mover) {
        const ok = positionsFor(g);
        body += `<div><div class="lbl">位置</div><div class="tiles">${ok.map(k => { const pi = posInfo(k); return `<div class="tile ${L.pos === k ? 'on' : ''} ${pi.ma ? 'ma' : ''}" data-g="${g.id}" data-f="pos" data-v="${k}" title="${esc(pi.hint)}">${pi.ma ? `<span class="mab">${esc(k.slice(3))}</span>` : ''}${posSVG(k, g)}${esc(pi.name)}</div>`; }).join('')}</div></div>`;
        if (T.zoom) body += `<div class="dimrow"><span>Zoom</span><input type="range" min="0" max="100" step="5" value="${L.zoom}" data-g="${g.id}" data-f="zoom"><b>${L.zoom}</b></div>`;
      }
      body += `<div><div class="lbl">效果</div><div class="tiles">${allowedFx(g).map(k => `<div class="tile ${L.fx?.type === k ? 'on' : ''}" data-g="${g.id}" data-f="fx" data-v="${k}" title="${EFFECTS[k].hint || ''}">${fxSVG(k, L)}${EFFECTS[k].name}</div>`).join('')}</div></div>`;
      if (fxDef?.kind) {
        body += `<div class="fxparams">
          <div class="field"><span>週期</span><span class="seg">${RATES.map(r => `<button data-g="${g.id}" data-f="rate" data-v="${r.id}" class="${L.fx.rate === r.id ? 'on' : ''}">${r.name}</button>`).join('')}</span></div>
          <div class="field"><span>相位</span><span class="seg">${Object.entries(PHASES).map(([k, ph]) => `<button title="${ph.hint}" data-g="${g.id}" data-f="phase" data-v="${k}" class="${L.fx.phase === k ? 'on' : ''}">${ph.name}</button>`).join('')}</span></div>
          ${['breath', 'circle', 'panSway', 'tiltSway'].includes(L.fx.type) ? `<div class="dimrow"><span>幅度</span><input type="range" min="10" max="100" step="5" value="${L.fx.size}" data-g="${g.id}" data-f="size"><b>${L.fx.size}</b></div>` : ''}
          ${L.fx.type === 'colorSwap' ? `<div><div class="lbl">第二個顏色</div><div class="swatches">${COLORS.map(c => `<button title="${c.name}" style="background:${c.hex}" data-g="${g.id}" data-f="color2" data-v="${c.id}" class="${L.color2 === c.id ? 'on' : ''}"></button>`).join('')}</div></div>` : ''}
          <small>≈ ${(p.song.bpm / L.fx.rate).toFixed(1)} 次／分（跟 BPM 同步）</small></div>`;
      }
    }
    return `<div class="gcard ${L.on ? '' : 'off'}"><div class="ghead"><span class="dot" style="background:${L.on ? dotCol : '#333'};color:${L.on ? dotCol : 'transparent'}"></span>
      <span class="gn">${esc(g.name)} <small>${T.icon || ''} ×${g.count} · ${esc(shortSel(g))}</small></span>
      <button class="switch ${L.on ? 'on' : ''}" data-g="${g.id}" data-f="on" title="開／關"></button></div>${L.on ? `<div class="gbody">${body}</div>` : ''}</div>`;
  }).join('');
  el.innerHTML = head + `<div class="groups">${cards}</div>`;
}
const insp = $('#inspector');
insp.addEventListener('click', e => {
  const p = S.project, s = p?.sections[S.sel]; if (!s) return;
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (act) {
    snapshot();
    if (act === 'suggest') { suggestSection(p, s, S.sel); toast('已依段落類型與能量重新建議'); }
    if (act === 'copy') { S.clip = clone({ look: s.look, trans: s.trans, accent: s.accent }); toast('已複製這段燈光'); renderInspector(); return; }
    if (act === 'paste' && S.clip) { Object.assign(s, clone(S.clip)); toast('已貼上'); }
    if (act === 'applyType') { let n = 0; p.sections.forEach(x => { if (x !== s && x.type === s.type) { x.look = clone(s.look); x.trans = clone(s.trans); x.accent = clone(s.accent); n++; } }); toast(`已套用到其他 ${n} 個「${s.type}」`); }
    if (act === 'allOff') Object.values(s.look).forEach(L => L.on = false);
    commit(); return;
  }
  const t = e.target.closest('[data-f]'); if (!t || t.tagName === 'INPUT' || t.tagName === 'SELECT') return;
  const f = t.dataset.f, v = t.dataset.v, gid = t.dataset.g;
  if (f === 'fade' || f === 'posMode') { const b = e.target.closest('button[data-v]'); if (!b) return; snapshot(); s.trans[f === 'fade' ? 'fadeBeats' : 'posMode'] = f === 'fade' ? +b.dataset.v : b.dataset.v; commit(); return; }
  if (!gid) return;
  const L = s.look[gid]; snapshot();
  if (f === 'on') L.on = !L.on;
  else if (f === 'color' || f === 'color2' || f === 'pos') L[f] = v;
  else if (f === 'fx') { const def = EFFECTS[v]; L.fx = { ...L.fx, type: v, phase: def.defPhase || L.fx.phase || 'sync' }; if (v === 'colorSwap' && L.color2 === L.color) L.color2 = L.color === 'blue' ? 'amber' : 'blue'; }
  else if (f === 'rate') L.fx.rate = +v;
  else if (f === 'phase') L.fx.phase = v;
  commit();
});
insp.addEventListener('input', e => {
  const t = e.target, s = S.project?.sections[S.sel]; if (!s) return;
  if (t.type === 'range' && t.dataset.g) {
    const L = s.look[t.dataset.g], f = t.dataset.f;
    if (f === 'size') L.fx.size = +t.value; else L[f] = +t.value;
    t.nextElementSibling.textContent = f === 'dim' ? t.value + '%' : t.value;
    S.compiled = compile(S.project); tl.setCues(S.compiled.cues);
  }
});
insp.addEventListener('pointerdown', e => { if (e.target.type === 'range') snapshot(); });
insp.addEventListener('change', e => {
  const t = e.target, s = S.project?.sections[S.sel]; if (!s) return;
  if (t.type === 'range') { commit(); return; }
  const f = t.dataset.f;
  if (f === 'label') { snapshot(); s.label = t.value.trim() || s.label; commit(); }
  if (f === 'type') { snapshot(); s.type = t.value; commit(); }
  if (f === 'hit' || f === 'build') { snapshot(); s.accent[f] = t.checked; commit(); }
  if (f === 'led') { snapshot(); if (t.value) s.led = t.value; else delete s.led; commit(); }
});

// ---------- 段落編輯（時間軸工具） ----------
$('#btnSplit').onclick = () => {
  const p = S.project; if (!p) return;
  const i = p.sections.findIndex(s => S.t > s.start + 0.5 && S.t < s.end - 0.5);
  if (i < 0) return toast('播放頭要在段落中間才能切開');
  let t = S.t, bd = 1e9; for (const b of p.song.bars) { const d = Math.abs(b - S.t); if (d < bd && b > p.sections[i].start + 0.3 && b < p.sections[i].end - 0.3) { bd = d; t = b; } }
  snapshot();
  const a = p.sections[i], b = clone(a); b.id = uid(); b.start = t; a.end = t; b.label = a.label + ' 後段';
  p.sections.splice(i + 1, 0, b); relabelBars(); S.sel = i + 1; commit(); toast('已在 ' + mmss(t) + ' 切開');
};
$('#btnMerge').onclick = () => {
  const p = S.project; if (!p || S.sel < 0 || S.sel >= p.sections.length - 1) return toast('請先選一個段落（不能是最後一段）');
  snapshot(); const a = p.sections[S.sel], b = p.sections[S.sel + 1]; a.end = b.end; p.sections.splice(S.sel + 1, 1); relabelBars(); commit(); toast('已合併');
};

// ---------- 播放 ----------
function seek(t) { S.t = Math.max(0, t); if (S.audioReady) audio.currentTime = S.t; tl.setTime(S.t); }
function togglePlay() {
  if (!S.project) return;
  if (!S.audioReady) return toast('這個專案沒有音檔，請重新「開啟歌曲」同一首');
  if (audio.paused) { audio.currentTime = S.t; audio.play(); S.playing = true; $('#btnPlay').textContent = '❚❚'; }
  else { audio.pause(); S.playing = false; $('#btnPlay').textContent = '▶'; }
}
audio.addEventListener('ended', () => { S.playing = false; $('#btnPlay').textContent = '▶'; });
$('#btnPlay').onclick = togglePlay;

let lastSec = -1, lastCue = -1;
function frame() {
  requestAnimationFrame(frame);
  const p = S.project;
  if (p && S.compiled) {
    if (S.playing) { S.t = audio.currentTime; tl.setTime(S.t, true); }
    const beat0 = p.song.beats?.[0] || 0;
    const states = stateAt(S.compiled, S.fixtures, S.t, beat0);
    stage.update(states, { audienceCheck: $('#audCheck').checked });
    updateLed(p);
    $('#timeNow').textContent = mmss(S.t);
    const k = cueIndexAt(S.compiled, S.t);
    if (k !== lastCue) { lastCue = k; const c = S.compiled.cues[k]; const n = $('#nowCue'); if (c) { n.style.display = 'block'; n.innerHTML = `<b>Cue ${c.no}</b>${esc(c.name)}`; } else n.style.display = 'none'; }
    const si = p.sections.findIndex(s => S.t >= s.start && S.t < s.end);
    if (si !== lastSec) { lastSec = si; renderSections(); }
    // 小節.拍
    const beats = p.song.beats; let bi = -1; for (let i = 0; i < beats.length && beats[i] <= S.t + 0.02; i++) bi = i;
    const bars = p.song.bars || []; let ba = -1; for (let i = 0; i < bars.length && bars[i] <= S.t + 0.02; i++) ba = i;
    if (bi >= 0 && ba >= 0) {
      const inBar = beats.filter(b => b >= bars[ba] - 0.02 && b <= S.t + 0.02).length;
      $('#barBeat').textContent = `${ba + 1}.${inBar}`;
      const dots = $('#beatDots'); const m = p.song.meter || 4;
      if (dots.childElementCount !== m) dots.innerHTML = '<i></i>'.repeat(m);
      const fresh = S.t - beats[bi] < 0.12;
      [...dots.children].forEach((d, j) => d.className = (j === inBar - 1 && (fresh || !S.playing)) ? 'on' + (j === 0 ? ' down' : '') : '');
    }
  }
  stage.render();
}

// ---------- 燈具與對應 ----------
function openModal(html, onClick) {
  $('#modalBox').innerHTML = html; $('#modal').hidden = false; $('#modalBox').onchange = null;
  $('#modalBox').onclick = e => { if (e.target.closest('[data-close]')) closeModal(); else onClick?.(e); };
}
function closeModal() { $('#modal').hidden = true; }
$('#modal').addEventListener('click', e => { if (e.target.id === 'modal') closeModal(); });

let rigTab = 'venue';
function rigModal() {
  if (!S.project) { S.project = { venueId: S.venueId, venueVer: venue().version, rig: clone(venue().rig), mapping: { colors: {}, positions: {}, effects: {} }, stage: { ledWall: true }, led: { def: 'auto', clips: [] }, sections: [], song: { duration: 0, bpm: 120 } }; }
  const p = S.project, rig = clone(p.rig), map = clone(p.mapping || { colors: {}, positions: {}, effects: {} }), stg = clone(p.stage || { ledWall: true });
  const imp = S.imp = S.imp || { name: '我的場館', up: 'y', unit: '1', rig: [], frame: null, bbox: null };
  const maImp = {};
  const F2 = f => f ? { floor: f.floorY, front: -f.zFront, back: -f.zBack, half: f.halfW, center: -f.zCenter } : { floor: 0, front: 0, back: 8, half: 6, center: 4 };
  const draw = () => {
    const tabs = [['venue', '場館'], ['rig', '燈具'], ['colors', '顏色 → Color Preset'], ['positions', '位置 → Position Preset'], ['effects', '效果 → 你的效果 Preset']];
    let body = '';
    if (rigTab === 'venue') {
      const cards = [...BUILTIN_VENUES.map(v => [v.id, v.id === 'meihe' ? '美河堂（內建）' : '通用舞台（內建）', v.id === 'meihe' ? '85 盞實際燈位：A5、Q4、5R、20R、LP2304、BAR18、LED Bar；7 面 LED' : '12×9 米示範舞台、7 組燈']),
        ...(p.customVenue ? [['custom', p.customVenue.name + '（匯入）', `${p.customVenue.rig.length} 組燈`]] : [])];
      const ff = F2(imp.frame), nfx = imp.rig.reduce((a, g) => a + g.count, 0);
      body = `<div class="note">3D 預覽、光束落點、「打到觀眾」「落在舞台」的檢查都用這個場館的尺寸。<b>換場館會換成那個場館的燈具，並重新自動配燈</b>（可用 ⌘Z 復原）。</div>
      <div class="venues">${cards.map(([id, n, d]) => `<div class="v ${S.venueId === id ? 'on' : ''}" data-venue="${id}"><b>${esc(n)}</b><small>${esc(d)}</small></div>`).join('')}</div>
      <label class="chk"><input type="checkbox" id="ledWall" ${stg.ledWall ? 'checked' : ''}> 舞台後方有 LED 螢幕（會檢查地排光束是否擋畫面）</label>
      <div class="imp" style="margin-top:12px"><h5>匯入其他場館</h5>
        <div class="r">名稱 <input id="vName" value="${esc(imp.name)}"></div>
        <div class="r">① 3D 模型（.glb）<button class="btn sm" data-vf="model">選擇檔案</button><span>${esc(imp.modelName || '未選')}</span>
          上方向 <select id="vUp"><option value="y" ${imp.up === 'y' ? 'selected' : ''}>Y 朝上（glTF 標準）</option><option value="z" ${imp.up === 'z' ? 'selected' : ''}>Z 朝上（MA3／CAD）</option></select>
          單位 <select id="vUnit">${[['1', '公尺'], ['0.01', '公分'], ['0.001', '公釐']].map(([v, n]) => `<option value="${v}" ${imp.unit === v ? 'selected' : ''}>${n}</option>`).join('')}</select></div>
        <div class="r">② 燈位表（選填）<button class="btn sm" data-vf="table">選擇檔案</button><span>${imp.tableName ? `${esc(imp.tableName)}：${imp.rig.length} 組／${nfx} 盞${imp.presets ? `、${imp.presets.length} 個 Position Preset（含 MA3 燈型 Pan/Tilt 幾何）` : ''}` : '未選（沒有就用通用示範燈組）'}</span>
          <a href="#" data-plugin="1" style="color:var(--acc)">下載 MA3 匯出外掛（燈位＋Preset）</a></div>
        <div class="r">③ 舞台範圍（MA3 座標，公尺；選了檔案會自動估計）</div>
        <div class="r">舞台面高度 Z <input id="fFloor" type="number" step="0.1" value="${ff.floor}"> 台口 Y <input id="fFront" type="number" step="0.1" value="${ff.front}"> 舞台後緣 Y <input id="fBack" type="number" step="0.1" value="${ff.back}"> 半寬 X <input id="fHalf" type="number" step="0.1" value="${ff.half}"> 表演中心 Y <input id="fCenter" type="number" step="0.1" value="${ff.center}"></div>
        <div class="r"><button class="btn primary sm" data-vbuild="1" ${imp.modelFile ? '' : 'disabled'}>建立並切換到這個場館</button><small>3D 模型名稱含「LED」「Screen」的物件會當成 LED 螢幕播畫面；名稱含「Ceiling」的天花板在俯視時自動隱藏。</small></div>
      </div>`;
    }
    if (rigTab === 'rig') body = `<div class="note">每一列是一組燈。「MA3 選燈」填 <b>Group 編號</b>（例如 <b>5</b>）或 <b>Fixture 號碼</b>（例如 <b>Fixture 1 Thru 17</b>），匯出時就用它選燈。場館內建的燈組已經依實際燈號填好。</div>
      <table class="grid"><thead><tr><th>名稱</th><th>類型</th><th>數量</th><th>位置</th><th>MA3 選燈</th><th></th></tr></thead><tbody>
      ${rig.map((g, i) => `<tr><td><input data-i="${i}" data-k="name" value="${esc(g.name)}"></td>
        <td><select data-i="${i}" data-k="type">${Object.entries(FIXTURE_TYPES).map(([k, t]) => `<option value="${k}" ${k === g.type ? 'selected' : ''}>${t.name}</option>`).join('')}</select></td>
        <td>${g.fixtures ? `<span class="k">${g.count}</span>` : `<input class="num" type="number" min="1" max="48" data-i="${i}" data-k="count" value="${g.count}">`}</td>
        <td>${g.fixtures ? '<span class="k">實際燈位</span>' : `<select data-i="${i}" data-k="mount">${Object.entries(MOUNTS).map(([k, m]) => `<option value="${k}" ${k === g.mount ? 'selected' : ''}>${m.name}</option>`).join('')}</select>`}</td>
        <td><input data-i="${i}" data-k="sel" placeholder="5 或 Fixture 1 Thru 8" value="${esc(g.sel ?? g.ma ?? '')}"></td>
        <td><button class="btn sm" data-del="${i}">刪除</button></td></tr>`).join('')}
      </tbody></table><div style="margin-top:10px"><button class="btn sm" data-add="1">＋ 新增一組燈</button></div>`;
    if (rigTab === 'colors') body = `<div class="note">填你 show 裡 <b>Color Preset 編號</b>（例如 <b>4.3</b>）。<br>空白＝直接下 ColorRGB 數值（RGB 混色燈可用；只有色輪的燈一定要填 Preset）。</div>
      <div class="mapcols">${COLORS.map(c => `<div class="maprow"><span style="display:block;width:40px;height:22px;border-radius:5px;background:${c.hex}"></span><span>${c.name}</span><input data-map="colors" data-key="${c.id}" placeholder="RGB 直接下" value="${esc(map.colors?.[c.id] || '')}"></div>`).join('')}</div>`;
    if (rigTab === 'positions') {
      const pl = maImp.presets || p.maPresets || venue().presets || [];
      const src = maImp.presets ? `剛匯入：${esc(maImp.source)}（按「套用」後生效）` : p.maPresets ? `從 show 匯入：${esc(p.maSource || '')}` : venue().presets ? `場館內建（${esc(venue().name)} ${esc(venue().version || '')}）` : '還沒有';
      body = `<div class="imp"><h5>從 MA3 抓燈位與 Position Preset</h5>
        <div class="r"><a href="#" data-plugin="1" style="color:var(--acc)">① 下載 MA3 匯出外掛</a> → ② 在 MA3 執行（只讀取，不改 show）→ <button class="btn sm" data-maimp="1">③ 匯入 MA3_CueStudio_Export.txt</button></div>
        <div class="r"><small>匯入後：每盞燈的實際位置與角度、燈型 Pan/Tilt 幾何（含 Offset）、你 show 裡的 Position Preset 都會套進 3D，光束方向跟 MA3 3D 一樣；Preset 會出現在每組燈的「位置」選單（橘色編號），匯出時直接 At Preset。</small></div>
        <div class="r">目前 Preset 來源：${src}${pl.length ? `；${pl.length} 個：${pl.map(x => `<b>${esc(x.no)}</b> ${esc(x.name)}`).join('、')}` : ''}</div></div>
      <div class="note" style="margin-top:10px">內建的位置畫面也可以對應到你的 <b>Position Preset</b>（例如 <b>2.5</b>）：3D 會改用那個 Preset 的實際數值，匯出時寫 At Preset。沒填的位置匯出時<b>不會寫位置</b>（燈會維持原本位置）。</div>
      <datalist id="maPresetList">${pl.map(x => `<option value="${esc(x.no)}">${esc(x.name)}</option>`).join('')}</datalist>
      <div class="mapcols">${Object.entries(POSITIONS).map(([k, ps]) => `<div class="maprow">${posSVG(k, { hang: ps.for === 'hang' || !ps.air, type: 'beam' })}<span>${ps.name}<br><small>${ps.hint}</small></span><input data-map="positions" data-key="${k}" list="maPresetList" placeholder="例如 2.1" value="${esc(map.positions?.[k] || '')}"></div>`).join('')}</div>`;
    }
    if (rigTab === 'effects') body = `<div class="note">（選填）如果你已經有做好的效果 Preset（例如池 23 的 Sin、Swing），可以填在這裡，匯出時就用你的效果、速度依 BPM 換算。<br>空白＝由外掛自動建立效果（Phaser 步驟）。</div>
      <div class="mapcols">${Object.entries(EFFECTS).filter(([, e]) => e.kind).map(([k, ef]) => `<div class="maprow">${fxSVG(k)}<span>${ef.name}<br><small>${ef.hint}</small></span><input data-map="effects" data-key="${k}" placeholder="自動建立" value="${esc(map.effects?.[k] || '')}"></div>`).join('')}</div>`;
    $('#modalBox').innerHTML = `<div class="modal-head"><b>場館、燈具與 MA3 對應</b><button class="btn icon" data-close>✕</button></div>
      <div class="modal-body"><div class="tabs">${tabs.map(([k, n]) => `<button data-tab="${k}" class="${k === rigTab ? 'on' : ''}">${n}</button>`).join('')}</div>${body}</div>
      <div class="modal-foot"><button class="btn" data-reset="1">恢復這個場館的預設燈具</button><span style="flex:1"></span><button class="btn" data-close>取消</button><button class="btn primary" data-ok="1">套用</button></div>`;
  };
  const pickFile = (accept, cb) => { const fi = document.createElement('input'); fi.type = 'file'; fi.accept = accept; fi.onchange = () => fi.files[0] && cb(fi.files[0]); fi.click(); };
  const refit = () => { imp.frame = guessFrame(imp.rig, imp.bbox); draw(); };
  openModal('', async e => {
    const t = e.target;
    if (t.dataset.tab) { collect(); rigTab = t.dataset.tab; draw(); }
    const vc = t.closest('[data-venue]');
    if (vc) {
      const id = vc.dataset.venue; if (id === S.venueId) return;
      if (p.sections.length && !confirm('換場館會換成那個場館的燈具，並重新自動配燈（原本每段的燈光設定會被取代，可用 ⌘Z 復原）。繼續？')) return;
      collect(); if (p.sections.length) snapshot(); p.stage = stg; closeModal(); await switchVenue(id, id === 'custom' ? p.customVenue : null); return;
    }
    if (t.dataset.vf === 'model') pickFile('.glb,.gltf,model/gltf-binary', async f => {
      collect(); imp.modelFile = f; imp.modelName = f.name; imp.name = imp.name === '我的場館' ? f.name.replace(/\.[^.]+$/, '') : imp.name;
      try { imp.bbox = await stage.measureModel(URL.createObjectURL(f), { zUp: imp.up === 'z', scale: +imp.unit }); refit(); }
      catch (err) { toast('讀不到這個 3D 模型：' + err.message, 5000); }
    });
    if (t.dataset.vf === 'table') pickFile('.csv,.txt,.tsv,text/plain', async f => {
      collect();
      try {
        const text = await f.text(); imp.maKin = null; imp.presets = null;
        if (/^FID\t.*\tKin\b/i.test(text.split(/\r?\n/)[0])) {
          const E = parseMA3Export(text); imp.rig = rigFromTable(E.fixtures);
          const by = new Map(E.fixtures.map(r => [r.fid, r]));
          imp.rig.forEach(g => { const statik = ['bar', 'blinder', 'par', 'strobe'].includes(g.type); g.fixtures = g.fixtures.map(fx => { const o = fixtureFromMA(by.get(fx.fid), E.kin); if (statik) delete o.ma; return o; }); });
          applyPhot(imp.rig, E);
          imp.maKin = E.kin; imp.presets = E.presets;
        } else imp.rig = rigFromTable(parseFixtureTable(text));
        imp.tableName = f.name; if (!imp.rig.length) toast('燈位表裡沒有可用的燈具（要有 FID 和 X、Y、Z）', 5000); refit();
      }
      catch (err) { toast('燈位表格式不對：' + err.message, 5000); }
    });
    if (t.dataset.plugin) {
      e.preventDefault(); const f = await patchExportPlugin();
      const howto = '1. 把 CueStudio_Export.xml 和 CueStudio_Export.lua 放進 gma3_library/datapools/plugins/\n2. MA3 指令列：Import Plugin Library "CueStudio_Export.xml" At Plugin 空的號碼，然後按那格執行\n3. 會在同一個 plugins 資料夾產生 MA3_CueStudio_Export.txt（只讀取 Patch 與 Preset，不改 show）\n   內容：每盞燈的位置與角度、燈型 Pan/Tilt 軸幾何、Pan/Tilt Offset、所有 Position Preset 的實際數值、燈型光學資料（3D 亮度、光束角、Zoom 範圍）\n4. 回到工具：\n   ‧同一個場館要更新 → 「場館、燈具與 MA3 對應」→「位置」分頁 → 從 MA3 匯入\n   ‧新場館 → 「場館」分頁 → 匯入其他場館 → ② 燈位表 選這個檔\n';
      if (window.JSZip) { const z = new JSZip(); z.file('CueStudio_Export.xml', f.xml); z.file('CueStudio_Export.lua', f.lua); z.file('說明.txt', howto); download('MA3匯出外掛_燈位與Preset.zip', await z.generateAsync({ type: 'blob' })); }
      else { download('CueStudio_Export.lua', f.lua, 'text/plain'); download('CueStudio_Export.xml', f.xml, 'text/xml'); }
    }
    if (t.dataset.vbuild) {
      collect(); if (!imp.modelFile) return;
      const fr = imp.frame || guessFrame(imp.rig, imp.bbox);
      const bb = imp.bbox;
      fr.wallZ = bb ? Math.max(bb.min[2] + 0.1, fr.zBack - 4) : fr.zBack - 0.5; fr.skyY = fr.skyY || 8;
      const v = completeVenue({ id: 'custom', name: imp.name || '匯入的場館', model: null, modelTransform: { zUp: imp.up === 'z', scale: +imp.unit }, frame: fr,
        rig: imp.rig.length ? clone(imp.rig) : clone(DEFAULT_RIG), ...(imp.maKin ? { maKin: imp.maKin, presets: imp.presets || [] } : {}) }, bb);
      await idbPut('venueModel', { blob: imp.modelFile, name: imp.modelName });
      if (p.sections.length) snapshot();
      p.stage = stg; closeModal(); await switchVenue('custom', v);
    }
    if (t.dataset.maimp) pickFile('.txt,text/plain', async f => {
      collect();
      try {
        const E = parseMA3Export(await f.text());
        const by = new Map(E.fixtures.map(r => [r.fid, r])); let upd = 0; const inRig = new Set();
        for (const g of rig) {
          if (!g.fixtures) continue; const statik = ['bar', 'blinder', 'par', 'strobe'].includes(g.type);
          g.fixtures = g.fixtures.map(fx => { const r = by.get(fx.fid); if (!r) return fx; inRig.add(fx.fid); upd++; const o = fixtureFromMA(r, E.kin); if (statik) delete o.ma; return o; });
        }
        const nph = applyPhot(rig, E);
        maImp.presets = E.presets; maImp.kin = E.kin; maImp.source = `${f.name}（${E.show?.date || ''}）`;
        const extra = E.fixtures.filter(r => !inRig.has(r.fid) && r.kin).length;
        draw(); toast(`已讀到 ${E.presets.length} 個 Position Preset，更新 ${upd} 盞燈的位置與 Pan/Tilt 幾何` + (nph ? `、${nph} 組燈的亮度與光束角` : '') + (extra ? `（show 裡另有 ${extra} 盞搖頭燈不在目前燈組）` : '') + '，按「套用」生效', 6000);
      } catch (err) { toast('讀不到這個檔：' + err.message, 6000); }
    });
    if (t.dataset.add) { collect(); const n = rig.length + 1; rig.push({ id: 'g' + uid(), name: '新燈組 ' + n, type: 'par', count: 6, mount: 'mid', sel: '' }); draw(); }
    if (t.dataset.del) { collect(); rig.splice(+t.dataset.del, 1); draw(); }
    if (t.dataset.reset) { rig.splice(0, rig.length, ...clone(venue().rig)); draw(); }
    if (t.dataset.ok) { collect(); snapshot(); p.rig = rig; p.mapping = map; p.stage = stg;
      if (maImp.presets) { p.maPresets = maImp.presets; p.maKin = maImp.kin; p.maSource = maImp.source; } const ids = new Set(rig.map(g => g.id)); p.sections.forEach(s => { for (const k of Object.keys(s.look || {})) if (!ids.has(k)) delete s.look[k]; }); stage.setLedWall(stg.ledWall); closeModal(); if (p.sections.length) commit(true); else { S.fixtures = buildFixtures(rig); syncMA(p, S.fixtures); stage.setFixtures(S.fixtures); } renderInspector(); toast('已套用燈具設定'); }
  });
  const collect = () => {
    $('#modalBox').querySelectorAll('[data-i]').forEach(inp => { const g = rig[+inp.dataset.i]; if (!g) return; const k = inp.dataset.k; g[k] = k === 'count' ? (inp.value === '' ? null : +inp.value) : inp.value; if (k === 'sel') delete g.ma; });
    $('#modalBox').querySelectorAll('[data-map]').forEach(inp => { map[inp.dataset.map] = map[inp.dataset.map] || {}; const v = inp.value.trim(); if (v) map[inp.dataset.map][inp.dataset.key] = v; else delete map[inp.dataset.map][inp.dataset.key]; });
    const lw = $('#ledWall'); if (lw) stg.ledWall = lw.checked;
    if ($('#vName')) {
      imp.name = $('#vName').value.trim(); imp.up = $('#vUp').value; imp.unit = $('#vUnit').value;
      const n = id => +$(id).value;
      imp.frame = { ...(imp.frame || {}), floorY: n('#fFloor'), zFront: -n('#fFront'), zBack: -n('#fBack'), halfW: Math.max(1, n('#fHalf')), zCenter: -n('#fCenter'), skyY: 8 };
    }
  };
  draw();
}
$('#btnRig').onclick = rigModal;

// ---------- 規則檢查 ----------
function rulesModal() {
  runRules();
  const r = S.rules, lv = { error: '✖', warn: '▲', info: 'ℹ' };
  const html = `<div class="modal-head"><b>硬規則檢查</b><button class="btn icon" data-close>✕</button></div>
  <div class="modal-body">
    <div class="note">檢查項目：開頭不可全暗太久、結尾要收光、光束不可打到觀眾（含效果擺動範圍）、燈亮著換位置、一段顏色太多（換色盤感）、整首主色太多、換場接近全黑、地排擋背景 LED。點一項會跳到那個時間點。</div>
    ${r.length ? `<div class="rules">${r.map((x, i) => `<div class="rule ${x.level}" data-r="${i}"><span class="lv">${lv[x.level]}</span><span>${esc(x.msg)}</span><span class="tm">${mmss(x.t)}</span></div>`).join('')}</div>` : '<div class="note" style="color:var(--ok)">✓ 全部通過</div>'}
  </div><div class="modal-foot"><button class="btn" data-close>關閉</button></div>`;
  openModal(html, e => { const el = e.target.closest('[data-r]'); if (!el) return; const x = r[+el.dataset.r]; closeModal(); if (x.secIdx >= 0) selectSection(x.secIdx, false); seek(Math.max(0, x.t)); tl.setTime(S.t, true); });
}
$('#btnRules').onclick = rulesModal;

// ---------- 自動配燈 ----------
$('#btnAuto').onclick = () => {
  if (!S.project) return;
  if (!confirm('會用目前的色彩方案，重新建議「每一段」的燈光（會覆蓋你手動改過的內容，可用 ⌘Z 復原）。繼續？')) return;
  snapshot(); suggestAll(S.project); commit(); toast('已重新自動配燈');
};

// ---------- 匯出 ----------
function exportModal() {
  const p = S.project; if (!p) return;
  runRules();
  p.export = p.export || {}; if (p.export.endTime == null) p.export.endTime = +guessEnd(p.song).toFixed(1);
  const draw = () => {
    const { cues, notes } = buildMA3(p);
    const errs = S.rules.filter(r => r.level === 'error');
    $('#modalBox').innerHTML = `<div class="modal-head"><b>匯出到 grandMA3</b><button class="btn icon" data-close>✕</button></div>
    <div class="modal-body">
      <div class="form2">
        <label>Sequence 編號<input type="number" min="1" max="9999" id="exSeq" value="${p.export.seq || 101}"></label>
        <label>Sequence 名稱<input id="exName" value="${esc(p.export.name || p.song.name)}"></label>
        <label>Cue 觸發方式<select id="exTrig"><option value="time" ${p.export.trig === 'time' ? 'selected' : ''}>第一個手動 Go，之後依歌曲時間自動跑</option><option value="go" ${p.export.trig === 'go' ? 'selected' : ''}>每個 Cue 都手動 Go</option></select></label>
        <label>Sequence 已存在時<select id="exRep"><option value="1" ${p.export.replace !== false ? 'selected' : ''}>整個刪掉重建</option><option value="0" ${p.export.replace === false ? 'selected' : ''}>逐個 Cue 覆蓋</option></select></label>
        <label>收光時間（秒）<input type="number" step="0.1" id="exEnd" value="${p.export.endTime}"></label>
        <label>收光淡出（秒）<input type="number" step="0.5" id="exEndFade" value="${p.export.endFade ?? 3}"></label>
      </div>
      ${errs.length ? `<div class="note" style="border-color:#6a2530"><b style="color:var(--err)">還有 ${errs.length} 個硬規則錯誤</b>：${esc(errs[0].msg)}${errs.length > 1 ? ' …' : ''}　<a href="#" data-rules="1" style="color:var(--acc)">查看</a></div>` : '<div class="note" style="color:var(--ok)">✓ 硬規則檢查沒有錯誤</div>'}
      ${notes.length ? `<div class="note">${notes.map(n => '• ' + esc(n)).join('<br>')}</div>` : ''}
      <div class="lbl" style="margin-top:10px">即將建立 ${cues.length} 個 Cue</div>
      <div class="cuetable"><table class="grid"><thead><tr><th>Cue</th><th>名稱</th><th>時間</th><th>淡入</th><th>觸發</th><th>指令數</th></tr></thead><tbody>
        ${cues.map(c => `<tr><td><b style="font-family:var(--mono)">${c.no}</b></td><td>${esc(c.name)}</td><td class="k">${mmss(c.t)}</td><td class="k">${c.fade}s</td><td class="k">${c.trig === 'Time' ? '自動 +' + c.tt + 's' : 'Go'}</td><td class="k">${c.cmds.length}</td></tr>`).join('')}
      </tbody></table></div>
      <div class="note"><b>怎麼匯入 MA3：</b><ol style="margin:6px 0 0;padding-left:18px">
        <li>下載 .zip，解壓縮後把 <b>.xml</b> 和 <b>.lua</b> 一起放進 <code>gma3_library/datapools/plugins/</code>（控台用 USB：<code>grandMA3/gma3_library/datapools/plugins/</code>）</li>
        <li>MA3 → Plugin 池 → 空格 → Edit → Import，選這個外掛</li>
        <li>執行外掛、按 OK，就會在 Sequence ${p.export.seq || 101} 建好所有 Cue（執行前先存檔）</li></ol></div>
      <details><summary style="cursor:pointer;color:var(--dim);font-size:12.5px">看產生的 Lua 程式</summary><pre class="code" id="luaPrev"></pre></details>
    </div>
    <div class="modal-foot"><button class="btn" data-csv="1">Cue 表（.csv）</button><button class="btn" data-proj="1">專案檔（.json）</button><span style="flex:1"></span><button class="btn" data-close>關閉</button><button class="btn primary" data-zip="1">⬇ 下載 MA3 外掛（.zip）</button></div>`;
    $('#luaPrev').textContent = pluginFiles(p).lua;
  };
  const collect = () => {
    p.export.seq = +$('#exSeq').value || 101; p.export.name = $('#exName').value.trim(); p.export.trig = $('#exTrig').value; p.export.replace = $('#exRep').value === '1';
    p.export.endTime = +$('#exEnd').value; p.export.endFade = +$('#exEndFade').value; save();
  };
  openModal('', async e => {
    const t = e.target;
    if (t.dataset.rules) { e.preventDefault(); rulesModal(); return; }
    if (t.dataset.csv) { collect(); download(`${p.song.name}_Cue表.csv`, cueSheetCSV(p), 'text/csv'); }
    if (t.dataset.proj) { collect(); downloadProject(); }
    if (t.dataset.zip) {
      collect(); commit();
      const f = pluginFiles(p);
      if (!window.JSZip) { download(f.base + '.lua', f.lua, 'text/plain'); download(f.base + '.xml', f.xml, 'text/xml'); return; }
      const z = new JSZip(); z.file(f.base + '.xml', f.xml); z.file(f.base + '.lua', f.lua); z.file('匯入說明.txt', f.readme);
      download(`${f.base}_${p.song.name.replace(/[\\/:*?"<>|]/g, '_')}.zip`, await z.generateAsync({ type: 'blob' }));
      toast('已下載 MA3 外掛');
    }
  });
  draw();
  $('#modalBox').onchange = () => { collect(); commit(); draw(); };
}
$('#btnExport').onclick = exportModal;
function downloadProject() { const p = S.project; download(`${p.song.name}_燈Cue專案.json`, JSON.stringify(p), 'application/json'); }

// ---------- 說明 ----------
function helpModal() {
  openModal(`<div class="modal-head"><b>使用說明</b><button class="btn icon" data-close>✕</button></div><div class="modal-body help">
  <h4>0. 場館</h4><p>預設是<b>美河堂</b>（85 盞實際燈位、7 面 LED，燈號與 MA3 show 相同）。在「💡 場館與燈具」可以切換通用舞台，或<b>匯入其他場館</b>：3D 模型（.glb）＋燈位表（可用工具提供的 MA3 外掛從 Patch 匯出）。</p>
  <h4>1. 載入歌曲</h4><p>把 MP3／WAV 拖進中間舞台，或貼音訊檔網址；也可以直接放 <b>MP4／MOV 影片</b>，會自動取出影片裡的音樂來分析，影片同步播在 LED 螢幕上。系統會在你的瀏覽器裡分析：BPM、拍號、拍點與小節、調性、節奏類型（直拍／Shuffle／三連音／四拍大鼓）、曲風推估、能量曲線，並自動切出段落（前奏／主歌／導歌／副歌／間奏／橋段／尾奏）。</p>
  <p><b>YouTube／Spotify 連結</b>：這些網站不允許網頁直接取得音訊，請先下載成音檔再拖進來。</p>
  <h4>2. 修正分析結果</h4><p>BPM 可一鍵改成倍速／半速；拍號可切換。段落可以在時間軸上拖邊界（自動對齊小節，按住 Option 對齊拍）、用「✂ 在播放頭切開」「⊕ 與下一段合併」，也可在右側改名稱和類型。</p>
  <h4>3. 設定每段燈光</h4><p>右側每一組燈可以開關、調亮度、選顏色、選位置畫面（圖示就是光束形狀）、Zoom、效果（呼吸、追逐、脈衝、頻閃、畫圓、左右擺、上下擺、雙色交替、彩虹），效果的週期跟 BPM 同步，相位可選同步／流動／對稱／奇偶。</p>
  <p>「套用到全部副歌」可以一次把設定複製到同類型段落；「自動配燈」會依段落類型、能量和色彩方案給你一份草稿。</p>
  <h4>LED 畫面</h4><p>左欄「LED 畫面」可以匯入 VJ 片段、影片或圖片，選全曲預設；每一段也能在右側「LED 畫面」單獨指定。放純音檔時 LED 預設不亮；想要畫面可以匯入素材，或選內建的跟拍動態畫面（光暈、色帶、流光、十字架光暈，顏色跟著色彩方案）。</p>
  <h4>4. 3D 預覽與規則檢查</h4><p>播放時 3D 舞台會照 Cue 跑，和匯出的內容是同一份計算。「規則檢查」會抓：開頭全暗、結尾沒收、打到觀眾、亮著換位置、顏色太多、換場全黑等問題。</p>
  <p>燈在暗的時候會自動「預先換到下一段的位置／顏色」（Move in Dark）；亮著要換到很不一樣的位置（例如天空↔舞台）時，會自動插入「暗中換位」Cue。</p>
  <h4>5. 匯出到 MA3</h4><ol><li>先到「💡 燈具與對應」確認 MA3 選燈（美河堂已填好 Fixture 號碼）、填 Color／Position Preset 編號</li><li>按「⬇ 匯出 MA3」下載外掛 .zip</li><li>把 .xml 和 .lua 放進 <code>gma3_library/datapools/plugins/</code>，在 Plugin 池 Import 後執行</li></ol>
  <p>外掛會先詢問，再在指定的 Sequence 建好全部 Cue（含淡入時間、Cue 名稱、自動跟隨時間）。適用 grandMA3 v2.x（onPC 與控台）。</p>
  <h4>隱私</h4><p>歌曲只在你的電腦上分析，不會上傳；專案存在瀏覽器裡，也可以下載成 .json 備份。</p>
  </div><div class="modal-foot"><button class="btn primary" data-close>知道了</button></div>`);
}

// ---------- 開檔與選單 ----------
$('#btnOpen').onclick = () => $('#fileIn').click();
$('#btnPick').onclick = () => $('#fileIn').click();
$('#btnDemo').onclick = loadDemo;
$('#fileIn').onchange = e => { const f = e.target.files[0]; if (f) loadSong(f, f.name); e.target.value = ''; };
$('#btnUrl').onclick = async () => {
  const u = $('#urlIn').value.trim(); if (!u) return;
  if (/youtube\.com|youtu\.be|spotify\.com|music\.apple|soundcloud\.com|kkbox|streetvoice/i.test(u)) return toast('串流網站（YouTube、Spotify…）不允許網頁直接取得音訊，請先下載成 MP3／WAV 再拖進來', 6000);
  try { progress(0.02, '下載音訊…'); const r = await fetch(u); if (!r.ok) throw new Error('HTTP ' + r.status); const b = await r.blob(); await loadSong(b, decodeURIComponent(u.split('/').pop().split('?')[0]) || 'song'); }
  catch (e) { progress(null); toast('無法從這個網址下載（對方網站可能不允許跨站讀取）。請先下載檔案再拖進來。', 6000); }
};
const drop = $('#drop');
['dragenter', 'dragover'].forEach(ev => document.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('over'); }));
['dragleave', 'drop'].forEach(ev => document.addEventListener(ev, e => { e.preventDefault(); if (ev === 'dragleave' && e.relatedTarget) return; drop.classList.remove('over'); }));
document.addEventListener('drop', e => { const f = e.dataTransfer?.files?.[0]; if (!f) return; if (/\.json$/i.test(f.name)) openProjectFile(f); else loadSong(f, f.name); });

$('#btnMenu').onclick = e => { e.stopPropagation(); $('#menuPop').classList.toggle('open'); };
document.addEventListener('click', () => $('#menuPop').classList.remove('open'));
$('#menuPop').onclick = e => {
  const a = e.target.closest('[data-act]')?.dataset.act;
  if (a === 'saveProj') S.project?.song?.duration ? downloadProject() : toast('還沒有專案');
  if (a === 'loadProj') $('#projIn').click();
  if (a === 'demo') loadDemo();
  if (a === 'undo') undo();
  if (a === 'help') helpModal();
  if (a === 'reset' && confirm('清除目前的專案和歌曲？')) { localStorage.removeItem(LS); location.reload(); }
};
$('#projIn').onchange = e => { const f = e.target.files[0]; if (f) openProjectFile(f); e.target.value = ''; };
async function openProjectFile(f) {
  try { const p = JSON.parse(await f.text()); if (!p.song || !p.sections) throw 0; p.venueId = p.venueId || 'generic'; if (p.venueId !== S.venueId) await useVenue(p.venueId, p.customVenue); S.project = p; S.sel = 0; S.audioReady = false; audio.removeAttribute('src');
    $('#drop').classList.add('hide'); enableUI(); commit(true); seek(0); toast('已開啟專案。要播放請再「開啟歌曲」同一首（燈光設定會保留）', 5000);
    S.hadAudio = false;
  } catch (e) { toast('這不是有效的專案檔'); }
}

// 視角／霧氣
document.querySelector('.views').onclick = e => { const b = e.target.closest('[data-view]'); if (!b) return; stage.view(b.dataset.view); document.querySelectorAll('.views button').forEach(x => x.classList.toggle('on', x === b)); };
$('#haze').oninput = e => stage.setHaze(e.target.value / 100);
$('#tlZoom').oninput = e => tl.setZoom(+e.target.value);

// 鍵盤
document.addEventListener('keydown', e => {
  if (e.target.matches('input, select, textarea')) return;
  if (e.code === 'Space') { e.preventDefault(); togglePlay(); }
  if ((e.metaKey || e.ctrlKey) && e.key === 'z') { e.preventDefault(); undo(); }
  if (!S.project) return;
  if (e.key === 'ArrowRight') { selectSection(Math.min(S.project.sections.length - 1, S.sel + 1), true); }
  if (e.key === 'ArrowLeft') { selectSection(Math.max(0, S.sel - 1), true); }
});


// ---------- 啟動 ----------
(async function boot() {
  let p = null;
  try { const raw = localStorage.getItem(LS); if (raw) { const o = JSON.parse(raw); if (o?.song?.duration && o.sections?.length) p = o; } } catch (e) { console.warn(e); }
  // v1.0 的專案沒有場館 → 改用內建美河堂，燈具群組換成美河堂實際燈具並重新自動配燈
  const migrate = p && !p.venueId;
  if (p) { p.venueId = p.venueId || 'meihe'; p.led = p.led || { def: 'auto', clips: [] }; }
  frame();
  progress(0.3, '載入場館 3D…');
  await useVenue(p ? p.venueId : 'meihe', p?.customVenue);
  progress(null);
  if (p) {
    if (migrate) { p.rig = clone(venue().rig); p.sections.forEach(s => { s.look = {}; ensureLook(s, p.rig); }); suggestAll(p); toast('已改用美河堂 3D 與實際燈具，並重新自動配燈', 5000); }
    else if (p.venueId !== 'custom' && venue().version && p.venueVer !== venue().version) {
      // 內建場館更新（例如美河堂 v7）：燈組設定與每段燈光保留，只換成新的實際燈位與 MA3 運動參數
      const V = new Map(venue().rig.map(g => [g.id, g])); let n = 0;
      p.rig.forEach(g => { const v = V.get(g.id); if (v?.fixtures && g.fixtures) { g.fixtures = clone(v.fixtures); g.count = v.count;
        for (const k of ['lum', 'soft', 'bf', 'beam', 'cct', 'phSrc']) { if (v[k] !== undefined) g[k] = clone(v[k]); } delete g.k; n++; } });
      if (n) toast(`「${venue().name}」已更新為 ${venue().version}：燈位、MA3 Pan/Tilt 幾何與各燈亮度／光束角換成最新，你的燈光設定都保留`, 6000);
    }
    p.venueVer = venue().version;
    S.project = p; S.sel = 0; $('#drop').classList.add('hide'); enableUI(); stage.setLedWall(p.stage?.ledWall);
    for (const c of p.led.clips || []) { const rec = await idbGet('clip:' + c.id); if (rec?.blob) led.addClip(c.id, c.name, URL.createObjectURL(rec.blob), c.kind); }
    S.hadAudio = false; const a = await loadAudioBlob(); if (a?.blob) setAudio(a.blob, a.name); else toast('已還原上次的專案；要播放請重新開啟歌曲檔', 4000);
    commit(true); seek(0);
  } else { S.fixtures = buildFixtures(venue().rig); stage.setFixtures(S.fixtures); }
})();

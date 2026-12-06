// 音樂分析引擎（純 JS，瀏覽器 Worker 與 Node 測試共用）
// analyze(mono Float32Array, sampleRate) → { bpm, beats, downbeats, meter, feel, key, sections, genre, energy, ... }

// ---------- FFT ----------
function makeFFT(n) {
  const levels = Math.log2(n) | 0;
  const cos = new Float64Array(n / 2), sin = new Float64Array(n / 2);
  for (let i = 0; i < n / 2; i++) { cos[i] = Math.cos(2 * Math.PI * i / n); sin[i] = Math.sin(2 * Math.PI * i / n); }
  const rev = new Uint32Array(n);
  for (let i = 0; i < n; i++) { let x = i, r = 0; for (let j = 0; j < levels; j++) { r = (r << 1) | (x & 1); x >>= 1; } rev[i] = r; }
  return function fft(re, im) {
    for (let i = 0; i < n; i++) { const j = rev[i]; if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
    for (let size = 2; size <= n; size <<= 1) {
      const half = size >> 1, step = n / size;
      for (let i = 0; i < n; i += size) {
        for (let j = i, k = 0; j < i + half; j++, k += step) {
          const l = j + half;
          const tre = re[l] * cos[k] + im[l] * sin[k];
          const tim = -re[l] * sin[k] + im[l] * cos[k];
          re[l] = re[j] - tre; im[l] = im[j] - tim; re[j] += tre; im[j] += tim;
        }
      }
    }
  };
}

const hz2mel = f => 2595 * Math.log10(1 + f / 700);
const mel2hz = m => 700 * (Math.pow(10, m / 2595) - 1);

function melBank(nBands, nfft, sr, fmin, fmax) {
  const nb = nfft / 2 + 1, mmin = hz2mel(fmin), mmax = hz2mel(fmax);
  const pts = []; for (let i = 0; i < nBands + 2; i++) pts.push(mel2hz(mmin + (mmax - mmin) * i / (nBands + 1)));
  const bank = [];
  for (let b = 0; b < nBands; b++) {
    const lo = pts[b], c = pts[b + 1], hi = pts[b + 2], w = [];
    for (let k = 0; k < nb; k++) {
      const f = k * sr / nfft; let v = 0;
      if (f > lo && f <= c) v = (f - lo) / (c - lo); else if (f > c && f < hi) v = (hi - f) / (hi - c);
      if (v > 0) w.push([k, v]);
    }
    bank.push({ w, center: c });
  }
  return bank;
}

const mean = a => { let s = 0; for (const x of a) s += x; return a.length ? s / a.length : 0; };
const std = a => { const m = mean(a); let s = 0; for (const x of a) s += (x - m) * (x - m); return Math.sqrt(s / Math.max(1, a.length)); };
const median = a => { const b = Array.from(a).sort((x, y) => x - y); return b.length ? b[b.length >> 1] : 0; };
function cosine(a, b) { let d = 0, na = 0, nb = 0; for (let i = 0; i < a.length; i++) { d += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; } return na && nb ? d / Math.sqrt(na * nb) : 0; }
function smooth(a, w) { const out = new Float64Array(a.length); let s = 0; const q = []; const h = w >> 1;
  for (let i = 0; i < a.length; i++) { let acc = 0, c = 0; for (let j = Math.max(0, i - h); j <= Math.min(a.length - 1, i + h); j++) { acc += a[j]; c++; } out[i] = acc / c; } return out; }

// ---------- 特徵：mel、onset、chroma ----------
function features(x, sr, progress) {
  const nfft = 2048, hop = Math.max(256, Math.round(sr * 512 / 22050));
  const nFrames = Math.max(1, Math.floor((x.length - nfft) / hop) + 1);
  const fft = makeFFT(nfft);
  const win = new Float64Array(nfft); for (let i = 0; i < nfft; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / nfft);
  const NB = 64, bank = melBank(NB, nfft, sr, 30, Math.min(11000, sr / 2 - 100));
  const lowBands = bank.map((b, i) => b.center < 160 ? i : -1).filter(i => i >= 0);
  const highBands = bank.map((b, i) => b.center > 5000 ? i : -1).filter(i => i >= 0);
  const mel = new Array(nFrames), chroma = new Array(nFrames), rms = new Float64Array(nFrames), centroid = new Float64Array(nFrames);
  // chroma 對應（55Hz–2kHz）
  const nb = nfft / 2 + 1, pc = new Int16Array(nb).fill(-1);
  for (let k = 1; k < nb; k++) { const f = k * sr / nfft; if (f >= 55 && f <= 2000) pc[k] = ((Math.round(12 * Math.log2(f / 440)) % 12) + 12 + 9) % 12; }
  const re = new Float64Array(nfft), im = new Float64Array(nfft), mag = new Float64Array(nb);
  for (let t = 0; t < nFrames; t++) {
    const o = t * hop; let e = 0;
    for (let i = 0; i < nfft; i++) { const v = x[o + i] || 0; re[i] = v * win[i]; im[i] = 0; e += v * v; }
    rms[t] = Math.sqrt(e / nfft);
    fft(re, im);
    let num = 0, den = 0;
    for (let k = 0; k < nb; k++) { mag[k] = Math.hypot(re[k], im[k]); num += k * mag[k]; den += mag[k]; }
    centroid[t] = den ? (num / den) * sr / nfft : 0;
    const m = new Float32Array(NB);
    for (let b = 0; b < NB; b++) { let s = 0; for (const [k, w] of bank[b].w) s += mag[k] * mag[k] * w; m[b] = Math.log(1 + 1000 * s); }
    mel[t] = m;
    const c = new Float32Array(12); for (let k = 1; k < nb; k++) if (pc[k] >= 0) c[pc[k]] += mag[k];
    let cm = 0; for (let i = 0; i < 12; i++) { c[i] = Math.log(1 + 10 * c[i]); cm = Math.max(cm, c[i]); }
    if (cm > 0) for (let i = 0; i < 12; i++) c[i] /= cm;
    chroma[t] = c;
    if (progress && t % 2000 === 0) progress(0.05 + 0.5 * t / nFrames, '計算頻譜');
  }
  // onset（spectral flux）
  const onset = new Float64Array(nFrames), onLow = new Float64Array(nFrames), onHigh = new Float64Array(nFrames);
  for (let t = 1; t < nFrames; t++) {
    let s = 0, sl = 0, sh = 0;
    for (let b = 0; b < NB; b++) { const d = mel[t][b] - mel[t - 1][b]; if (d > 0) s += d; }
    for (const b of lowBands) { const d = mel[t][b] - mel[t - 1][b]; if (d > 0) sl += d; }
    for (const b of highBands) { const d = mel[t][b] - mel[t - 1][b]; if (d > 0) sh += d; }
    onset[t] = s; onLow[t] = sl; onHigh[t] = sh;
  }
  const norm = a => { const lm = smooth(a, Math.round(sr / hop)); let mx = 0; for (let i = 0; i < a.length; i++) { a[i] = Math.max(0, a[i] - lm[i]); mx = Math.max(mx, a[i]); } if (mx) for (let i = 0; i < a.length; i++) a[i] /= mx; return a; };
  norm(onset); norm(onLow); norm(onHigh);
  return { hop, fps: sr / hop, nFrames, mel, chroma, rms, centroid, onset, onLow, onHigh, NB, bank };
}

// ---------- 速度 ----------
function estimateTempo(onset, fps) {
  const minLag = Math.floor(fps * 60 / 220), maxLag = Math.ceil(fps * 60 / 45);
  const N = onset.length, ac = new Float64Array(maxLag + 2);
  // 分段自相關平均（8 秒窗）
  const W = Math.round(fps * 8), step = Math.round(fps * 4);
  let cnt = 0;
  for (let s = 0; s + W < N || cnt === 0; s += step) {
    const e = Math.min(N, s + W);
    for (let lag = minLag; lag <= maxLag + 1; lag++) { let acc = 0; for (let i = s + lag; i < e; i++) acc += onset[i] * onset[i - lag]; ac[lag] += acc; }
    cnt++; if (e >= N) break;
  }
  // 把 2 倍、0.5 倍的峰也算進來（加強節拍階層）
  const score = new Float64Array(maxLag + 2);
  for (let lag = minLag; lag <= maxLag; lag++) {
    const bpm = 60 * fps / lag;
    const prior = Math.exp(-0.5 * Math.pow(Math.log2(bpm / 115) / 0.9, 2));
    let s = ac[lag];
    if (2 * lag <= maxLag + 1) s += 0.5 * ac[2 * lag];
    s += 0.25 * (ac[Math.round(lag / 2)] || 0);
    score[lag] = s * prior;
  }
  let best = minLag; for (let lag = minLag; lag <= maxLag; lag++) if (score[lag] > score[best]) best = lag;
  // 拋物線內插
  const y0 = score[best - 1] || 0, y1 = score[best], y2 = score[best + 1] || 0;
  const d = (y0 - 2 * y1 + y2) ? 0.5 * (y0 - y2) / (y0 - 2 * y1 + y2) : 0;
  const lagF = best + Math.max(-0.5, Math.min(0.5, d));
  // 候選列表（給使用者改半速／倍速）
  const sorted = []; for (let lag = minLag; lag <= maxLag; lag++) if (score[lag] >= score[lag - 1] && score[lag] >= score[lag + 1]) sorted.push([lag, score[lag]]);
  sorted.sort((a, b) => b[1] - a[1]);
  const conf = sorted.length > 1 ? 1 - sorted[1][1] / sorted[0][1] : 1;
  return { bpm: 60 * fps / lagF, period: lagF, conf, alts: sorted.slice(0, 4).map(([l]) => Math.round(600 * fps / l) / 10) };
}

// ---------- 拍點（Ellis 動態規劃） ----------
function trackBeats(onset, period, fps, tight = 120) {
  const N = onset.length, score = new Float64Array(N), back = new Int32Array(N).fill(-1);
  const lo = Math.round(period / 2), hi = Math.round(period * 2);
  for (let t = 0; t < N; t++) {
    let best = 0, bi = -1;
    for (let tau = t - hi; tau <= t - lo; tau++) {
      if (tau < 0) continue;
      const pen = Math.log((t - tau) / period); const v = score[tau] - tight * pen * pen;
      if (bi < 0 || v > best) { best = v; bi = tau; }
    }
    score[t] = onset[t] + (bi >= 0 ? Math.max(0, best) : 0); back[t] = bi >= 0 && best > 0 ? bi : -1;
  }
  // 從最後一段最高分往回找
  let end = N - 1, mx = -1; for (let t = Math.max(0, N - Math.round(period * 2)); t < N; t++) if (score[t] > mx) { mx = score[t]; end = t; }
  const beats = []; let t = end; while (t >= 0) { beats.push(t); t = back[t]; }
  beats.reverse();
  // 補頭：往前依 period 延伸到 0
  while (beats.length && beats[0] - period > period * 0.5) beats.unshift(Math.round(beats[0] - period));
  return beats.map(f => f / fps);
}

// ---------- 拍號、強拍、節奏感 ----------
function beatSync(arr, beatsF, fn = 'max') {
  const out = [];
  for (let i = 0; i < beatsF.length; i++) {
    const a = beatsF[i], b = i + 1 < beatsF.length ? beatsF[i + 1] : Math.min(arr.length, a + (a - (beatsF[i - 1] || 0)));
    let v = fn === 'max' ? 0 : 0, c = 0;
    const w = Math.max(1, Math.round((b - a) * 0.12));
    if (fn === 'max') { for (let j = Math.max(0, a - w); j <= Math.min(arr.length - 1, a + w); j++) v = Math.max(v, arr[j]); }
    else { for (let j = a; j < b && j < arr.length; j++) { v += arr[j]; c++; } v = c ? v / c : 0; }
    out.push(v);
  }
  return out;
}

function meterAndDownbeats(F, beats) {
  const beatsF = beats.map(t => Math.round(t * F.fps));
  const low = beatSync(F.onLow, beatsF, 'max');
  const all = beatSync(F.onset, beatsF, 'max');
  // 和弦變化（每拍 chroma 平均之間的距離）
  const chromaB = beatsF.map((a, i) => { const b = beatsF[i + 1] || Math.min(F.nFrames, a + 10); const c = new Float64Array(12); let n = 0; for (let j = a; j < b && j < F.nFrames; j++) { for (let k = 0; k < 12; k++) c[k] += F.chroma[j][k]; n++; } return c; });
  const change = chromaB.map((c, i) => i === 0 ? 0 : 1 - cosine(c, chromaB[i - 1]));
  const nz = a => { const m = mean(a), s = std(a) || 1; return a.map(x => (x - m) / s); };
  const L = nz(low), C = nz(change), A = nz(all);
  const acc = L.map((x, i) => 0.6 * x + 1.0 * C[i] + 0.2 * A[i]);
  function bestPhase(M) {
    let bp = 0, bs = -1e9, scores = [];
    for (let p = 0; p < M; p++) { const on = [], off = []; acc.forEach((v, i) => ((i - p) % M + M) % M === 0 ? on.push(v) : off.push(v)); const s = mean(on) - mean(off); scores.push(s); if (s > bs) { bs = s; bp = p; } }
    return { phase: bp, score: bs, scores };
  }
  const m4 = bestPhase(4), m3 = bestPhase(3);
  const meter = (m3.score > m4.score * 1.35 && m3.score > 0.25) ? 3 : 4;
  const ph = meter === 3 ? m3 : m4;
  const downbeats = beats.filter((_, i) => ((i - ph.phase) % meter + meter) % meter === 0);
  return { meter, phase: ph.phase, downbeats, meterScores: { 3: m3.score, 4: m4.score } };
}

function rhythmFeel(F, beats) {
  // 拍內細分：1/2 vs 1/3、2/3 位置的起音強度
  let half = 0, trip = 0, n = 0, kickEvery = 0;
  for (let i = 0; i + 1 < beats.length; i++) {
    const a = beats[i] * F.fps, b = beats[i + 1] * F.fps, d = b - a;
    const at = f => { const c = Math.round(a + d * f); let m = 0; for (let j = c - 1; j <= c + 1; j++) m = Math.max(m, F.onset[j] || 0); return m; };
    half += at(0.5); trip += (at(1 / 3) + at(2 / 3)) / 2; n++;
    let ml = 0; const c0 = Math.round(a); for (let j = c0 - 2; j <= c0 + 2; j++) ml = Math.max(ml, F.onLow[j] || 0); kickEvery += ml;
  }
  half /= n || 1; trip /= n || 1; kickEvery /= n || 1;
  const swingRatio = trip / (half + 1e-6);
  return { swingRatio, half, trip, kickEvery };
}

// ---------- 調性 ----------
const KEYN = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
function estimateKey(F) {
  const maj = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
  const min = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
  const c = new Float64Array(12); for (const v of F.chroma) for (let k = 0; k < 12; k++) c[k] += v[k];
  let best = { r: -2 };
  for (let s = 0; s < 12; s++) for (const [prof, mode] of [[maj, 'major'], [min, 'minor']]) {
    const rot = prof.map((_, i) => prof[(i - s + 12) % 12]);
    const ma = mean(c), mb = mean(rot); let n = 0, da = 0, db = 0;
    for (let i = 0; i < 12; i++) { n += (c[i] - ma) * (rot[i] - mb); da += (c[i] - ma) ** 2; db += (rot[i] - mb) ** 2; }
    const r = n / Math.sqrt(da * db); if (r > best.r) best = { r, tonic: s, mode };
  }
  return { name: KEYN[best.tonic] + (best.mode === 'major' ? ' 大調' : ' 小調'), mode: best.mode, tonic: best.tonic, conf: best.r };
}

// ---------- 段落 ----------
function dct(v, n) { const N = v.length, out = new Float64Array(n); for (let k = 0; k < n; k++) { let s = 0; for (let i = 0; i < N; i++) s += v[i] * Math.cos(Math.PI * k * (i + 0.5) / N); out[k] = s; } return out; }

function segment(F, beats, downbeats, meter, duration) {
  // 以小節為單位
  let bars = downbeats.slice();
  if (!bars.length || bars[0] > 0.5) { const bl = meter * (beats[1] - beats[0] || 0.5); let t0 = bars[0] || 0; while (t0 - bl > -bl * 0.25) { t0 -= bl; bars.unshift(Math.max(0, t0)); } }
  bars = bars.filter((t, i) => i === 0 || t - bars[i - 1] > 0.2);
  const nBars = bars.length;
  const frameOf = t => Math.min(F.nFrames - 1, Math.max(0, Math.round(t * F.fps)));
  const feats = [], energy = [], bright = [];
  for (let i = 0; i < nBars; i++) {
    const a = frameOf(bars[i]), b = i + 1 < nBars ? frameOf(bars[i + 1]) : F.nFrames;
    const ch = new Float64Array(12), ml = new Float64Array(F.NB); let e = 0, cen = 0, n = 0;
    for (let j = a; j < Math.max(a + 1, b); j++) { for (let k = 0; k < 12; k++) ch[k] += F.chroma[j][k]; for (let k = 0; k < F.NB; k++) ml[k] += F.mel[j][k]; e += F.rms[j]; cen += F.centroid[j]; n++; }
    for (let k = 0; k < 12; k++) ch[k] /= n; for (let k = 0; k < F.NB; k++) ml[k] /= n;
    const mf = dct(ml, 14).slice(1);
    feats.push({ ch, mf }); energy.push(e / n); bright.push(cen / n);
  }
  // 標準化 mfcc
  const mfm = new Float64Array(13), mfs = new Float64Array(13);
  for (const f of feats) for (let k = 0; k < 13; k++) mfm[k] += f.mf[k] / nBars;
  for (const f of feats) for (let k = 0; k < 13; k++) mfs[k] += (f.mf[k] - mfm[k]) ** 2 / nBars;
  for (const f of feats) for (let k = 0; k < 13; k++) f.mf[k] = (f.mf[k] - mfm[k]) / (Math.sqrt(mfs[k]) || 1);
  const emax = Math.max(...energy, 1e-9);
  const en = energy.map(e => e / emax);
  // 自相似矩陣
  const S = []; for (let i = 0; i < nBars; i++) { S.push(new Float64Array(nBars)); }
  for (let i = 0; i < nBars; i++) for (let j = i; j < nBars; j++) {
    const s = 0.5 * cosine(feats[i].ch, feats[j].ch) + 0.5 * (0.5 + 0.5 * cosine(feats[i].mf, feats[j].mf)) - 0.6 * Math.abs(en[i] - en[j]);
    S[i][j] = S[j][i] = s;
  }
  // 棋盤核新穎度
  const K = 4; // 半寬（小節）
  const nov = new Float64Array(nBars);
  for (let i = 1; i < nBars; i++) {
    let s = 0, w = 0;
    for (let a = -K; a < K; a++) for (let b = -K; b < K; b++) {
      const x = i + a, y = i + b; if (x < 0 || y < 0 || x >= nBars || y >= nBars) continue;
      const g = Math.exp(-((a + 0.5) ** 2 + (b + 0.5) ** 2) / (2 * (K * 0.6) ** 2));
      const sign = ((a < 0) === (b < 0)) ? 1 : -1; s += sign * g * S[x][y]; w += g;
    }
    nov[i] = w ? s / w : 0;
  }
  // 能量變化也算邊界
  const es = smooth(en, 3);
  for (let i = 1; i < nBars; i++) nov[i] += 0.8 * Math.abs((es[i] || 0) - (es[i - 1] || 0));
  const nm = mean(Array.from(nov)), ns = std(Array.from(nov));
  // 挑峰：偏好 4 小節樂句
  const cand = [];
  for (let i = 2; i < nBars - 1; i++) {
    let isMax = true; for (let j = Math.max(1, i - 2); j <= Math.min(nBars - 1, i + 2); j++) if (nov[j] > nov[i]) isMax = false;
    if (isMax && nov[i] > nm + 0.35 * ns) cand.push([i, nov[i]]);
  }
  cand.sort((a, b) => b[1] - a[1]);
  const chosen = [0];
  const maxSecs = Math.max(6, Math.round(duration / 12));
  for (const [i] of cand) {
    if (chosen.length >= maxSecs) break;
    if (chosen.every(c => Math.abs(c - i) >= 4) && nBars - i >= 3) chosen.push(i);
  }
  chosen.sort((a, b) => a - b);
  // 對齊到 4 小節樂句（偏移 ±1 小節內）
  const snapped = chosen.map((b, k) => {
    if (k === 0) return 0;
    for (const d of [0, 1, -1]) { const c = b + d; if (c > 0 && c < nBars && (c - chosen[0]) % 4 === 0 && nov[c] > nm) return c; }
    return b;
  }).filter((v, i, a) => a.indexOf(v) === i);
  const segs = snapped.map((b, k) => ({ startBar: b, endBar: k + 1 < snapped.length ? snapped[k + 1] : nBars }));
  // 分群
  const segVec = segs.map(s => {
    const ch = new Float64Array(12), mf = new Float64Array(13); let e = 0, n = s.endBar - s.startBar;
    for (let i = s.startBar; i < s.endBar; i++) { for (let k = 0; k < 12; k++) ch[k] += feats[i].ch[k] / n; for (let k = 0; k < 13; k++) mf[k] += feats[i].mf[k] / n; e += en[i] / n; }
    return { ch, mf, e };
  });
  // 段落之間相似度：用 SSM 斜對角條帶（重複的段落會在對角線上高）
  const segSim = (a, b) => {
    const A = segs[a], B = segs[b]; const la = A.endBar - A.startBar, lb = B.endBar - B.startBar; const L = Math.min(la, lb);
    let best = -1;
    for (let off = 0; off <= Math.max(0, Math.abs(la - lb)); off++) {
      let s = 0; for (let i = 0; i < L; i++) { const x = A.startBar + (la > lb ? off : 0) + i, y = B.startBar + (lb > la ? off : 0) + i; s += S[x][y]; }
      best = Math.max(best, s / L);
    }
    return best;
  };
  const labels = new Array(segs.length).fill(-1); let nl = 0;
  const simAll = []; for (let i = 0; i < segs.length; i++) for (let j = i + 1; j < segs.length; j++) simAll.push(segSim(i, j));
  const thr = simAll.length ? Math.max(median(simAll) + 0.7 * std(simAll), 0.6) : 1;
  for (let i = 0; i < segs.length; i++) {
    if (labels[i] >= 0) continue; labels[i] = nl;
    for (let j = i + 1; j < segs.length; j++) if (labels[j] < 0 && segSim(i, j) >= thr && Math.abs(segVec[i].e - segVec[j].e) < 0.18) labels[j] = nl;
    nl++;
  }
  // 命名
  const out = segs.map((s, i) => ({ start: bars[s.startBar], end: s.endBar < nBars ? bars[s.endBar] : duration, bars: s.endBar - s.startBar, cluster: labels[i], energy: segVec[i].e }));
  nameSections(out);
  return { sections: out, bars, barEnergy: en, barBright: bright, novelty: Array.from(nov) };
}

function nameSections(secs) {
  const n = secs.length; if (!n) return;
  const es = secs.map(s => s.energy), lo = Math.min(...es), hi = Math.max(...es);
  const rel = e => (e - lo) / ((hi - lo) || 1);
  const count = {}, cE = {};
  secs.forEach(s => { count[s.cluster] = (count[s.cluster] || 0) + 1; });
  secs.forEach(s => { cE[s.cluster] = (cE[s.cluster] || 0) + rel(s.energy) / count[s.cluster]; });
  const repeated = Object.keys(count).filter(c => count[c] >= 2).map(Number);
  const topRep = repeated.length ? repeated.reduce((a, b) => cE[b] > cE[a] ? b : a) : null;
  const sortedE = es.slice().sort((a, b) => a - b), q70 = sortedE[Math.floor(sortedE.length * 0.68)];
  const isChorus = s => (s.energy >= q70 && rel(s.energy) >= 0.55) || (s.cluster === topRep && cE[topRep] >= 0.55 && rel(s.energy) >= 0.5);
  secs.forEach((s, i) => {
    const r = rel(s.energy);
    if (i === 0 && !isChorus(s)) s.type = '前奏';
    else if (i === n - 1 && n > 2 && !isChorus(s)) s.type = '尾奏';
    else if (isChorus(s)) s.type = '副歌';
    else if (r < 0.3) s.type = '間奏';
    else s.type = '主歌';
  });
  secs.forEach((s, i) => {
    if (s.type !== '主歌') return;
    const next = secs[i + 1], prev = secs[i - 1];
    if (next && next.type === '副歌' && s.bars <= 8 && prev && prev.type === '主歌') s.type = '導歌';
    else if (i > n * 0.55 && count[s.cluster] === 1 && prev && prev.type === '副歌') s.type = '橋段';
  });
  // 尾奏前連續的低能量也算尾奏
  for (let i = n - 2; i > 0 && secs[i].type === '間奏' && secs[i + 1].type === '尾奏'; i--) secs[i].type = '尾奏';
  const ch = secs.filter(s => s.type === '副歌');
  if (ch.length >= 2) { const last = ch[ch.length - 1]; if (last.energy >= Math.max(...ch.map(c => c.energy)) - 0.02) last.type = '副歌（高潮）'; }
  const k = {}, tot = {};
  secs.forEach(s => { const base = s.type.replace(/（.*）/, ''); tot[base] = (tot[base] || 0) + 1; });
  secs.forEach(s => { const base = s.type.replace(/（.*）/, ''); k[base] = (k[base] || 0) + 1; s.label = s.type + (tot[base] > 1 && !s.type.includes('（') ? ' ' + k[base] : ''); });
}

// ---------- 曲風／節奏類型 ----------
function classify(F, tempo, meter, feel, key, barEnergy) {
  const bpm = tempo.bpm;
  let lowSum = 0, tot = 0; const lowN = F.bank.filter(b => b.center < 150).length;
  for (const m of F.mel) { for (let b = 0; b < F.NB; b++) { const v = Math.exp(m[b]); tot += v; if (b < lowN) lowSum += v; } }
  const lowRatio = lowSum / (tot || 1);
  const cen = mean(Array.from(F.centroid));
  const perc = mean(Array.from(F.onset));
  const hiAct = mean(Array.from(F.onHigh));
  const dyn = std(barEnergy) / (mean(barEnergy) || 1);
  const swing = feel.swingRatio;
  const rhythm = [];
  if (meter === 3) rhythm.push(swing > 1.05 ? '6/8（三連音律動）' : '3/4 三拍子');
  else if (swing > 1.15) rhythm.push(bpm < 100 ? '12/8 三連音（慢搖擺）' : '4/4 Shuffle 搖擺');
  else rhythm.push('4/4 直拍');
  if (meter === 4 && feel.kickEvery > 0.45 && swing < 1.0) rhythm.push('四拍大鼓 Four-on-the-floor');
  const S = {
    '抒情慢歌 Ballad': (bpm < 90 ? 1.2 : bpm < 105 ? 0.4 : -0.6) + (perc < 0.08 ? 0.8 : 0) - hiAct * 2,
    '敬拜流行 Worship Pop': (bpm >= 65 && bpm <= 140 ? 0.6 : 0) + (dyn > 0.25 ? 0.6 : 0.1) + (key.mode === 'major' ? 0.3 : 0),
    '流行 Pop': (bpm >= 95 && bpm <= 130 ? 0.8 : 0) + (perc > 0.07 ? 0.3 : 0),
    '搖滾 Rock': (cen > 2200 ? 0.6 : 0) + (perc > 0.1 ? 0.5 : 0) + (bpm >= 105 ? 0.4 : 0) + hiAct * 1.5,
    '電子舞曲 EDM': (feel.kickEvery > 0.45 ? 0.9 : 0) + (lowRatio > 0.35 ? 0.5 : 0) + (bpm >= 118 && bpm <= 135 ? 0.5 : 0),
    '嘻哈／R&B': (bpm >= 70 && bpm <= 100 ? 0.5 : 0) + (lowRatio > 0.35 ? 0.5 : 0) + (perc > 0.09 ? 0.3 : 0),
    '爵士／搖擺 Swing': (swing > 1.2 ? 1.2 : 0),
    '華爾滋／三拍子': (meter === 3 ? 1.4 : 0),
  };
  const ranked = Object.entries(S).sort((a, b) => b[1] - a[1]);
  const total = ranked.reduce((s, [, v]) => s + Math.exp(v * 2), 0);
  const mood = (key.mode === 'major' ? '明亮' : '深沉') + '・' + (bpm < 85 ? '舒緩' : bpm < 120 ? '中板' : '有力');
  return { top: ranked.slice(0, 3).map(([k, v]) => ({ name: k, p: Math.round(100 * Math.exp(v * 2) / total) })), rhythm, mood,
           stats: { lowRatio: +lowRatio.toFixed(3), centroid: Math.round(cen), percussive: +perc.toFixed(3), hiHat: +hiAct.toFixed(3), dynamics: +dyn.toFixed(3), swing: +swing.toFixed(2) } };
}

// ---------- 主程式 ----------
export function analyze(x, sr, progress = () => {}) {
  const duration = x.length / sr;
  progress(0.02, '準備');
  const F = features(x, sr, progress);
  progress(0.6, '估算速度');
  const tempo = estimateTempo(F.onset, F.fps);
  progress(0.68, '追蹤拍點');
  const beats = trackBeats(F.onset, tempo.period, F.fps);
  // 用實際拍距中位數修正 BPM
  // 用拍點做線性回歸求平均拍距（比單一拍距中位數精準，不受 hop 量化影響）
  const mid = beats.slice(Math.floor(beats.length * 0.1), Math.ceil(beats.length * 0.9));
  let bpm;
  if (mid.length > 8) { const n = mid.length, mx = (n - 1) / 2, my = mean(mid); let sxy = 0, sxx = 0; mid.forEach((t, i) => { sxy += (i - mx) * (t - my); sxx += (i - mx) ** 2; }); bpm = Math.round(600 / (sxy / sxx)) / 10; }
  else { const ibi = []; for (let i = 1; i < beats.length; i++) ibi.push(beats[i] - beats[i - 1]); bpm = Math.round(600 / median(ibi)) / 10; }
  progress(0.75, '判斷拍號');
  const mt = meterAndDownbeats(F, beats);
  const feel = rhythmFeel(F, beats);
  const key = estimateKey(F);
  progress(0.82, '切分段落');
  const seg = segment(F, beats, mt.downbeats, mt.meter, duration);
  const genre = classify(F, { bpm }, mt.meter, feel, key, seg.barEnergy);
  // 波形縮圖與能量曲線（每 0.05 秒）
  const step = Math.max(1, Math.round(sr * 0.05)), peaks = [];
  for (let i = 0; i < x.length; i += step) { let m = 0; for (let j = i; j < Math.min(x.length, i + step); j++) m = Math.max(m, Math.abs(x[j])); peaks.push(+m.toFixed(3)); }
  const rmsS = smooth(F.rms, Math.round(F.fps * 0.5)); const rmax = Math.max(...rmsS, 1e-9);
  const energy = []; for (let t = 0; t < duration; t += 0.25) energy.push(+(rmsS[Math.min(F.nFrames - 1, Math.round(t * F.fps))] / rmax).toFixed(3));
  progress(1, '完成');
  return {
    duration, bpm, bpmAlts: tempo.alts, tempoConf: +tempo.conf.toFixed(2), beats: beats.map(t => +t.toFixed(3)),
    meter: mt.meter, downbeats: mt.downbeats.map(t => +t.toFixed(3)), bars: seg.bars.map(t => +t.toFixed(3)),
    feel: { swing: +feel.swingRatio.toFixed(2) }, key, genre, sections: seg.sections.map(s => ({ ...s, start: +s.start.toFixed(3), end: +s.end.toFixed(3), energy: +s.energy.toFixed(3) })),
    barEnergy: seg.barEnergy.map(v => +v.toFixed(3)), energy, energyStep: 0.25, peaks, peakStep: step / sr,
  };
}

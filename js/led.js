// LED 螢幕畫面：歌曲影片（跟播放同步）、匯入的 VJ 片段／圖片（循環）、內建跟拍動態畫面
import * as THREE from 'three';

export const LED_GENS = {
  'gen:glow':  '內建：光暈跟拍',
  'gen:bars':  '內建：色帶律動',
  'gen:sweep': '內建：流光',
  'gen:cross': '內建：十字架光暈',
};

function mkVideo(url, loop) {
  const v = document.createElement('video');
  v.src = url; v.muted = true; v.loop = loop; v.playsInline = true; v.preload = 'auto'; v.crossOrigin = 'anonymous';
  return v;
}
const hex2 = h => { const n = parseInt(h.slice(1), 16); return [n >> 16 & 255, n >> 8 & 255, n & 255]; };
const rgba = (c, a) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;

export class LedContent {
  constructor() {
    this.clips = new Map();      // id → { name, kind, url, el, tex }
    this.song = null;            // { url, el, tex }
    const c = this.canvas = document.createElement('canvas'); c.width = 640; c.height = 360;
    this.ctx = c.getContext('2d');
    this.canvasTex = new THREE.CanvasTexture(c); this.canvasTex.colorSpace = THREE.SRGBColorSpace;
    this.active = null;
  }
  setSongVideo(url) {
    if (this.song) { this.song.el.pause(); this.song.el.removeAttribute('src'); this.song.el.load(); this.song.tex.dispose(); }
    this.song = null;
    if (!url) return;
    const el = mkVideo(url, false), tex = new THREE.VideoTexture(el); tex.colorSpace = THREE.SRGBColorSpace;
    this.song = { url, el, tex };
  }
  hasSongVideo() { return !!this.song; }
  addClip(id, name, url, kind) {
    this.removeClip(id);
    let el, tex;
    if (kind === 'image') { el = new Image(); el.src = url; tex = new THREE.Texture(el); el.onload = () => { tex.needsUpdate = true; }; }
    else { el = mkVideo(url, true); tex = new THREE.VideoTexture(el); }
    tex.colorSpace = THREE.SRGBColorSpace;
    this.clips.set(id, { name, kind, url, el, tex });
  }
  removeClip(id) { const c = this.clips.get(id); if (!c) return; if (c.kind !== 'image') c.el.pause(); c.tex.dispose(); URL.revokeObjectURL(c.url); this.clips.delete(id); }
  resolve(src) {
    // 純音檔（沒有歌曲影片）時，自動＝不亮；指定的影片／片段不存在也不亮
    if (!src || src === 'auto') return this.song ? 'song' : 'none';
    if (src === 'song' && !this.song) return 'none';
    if (src.startsWith('clip:') && !this.clips.has(src.slice(5))) return 'none';
    return src;
  }
  // 每一格呼叫：回傳 { tex, aspect, color }
  frame(src, o) {
    const s = this.resolve(src);
    // 歌曲影片：一直跟著播放頭（就算現在沒顯示也同步，切回來不會跳）
    if (this.song) {
      const v = this.song.el;
      if (o.playing) { if (v.paused) v.play().catch(() => {}); if (Math.abs(v.currentTime - o.t) > 0.25) v.currentTime = o.t; }
      else { if (!v.paused) v.pause(); if (Math.abs(v.currentTime - o.t) > 0.04 && !v.seeking) v.currentTime = Math.min(o.t, (v.duration || 1e9) - 0.05); }
    }
    for (const [id, c] of this.clips) if (c.kind !== 'image') { const on = s === 'clip:' + id && o.playing; if (on && c.el.paused) c.el.play().catch(() => {}); if (!on && !c.el.paused) c.el.pause(); }
    this.active = s;
    if (s === 'none') return { tex: null, color: [0.01, 0.012, 0.02] };
    if (s === 'song') { const v = this.song.el; return { tex: this.song.tex, aspect: v.videoWidth ? v.videoWidth / v.videoHeight : 16 / 9 }; }
    if (s.startsWith('clip:')) {
      const c = this.clips.get(s.slice(5)), e = c.el;
      const w = c.kind === 'image' ? e.naturalWidth : e.videoWidth, h = c.kind === 'image' ? e.naturalHeight : e.videoHeight;
      return { tex: c.tex, aspect: w && h ? w / h : 16 / 9 };
    }
    this.draw(s, o); this.canvasTex.needsUpdate = true;
    return { tex: this.canvasTex, aspect: 16 / 9 };
  }
  // 內建動態畫面（o.colors：[主色, 副色, 點綴色] hex；o.beatPh：拍內位置 0..1；o.barPh：小節內；o.energy 0..1；o.t）
  draw(s, o) {
    const g = this.ctx, W = 640, H = 360;
    const [A, B, C] = (o.colors || ['#ffa020', '#ffd9a8', '#2257ff']).map(hex2);
    const e = Math.max(0.15, Math.min(1, o.energy ?? 0.5)), kick = Math.exp(-(o.beatPh ?? 0) * 5);
    g.globalCompositeOperation = 'source-over';
    g.fillStyle = '#000'; g.fillRect(0, 0, W, H);
    if (s === 'gen:glow') {
      const bg = g.createLinearGradient(0, 0, 0, H); bg.addColorStop(0, rgba(C, 0.25 * e)); bg.addColorStop(1, rgba(A, 0.12)); g.fillStyle = bg; g.fillRect(0, 0, W, H);
      g.globalCompositeOperation = 'lighter';
      const r = 90 + 150 * e + 70 * kick;
      for (const [x, col, k] of [[W * 0.5, A, 1], [W * 0.22, B, 0.6], [W * 0.78, B, 0.6]]) {
        const gr = g.createRadialGradient(x, H * 0.55, 0, x, H * 0.55, r * k);
        gr.addColorStop(0, rgba(col, 0.85 * (0.35 + 0.65 * kick))); gr.addColorStop(1, rgba(col, 0)); g.fillStyle = gr; g.fillRect(0, 0, W, H);
      }
    } else if (s === 'gen:bars') {
      const n = 16, bw = W / n;
      for (let i = 0; i < n; i++) {
        const ph = (o.t * 0.6 + i * 0.37) % 1, hgt = H * (0.15 + 0.75 * e * (0.5 + 0.5 * Math.sin(ph * Math.PI * 2)) * (0.6 + 0.4 * kick));
        const gr = g.createLinearGradient(0, H, 0, H - hgt); gr.addColorStop(0, rgba(i % 4 === 0 ? C : A, 0.95)); gr.addColorStop(1, rgba(B, 0.1));
        g.fillStyle = gr; g.fillRect(i * bw + 3, H - hgt, bw - 6, hgt);
      }
    } else if (s === 'gen:sweep') {
      g.globalCompositeOperation = 'lighter';
      const off = ((o.barPh ?? 0) * W * 0.5 + o.t * 40) % (W * 0.5);
      for (let k = -2; k < 4; k++) {
        const x = k * W * 0.5 + off, gr = g.createLinearGradient(x - 140, 0, x + 140, 0);
        gr.addColorStop(0, rgba(A, 0)); gr.addColorStop(0.5, rgba(k % 2 ? B : A, 0.55 + 0.35 * e)); gr.addColorStop(1, rgba(A, 0));
        g.save(); g.translate(W / 2, H / 2); g.rotate(-0.35); g.translate(-W / 2, -H / 2); g.fillStyle = gr; g.fillRect(x - 140, -H, 280, H * 3); g.restore();
      }
    } else if (s === 'gen:cross') {
      const bg = g.createRadialGradient(W / 2, H * 0.45, 10, W / 2, H * 0.45, W * 0.6); bg.addColorStop(0, rgba(B, 0.35 + 0.25 * e)); bg.addColorStop(1, rgba(A, 0.05));
      g.fillStyle = bg; g.fillRect(0, 0, W, H);
      g.globalCompositeOperation = 'lighter';
      const glow = 0.55 + 0.25 * kick * e;
      g.shadowColor = rgba([255, 255, 255], 0.9); g.shadowBlur = 30 + 30 * glow;
      g.fillStyle = rgba([255, 250, 240], glow); g.fillRect(W / 2 - 9, H * 0.16, 18, H * 0.66); g.fillRect(W / 2 - 70, H * 0.33, 140, 16);
      g.shadowBlur = 0;
    }
  }
}

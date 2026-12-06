// 時間軸：波形、能量、拍點／小節線、段落（可拖拉邊界）、播放頭、Cue 標記
import { TYPE_COLORS } from './library.js';

export class Timeline {
  constructor(canvas, scroller, cb) {
    this.c = canvas; this.sc = scroller; this.cb = cb; this.pps = 14; this.t = 0; this.project = null; this.cues = [];
    this.drag = null;
    canvas.addEventListener('pointerdown', e => this.down(e));
    window.addEventListener('pointermove', e => this.move(e));
    window.addEventListener('pointerup', () => this.up());
    canvas.addEventListener('dblclick', e => this.dbl(e));
    new ResizeObserver(() => this.layout()).observe(scroller);
  }
  setProject(p) { this.project = p; this.layout(); }
  setCues(cues) { this.cues = cues || []; this.draw(); }
  setZoom(pps) {
    const center = (this.sc.scrollLeft + this.sc.clientWidth / 2) / this.pps;
    this.pps = pps; this.layout();
    this.sc.scrollLeft = center * pps - this.sc.clientWidth / 2;
  }
  layout() {
    const dur = this.project?.song?.duration || 0;
    const w = Math.max(this.sc.clientWidth, Math.ceil(dur * this.pps) + 40), h = this.sc.clientHeight - 2;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this.c.width = w * dpr; this.c.height = h * dpr; this.c.style.width = w + 'px'; this.c.style.height = h + 'px';
    this.W = w; this.H = h; this.dpr = dpr; this.draw();
  }
  X(t) { return 20 + t * this.pps; }
  T(x) { return (x - 20) / this.pps; }
  setTime(t, follow) {
    this.t = t; this.draw();
    if (follow) { const x = this.X(t), l = this.sc.scrollLeft, w = this.sc.clientWidth; if (x < l + 40 || x > l + w - 80) this.sc.scrollLeft = x - w * 0.25; }
  }
  zones() { const H = this.H; return { ruler: [0, 16], sec: [16, 50], wave: [52, H - 14], cue: [H - 14, H] }; }
  draw() {
    const g = this.c.getContext('2d'), p = this.project; if (!g) return;
    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    g.fillStyle = '#0b0c10'; g.fillRect(0, 0, this.W, this.H);
    if (!p?.song?.duration) { g.fillStyle = '#6b7180'; g.font = '13px "Noto Sans TC"'; g.fillText('載入歌曲後，這裡會顯示波形、拍點與段落', 20, this.H / 2); return; }
    const s = p.song, Z = this.zones(), x0 = this.sc.scrollLeft - 50, x1 = x0 + this.sc.clientWidth + 100;
    // 段落底色
    p.sections.forEach((sec, i) => {
      const a = this.X(sec.start), b = this.X(sec.end); if (b < x0 || a > x1) return;
      const col = TYPE_COLORS[sec.type] || '#777';
      g.fillStyle = col + '22'; g.fillRect(a, Z.wave[0], b - a, Z.wave[1] - Z.wave[0]);
      g.fillStyle = i === this.cb.selected() ? col : col + 'bb';
      g.beginPath(); g.roundRect(a + 1, Z.sec[0] + 2, b - a - 2, Z.sec[1] - Z.sec[0] - 4, 5); g.fill();
      if (i === this.cb.selected()) { g.strokeStyle = '#fff'; g.lineWidth = 2; g.stroke(); }
      g.save(); g.beginPath(); g.rect(a + 4, Z.sec[0], b - a - 8, Z.sec[1] - Z.sec[0]); g.clip();
      g.fillStyle = '#fff'; g.font = '600 12.5px "Noto Sans TC"'; g.fillText(sec.label, a + 7, Z.sec[0] + 15);
      g.fillStyle = '#ffffffaa'; g.font = '10.5px "JetBrains Mono"'; g.fillText(`${sec.bars ?? ''}小節`, a + 7, Z.sec[0] + 28);
      // 已設定燈光的小點
      const on = Object.values(sec.look || {}).filter(l => l.on).length;
      if (on) { g.fillStyle = '#ffd36b'; for (let k = 0; k < Math.min(on, 8); k++) { g.beginPath(); g.arc(b - 10 - k * 7, Z.sec[0] + 26, 2.4, 0, 7); g.fill(); } }
      g.restore();
    });
    // 小節／拍
    const beats = s.beats || [], bars = new Set((s.bars || []).map(t => t.toFixed(2)));
    const showBeats = this.pps * (60 / (s.bpm || 120)) > 6;
    for (const bt of beats) {
      const x = this.X(bt); if (x < x0 || x > x1) continue;
      const isBar = bars.has(bt.toFixed(2));
      if (!isBar && !showBeats) continue;
      g.fillStyle = isBar ? '#3a4152' : '#1f232d'; g.fillRect(Math.round(x), Z.wave[0], 1, Z.wave[1] - Z.wave[0]);
    }
    // 尺標
    g.fillStyle = '#6b7180'; g.font = '10.5px "JetBrains Mono"';
    const step = this.pps > 40 ? 1 : this.pps > 15 ? 5 : this.pps > 7 ? 10 : 30;
    for (let t = 0; t <= s.duration; t += step) { const x = this.X(t); if (x < x0 || x > x1) continue; g.fillRect(x, 10, 1, 6); g.fillText(`${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`, x + 3, 10); }
    // 波形
    const pk = s.peaks || [], ps = s.peakStep || 0.05, mid = (Z.wave[0] + Z.wave[1]) / 2, amp = (Z.wave[1] - Z.wave[0]) / 2 - 2;
    g.fillStyle = '#5d6a86';
    const pxPer = this.pps * ps;
    for (let x = Math.max(20, x0); x < Math.min(this.X(s.duration), x1); x++) {
      const i0 = Math.floor(this.T(x) / ps), i1 = Math.max(i0 + 1, Math.floor(this.T(x + 1) / ps));
      let m = 0; for (let i = i0; i < i1 && i < pk.length; i++) m = Math.max(m, pk[i]);
      const hh = Math.max(0.5, Math.pow(m, 0.8) * amp);
      g.fillRect(x, mid - hh, 1, hh * 2);
    }
    // 能量曲線
    const en = s.energy || [], es = s.energyStep || 0.25;
    g.strokeStyle = '#ffb020cc'; g.lineWidth = 1.5; g.beginPath();
    en.forEach((v, i) => { const x = this.X(i * es); if (x < x0 || x > x1) return; const y = Z.wave[1] - v * (Z.wave[1] - Z.wave[0] - 6); i ? g.lineTo(x, y) : g.moveTo(x, y); });
    g.stroke();
    // Cue 標記
    for (const c of this.cues) {
      const x = this.X(c.t); if (x < x0 || x > x1) continue;
      const main = c.kind === 'main' || c.kind === 'end';
      g.fillStyle = main ? '#ffb020' : '#8a90a0';
      g.fillRect(x, Z.cue[0], 1, Z.cue[1] - Z.cue[0]);
      g.font = '9.5px "JetBrains Mono"'; g.fillText(String(c.no), x + 2, Z.cue[1] - 3);
    }
    // 播放頭
    const px = this.X(this.t); g.fillStyle = '#fff'; g.fillRect(px - 0.5, 0, 1.5, this.H);
    g.beginPath(); g.moveTo(px - 5, 0); g.lineTo(px + 5, 0); g.lineTo(px, 7); g.fill();
  }
  hit(e) {
    const r = this.c.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top, Z = this.zones();
    const p = this.project; if (!p?.sections) return { x, y };
    let edge = -1;
    if (y >= Z.sec[0] && y <= Z.sec[1]) p.sections.forEach((s, i) => { if (i > 0 && Math.abs(this.X(s.start) - x) < 6) edge = i; });
    const t = this.T(x), sec = p.sections.findIndex(s => t >= s.start && t < s.end);
    return { x, y, t, edge, sec, inSec: y >= Z.sec[0] && y <= Z.sec[1] };
  }
  down(e) {
    const h = this.hit(e); if (h.t == null) return;
    if (h.edge > 0) { this.drag = { edge: h.edge }; this.c.setPointerCapture?.(e.pointerId); return; }
    if (h.inSec && h.sec >= 0) this.cb.select(h.sec);
    else { this.cb.seek(Math.max(0, h.t)); this.drag = { seek: true }; }
  }
  move(e) {
    if (!this.drag) { const h = this.hit(e); this.c.style.cursor = h.edge > 0 ? 'ew-resize' : 'pointer'; return; }
    const r = this.c.getBoundingClientRect(), t = this.T(e.clientX - r.left);
    if (this.drag.seek) { this.cb.seek(Math.max(0, Math.min(this.project.song.duration, t))); return; }
    const i = this.drag.edge, secs = this.project.sections, s = this.project.song;
    const grid = e.altKey ? s.beats : (s.bars?.length ? s.bars : s.beats);
    let best = t, bd = 1e9; for (const g of grid || []) { const d = Math.abs(g - t); if (d < bd) { bd = d; best = g; } }
    const lo = secs[i - 1].start + 0.5, hi = secs[i].end - 0.5;
    best = Math.max(lo, Math.min(hi, best));
    secs[i - 1].end = best; secs[i].start = best; this.drag.moved = true;
    this.draw();
  }
  up() { if (this.drag?.moved) this.cb.changed(); this.drag = null; }
  dbl(e) { const h = this.hit(e); if (h.inSec && h.sec >= 0) this.cb.seek(this.project.sections[h.sec].start); }
}

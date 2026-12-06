import fs from 'fs';
import { analyze } from '../js/dsp.js';
function readWav(p) {
  const b = fs.readFileSync(p); let o = 12, fmt, data;
  while (o < b.length) { const id = b.toString('ascii', o, o + 4), sz = b.readUInt32LE(o + 4);
    if (id === 'fmt ') fmt = { af: b.readUInt16LE(o + 8), ch: b.readUInt16LE(o + 10), sr: b.readUInt32LE(o + 12), bits: b.readUInt16LE(o + 22) };
    if (id === 'data') data = b.subarray(o + 8, o + 8 + sz); o += 8 + sz + (sz & 1); }
  const n = data.length / (fmt.bits / 8) / fmt.ch, x = new Float32Array(n);
  for (let i = 0; i < n; i++) { let s = 0; for (let c = 0; c < fmt.ch; c++) { const k = (i * fmt.ch + c) * fmt.bits / 8;
    s += fmt.bits === 16 ? data.readInt16LE(k) / 32768 : fmt.bits === 32 ? (fmt.af === 3 ? data.readFloatLE(k) : data.readInt32LE(k) / 2147483648) : data.readIntLE(k, 3) / 8388608; } x[i] = s / fmt.ch; }
  return { x, sr: fmt.sr };
}
function down(x, sr) { const f = Math.max(1, Math.round(sr / 22050)); if (f === 1) return { x, sr }; const y = new Float32Array(Math.floor(x.length / f)); for (let i = 0; i < y.length; i++) { let s = 0; for (let j = 0; j < f; j++) s += x[i * f + j]; y[i] = s / f; } return { x: y, sr: sr / f }; }
const mmss = t => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`;
for (const p of process.argv.slice(2)) {
  const w = readWav(p); const d = down(w.x, w.sr); const t0 = Date.now();
  const r = analyze(d.x, d.sr);
  console.log(`\n== ${p.split('/').slice(-2).join('/')}  ${mmss(r.duration)}  ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  console.log(`BPM ${r.bpm} (alts ${r.bpmAlts}) conf ${r.tempoConf} | ${r.meter}/4 | ${r.key.name} | ${r.genre.rhythm.join('、')} | ${r.genre.top.map(g => g.name + ' ' + g.p + '%').join(' / ')} | ${r.genre.mood}`);
  console.log('  stats', JSON.stringify(r.genre.stats));
  console.log('  ' + r.sections.map(s => `${mmss(s.start)} ${s.label}(${s.bars}小節,c${s.cluster},e${s.energy.toFixed(2)})`).join('\n  '));
}

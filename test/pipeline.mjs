import fs from 'fs';
import { analyze } from '../js/dsp.js';
import { DEFAULT_RIG } from '../js/library.js';
import { ensureLook, compile } from '../js/engine.js';
import { suggestAll, autoPalette, checkRules } from '../js/design.js';
import { pluginFiles } from '../js/export.js';
const raw = fs.readFileSync(process.argv[2]); // 16-bit wav quick reader
let o = 12, fmt, data; while (o < raw.length) { const id = raw.toString('ascii', o, o + 4), sz = raw.readUInt32LE(o + 4); if (id === 'fmt ') fmt = { ch: raw.readUInt16LE(o + 10), sr: raw.readUInt32LE(o + 12) }; if (id === 'data') data = raw.subarray(o + 8, o + 8 + sz); o += 8 + sz + (sz & 1); }
const n = data.length / 2 / fmt.ch, f = Math.round(fmt.sr / 22050), x = new Float32Array(Math.floor(n / f));
for (let i = 0; i < x.length; i++) { let s = 0; for (let j = 0; j < f; j++) for (let c = 0; c < fmt.ch; c++) s += data.readInt16LE(((i * f + j) * fmt.ch + c) * 2) / 32768; x[i] = s / f / fmt.ch; }
const res = analyze(x, fmt.sr / f);
const p = { song: { ...res, name: 'test' }, rig: JSON.parse(JSON.stringify(DEFAULT_RIG)), mapping: { colors: { amber: '4.2' }, positions: { center: '2.1', skyFan: '2.9' }, effects: {} }, stage: { ledWall: true },
  sections: res.sections.map((s, i) => ({ id: 's' + i, ...s })), export: { seq: 101, name: '讓我 測試', trig: 'time' } };
p.palette = autoPalette(p.song); p.sections[0].start = 0; p.sections.forEach(s => ensureLook(s, p.rig)); suggestAll(p);
const c = compile(p);
console.log('cues', c.cues.length, c.cues.map(q => `${q.no}${q.kind !== 'main' ? '(' + q.kind + ')' : ''}@${q.t.toFixed(1)}`).join(' '));
const r = checkRules(p, c); console.log('rules', r.length); r.slice(0, 12).forEach(x => console.log(' ', x.level, x.t.toFixed(1), x.msg));
const pf = pluginFiles(p); fs.writeFileSync(process.argv[3] + '/' + pf.base + '.lua', pf.lua); fs.writeFileSync(process.argv[3] + '/' + pf.base + '.xml', pf.xml);
console.log('notes', pf.notes); console.log(pf.cues[3].cmds.join('\n'));

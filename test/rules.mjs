import { DEFAULT_RIG } from '../js/library.js';
import { ensureLook } from '../js/engine.js';
import { checkRules } from '../js/design.js';
const beats = []; for (let t = 0.5; t < 60; t += 0.5) beats.push(t);
const p = { song: { duration: 60, bpm: 120, meter: 4, beats, bars: beats.filter((_, i) => i % 4 === 0), energy: Array(240).fill(0.5), energyStep: 0.25 },
  rig: JSON.parse(JSON.stringify(DEFAULT_RIG)), mapping: {}, stage: { ledWall: true },
  sections: [{ start: 0, end: 20, label: 'A', type: '主歌' }, { start: 20, end: 40, label: 'B', type: '副歌' }, { start: 40, end: 60, label: 'C', type: '尾奏' }] };
p.sections.forEach(s => ensureLook(s, p.rig));
const L = k => p.sections[k].look;
// A：開頭全暗 5 秒以後才亮（用第二段才亮） B：面光 Wash 在前緣 + 上下擺 100、地排 Beam 天空、後排 Spot 舞台；C：地排 Beam 舞台交叉不行(地面)→改後排 Spot 天空 = 亮著跨族群
L(1).g4 = { ...L(1).g4, on: true, dim: 80, color: 'magenta', pos: 'stageEdge', fx: { type: 'tiltSway', rate: 4, phase: 'sync', size: 100 } };
L(1).g1 = { ...L(1).g1, on: true, dim: 80, pos: 'center', color: 'red' };
L(2).g1 = { ...L(2).g1, on: true, dim: 80, pos: 'skyFan', color: 'blue' };
p.sections[2].trans = { fadeBeats: 2, posMode: 'live' };
['red', 'blue', 'green', 'magenta', 'cyan'].forEach((c, i) => { const g = ['g2', 'g3', 'g5', 'g1', 'g4'][i]; if (g !== 'g1' && g !== 'g4') L(1)[g] = { ...L(1)[g], on: true, dim: 60, color: c }; });
for (const r of checkRules(p)) console.log(r.level.padEnd(5), r.t.toFixed(1).padStart(5), r.msg);

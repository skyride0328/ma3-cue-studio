import { analyze } from './dsp.js';
self.onmessage = e => {
  const m = e.data;
  if (m.type !== 'analyze') return;
  try {
    const result = analyze(m.x, m.sr, (p, text) => self.postMessage({ type: 'progress', p, text }));
    self.postMessage({ type: 'done', result });
  } catch (err) { self.postMessage({ type: 'error', error: String(err && err.message || err) }); }
};

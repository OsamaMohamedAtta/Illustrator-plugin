const test = require('node:test'), assert = require('node:assert');
const { poly, nest } = require('./helpers.js');
const S = require('../extension/js/samples.js');

test('random jagged shapes never overlap at odd angles', () => {
  let s = 12345;
  const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
  for (let run = 0; run < 12; run++) {
    const items = [];
    for (let i = 0; i < 12; i++) {
      const n = 3 + Math.floor(rnd() * 14), pts = [];
      for (let k = 0; k < n; k++) { const a = 2 * Math.PI * k / n, r = 10 + rnd() * 40; pts.push([i * 200 + r * Math.cos(a), r * Math.sin(a)]); }
      items.push(poly(pts));
    }
    const spacing = [0, 1.5, 4][run % 3], step = run % 2 ? 15 : 45;
    const r = nest(items, { spacing, margin: 3, rotations: Array.from({ length: 360 / step }, (_, i) => i * step), sheet: { width: 260, height: 300, roll: run % 4 < 2 } }, 700, run);
    assert.ok(r.check.ok, `run ${run}: ` + r.check.problems.slice(0, 2).join(' | '));
    assert.strictEqual(r.result.placements.length, 12);
  }
});

test('sample jobs reach a professional yield', () => {
  const a = nest(S.garment(), { spacing: 5, margin: 5, rotations: [0, 180], sheet: { width: 1100, roll: true } }, 6000);
  assert.ok(a.check.ok, a.check.problems[0]);
  assert.ok(a.result.stats.utilization > 0.66, 'garment ' + a.result.stats.utilization);
  const b = nest(S.parts(), { spacing: 2, margin: 5, sheet: { width: 270, roll: true } }, 6000);
  assert.ok(b.check.ok, b.check.problems[0]);
  assert.ok(b.result.stats.utilization > 0.64, 'parts ' + b.result.stats.utilization);
});

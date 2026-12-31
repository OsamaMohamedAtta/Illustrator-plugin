const test = require('node:test'), assert = require('node:assert');
const { G, E, V, poly, rect, nest } = require('./helpers.js');
const S = require('../extension/js/samples.js');

const good = (r) => assert.ok(r.check.ok, r.check.problems.slice(0, 3).join(' | '));

test('rectangles tile a sheet perfectly with exact dimensions', () => {
  const r = nest([rect(0, 0, 100, 50)], { qty: 20, sheet: { width: 200, height: 500 } }, 300);
  good(r);
  assert.strictEqual(r.result.sheets.length, 1);
  assert.ok(Math.abs(r.result.stats.usedLength - 500) < 0.01, String(r.result.stats.usedLength));
  assert.ok(r.result.stats.utilization > 0.9999);
});

test('spacing and margin are respected exactly, not approximately', () => {
  const r = nest([rect(0, 0, 97.3, 41.7)], { qty: 4, spacing: 3.2, margin: 7.5, rotations: [0], sheet: { width: 2 * 97.3 + 3.2 + 15, roll: true } }, 200);
  good(r);
  assert.ok(Math.abs(r.check.minGap - 3.2) < 0.005, 'gap ' + r.check.minGap);
  assert.ok(Math.abs(r.check.minMargin - 7.5) < 0.005);
  assert.ok(Math.abs(r.result.stats.usedLength - (2 * 41.7 + 3.2 + 15)) < 0.01);
});

test('every direction and start corner gives a valid layout at the right edge', () => {
  for (const direction of ['vertical', 'horizontal']) for (const corner of ['tl', 'tr', 'bl', 'br']) for (const mode of ['outline', 'rectangle', 'rows']) {
    const r = nest(S.parts().slice(0, 17), { direction, corner, mode, spacing: 2, margin: 5, sheet: { width: 300, height: 300 } }, 60);
    const name = [direction, corner, mode].join(' ');
    assert.ok(r.check.ok, name + ': ' + r.check.problems[0]);
    assert.strictEqual(r.result.placements.length, 17, name);
    const bbs = r.result.placements.map((p) => G.shapesBBox(V.place(r.pieces[p.piece].shapes, p)));
    const l = Math.min(...bbs.map((b) => b[0])), t = Math.min(...bbs.map((b) => b[1]));
    const rt = 300 - Math.max(...bbs.map((b) => b[2])), bt = 300 - Math.max(...bbs.map((b) => b[3]));
    assert.ok(Math.abs((corner[1] === 'l' ? l : rt) - 5) < 0.1 && Math.abs((corner[0] === 't' ? t : bt) - 5) < 0.1, name + ' does not start at its corner');
  }
});

test('interlocks concave outlines', () => {
  const L = poly([[0, 0], [20, 0], [20, 40], [60, 40], [60, 60], [0, 60]]);
  const r = nest([L], { qty: 2, sheet: { width: 85, roll: true } }, 300);
  good(r);
  assert.ok(r.result.stats.usedLength < 80.5, String(r.result.stats.usedLength));
});

test('uses holes only when allowed', () => {
  const ring = { paths: [rect(0, 0, 100, 100).paths[0], rect(20, 20, 60, 60).paths[0]] };
  const items = [ring, rect(200, 0, 50, 50)], o = { spacing: 2, sheet: { width: 100, roll: true } };
  const inside = nest(items, o, 200);
  good(inside);
  assert.ok(inside.result.stats.usedLength < 100.1);
  const outside = nest(items, { ...o, build: { useHoles: false } }, 200);
  good(outside);
  assert.ok(outside.result.stats.usedLength > 151);
});

test('overflows to more sheets and reports pieces that can never fit', () => {
  const r = nest([rect(0, 0, 90, 90), rect(200, 0, 700, 20)], { qty: [5, 1], sheet: { width: 200, height: 200 } }, 200);
  good(r);
  assert.strictEqual(r.result.sheets.length, 2);
  assert.deepStrictEqual(r.result.unplaced.map((u) => u.piece), [1]);
  assert.strictEqual(r.result.placements.length, 5);
});

test('per-piece rotation lock and rotation sets are honoured', () => {
  const { pieces } = G.buildPieces(S.garment(), {});
  pieces.forEach((p, i) => { p.qty = 1; p.rotations = i % 2 ? [0] : null; });
  const ctx = E.prepare({ sheet: { width: 1100, roll: true }, margin: 5, spacing: 5, rotations: [0, 180], mode: 'outline', direction: 'vertical', corner: 'tl', pieces });
  const s = E.createSearch(ctx, 1); s.run(600);
  const d = E.decode(ctx, s.best);
  assert.ok(d.placements.every((p) => (p.piece % 2 ? p.deg === 0 : p.deg === 0 || p.deg === 180)));
});

test('artwork, notches and overlapping layers are joined; touching pieces are not', () => {
  const notch = { paths: [{ c: false, sw: 0, p: [50, 0, 50, 0, 50, 0, 50, 5, 50, 5, 50, 5] }] };
  const items = [rect(0, 0, 100, 100), rect(5, 5, 90, 90), notch, rect(100, 0, 50, 50)];
  assert.deepStrictEqual(G.buildPieces(items, {}).pieces.map((p) => p.items), [[0, 1, 2], [3]]);
  // Without joining, a lone notch line has no area: it is reported, not nested.
  const split = G.buildPieces(items, { detect: 'each' });
  assert.strictEqual(split.pieces.length, 3);
  assert.deepStrictEqual(split.skipped, [2]);
});

test('convex partition covers exactly the original area', () => {
  G.buildPieces(S.garment().concat(S.parts()), {}).pieces.forEach((p) => {
    const parts = p.shapes.flatMap(E.convexParts);
    const a = parts.reduce((n, q) => n + Math.abs(G.ringArea(q)), 0);
    assert.ok(Math.abs(a - p.area) < 1e-3 * p.area);
    parts.forEach((q) => q.forEach((_, i) => {
      const [a1, b, c] = [q[i], q[(i + 1) % q.length], q[(i + 2) % q.length]];
      assert.ok((b[0] - a1[0]) * (c[1] - a1[1]) - (b[1] - a1[1]) * (c[0] - a1[0]) >= -1e-6);
    }));
  });
});

test('the checker itself detects bad layouts', () => {
  const { pieces } = G.buildPieces([rect(0, 0, 10, 10), rect(50, 0, 4, 4)], {});
  const lay = (tx, ty) => ({ sheets: [{ width: 100, height: 100 }], placements: [{ piece: 0, sheet: 0, deg: 0, tx: 0, ty: 0 }, { piece: 1, sheet: 0, deg: 0, tx, ty }] });
  assert.ok(!V.verify(pieces, lay(-47, 3), 0, 0).ok, 'contained piece');
  assert.ok(!V.verify(pieces, lay(-39, 0), 2, 0).ok, 'too close');
  assert.ok(V.verify(pieces, lay(-38, 0), 2, 0).ok);
  assert.ok(!V.verify(pieces, lay(60, 0), 0, 0).ok, 'outside');
});

/* A garment piece as Illustrator delivers it: one group with a panel, a number and a strip. */
const garment = (x, y, w, h) => ({ group: true, elements: [rect(x + 10, y + 10, 20, 20), rect(x, y, w, h), rect(x + w - 5, y, 25, h)] });
const lists = (items, detect) => G.buildPieces(items, { detect }).pieces.map((p) => p.items);

test('grouped pieces pushed over each other stay separate', () => {
  // As in the reported video: shorts, body and two sleeves overlapping in one heap.
  const heap = [garment(500, 200, 390, 390), garment(560, 260, 390, 390), garment(0, 0, 790, 650), garment(600, 0, 465, 634)];
  assert.strictEqual(lists(heap).length, 4);
  assert.strictEqual(lists(heap, 'touch').length, 1);
  // Even when a small piece lies completely on a large one.
  assert.strictEqual(lists([garment(200, 200, 300, 300), garment(0, 0, 790, 650)]).length, 2);
  // Ungrouped outlines that partly overlap.
  assert.strictEqual(lists([rect(0, 0, 100, 100), rect(60, 60, 100, 100)]).length, 2);
});

test('a logo goes with the piece under it and never bridges two pieces', () => {
  const logo = rect(110, 110, 20, 20);
  assert.deepStrictEqual(lists([rect(0, 0, 200, 200), logo, rect(100, 100, 210, 210)]), [[0], [1, 2]]);
  assert.deepStrictEqual(lists([logo, rect(0, 0, 200, 200), rect(100, 100, 210, 210)]), [[0, 1], [2]]);
});

test('layers of one piece are joined when grouped per layer', () => {
  const g = (r) => ({ group: true, elements: [r] });
  assert.strictEqual(lists([g(rect(48, 48, 10, 10)), g(rect(5, 5, 190, 190)), g(rect(0, 0, 200, 200))]).length, 1);
});

test('one selected group: a piece, or a container of pieces', () => {
  const strip = [rect(0, 0, 100, 100), rect(100, 0, 20, 100), rect(10, 10, 5, 5)];
  assert.strictEqual(G.isContainer(strip), false);
  assert.strictEqual(G.isContainer(strip.concat(rect(200, 0, 50, 50))), true);
});

const boxes = (r) => r.result.placements.map((p) => ({ sheet: p.sheet, b: G.shapesBBox(V.place(r.pieces[p.piece].shapes, p)) }));
/* Rows are tidy when every piece starts exactly on its row's line and rows never intersect. */
function rowLines(r) {
  const rows = new Map();
  boxes(r).forEach(({ sheet, b }) => {
    const k = sheet + ':' + b[1].toFixed(2), o = rows.get(k) || { sheet, top: b[1], bottom: b[3] };
    o.bottom = Math.max(o.bottom, b[3]); rows.set(k, o);
  });
  const list = [...rows.values()].sort((a, b) => a.sheet - b.sheet || a.top - b.top);
  list.forEach((o, i) => { if (i && list[i - 1].sheet === o.sheet) assert.ok(o.top >= list[i - 1].bottom + r.job.spacing - 0.01, 'rows intersect'); });
  return list;
}

test('rows: finds a better split than simply filling tallest first', () => {
  // Tallest first gives rows 60+60 | 50+30 | 30+20...; the best split pairs them to full width.
  const items = [rect(0, 0, 60, 50), rect(0, 100, 50, 48), rect(0, 200, 50, 20), rect(0, 300, 40, 49), rect(0, 400, 100, 10)];
  const r = nest(items, { mode: 'rows', rotations: [0], sheet: { width: 100, roll: true } }, 500);
  good(r);
  rowLines(r);
  assert.ok(Math.abs(r.result.stats.usedLength - 108) < 0.01, String(r.result.stats.usedLength));
});

test('rows: the reported seven shapes, with and without quarter turns, on sheets too', () => {
  const sizes = [[58.1, 53.3], [170.2, 161.8], [56.8, 46.4], [103.6, 46.4], [158.2, 184.3], [314.5, 77.4], [90.5, 90.5]];
  const items = sizes.map(([w, h], i) => rect(i * 400, 0, w, h));
  const o = { mode: 'rows', spacing: 10, margin: 10, trim: true, sheet: { width: 580, height: 987.74 } };
  const half = nest(items, { ...o, rotations: [0, 180] }, 400), turned = nest(items, o, 400);
  for (const r of [half, turned]) { good(r); rowLines(r); assert.strictEqual(r.result.placements.length, 7); }
  assert.ok(half.result.stats.usedLength <= 291.71 && turned.result.stats.usedLength <= half.result.stats.usedLength + 0.01);
  const many = nest(items, { ...o, qty: 9 }, 500);
  good(many);
  assert.strictEqual(many.result.placements.length, 63);
  assert.ok(many.result.sheets.length > 1);
  rowLines(many);
});

test('rows: keeps searching, then stops by itself', () => {
  const t = Date.now(), r = nest([rect(0, 0, 60, 50), rect(0, 100, 50, 48)], { mode: 'rows' }, 8000);
  good(r);
  assert.ok(Date.now() - t > 1500 && Date.now() - t < 6000);
});

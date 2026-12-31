const G = require('../extension/js/geometry.js'), E = require('../extension/js/engine.js'), V = require('../extension/js/verify.js');
const poly = (pts) => ({ paths: [{ c: true, sw: 0, p: pts.flatMap((q) => [...q, ...q, ...q]) }] });
const rect = (x, y, w, h) => poly([[x, y], [x + w, y], [x + w, y + h], [x, y + h]]);
function nest(items, opts = {}, ms = 400, seed = 0) {
  const { pieces } = G.buildPieces(items, opts.build);
  pieces.forEach((p, i) => { p.qty = opts.qty ? (opts.qty[i] ?? opts.qty) : 1; });
  const job = { sheet: { width: 500, height: 500, roll: true }, margin: 0, spacing: 0, rotations: [0, 90, 180, 270], mode: 'outline', direction: 'vertical', corner: 'tl', ...opts, pieces };
  const ctx = E.prepare(job), s = E.createSearch(ctx, seed), end = Date.now() + ms;
  do s.run(100); while (!s.done && Date.now() < end);
  const result = E.decode(ctx, s.best, opts.trim);
  return { result, pieces, job, check: V.verify(pieces, result, job.spacing, job.margin) };
}
module.exports = { G, E, V, poly, rect, nest };

/* Runs the real host.jsx against a small simulation of Illustrator's object model.
   The simulation uses arbitrary transform origins and cross-document shifts on purpose.
   It proves the coordinate maths, not Illustrator's own behaviour. */
const test = require('node:test'), assert = require('node:assert'), fs = require('fs'), path = require('path'), vm = require('vm');
const { G, E, V } = require('./helpers.js');
const S = require('../extension/js/samples.js');
const K = 25.4 / 72;

function makeApp({ origin = [37, -512], shift = [-310, 95], reversed = false, canvas = 8000 } = {}) {
  let uid = 0;
  const list = (a = []) => Object.assign(a, { getByName(n) { const x = a.find((l) => l.name === n); if (!x) throw new Error('no such element'); return x; } });
  class Item {
    constructor(type, layer, parent) { Object.assign(this, { typename: type, layer, parent: parent || layer, name: '', uuid: 'u' + ++uid, selected: false }); }
    pts() { return this.pathPoints || this.children().flatMap((c) => c.pts()); }
    children() { return this.pathItems || this.pageItems || []; }
    get geometricBounds() { const p = this.pts().map((q) => q.anchor); return [Math.min(...p.map((q) => q[0])), Math.max(...p.map((q) => q[1])), Math.max(...p.map((q) => q[0])), Math.min(...p.map((q) => q[1]))]; }
    map(f) { this.pts().forEach((q) => { for (const k of ['anchor', 'leftDirection', 'rightDirection']) q[k] = f(q[k]); }); }
    transform(m, ...a) {
      assert.strictEqual(a[5], 'DOCORIGIN');
      this.map(([x, y]) => [origin[0] + (x - origin[0]) * m.c - (y - origin[1]) * m.s, origin[1] + (x - origin[0]) * m.s + (y - origin[1]) * m.c]);
    }
    translate(dx, dy) { this.map(([x, y]) => [x + dx, y + dy]); }
    remove() { for (const l of [this.layer.pageItems]) { const i = l.indexOf(this); if (i >= 0) l.splice(i, 1); } this.gone = true; }
    clone(layer) {
      const c = new Item(this.typename, layer); c.name = this.name; c.closed = this.closed; c.src = this.src || this;
      if (this.pathPoints) c.pathPoints = this.pathPoints.map((q) => ({ anchor: [...q.anchor], leftDirection: [...q.leftDirection], rightDirection: [...q.rightDirection] }));
      if (this.pathItems) c.pathItems = this.pathItems.map((p) => p.clone(layer));
      if (this.pageItems) c.pageItems = this.pageItems.map((p) => p.clone(layer));
      return c;
    }
    duplicate(layer) {
      const c = this.clone(layer || this.layer);
      if (layer && layer.doc !== this.layer.doc) c.translate(...shift);
      c.layer.pageItems.push(c); return c;
    }
  }
  function layer(doc, name) {
    const l = { name, doc, typename: 'Layer', pageItems: [], layers: list(), remove() { doc.layers.splice(doc.layers.indexOf(l), 1); } };
    l.pathItems = { add() { const p = new Item('PathItem', l); p.setEntirePath = (a) => { p.pathPoints = a.map((q) => ({ anchor: q, leftDirection: q, rightDirection: q })); }; l.pageItems.push(p); return p; } };
    l.textFrames = { add() { const t = { contents: '', width: 5, height: 5, textRange: { characterAttributes: {}, paragraphAttributes: {} } }; (l.texts = l.texts || []).push(t); return t; } };
    return l;
  }
  function document(name, w, h) {
    const d = { name, documentColorSpace: 'CMYK', selection: null, layers: list(), scaleFactor: 1 };
    d.layers.add = () => { const l = layer(d, 'Layer ' + (d.layers.length + 1)); d.layers.unshift(l); return l; };
    d.layers.add();
    let active = 0;
    d.artboards = Object.assign([{ artboardRect: [12, 700, 12 + w, 700 - h] }], {
      getActiveArtboardIndex: () => active, setActiveArtboardIndex: (i) => { active = i; },
      add: (r) => { if (r.some((v) => Math.abs(v) > canvas)) throw new Error('outside canvas'); d.artboards.push({ artboardRect: r }); }, remove: (i) => d.artboards.splice(i, 1)
    });
    d.getPageItemFromUuid = (u) => { for (const l of d.layers) for (const i of l.pageItems) if (i.uuid === u) return i; throw new Error('none'); };
    d.close = () => { app.documents.splice(app.documents.indexOf(d), 1); };
    return d;
  }
  const app = {
    coordinateSystem: 'AB', documents: [], redraw() {},
    getRotationMatrix: (a) => { const r = (reversed ? -a : a) * Math.PI / 180; return { c: Math.cos(r), s: Math.sin(r) }; }
  };
  app.documents.add = (cs, w, h) => { const d = document('Untitled', w, h); app.documents.push(d); app.activeDocument = d; return d; };
  app.activeDocument = document('art.ai', 800, 600);
  app.documents.push(app.activeDocument);
  const ctx = vm.createContext({ $: { global: {} }, app, CoordinateSystem: { DOCUMENTCOORDINATESYSTEM: 'DOC' }, Transformation: { DOCUMENTORIGIN: 'DOCORIGIN' }, ElementPlacement: {}, Justification: {}, SaveOptions: {} });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../extension/jsx/host.jsx'), 'utf8'), ctx);
  const add = (item, i, onLayer) => {
    const conv = (p) => { const o = new Item('PathItem', onLayer); o.closed = p.c; o.pathPoints = []; for (let k = 0; k < p.p.length; k += 6) { const q = (j) => [p.p[k + j] / K, -p.p[k + j + 1] / K]; o.pathPoints.push({ anchor: q(0), leftDirection: q(2), rightDirection: q(4) }); } return o; };
    let it = conv(item.paths[0]);
    if (item.paths.length > 1) { it = new Item('CompoundPathItem', onLayer); it.pathItems = item.paths.map(conv); }
    it.name = item.name; onLayer.pageItems.push(it); return it;
  };
  const call = (fn, arg) => JSON.parse(vm.runInContext(`FabricNest.${fn}(${arg === undefined ? '' : JSON.stringify(arg)})`, ctx));
  return { app, add, call };
}

function scenario(output, sheet, opt) {
  const sim = makeApp(opt), src = sim.app.activeDocument;
  if (opt && opt.scaleFactor) src.scaleFactor = opt.scaleFactor;
  src.layers.add().name = 'notch';
  const originals = S.garment().map((it, i) => sim.add(it, i, it.name.includes('notch') ? src.layers[0] : src.layers[1]));
  src.selection = originals;
  const read = sim.call('read');
  assert.ok(read.ok, read.error);
  const { pieces } = G.buildPieces(read.items, {});
  assert.strictEqual(pieces.length, 20);
  pieces.forEach((p) => { p.qty = 2; });
  const job = { sheet, margin: 5, spacing: 5, rotations: [0, 45, 90, 180], mode: 'outline', direction: 'horizontal', corner: 'br', pieces };
  const ctx = E.prepare(job), s = E.createSearch(ctx, 3); s.run(300);
  const r = E.decode(ctx, s.best, true);
  assert.ok(new Set(r.placements.map((p) => p.deg)).size > 1);
  const before = src.layers.map((l) => l.pageItems.length), boxes = originals.map((o) => o.geometricBounds);
  const res = sim.call('apply', { output, sheets: r.sheets, placements: r.placements, labels: [{ sheet: 0, x: 5, y: 5, size: 5, text: '1' }], ids: pieces.map((p) => p.items.map((i) => read.items[i].id)) });
  return { sim, src, originals, read, pieces, r, res, before, boxes };
}

/* Read the final artwork back from the simulated document and compare with the plan. */
function checkArtwork(t, doc) {
  const boards = doc.artboards.slice(doc.artboards.length - t.r.sheets.length), k = K * (doc.scaleFactor || 1);
  const items = doc.layers.flatMap((l) => l.pageItems).filter((i) => doc !== t.src || i.src || t.inplace);
  const want = t.r.placements.flatMap((pl) => t.pieces[pl.piece].items.map((ii) => {
    const o = t.read.items[ii].elements[0].paths[0].p, a = pl.deg * Math.PI / 180;
    const x = o[0] * Math.cos(a) - o[1] * Math.sin(a) + pl.tx, y = o[0] * Math.sin(a) + o[1] * Math.cos(a) + pl.ty;
    const b = boards[pl.sheet].artboardRect;
    return [b[0] + x / k, b[1] - y / k];
  }));
  assert.strictEqual(items.length, want.length);
  const got = items.map((i) => i.pts()[0].anchor);
  want.forEach((w) => assert.ok(got.some((g) => Math.hypot(g[0] - w[0], g[1] - w[1]) < 0.01), 'artwork is not where the plan says'));
}

test('new artboard: copies land exactly on plan, originals untouched, layers kept', () => {
  const t = scenario('artboard', { width: 1500, roll: true });
  assert.ok(t.res.ok, t.res.error);
  checkArtwork(t, t.src);
  assert.deepStrictEqual(t.originals.map((o) => o.geometricBounds), t.boxes);
  assert.strictEqual(t.src.layers.getByName('notch').pageItems.length, 3 * t.before[0]);
  assert.strictEqual(t.sim.app.coordinateSystem, 'AB');
});

test('new document: works with shifted coordinates and reversed rotation sense', () => {
  const t = scenario('document', { width: 1500, height: 700 }, { reversed: true });
  assert.ok(t.res.ok, t.res.error);
  assert.ok(t.r.sheets.length > 1);
  const doc = t.sim.app.activeDocument;
  assert.notStrictEqual(doc, t.src);
  checkArtwork(t, doc);
  assert.deepStrictEqual(Array.from(doc.layers, (l) => l.name), ['Nest labels', 'notch', 'Layer 1']);
  assert.deepStrictEqual(Array.from(t.src.layers, (l) => l.pageItems.length), t.before, 'source document must stay clean');
});

test('in place: originals move, extra copies are added', () => {
  const t = scenario('inplace', { width: 1500, roll: true });
  assert.ok(t.res.ok, t.res.error);
  t.inplace = true;
  checkArtwork(t, t.src);
});

test('large canvas documents (1:10) keep real-world size', () => {
  const t = scenario('artboard', { width: 15000, roll: true }, { scaleFactor: 10 });
  assert.ok(t.res.ok, t.res.error);
  assert.ok(Math.abs(t.pieces[0].bbox[2] - t.pieces[0].bbox[0] - 5900) < 0.01);
  checkArtwork(t, t.src);
});

test('no room on the canvas: clear error and nothing left behind', () => {
  const t = scenario('artboard', { width: 1500, roll: true }, { canvas: 3500 });
  assert.ok(!t.res.ok);
  assert.match(t.res.error, /no room/);
  assert.deepStrictEqual(Array.from(t.src.layers, (l) => l.pageItems.length), t.before);
  assert.strictEqual(t.src.artboards.length, 1);
});

test('artwork moved after loading is refused; empty selection is explained', () => {
  const sim = makeApp(), d = sim.app.activeDocument;
  assert.match(sim.call('read').error, /Nothing is selected/);
  const it = sim.add(S.garment()[0], 0, d.layers[0]);
  d.selection = [it];
  const id = sim.call('read').items[0].id;
  it.translate(5, 0);
  assert.match(sim.call('apply', { output: 'artboard', sheets: [], placements: [], ids: [[id]] }).error, /moved or changed/);
});

test('one group around everything is offered both as a whole and as members', () => {
  const sim = makeApp(), d = sim.app.activeDocument, l = d.layers[0];
  const kids = S.garment().slice(0, 2).map((it, i) => sim.add(it, i, l));
  const g = { typename: 'GroupItem', name: 'All', uuid: 'grp', layer: l, parent: l, pageItems: kids, geometricBounds: [0, 0, 1, 1] };
  d.selection = [g];
  const r = sim.call('read');
  assert.ok(r.ok, r.error);
  assert.strictEqual(r.whole.elements.length, 2);
  assert.strictEqual(r.whole.group, true);
  assert.deepStrictEqual(r.items.map((i) => i.group), [false, false]);
});

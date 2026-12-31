/*
 * FabricNest nesting engine. Pure computation: no DOM, no Illustrator.
 *
 * How it works
 *  1. Every piece is grown by half the spacing and cut into convex parts.
 *  2. For two pieces A and B, the positions where B would hit A are the union of
 *     the Minkowski sums of their convex parts (the "no-fit" region). It is stored
 *     as horizontal slices: x is exact, y is sampled every `step` mm.
 *  3. Pieces are placed one by one at the first free position from the start edge.
 *     The no-fit region includes holes and concavities, so small pieces go inside
 *     large ones automatically.
 *  4. A local search keeps changing order and rotation, looking for less length.
 *  5. Good layouts are compacted with exact (unsampled) slides on both axes.
 *
 * Internally pieces are always packed from y = 0 downwards on a strip of width W.
 * Direction and start corner are only a mapping applied before and after.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./geometry.js'), require('../lib/earcut.js'));
  } else {
    root.NestEngine = factory(root.NestGeometry, root.earcut);
  }
})(typeof self !== 'undefined' ? self : this, function (G, earcut) {
  'use strict';

  var EPS = 1e-4;                    // contact tolerance, mm
  var MAX_CACHE = 25e6;              // numbers kept in the slice cache per worker

  function rng(seed) {
    var s = (seed | 0) || 1;
    return function () {
      s ^= s << 13; s ^= s >>> 17; s ^= s << 5;
      return (s >>> 0) / 4294967296;
    };
  }

  // ---------------------------------------------------------------- geometry

  function cross(a, b, c) {
    return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  }

  /* Drop points closer than tol to the outline. Caller has grown the shape by tol first. */
  function simplifyRing(r, tol) {
    var n = r.length;
    if (n < 5) return r;
    var i, far = 0, fd = -1;
    for (i = 1; i < n; i++) {
      var d = Math.pow(r[i][0] - r[0][0], 2) + Math.pow(r[i][1] - r[0][1], 2);
      if (d > fd) { fd = d; far = i; }
    }
    var pts = r.concat([r[0]]), keep = new Uint8Array(n + 1);
    keep[0] = keep[far] = keep[n] = 1;
    var stack = [[0, far], [far, n]];
    while (stack.length) {
      var s = stack.pop(), a = pts[s[0]], b = pts[s[1]];
      var dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy, worst = 0, wi = -1;
      for (i = s[0] + 1; i < s[1]; i++) {
        var t = l2 ? ((pts[i][0] - a[0]) * dx + (pts[i][1] - a[1]) * dy) / l2 : 0;
        t = Math.max(0, Math.min(1, t));
        var e = Math.pow(pts[i][0] - a[0] - t * dx, 2) + Math.pow(pts[i][1] - a[1] - t * dy, 2);
        if (e > worst) { worst = e; wi = i; }
      }
      if (worst > tol * tol) { keep[wi] = 1; stack.push([s[0], wi], [wi, s[1]]); }
    }
    var out = [];
    for (i = 0; i < n; i++) if (keep[i]) out.push(r[i]);
    return out.length >= 3 ? out : r;
  }

  /* Convex partition of one polygon with holes: triangulate, then merge triangles. */
  function convexParts(shape) {
    var coords = [], holes = [], pts = [];
    [shape.outer].concat(shape.holes).forEach(function (r, i) {
      if (i) holes.push(pts.length);
      r.forEach(function (p) { pts.push(p); coords.push(p[0], p[1]); });
    });
    var tri = earcut(coords, holes, 2), polys = [], edges = {}, diag = [], i, k;
    for (i = 0; i < tri.length; i += 3) {
      var t = [tri[i], tri[i + 1], tri[i + 2]];
      var c = cross(pts[t[0]], pts[t[1]], pts[t[2]]);
      if (Math.abs(c) < 1e-12) continue;
      if (c < 0) t.reverse();
      for (k = 0; k < 3; k++) edges[t[k] + '_' + t[(k + 1) % 3]] = polys.length;
      polys.push(t);
    }
    Object.keys(edges).forEach(function (e) {
      var ab = e.split('_'), a = +ab[0], b = +ab[1];
      if (a < b && edges[b + '_' + a] !== undefined) {
        diag.push([a, b, Math.pow(pts[a][0] - pts[b][0], 2) + Math.pow(pts[a][1] - pts[b][1], 2)]);
      }
    });
    diag.sort(function (p, q) { return q[2] - p[2]; });
    var owner = polys.map(function (_, j) { return j; });
    function find(j) { while (owner[j] !== j) j = owner[j]; return j; }
    diag.forEach(function (d) {
      var a = d[0], b = d[1];
      var pi = find(edges[a + '_' + b]), qi = find(edges[b + '_' + a]);
      if (pi === qi) return;
      var P = polys[pi], Q = polys[qi];
      var ia = P.indexOf(a), ib = Q.indexOf(b);
      if (P[(ia + 1) % P.length] !== b || Q[(ib + 1) % Q.length] !== a) return;
      var p2 = P.slice(ia + 1).concat(P.slice(0, ia + 1));   // b ... a
      var q2 = Q.slice(ib + 1).concat(Q.slice(0, ib + 1));   // a ... b
      if (cross(pts[p2[p2.length - 2]], pts[a], pts[q2[1]]) < 0) return;
      if (cross(pts[q2[q2.length - 2]], pts[b], pts[p2[1]]) < 0) return;
      polys[pi] = p2.concat(q2.slice(1, -1));
      polys[qi] = null;
      owner[qi] = pi;
    });
    return polys.filter(Boolean).map(function (poly) { return poly.map(function (j) { return pts[j]; }); });
  }

  /* Flat [x,y,...], counter-clockwise (positive area), starting at lowest y then lowest x. */
  function normConvex(poly) {
    var p = G.ringArea(poly) < 0 ? poly.slice().reverse() : poly, m = 0, i;
    for (i = 1; i < p.length; i++) {
      if (p[i][1] < p[m][1] || (p[i][1] === p[m][1] && p[i][0] < p[m][0])) m = i;
    }
    var out = new Float64Array(p.length * 2);
    for (i = 0; i < p.length; i++) {
      out[2 * i] = p[(m + i) % p.length][0];
      out[2 * i + 1] = p[(m + i) % p.length][1];
    }
    return out;
  }

  /* Minkowski sum of two normalised convex polygons (merge edges by angle). */
  function minkowski(a, b) {
    var n = a.length / 2, m = b.length / 2, i = 0, j = 0, out = [];
    while (i < n || j < m) {
      var ia = 2 * (i % n), jb = 2 * (j % m);
      out.push(a[ia] + b[jb], a[ia + 1] + b[jb + 1]);
      if (i >= n) { j++; continue; }
      if (j >= m) { i++; continue; }
      var ia2 = 2 * ((i + 1) % n), jb2 = 2 * ((j + 1) % m);
      var c = (a[ia2] - a[ia]) * (b[jb2 + 1] - b[jb + 1]) - (a[ia2 + 1] - a[ia + 1]) * (b[jb2] - b[jb]);
      if (c >= 0) i++;
      if (c <= 0) j++;
    }
    return Float64Array.from(out);
  }

  // --------------------------------------------------------------- job set-up

  function rotatePoint(p, deg) {
    // Clockwise on screen because y points down.
    if (deg === 0) return [p[0], p[1]];
    if (deg === 90) return [-p[1], p[0]];
    if (deg === 180) return [-p[0], -p[1]];
    if (deg === 270) return [p[1], -p[0]];
    var r = deg * Math.PI / 180, c = Math.cos(r), s = Math.sin(r);
    return [p[0] * c - p[1] * s, p[0] * s + p[1] * c];
  }

  function mapShapes(shapes, fn) {
    return shapes.map(function (s) { return { outer: s.outer.map(fn), holes: s.holes.map(function (h) { return h.map(fn); }) }; });
  }

  function sameShape(a, b) {
    if (Math.abs(a.w - b.w) > 0.01 || Math.abs(a.h - b.h) > 0.01) return false;
    return a.sig === b.sig;
  }

  /*
   * job = {
   *   sheet: { width, height, roll }   roll: length is unlimited
   *   margin, spacing, rotations: [deg], mode: 'outline' | 'rectangle' | 'rows',
   *   direction: 'vertical' | 'horizontal', corner: 'tl' | 'tr' | 'bl' | 'br',
   *   pieces: [{ shapes, curved, key, qty, rotations? }]
   * }
   */
  function prepare(job) {
    var horiz = job.direction === 'horizontal';
    var fx = job.corner === 'tr' || job.corner === 'br';
    var fy = job.corner === 'bl' || job.corner === 'br';
    var m = job.margin || 0;
    var across = horiz && !job.sheet.roll ? job.sheet.height : job.sheet.width;
    var along = job.sheet.roll ? Infinity : (horiz ? job.sheet.width : job.sheet.height);
    var ctx = {
      job: job, horiz: horiz, fx: fx, fy: fy, margin: m,
      W: across - 2 * m, L: along - 2 * m,
      types: [], parts: [], variants: [], unplaced: [], cache: {}, cacheSize: 0, polyCache: {}
    };
    if (!(ctx.W > 0) || !(ctx.L > 0)) throw new Error('The margins leave no room on the fabric.');

    function lin(p) {
      var x = fx ? -p[0] : p[0], y = fy ? -p[1] : p[1];
      return horiz ? [y, x] : [x, y];
    }
    ctx.lin = lin;

    var typeByKey = {};
    job.pieces.forEach(function (piece, pi) {
      if (!(piece.qty > 0)) return;
      var rots = piece.rotations || job.rotations || [0];
      var key = piece.key + '#' + rots.join(',');
      var type = typeByKey[key];
      if (!type) {
        type = typeByKey[key] = makeType(ctx, piece, rots, lin);
        type.id = ctx.types.length;
        ctx.types.push(type);
      }
      for (var c = 0; c < piece.qty; c++) {
        var part = { piece: pi, copy: c, type: type };
        if (type.variants.length) { part.id = ctx.parts.length; ctx.parts.push(part); }
        else ctx.unplaced.push({ piece: pi, copy: c });
      }
    });
    ctx.partArea = ctx.parts.reduce(function (a, p) { return a + p.type.area; }, 0);
    ctx.step = chooseStep(ctx);
    return ctx;
  }

  function makeType(ctx, piece, rots, lin) {
    var job = ctx.job, shapes = piece.shapes, curved = piece.curved;
    var bb0 = G.shapesBBox(shapes);
    if (job.mode !== 'outline') {
      shapes = [{ outer: [[bb0[0], bb0[1]], [bb0[2], bb0[1]], [bb0[2], bb0[3]], [bb0[0], bb0[3]]], holes: [] }];
      curved = false;
    }
    var count = shapes.reduce(function (n, s) {
      return n + s.outer.length + s.holes.reduce(function (k, h) { return k + h.length; }, 0);
    }, 0);
    // Straight outlines are used exactly. Curves are grown by the tolerance before being
    // simplified, so the real spacing can only be larger than requested, never smaller.
    var tol = 0, grow = (job.spacing || 0) / 2;
    if (curved || count > 60) {
      var size = Math.sqrt((bb0[2] - bb0[0]) * (bb0[3] - bb0[1]));
      tol = Math.max(0.03, Math.min(0.25, size * 0.0006));
      grow += tol + (curved ? G.FLATTEN_TOL : 0);
    }
    var grown = G.offsetShapes(shapes, grow);
    if (tol) {
      grown = grown.map(function (s) {
        return { outer: simplifyRing(s.outer, tol), holes: s.holes.map(function (h) { return simplifyRing(h, tol); }) };
      });
      grown = G.treeToShapes(G.unionRings(G.shapesToClip(grown), false));
    }
    var type = { ref: [bb0[0], bb0[1]], area: G.shapesArea(piece.shapes), variants: [], box: count === 4 && G.shapesArea(shapes) > 0.99999 * (bb0[2] - bb0[0]) * (bb0[3] - bb0[1]) };
    rots.forEach(function (deg) {
      deg = ((deg % 360) + 360) % 360;
      var fn = function (p) { return lin(rotatePoint(p, deg)); };
      var real = mapShapes(shapes, fn), bb = G.shapesBBox(real);
      var v = { deg: deg, ox: bb[0], oy: bb[1], w: bb[2] - bb[0], h: bb[3] - bb[1] };
      if (v.w > ctx.W + EPS || v.h > ctx.L + EPS) return;
      v.sig = real.map(function (s) {
        return [s.outer].concat(s.holes).map(function (r) {
          return r.map(function (p) { return Math.round((p[0] - bb[0]) * 50) + ',' + Math.round((p[1] - bb[1]) * 50); }).sort().join(' ');
        }).sort().join('/');
      }).sort().join('|');
      // A rectangle turned 180 degrees is the same rectangle: skip duplicates.
      if (type.variants.some(function (o) { return sameShape(o, v); })) return;
      v.convex = [];
      v.neg = [];
      mapShapes(grown, fn).forEach(function (s) {
        convexParts(s).forEach(function (poly) {
          var q = poly.map(function (p) { return [p[0] - bb[0], p[1] - bb[1]]; });
          v.convex.push(normConvex(q));
          v.neg.push(normConvex(q.map(function (p) { return [-p[0], -p[1]]; })));
        });
      });
      v.id = ctx.variants.length;
      ctx.variants.push(v);
      type.variants.push(v);
    });
    return type;
  }

  function chooseStep(ctx) {
    var n = 0, sum = 0, min = Infinity;
    ctx.types.forEach(function (t) {
      t.variants.forEach(function (v) { n++; sum += v.h; min = Math.min(min, v.h); });
    });
    if (!n) return 1;
    var step = Math.max(0.1, Math.min(sum / n / 100, min / 4));
    // Plain rectangles with round sizes: use a step that lands exactly on their edges.
    if (ctx.types.every(function (t) { return t.box; })) {
      var s = ctx.job.spacing || 0;
      var nice = [10, 5, 2.5, 2, 1, 0.5].filter(function (q) {
        return q <= step * 4 && q >= step / 4 && ctx.variants.every(function (v) {
          var r = (v.h + s) / q;
          return Math.abs(r - Math.round(r)) < 1e-6;
        });
      });
      if (nice.length) return nice[0];
    }
    return step;
  }

  // ------------------------------------------------------------ no-fit slices

  function sumPolys(ctx, a, b) {
    var key = a.id * 65536 + b.id, r = ctx.polyCache[key];
    if (r) return r;
    r = { polys: [], box: [Infinity, Infinity, -Infinity, -Infinity] };
    for (var i = 0; i < a.convex.length; i++) {
      for (var j = 0; j < b.neg.length; j++) {
        var p = minkowski(a.convex[i], b.neg[j]);
        var x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        for (var k = 0; k < p.length; k += 2) {
          if (p[k] < x0) x0 = p[k];
          if (p[k] > x1) x1 = p[k];
          if (p[k + 1] < y0) y0 = p[k + 1];
          if (p[k + 1] > y1) y1 = p[k + 1];
        }
        r.polys.push({ p: p, b: [x0, y0, x1, y1] });
        ctx.cacheSize += p.length + 8;
        r.box = [Math.min(r.box[0], x0), Math.min(r.box[1], y0), Math.max(r.box[2], x1), Math.max(r.box[3], y1)];
      }
    }
    ctx.polyCache[key] = r;
    return r;
  }

  /* { r0, r1, off, iv }: forbidden x-intervals of B relative to A at y = row * step. */
  function slices(ctx, a, b) {
    var key = a.id * 65536 + b.id, t = ctx.cache[key];
    if (t) return t;
    if (ctx.cacheSize > MAX_CACHE) { ctx.cache = {}; ctx.polyCache = {}; ctx.cacheSize = 0; }
    var step = ctx.step, sp = sumPolys(ctx, a, b);
    var r0 = Math.ceil((sp.box[1] + EPS) / step), r1 = Math.floor((sp.box[3] - EPS) / step);
    var n = Math.max(0, r1 - r0 + 1), rows = new Array(n), i;
    for (i = 0; i < n; i++) rows[i] = [];
    var lo = new Float64Array(n), hi = new Float64Array(n);
    sp.polys.forEach(function (poly) {
      var p = poly.p, s0 = Math.ceil((poly.b[1] + EPS) / step) - r0, s1 = Math.floor((poly.b[3] - EPS) / step) - r0;
      if (s1 < s0) return;
      for (var r = s0; r <= s1; r++) { lo[r] = Infinity; hi[r] = -Infinity; }
      for (var k = 0, q = p.length - 2; k < p.length; q = k, k += 2) {
        var xa = p[q], ya = p[q + 1], xb = p[k], yb = p[k + 1];
        if (ya === yb) continue;
        if (ya > yb) { var tx = xa; xa = xb; xb = tx; var ty = ya; ya = yb; yb = ty; }
        var e0 = Math.max(s0, Math.ceil(ya / step - 1e-9) - r0), e1 = Math.min(s1, Math.floor(yb / step + 1e-9) - r0);
        var sl = (xb - xa) / (yb - ya);
        for (r = e0; r <= e1; r++) {
          var x = xa + ((r + r0) * step - ya) * sl;
          if (x < lo[r]) lo[r] = x;
          if (x > hi[r]) hi[r] = x;
        }
      }
      for (r = s0; r <= s1; r++) if (hi[r] - lo[r] > 2 * EPS) insertInterval(rows[r], lo[r], hi[r]);
    });
    var off = new Int32Array(n + 1), total = 0;
    for (i = 0; i < n; i++) { off[i] = total; total += rows[i].length; }
    off[n] = total;
    var iv = new Float64Array(total);
    for (i = 0; i < n; i++) iv.set(rows[i], off[i]);
    t = ctx.cache[key] = { r0: r0, r1: r1, off: off, iv: iv };
    ctx.cacheSize += total + n;
    return t;
  }

  /* Keep a flat sorted list [l0,r0,l1,r1...] of disjoint intervals. */
  function insertInterval(list, l, r) {
    var i = 0, n = list.length;
    while (i < n && list[i + 1] < l) i += 2;
    var j = i;
    while (j < n && list[j] <= r) {
      if (list[j] < l) l = list[j];
      if (list[j + 1] > r) r = list[j + 1];
      j += 2;
    }
    if (j === i + 2) { list[i] = l; list[i + 1] = r; } else list.splice(i, j - i, l, r);
  }

  // --------------------------------------------------------------- placement

  /* First free position for variant v on a sheet: lowest row, then lowest x. */
  function firstFit(ctx, sheet, v, fromRow, maxRow, out) {
    var n = sheet.length, xmax = ctx.W - v.w + EPS;
    var ev = [], i;
    for (i = 0; i < n; i++) {
      var t = slices(ctx, sheet[i].v, v);
      if (sheet[i].row + t.r1 >= fromRow) ev.push({ s: sheet[i].row + t.r0, e: sheet[i].row + t.r1, x: sheet[i].x, row: sheet[i].row, t: t });
    }
    ev.sort(function (a, b) { return a.s - b.s; });
    var act = [], next = 0;
    for (var row = fromRow; row <= maxRow; row++) {
      while (next < ev.length && ev[next].s <= row) act.push(ev[next++]);
      for (i = act.length - 1; i >= 0; i--) {
        if (act[i].e < row) { act[i] = act[act.length - 1]; act.pop(); }
      }
      // Hop right past every blocking interval until a full round moves nothing.
      var x = 0, clear = 0, k = 0;
      while (clear < act.length) {
        if (k >= act.length) k = 0;
        var a = act[k];
        var rel = row - a.row - a.t.r0, q = a.t.off[rel], qe = a.t.off[rel + 1], iv = a.t.iv, moved = false;
        for (; q < qe; q += 2) {
          var xr = x - a.x;
          if (iv[q] + EPS >= xr) break;
          if (iv[q + 1] - EPS > xr) { x = a.x + iv[q + 1]; moved = true; }
        }
        if (moved) { if (x > xmax) break; clear = 1; } else clear++;
        k++;
      }
      if (x <= xmax) { out.row = row; out.x = Math.min(x, ctx.W - v.w); return true; }
    }
    return false;
  }

  /*
   * Place parts in the given order. genes[partId] forces a rotation (-1 = free choice).
   * alpha weighs a piece's far edge against its near edge when choosing a rotation.
   */
  function construct(ctx, order, genes, alpha, slack, prefix, base) {
    var sheets = [], memo = [], placed = [], i, L = ctx.L + slack * ctx.step;
    for (i = 0; i < prefix; i++) {
      var b = base[i];
      while (sheets.length <= b.sheet) { sheets.push([]); memo.push({}); }
      sheets[b.sheet].push(b);
      placed.push(b);
    }
    var hit = { row: 0, x: 0 };
    for (i = prefix; i < order.length; i++) {
      var part = order[i], vs = part.type.variants, best = null;
      for (var s = 0; !best; s++) {
        if (s === sheets.length) { sheets.push([]); memo.push({}); }
        var bestScore = Infinity;
        for (var k = 0; k < vs.length; k++) {
          var g = genes[part.id];
          if (g >= 0 && k !== g % vs.length) continue;
          var v = vs[k], from = memo[s][v.id] || 0;
          var maxRow = L === Infinity ? 1e9 : Math.floor((L - v.h + EPS) / ctx.step);
          var lim = bestScore === Infinity ? maxRow : Math.min(maxRow, Math.floor((bestScore - alpha * v.h) / ctx.step));
          if (from > lim) continue;
          if (firstFit(ctx, sheets[s], v, from, lim, hit)) {
            memo[s][v.id] = hit.row;          // later copies can never go before this row
            var score = hit.row * ctx.step + alpha * v.h + 1e-4 * hit.x;
            if (score < bestScore) {
              bestScore = score;
              best = { part: part, v: v, sheet: s, row: hit.row, x: hit.x, y: hit.row * ctx.step };
            }
          } else memo[s][v.id] = Math.max(from, lim + 1);
        }
        if (s > order.length) throw new Error('Placement failed.');
      }
      sheets[best.sheet].push(best);
      placed.push(best);
    }
    return placed;
  }

  /* Cost in mm of fabric, plus a small term that rewards dense starts. */
  function costOf(ctx, placed) {
    var last = 0, used = 0, dens = 0;
    placed.forEach(function (p) { if (p.sheet > last) last = p.sheet; });
    placed.forEach(function (p) {
      if (p.sheet === last) used = Math.max(used, p.y + p.v.h);
      dens += p.part.type.area * (p.y + p.v.h / 2 + (last ? p.sheet * ctx.L : 0));
    });
    return used + (last ? last * ctx.L : 0) + 0.04 * dens / (ctx.partArea || 1);
  }

  /* Slide pieces exactly towards the start edge and the side until nothing moves. */
  function compact(ctx, placed) {
    var res = placed.map(function (p) { return { part: p.part, v: p.v, sheet: p.sheet, x: p.x, y: p.y }; });
    var sheets = [];
    res.forEach(function (p) { (sheets[p.sheet] = sheets[p.sheet] || []).push(p); });
    sheets.forEach(function (list) {
      for (var pass = 0; pass < 12; pass++) {
        var moved = 0;
        for (var axis = 1; axis >= 0; axis--) {
          list.sort(axis ? function (a, b) { return a.y - b.y || a.x - b.x; } : function (a, b) { return a.x - b.x || a.y - b.y; });
          for (var i = 0; i < list.length; i++) moved += slide(ctx, list, i, axis);
        }
        if (moved < 0.005) break;
      }
    });
    return res;
  }

  function slide(ctx, list, i, axis) {
    var me = list[i], cur = axis ? me.y : me.x, fix = axis ? me.x : me.y, bound = 0;
    var o = 1 - axis;                       // index of the coordinate that stays fixed
    for (var j = 0; j < list.length; j++) {
      if (j === i) continue;
      var ot = list[j], sp = sumPolys(ctx, ot.v, me.v);
      var f = fix - (axis ? ot.x : ot.y), c = cur - (axis ? ot.y : ot.x);
      if (f <= sp.box[o] + EPS || f >= sp.box[o + 2] - EPS || sp.box[axis] >= c) continue;
      for (var k = 0; k < sp.polys.length; k++) {
        var b = sp.polys[k].b;
        if (f <= b[o] + EPS || f >= b[o + 2] - EPS || b[axis] >= c) continue;
        var p = sp.polys[k].p, lo = Infinity, hi = -Infinity;
        for (var n = 0, q = p.length - 2; n < p.length; q = n, n += 2) {
          var fa = p[q + o], fb = p[n + o];
          if (fa === fb || (fa < f && fb < f) || (fa > f && fb > f)) continue;
          var z = p[q + axis] + (f - fa) * (p[n + axis] - p[q + axis]) / (fb - fa);
          if (z < lo) lo = z;
          if (z > hi) hi = z;
        }
        if (hi - lo < 2 * EPS || lo + EPS >= c) continue;
        if (hi - 2 * EPS > c) return 0;     // touching within tolerance: leave it alone
        bound = Math.max(bound, hi + (cur - c));
        if (bound >= cur) return 0;
      }
    }
    var d = cur - bound;
    if (d < 1e-6) return 0;
    if (axis) me.y = bound; else me.x = bound;
    return d;
  }

  // ------------------------------------------------------------ rows / columns

  /*
   * Build tidy rows. Parts are taken in order and go to the first row with enough width;
   * a row is as tall as its tallest part. Rows are then stacked tallest first.
   * pick[partId] is the index of the rotation to use.
   */
  function layoutRows(ctx, order, pick) {
    var gap = ctx.job.spacing || 0, rows = [], ends = [], placed = [];
    order.forEach(function (part) {
      var v = part.type.variants[pick[part.id]], row = null;
      for (var i = 0; i < rows.length && !row; i++) if (rows[i].w + v.w <= ctx.W + EPS) row = rows[i];
      if (!row) { row = { w: 0, h: 0, list: [] }; rows.push(row); }
      row.list.push({ part: part, v: v });
      row.w += v.w + gap;
      row.h = Math.max(row.h, v.h);
    });
    rows.sort(function (a, b) { return b.h - a.h || b.w - a.w; });
    rows.forEach(function (row) {
      var s = 0, x = 0;
      while (s < ends.length && ends[s] + row.h > ctx.L + EPS) s++;
      if (s === ends.length) ends.push(0);
      row.list.sort(function (a, b) { return b.v.h - a.v.h || b.v.w - a.v.w || a.part.type.id - b.part.type.id || a.part.id - b.part.id; });
      row.list.forEach(function (it) {
        placed.push({ part: it.part, v: it.v, sheet: s, x: x, y: ends[s] });
        x += it.v.w + gap;
      });
      ends[s] += row.h + gap;
    });
    return placed;
  }

  /* Looks for the split into rows (and the rotations) that needs the least length. */
  function createRowSearch(ctx, seed) {
    var QUIET_MS = 2000, QUIET_TRIES = 20000;     // give up after this long without progress
    var rand = rng((seed + 1) * 7919), S = { best: null, bestCost: Infinity, tries: 0, done: false };
    var n = ctx.parts.length, order, pick, cost, temp = 0, lastGain = 0, quiet = 0;

    function keep(placed, c) {
      if (c >= S.bestCost - 1e-6) return false;
      S.best = placed; S.bestCost = c; lastGain = Date.now(); quiet = 0;
      return true;
    }
    S.run = function (ms) {
      var end = Date.now() + ms, improved = false;
      if (!order) {
        // Tallest first, every part lying flat: already a good start.
        pick = ctx.parts.map(function (p) {
          var b = 0;
          p.type.variants.forEach(function (v, k) { if (v.h < p.type.variants[b].h - EPS) b = k; });
          return b;
        });
        order = ctx.parts.slice().sort(function (a, b) {
          var va = a.type.variants[pick[a.id]], vb = b.type.variants[pick[b.id]];
          return vb.h - va.h || vb.w - va.w || a.type.id - b.type.id || a.id - b.id;
        });
        var first = layoutRows(ctx, order, pick);
        cost = costOf(ctx, first);
        S.tries = 1;
        improved = keep(first, cost);
        if (n < 2) { S.done = true; return true; }
      }
      while (Date.now() < end) {
        if (quiet > QUIET_TRIES && Date.now() - lastGain > QUIET_MS) { S.done = true; break; }
        if (quiet % 3000 === 0) temp = 0.03 * cost;           // shake things up now and then
        var i = Math.floor(rand() * n), j = Math.floor(rand() * n), o2 = order, p2 = pick, q = rand();
        var many = order[i].type.variants.length;
        if (q < 0.25 && many > 1) {
          p2 = pick.slice();
          p2[order[i].id] = Math.floor(rand() * many);
        } else {
          o2 = order.slice();
          if (q < 0.6) { o2[i] = order[j]; o2[j] = order[i]; } else o2.splice(j, 0, o2.splice(i, 1)[0]);
        }
        var cand = layoutRows(ctx, o2, p2), c = costOf(ctx, cand);
        S.tries++; quiet++;
        if (c <= cost || rand() < Math.exp((cost - c) / (temp + 1e-9))) {
          order = o2; pick = p2; cost = c;
          if (keep(cand, c)) improved = true;
        }
        temp *= 0.997;
      }
      return improved;
    };
    return S;
  }

  // ------------------------------------------------------------------ search

  /*
   * Search object. Call run(ms) repeatedly; it returns true when `best` improved.
   */
  function createSearch(ctx, seed) {
    if (ctx.job.mode === 'rows' && ctx.parts.length) return createRowSearch(ctx, seed);
    var rand = rng((seed + 1) * 7919), S = { best: null, bestCost: Infinity, tries: 0, done: false };
    var cur = null, curCost = Infinity, order, genes, alpha, slack = 0, started = 0, temp = 0.001;

    function consider(placed) {
      if (slack) {
        // Built a little too long on purpose: only valid if compaction brings it back in.
        placed = compact(ctx, placed);
        if (placed.some(function (p) { return p.y + p.v.h > ctx.L + EPS; })) return false;
      }
      var raw = costOf(ctx, placed);
      if (raw > S.bestCost + 2 * ctx.step) return false;
      if (!slack) placed = compact(ctx, placed);
      var c = costOf(ctx, placed);
      if (c >= S.bestCost - 1e-3) return false;
      S.best = placed;
      S.bestCost = c;
      return true;
    }

    function size(p, how) {
      var v = p.type.variants[0];
      if (how === 0) return p.type.area;
      if (how === 1) return Math.max(v.w, v.h);
      if (how === 2) return v.w * v.h;
      return v.w + v.h;
    }

    function restart() {
      var how = (seed + started) % 4, noise = started + seed < 4 ? 0 : 0.35;
      var key = {};
      ctx.parts.forEach(function (p) { key[p.id] = size(p, how) * (1 + noise * (rand() - 0.5)); });
      order = ctx.parts.slice().sort(function (a, b) { return key[b.id] - key[a.id] || a.type.id - b.type.id || a.id - b.id; });
      genes = new Int8Array(ctx.parts.length).fill(-1);
      alpha = [1, 0.5, 1, 0.75, 0][(seed + started) % 5];
      slack = ctx.L !== Infinity && started % 2 ? 1 + Math.floor(rand() * 8) : 0;
      temp = 0.001;
      started++;
      cur = construct(ctx, order, genes, alpha, slack, 0, null);
      curCost = costOf(ctx, cur);
      S.tries++;
      return consider(cur);
    }

    var stale = 0;
    S.run = function (ms) {
      var end = Date.now() + ms, improved = false;
      if (!ctx.parts.length) { S.best = []; S.bestCost = 0; S.done = true; return true; }
      if (!cur) improved = restart();
      if (ctx.parts.length === 1) { S.done = true; return improved; }
      while (Date.now() < end) {
        if (stale > 150 + 6 * ctx.parts.length) { stale = 0; if (restart()) improved = true; continue; }
        var n = order.length, i = Math.floor(rand() * n), j = Math.floor(rand() * n), o2 = order.slice(), g2 = genes;
        var r = rand(), from = Math.min(i, j);
        if (r < 0.2) {
          g2 = genes.slice();
          g2[order[i].id] = rand() < 0.4 ? -1 : Math.floor(rand() * order[i].type.variants.length);
          from = i;
        } else if (r < 0.6) {
          o2[i] = order[j]; o2[j] = order[i];
        } else {
          o2.splice(j, 0, o2.splice(i, 1)[0]);
        }
        if (r >= 0.2 && order[i].type === order[j].type) { stale += 0.2; continue; }
        var cand = construct(ctx, o2, g2, alpha, slack, from, cur);
        var c = costOf(ctx, cand);
        S.tries++;
        if (c <= curCost || rand() < Math.exp((curCost - c) / (temp * curCost + 1e-9))) {
          if (c < curCost - 1e-6) stale = 0; else stale++;
          cur = cand; curCost = c; order = o2; genes = g2;
          if (consider(cand)) improved = true;
        } else stale++;
        temp = Math.max(0.0001, temp * 0.997);
      }
      return improved;
    };
    return S;
  }

  // ------------------------------------------------------------------ output

  /*
   * Convert to sheet coordinates (mm, origin top-left, y down).
   * Each placement maps an original artwork point p to rotate(p, deg) + (tx, ty).
   */
  function decode(ctx, placed, trim) {
    var m = ctx.margin, used = [];
    placed.forEach(function (p) { used[p.sheet] = Math.max(used[p.sheet] || 0, p.y + p.v.h); });
    var across = ctx.W + 2 * m;
    var sheets = used.map(function (u) {
      var len = ctx.L === Infinity || trim ? u + 2 * m : ctx.L + 2 * m;
      return { width: ctx.horiz ? len : across, height: ctx.horiz ? across : len, used: u + 2 * m, count: 0, area: 0 };
    });
    var out = placed.map(function (p) {
      // Copies share one type: account for where this particular artwork sits.
      var bb = ctx.job.pieces[p.part.piece].bbox || G.shapesBBox(ctx.job.pieces[p.part.piece].shapes), ref = p.part.type.ref;
      var d = ctx.lin(rotatePoint([bb[0] - ref[0], bb[1] - ref[1]], p.v.deg));
      var sh = sheets[p.sheet], cx = p.x + m - p.v.ox - d[0], cy = p.y + m - p.v.oy - d[1];
      if (ctx.horiz) { var t = cx; cx = cy; cy = t; }
      sh.count++;
      sh.area += p.part.type.area;
      return {
        piece: p.part.piece, copy: p.part.copy, sheet: p.sheet, deg: p.v.deg,
        tx: ctx.fx ? sh.width - cx : cx, ty: ctx.fy ? sh.height - cy : cy
      };
    });
    var area = 0, fabric = 0, length = 0;
    sheets.forEach(function (s) { area += s.area; fabric += across * s.used; length += s.used; });
    return {
      placements: out, sheets: sheets, unplaced: ctx.unplaced,
      stats: { pieces: out.length, pieceArea: area, fabricArea: fabric, usedLength: length, utilization: fabric ? area / fabric : 0 }
    };
  }

  return {
    prepare: prepare, createSearch: createSearch, decode: decode, rotatePoint: rotatePoint,
    convexParts: convexParts, minkowski: minkowski, normConvex: normConvex
  };
});

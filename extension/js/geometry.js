/*
 * Geometry: turns Illustrator artwork into clean pieces.
 * All units are millimetres, y pointing DOWN. No DOM access, so it runs in the
 * panel, in a worker and in Node.
 *
 * Input item:  { paths: [{ c: closed?, sw: strokeWidth, p: [ax,ay, lx,ly, rx,ry, ...] }] }
 *              (anchor, incoming handle, outgoing handle per point), or
 *              { elements: [{ paths }, ...] } for a group of several objects
 * Output piece: { items: [index], shapes: [{outer:[[x,y]..], holes:[[..]]}],
 *                 curved, area, bbox, key }
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('../lib/clipper.js'));
  } else {
    root.NestGeometry = factory(root.ClipperLib);
  }
})(typeof self !== 'undefined' ? self : this, function (ClipperLib) {
  'use strict';

  var SCALE = 10000;          // Clipper integer units per mm (0.1 micron)
  var FLATTEN_TOL = 0.03;     // max distance between a curve and its polyline, mm
  var CT = ClipperLib.ClipType, PT = ClipperLib.PolyType, FT = ClipperLib.PolyFillType;
  var JT = ClipperLib.JoinType, ET = ClipperLib.EndType;

  function toClip(ring) {
    return ring.map(function (p) { return { X: Math.round(p[0] * SCALE), Y: Math.round(p[1] * SCALE) }; });
  }
  function fromClip(path) {
    return path.map(function (p) { return [p.X / SCALE, p.Y / SCALE]; });
  }

  function ringArea(r) {
    var a = 0;
    for (var i = 0, j = r.length - 1; i < r.length; j = i++) a += r[j][0] * r[i][1] - r[i][0] * r[j][1];
    return a / 2;
  }
  function shapesArea(shapes) {
    var a = 0;
    shapes.forEach(function (s) {
      a += Math.abs(ringArea(s.outer));
      s.holes.forEach(function (h) { a -= Math.abs(ringArea(h)); });
    });
    return a;
  }
  function shapesBBox(shapes) {
    var x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    shapes.forEach(function (s) {
      s.outer.forEach(function (p) {
        if (p[0] < x0) x0 = p[0];
        if (p[0] > x1) x1 = p[0];
        if (p[1] < y0) y0 = p[1];
        if (p[1] > y1) y1 = p[1];
      });
    });
    return [x0, y0, x1, y1];
  }

  function treeToShapes(tree) {
    var ex = ClipperLib.JS.PolyTreeToExPolygons(tree);
    var out = [];
    ex.forEach(function (e) {
      var outer = fromClip(e.outer);
      if (Math.abs(ringArea(outer)) < 1e-4) return;
      out.push({
        outer: outer,
        holes: e.holes.map(fromClip).filter(function (h) { return Math.abs(ringArea(h)) > 1e-4; })
      });
    });
    return out;
  }

  function unionRings(clipPaths, evenOdd) {
    var c = new ClipperLib.Clipper();
    c.AddPaths(clipPaths, PT.ptSubject, true);
    var tree = new ClipperLib.PolyTree();
    var ft = evenOdd ? FT.pftEvenOdd : FT.pftNonZero;
    c.Execute(CT.ctUnion, tree, ft, ft);
    return tree;
  }

  function shapesToClip(shapes) {
    var out = [];
    shapes.forEach(function (s) {
      var o = toClip(s.outer);
      if (!ClipperLib.Clipper.Orientation(o)) o.reverse();
      out.push(o);
      s.holes.forEach(function (h) {
        var hh = toClip(h);
        if (ClipperLib.Clipper.Orientation(hh)) hh.reverse();
        out.push(hh);
      });
    });
    return out;
  }

  /* Grow shapes by d mm. Mitred joins: flat sides move by exactly d, corners never by less. */
  function offsetShapes(shapes, d) {
    if (!(d > 0)) return shapes;
    var co = new ClipperLib.ClipperOffset(2.5, 0.01 * SCALE);
    co.AddPaths(shapesToClip(shapes), JT.jtMiter, ET.etClosedPolygon);
    var tree = new ClipperLib.PolyTree();
    co.Execute(tree, d * SCALE);
    return treeToShapes(tree);
  }

  /* Bezier path -> polyline. Returns { pts, curved }. */
  function flattenPath(path) {
    var p = path.p, n = p.length / 6, pts = [], curved = false;
    if (n < 1) return { pts: pts, curved: false };
    pts.push([p[0], p[1]]);
    var segs = path.c ? n : n - 1;
    for (var i = 0; i < segs; i++) {
      var a = i * 6, b = ((i + 1) % n) * 6;
      var x0 = p[a], y0 = p[a + 1], x1 = p[a + 4], y1 = p[a + 5];
      var x2 = p[b + 2], y2 = p[b + 3], x3 = p[b], y3 = p[b + 1];
      var last = path.c && i === segs - 1;
      var dx = x3 - x0, dy = y3 - y0, len = Math.sqrt(dx * dx + dy * dy);
      var isLine;
      if (len < 1e-9) {
        isLine = Math.abs(x1 - x0) + Math.abs(y1 - y0) + Math.abs(x2 - x3) + Math.abs(y2 - y3) < 1e-6;
      } else {
        var d1 = Math.abs((x1 - x0) * dy - (y1 - y0) * dx) / len;
        var d2 = Math.abs((x2 - x0) * dy - (y2 - y0) * dx) / len;
        var t1 = ((x1 - x0) * dx + (y1 - y0) * dy) / (len * len);
        var t2 = ((x2 - x0) * dx + (y2 - y0) * dy) / (len * len);
        isLine = d1 < 1e-3 && d2 < 1e-3 && t1 > -1e-6 && t1 < 1 + 1e-6 && t2 > -1e-6 && t2 < 1 + 1e-6;
      }
      if (!isLine) {
        curved = true;
        var m1 = Math.sqrt(Math.pow(x0 - 2 * x1 + x2, 2) + Math.pow(y0 - 2 * y1 + y2, 2));
        var m2 = Math.sqrt(Math.pow(x1 - 2 * x2 + x3, 2) + Math.pow(y1 - 2 * y2 + y3, 2));
        var k = Math.max(2, Math.min(200, Math.ceil(Math.sqrt(6 * Math.max(m1, m2) / (8 * FLATTEN_TOL)))));
        for (var j = 1; j < k; j++) {
          var t = j / k, u = 1 - t;
          var c0 = u * u * u, c1 = 3 * u * u * t, c2 = 3 * u * t * t, c3 = t * t * t;
          pts.push([c0 * x0 + c1 * x1 + c2 * x2 + c3 * x3, c0 * y0 + c1 * y1 + c2 * y2 + c3 * y3]);
        }
      }
      if (!last) pts.push([x3, y3]);
    }
    return { pts: pts, curved: curved };
  }

  function pointInRing(x, y, r) {
    var inside = false;
    for (var i = 0, j = r.length - 1; i < r.length; j = i++) {
      if ((r[i][1] > y) !== (r[j][1] > y) &&
          x < (r[j][0] - r[i][0]) * (y - r[i][1]) / (r[j][1] - r[i][1]) + r[i][0]) inside = !inside;
    }
    return inside;
  }
  function pointInShapes(x, y, shapes) {
    for (var i = 0; i < shapes.length; i++) {
      if (!pointInRing(x, y, shapes[i].outer)) continue;
      var inHole = shapes[i].holes.some(function (h) { return pointInRing(x, y, h); });
      if (!inHole) return true;
    }
    return false;
  }

  function boxesOverlap(a, b) {
    return a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3];
  }

  /* Shared area of two objects, mm2. */
  function commonArea(a, b) {
    var c = new ClipperLib.Clipper();
    c.AddPaths(a.clip, PT.ptSubject, true);
    c.AddPaths(b.clip, PT.ptClip, true);
    var sol = new ClipperLib.Paths();
    c.Execute(CT.ctIntersection, sol, FT.pftNonZero, FT.pftNonZero);
    var area = 0;
    sol.forEach(function (p) { area += ClipperLib.Clipper.Area(p); });
    return Math.abs(area) / (SCALE * SCALE);
  }

  /* Share of an open line's length that lies on the shapes (0..1). */
  function lineCover(lines, shapes) {
    var n = 0, hit = 0;
    lines.forEach(function (l) {
      for (var i = 0; i + 1 < l.length; i++) {
        for (var k = 0; k <= 8; k++) {
          var t = k / 8;
          n++;
          if (pointInShapes(l[i][0] + (l[i + 1][0] - l[i][0]) * t, l[i][1] + (l[i + 1][1] - l[i][1]) * t, shapes)) hit++;
        }
      }
    });
    return n ? hit / n : 0;
  }

  /* One Illustrator object -> filled shapes + open lines (notches, grain lines). */
  function readItem(item, opts) {
    var closed = [], lines = [], extra = [], curved = false;
    item.paths.forEach(function (path) {
      var f = flattenPath(path), pts = f.pts;
      if (pts.length < 2) return;
      var first = pts[0], end = pts[pts.length - 1];
      var gap = Math.sqrt(Math.pow(first[0] - end[0], 2) + Math.pow(first[1] - end[1], 2));
      if (path.c || (pts.length > 3 && gap < 0.1)) {
        if (pts.length < 3) { lines.push(pts); return; }
        closed.push(toClip(pts));
        curved = curved || f.curved;
        if (opts.includeStroke && path.sw > 0) extra.push({ pts: pts, d: path.sw / 2, closed: true });
      } else {
        lines.push(pts);
        if (opts.includeStroke && path.sw > 0) extra.push({ pts: pts, d: path.sw / 2, closed: false });
      }
    });
    var shapes = closed.length ? treeToShapes(unionRings(closed, true)) : [];
    if (extra.length) {
      var all = shapesToClip(shapes);
      extra.forEach(function (e) {
        var co = new ClipperLib.ClipperOffset(4, 0.01 * SCALE);
        co.AddPath(toClip(e.pts), JT.jtMiter, e.closed ? ET.etClosedLine : ET.etOpenButt);
        var sol = new ClipperLib.Paths();
        co.Execute(sol, e.d * SCALE);
        sol.forEach(function (s) { all.push(s); });
      });
      shapes = treeToShapes(unionRings(all, false));
    }
    return { shapes: shapes, lines: lines, curved: curved };
  }

  /* A group is the union of its objects. */
  function readGroup(item, opts) {
    if (!item.elements) return readItem(item, opts);
    var all = [], out = { shapes: [], lines: [], curved: false };
    item.elements.forEach(function (el) {
      var r = readItem(el, opts);
      shapesToClip(r.shapes).forEach(function (c) { all.push(c); });
      out.lines = out.lines.concat(r.lines);
      out.curved = out.curved || r.curved;
      if (item.elements.length === 1) out.shapes = r.shapes;
    });
    if (item.elements.length > 1 && all.length) out.shapes = treeToShapes(unionRings(all, false));
    return out;
  }

  function linesBBox(lines, bb) {
    lines.forEach(function (l) {
      l.forEach(function (p) {
        bb = [Math.min(bb[0], p[0]), Math.min(bb[1], p[1]), Math.max(bb[2], p[0]), Math.max(bb[3], p[1])];
      });
    });
    return bb;
  }

  function readAll(items, opts) {
    return items.map(function (it) {
      var r = readGroup(it, opts);
      r.group = !!it.group;
      r.bbox = linesBBox(r.lines, shapesBBox(r.shapes));
      r.clip = shapesToClip(r.shapes);
      r.area = shapesArea(r.shapes);
      return r;
    });
  }

  /*
   * How strongly `a` (the smaller object) belongs to `b`: 0 = separate pieces, up to 1.
   * Artwork, seam allowance and logos lie inside their piece. Two pieces that were merely
   * pushed over each other only share a part, or are both complete groups.
   */
  function belongs(a, b) {
    if (!b.shapes.length || !boxesOverlap(a.bbox, b.bbox)) return 0;
    if (!a.shapes.length) return lineCover(a.lines, b.shapes);
    var inside = commonArea(a, b) / a.area, ratio = a.area / b.area, detail = ratio < 0.1;
    if (inside < (detail ? 0.5 : 0.85)) return 0;
    if (a.group && b.group && !detail && ratio < 0.7) return 0;
    return Math.min(1, inside);
  }

  /*
   * Group objects into pieces. opts.detect:
   *   'smart' (default)  objects lying inside a piece travel with it; overlapping pieces stay apart
   *   'each'             every selected object or group is a piece
   *   'touch'            everything that overlaps is one piece
   * Items are expected in stacking order, topmost first.
   */
  function buildPieces(items, opts) {
    opts = opts || {};
    var detect = opts.detect || 'smart';
    var infos = readAll(items, opts);
    var parent = infos.map(function (_, i) { return i; });
    function find(i) { while (parent[i] !== i) i = parent[i] = parent[parent[i]]; return i; }

    if (detect === 'touch') {
      for (var i = 0; i < infos.length; i++) {
        for (var j = i + 1; j < infos.length; j++) {
          var a = infos[i], b = infos[j];
          if (find(i) === find(j) || !boxesOverlap(a.bbox, b.bbox)) continue;
          var hit = a.shapes.length && b.shapes.length ? commonArea(a, b) > 0.02 * Math.min(a.area, b.area) :
            (b.shapes.length && lineCover(a.lines, b.shapes) > 0) || (a.shapes.length && lineCover(b.lines, a.shapes) > 0);
          if (hit) parent[find(j)] = find(i);
        }
      }
    } else if (detect === 'smart') {
      // Each object joins at most ONE larger object, so a logo can never bridge two pieces.
      var bySize = infos.map(function (_, k) { return k; }).sort(function (p, q) { return infos[q].area - infos[p].area || p - q; });
      bySize.forEach(function (me, pos) {
        var best = -1, score = 0;
        for (var k = 0; k < pos; k++) {
          var other = bySize[k], v = belongs(infos[me], infos[other]);
          if (!v) continue;
          // Equal fit: take the object directly underneath, else the nearest one above.
          v = Math.round(v * 20) + (other > me ? 0.5 : 0) + 0.4 / (1 + Math.abs(other - me));
          if (v > score) { score = v; best = other; }
        }
        if (best >= 0) parent[me] = best;
      });
    }
    var groups = {}, order = [];
    infos.forEach(function (_, i) {
      var r = find(i);
      if (!groups[r]) { groups[r] = []; order.push(r); }
      groups[r].push(i);
    });

    var pieces = [], skipped = [];
    order.forEach(function (r) {
      var idx = groups[r], clip = [], curved = false, allLines = [];
      idx.forEach(function (i) {
        infos[i].clip.forEach(function (c) { clip.push(c); });
        curved = curved || infos[i].curved;
        infos[i].lines.forEach(function (l) { allLines.push(l); });
      });
      if (!clip.length) {
        // Outline drawn as open lines only: treat each as if it were closed.
        allLines.forEach(function (l) { if (l.length > 2) clip.push(toClip(l)); });
        clip.forEach(function (c) { if (!ClipperLib.Clipper.Orientation(c)) c.reverse(); });
        curved = true;
      }
      var shapes = clip.length ? treeToShapes(unionRings(clip, false)) : [];
      if (!shapes.length) { idx.forEach(function (i) { skipped.push(i); }); return; }
      if (opts.useHoles === false) shapes.forEach(function (s) { s.holes = []; });
      pieces.push({
        items: idx, shapes: shapes, curved: curved,
        area: shapesArea(shapes), bbox: shapesBBox(shapes)
      });
    });
    pieces.forEach(function (p) { p.key = shapeKey(p); });
    return { pieces: pieces, skipped: skipped };
  }

  /*
   * The whole selection is one group. Is it a single piece, or a container for several?
   * It is a container when its members form clusters with clear space between them.
   */
  function isContainer(members) {
    var infos = readAll(members, {}).filter(function (r) { return r.shapes.length; });
    infos.forEach(function (r) { r.clip = shapesToClip(offsetShapes(r.shapes, 1)); });
    if (infos.length < 2) return false;
    var seen = [infos[0]], open = infos.slice(1);
    for (var i = 0; i < seen.length; i++) {
      var me = seen[i];
      open = open.filter(function (o) {
        var near = [me.bbox[0] - 2, me.bbox[1] - 2, me.bbox[2] + 2, me.bbox[3] + 2];
        if (!boxesOverlap(near, o.bbox) || commonArea(me, o) <= 0) return true;
        seen.push(o);
        return false;
      });
    }
    return open.length > 0;
  }

  /* Identical outlines get identical keys, so copies share all computations. */
  function shapeKey(piece) {
    var bx = piece.bbox[0], by = piece.bbox[1];
    return piece.shapes.map(function (s) {
      return [s.outer].concat(s.holes).map(function (r) {
        var q = r.map(function (p) { return Math.round((p[0] - bx) * 100) + ',' + Math.round((p[1] - by) * 100); });
        var best = 0;
        for (var i = 1; i < q.length; i++) if (q[i] < q[best]) best = i;
        return q.slice(best).concat(q.slice(0, best)).join(' ');
      }).join('/');
    }).sort().join('|');
  }

  return {
    SCALE: SCALE, FLATTEN_TOL: FLATTEN_TOL,
    flattenPath: flattenPath, buildPieces: buildPieces, isContainer: isContainer, offsetShapes: offsetShapes,
    shapesArea: shapesArea, shapesBBox: shapesBBox, ringArea: ringArea,
    pointInShapes: pointInShapes, shapesToClip: shapesToClip, treeToShapes: treeToShapes,
    unionRings: unionRings
  };
});

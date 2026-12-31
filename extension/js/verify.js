/*
 * Independent check of a finished layout. It shares no code with the nesting engine:
 * it measures real outline-to-outline distances on the original curves' polylines.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./geometry.js'));
  else root.NestVerify = factory(root.NestGeometry);
})(typeof self !== 'undefined' ? self : this, function (G) {
  'use strict';

  function segDist2(a, b, c, d) {
    function side(p, q, r) { return (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]); }
    if (side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0) return 0;
    function pt(p, q, r) {
      var dx = r[0] - q[0], dy = r[1] - q[1], l = dx * dx + dy * dy;
      var t = l ? Math.max(0, Math.min(1, ((p[0] - q[0]) * dx + (p[1] - q[1]) * dy) / l)) : 0;
      var ex = p[0] - q[0] - t * dx, ey = p[1] - q[1] - t * dy;
      return ex * ex + ey * ey;
    }
    return Math.min(pt(a, c, d), pt(b, c, d), pt(c, a, b), pt(d, a, b));
  }

  function place(shapes, pl) {
    var r = pl.deg * Math.PI / 180, c = Math.cos(r), s = Math.sin(r);
    function f(p) { return [p[0] * c - p[1] * s + pl.tx, p[0] * s + p[1] * c + pl.ty]; }
    return shapes.map(function (q) { return { outer: q.outer.map(f), holes: q.holes.map(function (h) { return h.map(f); }) }; });
  }

  function segments(shapes) {
    var out = [];
    shapes.forEach(function (s) {
      [s.outer].concat(s.holes).forEach(function (r) {
        for (var i = 0, j = r.length - 1; i < r.length; j = i++) {
          out.push([r[j], r[i], Math.min(r[j][0], r[i][0]), Math.min(r[j][1], r[i][1]), Math.max(r[j][0], r[i][0]), Math.max(r[j][1], r[i][1])]);
        }
      });
    });
    return out;
  }

  /* Returns { ok, minGap, minMargin, problems: [text] }. minGap is Infinity if nothing is near. */
  function verify(pieces, result, spacing, margin, tol) {
    tol = tol === undefined ? 0.02 : tol;
    var near = spacing + 1, minGap = Infinity, minMargin = Infinity, problems = [];
    var items = result.placements.map(function (pl) {
      var sh = place(pieces[pl.piece].shapes, pl), bb = G.shapesBBox(sh), s = result.sheets[pl.sheet];
      var m = Math.min(bb[0], bb[1], s.width - bb[2], s.height - bb[3]);
      minMargin = Math.min(minMargin, m);
      if (m < margin - tol) problems.push('Piece ' + (pl.piece + 1) + ' crosses the fabric margin.');
      return { pl: pl, sh: sh, bb: bb, seg: null };
    });
    for (var i = 0; i < items.length; i++) {
      for (var j = i + 1; j < items.length; j++) {
        var a = items[i], b = items[j];
        if (a.pl.sheet !== b.pl.sheet) continue;
        if (a.bb[0] > b.bb[2] + near || b.bb[0] > a.bb[2] + near || a.bb[1] > b.bb[3] + near || b.bb[1] > a.bb[3] + near) continue;
        a.seg = a.seg || segments(a.sh);
        b.seg = b.seg || segments(b.sh);
        var best = near * near;
        for (var k = 0; k < a.seg.length; k++) {
          var s1 = a.seg[k];
          if (s1[2] > b.bb[2] + near || s1[4] < b.bb[0] - near || s1[3] > b.bb[3] + near || s1[5] < b.bb[1] - near) continue;
          for (var l = 0; l < b.seg.length; l++) {
            var s2 = b.seg[l];
            if (s1[2] > s2[4] + near || s2[2] > s1[4] + near || s1[3] > s2[5] + near || s2[3] > s1[5] + near) continue;
            best = Math.min(best, segDist2(s1[0], s1[1], s2[0], s2[1]));
          }
        }
        var gap = Math.sqrt(best);
        // Outlines may be far apart while one piece lies inside the other.
        var overlap = G.pointInShapes(a.sh[0].outer[0][0], a.sh[0].outer[0][1], b.sh) || G.pointInShapes(b.sh[0].outer[0][0], b.sh[0].outer[0][1], a.sh);
        if (gap < near) minGap = Math.min(minGap, gap);
        if ((overlap && gap > tol) || gap < spacing - tol) {
          problems.push('Pieces ' + (a.pl.piece + 1) + ' and ' + (b.pl.piece + 1) + (overlap ? ' overlap.' : ' are ' + gap.toFixed(3) + ' mm apart.'));
        }
      }
    }
    return { ok: !problems.length, minGap: minGap, minMargin: minMargin, problems: problems };
  }
  return { verify: verify, place: place };
});

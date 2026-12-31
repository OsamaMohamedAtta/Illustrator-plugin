/* Built-in sample artwork, in the same format the Illustrator host script returns.
   Used when the panel is opened in a normal browser, and by the tests. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.NestSamples = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  function poly(pts, ox, oy) {
    var p = [];
    pts.forEach(function (q) { var x = q[0] + ox, y = q[1] + oy; p.push(x, y, x, y, x, y); });
    return { c: true, sw: 0, p: p };
  }
  function rect(x, y, w, h) { return poly([[0, 0], [w, 0], [w, h], [0, h]], x, y); }
  function curve(pts, ox, oy) { // [ax,ay,lx,ly,rx,ry] per point
    var p = [];
    pts.forEach(function (q) { for (var i = 0; i < 6; i += 2) p.push(q[i] + ox, q[i + 1] + oy); });
    return { c: true, sw: 0, p: p };
  }
  function circle(cx, cy, r) {
    var k = 0.5522847 * r;
    return curve([[0, -r, -k, -r, k, -r], [r, 0, r, -k, r, k], [0, r, k, r, -k, r], [-r, 0, -r, k, -r, -k]], cx, cy);
  }
  // Points given as corner [x,y] or curve [x,y,lx,ly,rx,ry] with relative handles.
  function shape(pts, ox, oy, sx) {
    sx = sx || 1;
    var q = pts.map(function (p) {
      var l = p.length > 2;
      return [p[0] * sx, p[1], (p[0] + (l ? p[2] : 0)) * sx, p[1] + (l ? p[3] : 0), (p[0] + (l ? p[4] : 0)) * sx, p[1] + (l ? p[5] : 0)];
    });
    return curve(q, ox, oy);
  }
  function item(name, paths) { return { name: name, paths: paths }; }

  function parts() {
    var out = [];
    var L = [[0, 0], [18, 0], [18, 22], [38, 22], [38, 42], [0, 42]];
    var G = [[0, 0], [38, 0], [38, 42], [20, 42], [20, 18], [0, 18]];
    var band = [[0, 6], [6, 0, 0, 0, 20, 18], [72, 0, -20, 18, 0, 0], [78, 6, 0, 0, -23, 22], [0, 6, 23, 22, 0, 0]].slice(0, 4);
    band[0] = [0, 6, 23, 22, 0, 0];
    for (var i = 0; i < 4; i++) {
      var x = (i % 2) * 330, y = Math.floor(i / 2) * 300;
      out.push(item('Bar', [rect(x, y + 95, 26, 98)]), item('Plate', [rect(x + 50, y + 95, 19, 54)]), item('Plate', [rect(x + 40, y + 157, 19, 54)]),
        item('Plate', [rect(x + 95, y + 180, 19, 54)]), item('Plate', [rect(x + 130, y + 200, 19, 54)]), item('Plate', [rect(x + 112, y, 19, 54)]),
        item('Strip', [rect(x + 245, y + 32, 11, 42)]), item('Tab', [rect(x + 135, y + 163, 17, 10)]),
        item('Bracket L', [poly(L, x + 25, y + 42)]), item('Bracket G', [poly(G, x + 100, y + 97)]), item('Bracket G', [poly(G, x - 15, y + 225)]),
        item('Triangle A', [poly([[0, 0], [42, 42], [0, 42]], x + 150, y + 32)]), item('Triangle B', [poly([[42, 0], [42, 42], [0, 42]], x + 190, y)]),
        item('Curve', [shape(band, x + 185, y + 120)]), item('Curve', [shape(band, x + 172, y + 165)]), item('Curve', [shape(band, x + 40, y + 255)]),
        item('Ring', [circle(x + 198, y + 240, 27), circle(x + 198, y + 240, 11.5)]));
    }
    return out;
  }

  function garment() {
    var body = [[0, 60, 0, 0, 50, -45], [165, 0, -65, 0, 65, 0], [330, 60, -50, -45, -30, 45], [272, 220, 0, -60, 0, 60], [285, 380], [45, 380], [58, 220, 0, 60, 0, -60]];
    var back = [[5, 0, 0, 0, 80, 18], [285, 0, -80, 18, 0, 0], [290, 40, 0, 0, -30, 60], [262, 200, 0, -60, 0, 60], [272, 340, 0, 0, -70, 36], [18, 340, 70, 36, 0, 0], [28, 200, 0, 60, 0, -60], [0, 40, 30, 60, 0, 0]];
    var yoke = [[0, 12], [55, 0, 0, 0, 20, 85], [215, 0, -20, 85, 0, 0], [270, 12, 0, 0, -20, 40], [258, 118], [12, 118, 0, 0, 5, -60]];
    var front = [[0, 12], [50, 0, 0, 0, 40, 40], [215, 0, -40, 40, 0, 0], [265, 12, 0, 0, -20, 50], [258, 112], [8, 112, 0, 0, 5, -50]];
    var half = [[0, 22], [48, 0, 0, 0, 15, 28], [125, 30, -30, 5, 0, 0], [125, 112], [10, 112, 0, 0, 5, -50]];
    var side = [[22, 0], [46, 18, -12, 0, 12, 0], [70, 0], [98, 285], [0, 272]];
    var sleeve = [[0, 100, 0, 0, 40, -20], [118, 0, -50, 0, 50, 0], [236, 100, -40, -20, 0, 0], [205, 128, 0, 0, -60, -34], [30, 128, 60, -34, 0, 0]];
    var wave = [[0, 0, 0, 0, 60, 10], [160, 50, -60, 0, 60, 0], [320, 0, -60, 10, 0, 0], [320, 38, 0, 0, -60, 10], [160, 88, 60, 0, -60, 0], [0, 38, 60, 10, 0, 0]];
    var hem = [[0, 14, 0, 0, 80, -18], [246, 14, -80, -18, 0, 0], [250, 44, 0, 0, -80, -14], [-4, 44, 80, -14, 0, 0]];
    function p(name, s, x, y, notch) {
      var a = [item(name, [shape(s, x, y)])];
      if (notch) a.push(item(name + ' notch', [{ c: false, sw: 0, p: [x + notch[0], y + notch[1], x + notch[0], y + notch[1], x + notch[0], y + notch[1], x + notch[2], y + notch[3], x + notch[2], y + notch[3], x + notch[2], y + notch[3]] }]));
      return a;
    }
    return [].concat(
      item('Binding', [rect(0, 0, 590, 26)]), item('Belt', [rect(178, 50, 232, 26)]),
      p('Yoke', yoke, 160, 115), p('Hem', hem, 170, 245), p('Front body', body, 128, 320, [165, 0, 165, 12]),
      item('Cuff', [rect(172, 685 + 40, 320, 34)]), item('Cuff', [rect(172, 795, 320, 34)]),
      p('Half front L', half, 640, 25), [item('Half front R', [shape(half, 945, 25, -1)])], item('Placket', [rect(778, 15, 30, 158)]),
      p('Front yoke', front, 655, 170), p('Back body', back, 645, 300, [145, 13, 145, 24]),
      p('Side', side, 500, 365), p('Side', side, 985, 365),
      p('Sleeve', sleeve, 1125, 355), p('Sleeve', sleeve, 1125, 480),
      item('Band', [rect(1140, 650, 200, 32)]), item('Band', [rect(1140, 710, 200, 32)]),
      p('Wave', wave, 630, 700), p('Wave', wave, 630, 800));
  }
  return { parts: parts, garment: garment };
});

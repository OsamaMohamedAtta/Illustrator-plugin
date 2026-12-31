/* Panel UI. Talks to Illustrator through jsx/host.jsx; computes in background workers. */
(function () {
  'use strict';
  var G = window.NestGeometry, V = window.NestVerify;
  var VERSION = '0.1.3';
  var cep = window.__adobe_cep__ || null;
  var UNIT = { mm: 1, cm: 10, 'in': 25.4 };
  var PRESETS = {
    roll: [['Fabric 90 cm', 900], ['Fabric 110 cm', 1100], ['Fabric 140 cm', 1400], ['Fabric 150 cm', 1500], ['Fabric 160 cm', 1600], ['Fabric 180 cm', 1800], ['Vinyl 61 cm', 610], ['Vinyl 122 cm', 1220]],
    sheet: [['A4', 210, 297], ['A3', 297, 420], ['A2', 420, 594], ['A1', 594, 841], ['A0', 841, 1189], ['600 × 400 mm', 600, 400], ['900 × 600 mm', 900, 600], ['1220 × 2440 mm', 1220, 2440]]
  };
  var MODE_HINT = {
    outline: 'Fits the real outlines into each other. Saves the most fabric.',
    rectangle: 'Uses each piece’s bounding box. Good for straight cuts.',
    rows: 'Straight rows (or columns when horizontal), tallest first. Neat and easy to cut, but uses more fabric than Outline.'
  };
  // All lengths in mm.
  var S = {
    units: 'mm', roll: true, width: 1500, height: 1000, spacing: 5, margin: 10,
    mode: 'outline', direction: 'vertical', corner: 'tl', rotation: 2,
    detect: 'smart', includeStroke: false, useHoles: true, trim: true, time: 20, output: 'artboard', labels: false
  };
  var raw = null, pieces = [], result = null, workers = [], runId = 0, timer = null, page = 0, running = false;

  function $(id) { return document.getElementById(id); }
  function each(sel, fn) { Array.prototype.forEach.call(document.querySelectorAll(sel), fn); }

  // ------------------------------------------------------------ settings

  try {
    var saved = JSON.parse(localStorage.getItem('fabricnest') || '{}');
    Object.keys(S).forEach(function (k) { if (typeof saved[k] === typeof S[k]) S[k] = saved[k]; });
  } catch (e) { /* first run */ }
  function save() { try { localStorage.setItem('fabricnest', JSON.stringify(S)); } catch (e) { /* private mode */ } }

  /*
   * Safety net: if Illustrator restarts the panel, the pieces and the best layout come back.
   * `step` records what was going on, so a restart can be explained.
   */
  var KEEP_MS = 10 * 60 * 1000;
  function remember(step) {
    if (!cep) return;
    try {
      localStorage.setItem('fabricnest-session', JSON.stringify({
        time: Date.now(), step: step, raw: raw,
        qty: pieces.map(function (p) { return p.qty; }), fixed: pieces.map(function (p) { return p.fixed; }),
        result: result ? { data: result.data, spacing: result.run.job.spacing, margin: result.run.job.margin } : null
      }));
    } catch (e) {
      // Too large to keep: better nothing than something out of date.
      try { localStorage.removeItem('fabricnest-session'); } catch (e2) { /* no storage */ }
    }
  }
  function restore() {
    var d;
    try { d = JSON.parse(localStorage.getItem('fabricnest-session')); } catch (e) { return; }
    if (!d || !d.raw || Date.now() - d.time > KEEP_MS) return;
    raw = d.raw;
    rebuildPieces();
    if (pieces.length !== d.qty.length) return;
    pieces.forEach(function (p, i) { p.qty = d.qty[i]; p.fixed = d.fixed[i]; });
    renderPieces();
    if (!d.result) return;
    result = {
      data: d.result.data,
      run: { job: { pieces: pieces, spacing: d.result.spacing, margin: d.result.margin }, items: pieces.map(function (p) { return p.items; }), raw: raw }
    };
    result.check = V.verify(pieces, result.data, d.result.spacing, d.result.margin);
    showResult();
    say(d.step === 'idle' ? 'Your last layout was restored.' :
      'The panel restarted during “' + d.step + '”. Your best layout was restored: you can place it now.', d.step !== 'idle');
    remember('idle');
  }

  function fmt(mm, digits) {
    var d = digits === undefined ? { mm: 2, cm: 3, 'in': 4 }[S.units] : digits;
    return String(parseFloat((mm / UNIT[S.units]).toFixed(d)));
  }
  function parseLen(text) {
    var v = parseFloat(String(text).replace(',', '.'));
    return isFinite(v) && v >= 0 ? v * UNIT[S.units] : NaN;
  }

  var DETECT_HINT = {
    smart: 'Logos, seams and artwork stay with their piece. Pieces that overlap stay separate.',
    each: 'Every object or group you selected is one piece, even if they overlap.',
    touch: 'Everything that overlaps becomes one piece. Keep different pieces apart.'
  };
  var OUTPUT_HINT = {
    artboard: 'Copies the pieces to a new artboard. Your originals stay where they are.',
    document: 'Copies the pieces to a new document. Your originals stay where they are.',
    inplace: 'Moves your original pieces and resizes the active artboard to the fabric.'
  };
  function render() {
    $('outputHint').textContent = OUTPUT_HINT[S.output];
    $('detectHint').textContent = DETECT_HINT[S.detect];
    each('.len', function (el) { el.value = fmt(S[el.id]); el.classList.remove('bad'); });
    each('.unit', function (el) { el.textContent = S.units; });
    each('[data-set]', function (b) { b.setAttribute('aria-pressed', String(String(S[b.dataset.set]) === b.dataset.value)); });
    each('.sheetOnly', function (el) { el.hidden = S.roll; });
    ['includeStroke', 'useHoles', 'trim', 'labels'].forEach(function (k) { $(k).checked = S[k]; });
    ['units', 'rotation', 'time', 'output', 'detect'].forEach(function (k) { $(k).value = String(S[k]); });
    $('trim').disabled = S.roll;
    if (S.roll) $('trim').checked = true;
    $('modeHint').textContent = MODE_HINT[S.mode];
    var list = S.roll ? PRESETS.roll : PRESETS.sheet, sel = 0;
    $('preset').innerHTML = '<option value="">Custom</option>' + list.map(function (p, i) {
      if (S.width === p[1] && (S.roll || S.height === p[2])) sel = i + 1;
      return '<option value="' + i + '">' + p[0] + '</option>';
    }).join('');
    $('preset').selectedIndex = sel;
  }

  function changed(rebuild) {
    save();
    render();
    if (rebuild) rebuildPieces();
    if (result && !running) say('Settings changed. Arrange again to update the layout.');
  }

  function say(text, warn) {
    $('message').textContent = text || '';
    $('message').className = warn ? 'warn' : '';
  }

  // -------------------------------------------------------------- pieces

  function host(fn, arg, done) {
    var js = 'FabricNest.' + fn + '(' + (arg === undefined ? '' : JSON.stringify(arg).replace(/\u2028|\u2029/g, ' ')) + ')';
    cep.evalScript(js, function (r) {
      var o;
      try { o = JSON.parse(r); } catch (e) { o = { ok: false, error: 'Illustrator did not answer (' + String(r).slice(0, 120) + '). Close any open dialog and try again.' }; }
      done(o);
    });
  }

  function load() {
    say('Reading the selection…');
    host('read', undefined, function (r) {
      if (!r.ok) { say(r.error, true); return; }
      setItems(r.whole && !G.isContainer(r.items) ? [r.whole] : r.items);
    });
  }

  function setItems(items) {
    stop();
    raw = items;
    pieces = [];
    result = null;
    rebuildPieces();
    showResult();
    remember('idle');
  }

  function rebuildPieces() {
    if (!raw) return;
    var old = {};
    pieces.forEach(function (p) { old[p.items.join()] = p; });
    var b = G.buildPieces(raw, { detect: S.detect, includeStroke: S.includeStroke, useHoles: S.useHoles });
    pieces = b.pieces;
    pieces.forEach(function (p, i) {
      var o = old[p.items.join()];
      p.qty = o ? o.qty : 1;
      p.fixed = o ? o.fixed : false;
      p.name = p.items.map(function (k) { return raw[k].name; }).filter(Boolean)[0] || 'Piece ' + (i + 1);
    });
    renderPieces();
    say(b.skipped.length ? b.skipped.length + ' object(s) without a usable outline were ignored.' : '', !!b.skipped.length);
  }

  function svgPath(shapes, fn) {
    return shapes.map(function (s) {
      return [s.outer].concat(s.holes).map(function (r) {
        return 'M' + r.map(function (p) { var q = fn ? fn(p) : p; return q[0].toFixed(2) + ' ' + q[1].toFixed(2); }).join('L') + 'Z';
      }).join('');
    }).join('');
  }
  function color(i) { return 'hsl(' + (i * 137.5 + 205) % 360 + ',45%,43%)'; }

  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }

  function renderPieces() {
    $('pieceBox').hidden = !pieces.length;
    $('loadHint').hidden = !!pieces.length;
    $('pieceList').innerHTML = pieces.map(function (p, i) {
      var b = p.bbox, w = b[2] - b[0], h = b[3] - b[1], m = Math.max(w, h);
      return '<div class="piece"><svg viewBox="' + [b[0] - (m - w) / 2, b[1] - (m - h) / 2, m, m].join(' ') + '"><path fill-rule="evenodd" fill="' + color(i) + '" d="' + svgPath(p.shapes) + '"/></svg>' +
        '<div><b title="' + esc(p.name) + '">' + (i + 1) + '. ' + esc(p.name) + '</b><small>' + fmt(w, 1) + ' × ' + fmt(h, 1) + ' ' + S.units + '</small>' +
        '<label><input type="checkbox" data-fixed="' + i + '"' + (p.fixed ? ' checked' : '') + '>Never rotate</label></div>' +
        '<input class="qty" type="number" min="0" max="999" data-qty="' + i + '" value="' + p.qty + '" aria-label="Quantity of piece ' + (i + 1) + '"></div>';
    }).join('');
    countPieces();
  }
  function countPieces() {
    var n = pieces.reduce(function (a, p) { return a + p.qty; }, 0);
    $('pieceCount').textContent = pieces.length + ' pieces, ' + n + ' in total';
  }
  function qtyOf(el) { return Math.max(0, Math.min(999, Math.round(Number(el.value)) || 0)); }

  // ------------------------------------------------------------- nesting

  function start() {
    if (!pieces.length) { say(cep ? 'Load your pieces first.' : 'Choose a sample first.', true); return; }
    if (document.querySelector('.len.bad')) { say('Correct the highlighted measurements first.', true); return; }
    var steps = S.rotation, rots = [];
    for (var i = 0; i < steps; i++) rots.push(i * 360 / steps);
    var job = {
      sheet: { width: S.width, height: S.height, roll: S.roll }, margin: S.margin, spacing: S.spacing,
      rotations: rots, mode: S.mode, direction: S.direction, corner: S.corner,
      pieces: pieces.map(function (p) {
        return { shapes: p.shapes, curved: p.curved, key: p.key, bbox: p.bbox, area: p.area, qty: p.qty, rotations: p.fixed ? [0] : null };
      })
    };
    if (!job.pieces.some(function (p) { return p.qty > 0; })) { say('All quantities are zero.', true); return; }
    stop();
    result = null;
    page = 0;
    showResult();
    running = true;
    say('Optimizing…');
    var run = { job: job, trim: S.trim || S.roll, items: pieces.map(function (p) { return p.items; }), raw: raw };
    var bestCost = Infinity, tries = [], left = 0, t0 = Date.now(), id = ++runId;
    var pool = getWorkers();
    left = pool.length;
    run.tries = function () { return tries.reduce(function (a, b) { return a + (b || 0); }, 0); };

    pool.forEach(function (w, i) {
      w.onmessage = function (e) {
        var d = e.data;
        if (d.run !== id || !running) return;
        if (d.type === 'error') { finish(); say(d.message, true); return; }
        tries[i] = d.tries;
        if (d.result && d.cost < bestCost - 1e-6) {
          bestCost = d.cost;
          result = { data: d.result, run: run };
          page = Math.min(page, Math.max(0, d.result.sheets.length - 1));
          showResult();
          remember('arranging');
        }
        say('Optimizing… ' + run.tries().toLocaleString('en') + ' layouts tried');
        if (d.done && --left === 0) finish();
      };
      w.onerror = function (e) {
        workers = [];                             // start fresh ones next time
        if (running) { finish(); say('The engine stopped: ' + e.message, true); }
      };
      w.postMessage({ type: 'start', run: id, job: job, seed: i, trim: run.trim });
    });
    $('start').textContent = 'Stop and keep the best';
    $('bar').hidden = false;
    $('bar').className = S.time ? '' : 'endless';
    var limit = S.time * 1000;
    timer = setInterval(function () {
      var t = Date.now() - t0;
      if (limit) $('bar').firstElementChild.style.width = Math.min(100, 100 * t / limit) + '%';
      // Large jobs may need longer than the limit for their first layout.
      if (limit && t >= limit && result) finish();
    }, 100);
  }

  /* Created once and kept for as long as the panel is open (see worker.js). */
  function getWorkers() {
    if (!workers.length) {
      var url = URL.createObjectURL(new Blob([window.NEST_WORKER_SOURCE], { type: 'text/javascript' }));
      var n = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 4) - 1));
      for (var i = 0; i < n; i++) workers.push(new Worker(url));
    }
    return workers;
  }

  function stop() {
    if (running) workers.forEach(function (w) { w.postMessage({ type: 'stop' }); });
    clearInterval(timer);
    running = false;
    $('start').textContent = 'Arrange pieces';
    $('bar').hidden = true;
  }

  function finish() {
    stop();
    if (!result) { say('Stopped before the first layout was ready.', true); return; }
    var r = result.data, un = r.unplaced.length;
    var check = V.verify(result.run.job.pieces, r, result.run.job.spacing, result.run.job.margin);
    result.check = check;
    showResult();
    if (!check.ok) say('This layout failed the spacing check and cannot be placed:\n' + check.problems.slice(0, 3).join('\n'), true);
    else if (un) say(un + ' piece(s) are larger than the fabric and were left out.', true);
    else say('Done. Best of ' + result.run.tries().toLocaleString('en') + ' layouts.' + (cep ? ' Now click “Place in Illustrator” below.' : ' Spacing and margins checked.'));
    remember('idle');
    if (cep && check.ok) $('place').scrollIntoView({ block: 'nearest' });
  }

  // ------------------------------------------------------------- results

  function placedShapes(pl) { return V.place(result.run.job.pieces[pl.piece].shapes, pl); }

  /* Runs of the piece along one line: axis 0 = horizontal at y = at, axis 1 = vertical at x = at. */
  function runs(shapes, axis, at) {
    var xs = [], o = 1 - axis;
    shapes.forEach(function (s) {
      [s.outer].concat(s.holes).forEach(function (r) {
        for (var i = 0, j = r.length - 1; i < r.length; j = i++) {
          if ((r[i][o] > at) !== (r[j][o] > at)) xs.push(r[j][axis] + (at - r[j][o]) * (r[i][axis] - r[j][axis]) / (r[i][o] - r[j][o]));
        }
      });
    });
    return xs.sort(function (p, q) { return p - q; });
  }

  /* Where a piece's number fits best, and how large it can be. */
  function labelSpot(shapes) {
    var b = G.shapesBBox(shapes), best = { size: 0, x: (b[0] + b[2]) / 2, y: (b[1] + b[3]) / 2 };
    [0.5, 0.35, 0.65, 0.2, 0.8].forEach(function (f) {
      var y = b[1] + (b[3] - b[1]) * f, xs = runs(shapes, 0, y);
      for (var k = 0; k + 1 < xs.length; k += 2) {
        var x = (xs[k] + xs[k + 1]) / 2, ys = runs(shapes, 1, x);
        for (var m = 0; m + 1 < ys.length; m += 2) {
          if (ys[m] > y || ys[m + 1] < y) continue;
          var size = Math.min((xs[k + 1] - xs[k]) * 0.4, (ys[m + 1] - ys[m]) * 0.6, 30);
          if (size > best.size * 1.1) best = { size: size, x: x, y: (ys[m] + ys[m + 1]) / 2 };
        }
      }
    });
    best.size = Math.max(1, best.size);
    return best;
  }

  function showResult() {
    var ok = result && result.data.sheets.length;
    $('stats').hidden = !ok;
    $('pager').hidden = !ok || result.data.sheets.length < 2;
    $('place').disabled = !(cep && ok && result.check && result.check.ok);
    if (!ok) { $('preview').innerHTML = ''; return; }
    var r = result.data, sh = r.sheets[page], m = result.run.job.margin, fs = sh.width / 45;
    var body = r.placements.filter(function (p) { return p.sheet === page; }).map(function (p) {
      var s = placedShapes(p), l = labelSpot(s);
      return '<path fill-rule="evenodd" fill="' + color(p.piece) + '" d="' + svgPath(s) + '"/><text x="' + l.x + '" y="' + (l.y + l.size * 0.35) + '" font-size="' + l.size + '">' + (p.piece + 1) + '</text>';
    }).join('');
    $('preview').innerHTML = '<svg viewBox="' + [-fs, -fs, sh.width + 2 * fs, sh.height + 2 * fs].join(' ') + '" role="img" aria-label="Layout preview">' +
      '<rect width="' + sh.width + '" height="' + sh.height + '" fill="#fff"/>' +
      '<rect x="' + m + '" y="' + m + '" width="' + (sh.width - 2 * m) + '" height="' + (sh.height - 2 * m) + '" fill="none" stroke="#9aa" stroke-width="1" stroke-dasharray="4 3" vector-effect="non-scaling-stroke"/>' +
      '<g fill="#fff" font-family="sans-serif" text-anchor="middle">' + body + '</g></svg>';
    $('page').textContent = 'Sheet ' + (page + 1) + ' of ' + r.sheets.length;
    $('sEff').textContent = (r.stats.utilization * 100).toFixed(1) + '%';
    $('sLen').textContent = fmt(r.stats.usedLength, S.units === 'mm' ? 1 : 2) + ' ' + S.units;
    $('sCount').textContent = r.stats.pieces + ' of ' + (r.stats.pieces + r.unplaced.length);
    $('sGap').textContent = result.check ? (isFinite(result.check.minGap) ? fmt(result.check.minGap) + ' ' + S.units : '–') : '…';
  }

  function place() {
    var r = result.data, run = result.run;
    if (run.raw !== raw) return;
    var labels = !S.labels ? null : r.placements.map(function (p) {
      var l = labelSpot(placedShapes(p));
      return { sheet: p.sheet, x: l.x, y: l.y, size: l.size * 0.6, text: String(p.piece + 1) };
    });
    $('place').disabled = true;
    remember('placing');
    say('Placing ' + r.placements.length + ' pieces in Illustrator…');
    host('apply', {
      output: S.output, name: 'Nest', labels: labels, sheets: r.sheets, placements: r.placements,
      ids: run.items.map(function (list) { return list.map(function (i) { return run.raw[i].id; }); })
    }, function (a) {
      if (a.ok && S.output === 'inplace') {
        // The originals have moved: the loaded outlines are no longer where Illustrator has them.
        raw = null; pieces = []; result = null;
        renderPieces();
      }
      showResult();
      remember('idle');
      say(a.ok ? a.placed + ' pieces placed in “' + a.doc + '”.' : a.error, !a.ok);
    });
  }

  // -------------------------------------------------------------- events

  each('[data-set]', function (b) {
    b.addEventListener('click', function () {
      var v = b.dataset.value;
      S[b.dataset.set] = v === 'true' ? true : v === 'false' ? false : v;
      changed();
    });
  });
  each('.len', function (el) {
    el.addEventListener('change', function () {
      var v = parseLen(el.value), min = el.id === 'width' || el.id === 'height' ? 1 : 0;
      if (!(v >= min) || v > 100000) { el.classList.add('bad'); return; }
      S[el.id] = v;
      changed();
    });
  });
  ['includeStroke', 'useHoles', 'trim', 'labels'].forEach(function (k) {
    $(k).addEventListener('change', function () {
      S[k] = $(k).checked;
      if (k === 'labels') save();
      else changed(k !== 'trim');
    });
  });
  $('units').addEventListener('change', function () { S.units = this.value; save(); render(); renderPieces(); showResult(); });
  $('rotation').addEventListener('change', function () { S.rotation = Number(this.value); changed(); });
  $('detect').addEventListener('change', function () { S.detect = this.value; changed(true); showResult(); });
  $('time').addEventListener('change', function () { S.time = Number(this.value); save(); });
  $('output').addEventListener('change', function () { S.output = this.value; save(); render(); });
  $('preset').addEventListener('change', function () {
    var p = (S.roll ? PRESETS.roll : PRESETS.sheet)[this.value];
    if (!p) return;
    S.width = p[1];
    if (!S.roll) S.height = p[2];
    changed();
  });
  $('qtyAll').addEventListener('change', function () {
    var q = qtyOf(this);
    pieces.forEach(function (p) { p.qty = q; });
    renderPieces();
  });
  $('pieceList').addEventListener('change', function (e) {
    var d = e.target.dataset;
    if (d.qty) { pieces[d.qty].qty = qtyOf(e.target); e.target.value = pieces[d.qty].qty; countPieces(); }
    if (d.fixed) pieces[d.fixed].fixed = e.target.checked;
  });
  $('load').addEventListener('click', load);
  $('start').addEventListener('click', function () { if (running) finish(); else start(); });
  $('place').addEventListener('click', place);
  $('prev').addEventListener('click', function () { page = (page + result.data.sheets.length - 1) % result.data.sheets.length; showResult(); });
  $('next').addEventListener('click', function () { page = (page + 1) % result.data.sheets.length; showResult(); });
  $('fromArtboard').addEventListener('click', function () {
    host('artboard', undefined, function (r) {
      if (!r.ok) { say(r.error, true); return; }
      S.roll = false; S.width = r.width; S.height = r.height;
      changed();
    });
  });

  // --------------------------------------------------------------- setup

  function theme() {
    try {
      var c = JSON.parse(cep.getHostEnvironment()).appSkinInfo.panelBackgroundColor.color;
      document.documentElement.dataset.theme = (c.red + c.green + c.blue) / 3 > 140 ? 'light' : 'dark';
      document.documentElement.style.setProperty('--bg', 'rgb(' + [c.red, c.green, c.blue].map(Math.round).join() + ')');
    } catch (e) { /* keep the default dark theme */ }
  }
  if (cep) {
    theme();
    cep.addEventListener('com.adobe.csxs.events.ThemeColorChanged', theme);
  } else {
    $('hostLoad').hidden = true;
    $('demoLoad').hidden = false;
    $('fromArtboard').hidden = true;
    $('outputBox').hidden = true;
    $('loadHint').textContent = 'Browser preview: try the engine with sample pieces. Install the panel to use your own artwork.';
    each('[data-sample]', function (b) {
      b.addEventListener('click', function () { setItems(window.NestSamples[b.dataset.sample]()); });
    });
  }
  $('version').textContent = 'Version ' + VERSION;
  render();
  if (cep) restore();
})();

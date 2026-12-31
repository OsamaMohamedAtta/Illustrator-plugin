/*
 * FabricNest - Illustrator side (ExtendScript, ES3).
 * Every public function returns a string: a JSON object with ok:true, or ok:false + error.
 */
var FabricNest = (function () {
    var PT_MM = 25.4 / 72;
    // Artwork known since the last read(). Kept globally so it survives a panel restart.
    var G = $.global, IDENT = G.fabricNestIdent || (G.fabricNestIdent = { cache: {}, box: {}, doc: '' });

    // ------------------------------------------------------------- JSON output
    function quote(s) {
        s = String(s);
        var out = '"';
        for (var i = 0; i < s.length; i++) {
            var c = s.charCodeAt(i), ch = s.charAt(i);
            if (ch === '"' || ch === '\\') out += '\\' + ch;
            else if (c < 32 || c > 126) out += '\\u' + ('0000' + c.toString(16)).slice(-4);
            else out += ch;
        }
        return out + '"';
    }
    function fail(msg) { return '{"ok":false,"error":' + quote(msg) + '}'; }
    function num(n) { return String(Math.round(n * 1e6) / 1e6); }

    function guard(fn) {
        return function (arg) {
            var cs = null;
            try {
                if (!app.documents.length) return fail('Open an Illustrator document first.');
                cs = app.coordinateSystem;
                app.coordinateSystem = CoordinateSystem.DOCUMENTCOORDINATESYSTEM;
                return fn(arg);
            } catch (e) {
                return fail(e.message + (e.line ? ' (line ' + e.line + ')' : ''));
            } finally {
                if (cs !== null) { try { app.coordinateSystem = cs; } catch (e2) {} }
            }
        };
    }

    /* Large-canvas documents store everything at 1:10. */
    function scaleOf(doc) {
        try { if (doc.scaleFactor > 0) return doc.scaleFactor; } catch (e) {}
        return 1;
    }

    // -------------------------------------------------------- reading artwork
    /* Points are written in mm with y pointing down. */
    function pathJSON(path, k) {
        var pp = path.pathPoints, n = pp.length, a = [];
        for (var i = 0; i < n; i++) {
            var q = pp[i], c = q.anchor, l = q.leftDirection, r = q.rightDirection;
            a.push(num(c[0] * k), num(-c[1] * k), num(l[0] * k), num(-l[1] * k), num(r[0] * k), num(-r[1] * k));
        }
        var sw = 0;
        try { if (path.stroked) sw = path.strokeWidth * k; } catch (e) {}
        return '{"c":' + (path.closed ? 'true' : 'false') + ',"sw":' + num(sw) + ',"p":[' + a.join(',') + ']}';
    }

    function boxJSON(b, k) {
        var x0 = num(b[0] * k), y0 = num(-b[1] * k), x1 = num(b[2] * k), y1 = num(-b[3] * k), a = [];
        var c = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
        for (var i = 0; i < 4; i++) a.push(c[i][0], c[i][1], c[i][0], c[i][1], c[i][0], c[i][1]);
        return '{"c":true,"sw":0,"p":[' + a.join(',') + ']}';
    }

    function isClip(it) {
        try {
            if (it.typename === 'PathItem') return it.clipping;
            if (it.typename === 'CompoundPathItem') return it.pathItems.length > 0 && it.pathItems[0].clipping;
        } catch (e) {}
        return false;
    }

    /* Collect outlines as "elements"; each element is one filled object (compound paths stay whole). */
    function collect(it, k, out) {
        var i, a;
        if (it.hidden) return;
        switch (it.typename) {
        case 'PathItem':
            if (!it.guides && it.pathPoints.length > 1) out.push('{"paths":[' + pathJSON(it, k) + ']}');
            break;
        case 'CompoundPathItem':
            a = [];
            for (i = 0; i < it.pathItems.length; i++) if (it.pathItems[i].pathPoints.length > 1) a.push(pathJSON(it.pathItems[i], k));
            if (a.length) out.push('{"paths":[' + a.join(',') + ']}');
            break;
        case 'GroupItem':
            if (it.clipped) {
                // Only the clipping shape is visible, so only it defines the piece.
                for (i = 0; i < it.pageItems.length; i++) {
                    if (isClip(it.pageItems[i])) { collect(it.pageItems[i], k, out); return; }
                }
            }
            for (i = 0; i < it.pageItems.length; i++) collect(it.pageItems[i], k, out);
            break;
        default:
            // Text, images, symbols, meshes...: use the frame.
            a = it.geometricBounds;
            if (a[2] > a[0] && a[1] > a[3]) out.push('{"paths":[' + boxJSON(a, k) + ']}');
        }
    }

    function idOf(it, index) {
        var id = '';
        try { id = it.uuid || ''; } catch (e) {}
        if (!id) id = 'ref-' + index;
        IDENT.cache[id] = it;
        IDENT.box[id] = it.geometricBounds;
        return id;
    }

    function lookup(doc, id) {
        var it = null, ok = false;
        if (id.indexOf('ref-') !== 0) { try { it = doc.getPageItemFromUuid(id); } catch (e) {} }
        if (!it) it = IDENT.cache[id];
        try { ok = !!(it && it.typename); } catch (e2) {}
        if (ok) {
            var a = it.geometricBounds, b = IDENT.box[id];
            for (var i = 0; b && i < 4; i++) {
                if (Math.abs(a[i] - b[i]) > 0.01) throw new Error('The artwork was moved or changed after loading. Click "Load selection" again and arrange once more.');
            }
            return it;
        }
        throw new Error('Some of the loaded artwork no longer exists. Select the pieces and click "Load selection" again.');
    }

    /* Illustrator may hand out several wrappers for one object. */
    function same(a, b) {
        if (a === b) return true;
        try { return !!a.uuid && a.uuid === b.uuid; } catch (e) { return false; }
    }

    function selected(doc) {
        var sel = doc.selection, out = [];
        if (!sel || sel.typename === 'TextRange' || sel.length === undefined) return out;
        for (var i = 0; i < sel.length; i++) {
            var it = sel[i], p = it.parent, skip = false;
            // Skip children when their own group is selected as well.
            while (p && p.typename === 'GroupItem' || p && p.typename === 'CompoundPathItem') {
                if (p.typename === 'CompoundPathItem') it = p;
                else if (p.selected) { skip = true; break; }
                p = p.parent;
            }
            for (var j = out.length - 1; j >= 0 && !skip; j--) if (same(out[j], it)) skip = true;
            if (!skip) out.push(it);
        }
        return out;
    }

    var read = guard(function () {
        var doc = app.activeDocument, k = PT_MM * scaleOf(doc), sel = selected(doc), out = [];
        if (!sel.length) return fail('Nothing is selected. Select the pieces to arrange, then try again.');
        IDENT.cache = {};
        IDENT.box = {};
        IDENT.doc = doc.name;
        function write(it, index) {
            var els = [];
            collect(it, k, els);
            if (!els.length) return '';
            return '{"id":' + quote(idOf(it, index)) + ',"name":' + quote(it.name || '') + ',"group":' + (it.typename === 'GroupItem') +
                ',"elements":[' + els.join(',') + ']}';
        }
        var whole = '', t, i;
        // One group holds everything: send the group and its members, and let the panel decide
        // whether it is one piece or a container of pieces.
        while (sel.length === 1 && sel[0].typename === 'GroupItem' && !sel[0].clipped && sel[0].pageItems.length) {
            var inner = [];
            for (i = 0; i < sel[0].pageItems.length; i++) {
                if (!sel[0].pageItems[i].hidden && !sel[0].pageItems[i].locked) inner.push(sel[0].pageItems[i]);
            }
            if (!inner.length) break;
            whole = write(sel[0], 'whole');
            sel = inner;
        }
        for (i = 0; i < sel.length; i++) {
            t = write(sel[i], i);
            if (t) out.push(t);
        }
        if (!out.length) return fail('The selection contains no usable outlines.');
        return '{"ok":true,"doc":' + quote(doc.name) + (whole ? ',"whole":' + whole : '') + ',"items":[' + out.join(',') + ']}';
    });

    var artboard = guard(function () {
        var doc = app.activeDocument, k = PT_MM * scaleOf(doc);
        var r = doc.artboards[doc.artboards.getActiveArtboardIndex()].artboardRect;
        return '{"ok":true,"width":' + num((r[2] - r[0]) * k) + ',"height":' + num((r[1] - r[3]) * k) + '}';
    });

    // -------------------------------------------------------- writing layout
    function rad(d) { return d * Math.PI / 180; }

    /* Rotate p clockwise on screen by deg. Document coordinates have y pointing up. */
    function turn(p, deg) {
        var c = Math.cos(rad(deg)), s = Math.sin(rad(deg));
        return [p[0] * c + p[1] * s, -p[0] * s + p[1] * c];
    }

    function tempPath(layer, pts) {
        var p = layer.pathItems.add();
        p.setEntirePath(pts);
        p.filled = false;
        p.stroked = false;
        return p;
    }

    /*
     * item.transform() turns artwork around an origin that depends on the document set-up.
     * Rather than assume it, turn a probe line once per angle and measure the result.
     */
    function calibrate(layer, deg) {
        var a = [100, 40], b = [200, 40], sign = -1;
        for (var attempt = 0; attempt < 2; attempt++) {
            var probe = tempPath(layer, [a, b]);
            var m = app.getRotationMatrix(sign * deg);
            probe.transform(m, true, true, true, true, 100, Transformation.DOCUMENTORIGIN);
            var pa = probe.pathPoints[0].anchor, pb = probe.pathPoints[1].anchor;
            probe.remove();
            var want = turn([b[0] - a[0], b[1] - a[1]], deg);
            if (Math.abs(pb[0] - pa[0] - want[0]) < 0.05 && Math.abs(pb[1] - pa[1] - want[1]) < 0.05) {
                var ta = turn(a, deg);
                return { m: m, off: [pa[0] - ta[0], pa[1] - ta[1]] };
            }
            sign = -sign;
        }
        throw new Error('Rotation calibration failed.');
    }

    /* Recreate the source layers that hold pieces, in the same stacking order. */
    function copyLayers(src, doc, pieces) {
        var used = {}, map = {}, i, j;
        for (i = 0; i < pieces.length; i++) for (j = 0; j < pieces[i].length; j++) used['$' + pieces[i][j].layer.name] = true;
        (function walk(layers) {
            for (var n = layers.length - 1; n >= 0; n--) {      // bottom to top: new layers go on top
                var name = layers[n].name;
                walk(layers[n].layers);
                if (used['$' + name] && !map['$' + name]) {
                    var l = doc.layers.add();
                    l.name = name;
                    map['$' + name] = l;
                }
            }
        })(src.layers);
        return map;
    }

    /* Find free canvas space for w x h (pt): right of, below, above or left of the artboards. */
    function addArtboard(doc, w, h, gap) {
        var x0 = 1e9, y0 = -1e9, x1 = -1e9, y1 = 1e9, i, r;
        for (i = 0; i < doc.artboards.length; i++) {
            r = doc.artboards[i].artboardRect;
            x0 = Math.min(x0, r[0]); y0 = Math.max(y0, r[1]); x1 = Math.max(x1, r[2]); y1 = Math.min(y1, r[3]);
        }
        // Artwork lying outside the artboards counts too.
        try {
            var b = doc.geometricBounds;
            x0 = Math.min(x0, b[0]); y0 = Math.max(y0, b[1]); x1 = Math.max(x1, b[2]); y1 = Math.min(y1, b[3]);
        } catch (e) {}
        var spots = [[x1 + gap, y0], [x0, y1 - gap], [x0 - gap - w, y0], [x0, y0 + gap + h]];
        for (i = 0; i < spots.length; i++) {
            try {
                r = [spots[i][0], spots[i][1], spots[i][0] + w, spots[i][1] - h];
                doc.artboards.add(r);
                return { rect: r, index: doc.artboards.length - 1 };
            } catch (e2) {}
        }
        throw new Error('There is no room on the Illustrator canvas for a fabric of ' + Math.round(w * PT_MM * scaleOf(doc)) + ' x ' +
            Math.round(h * PT_MM * scaleOf(doc)) + ' mm. Use the "New document" output, a shorter fabric, or a Large Canvas document.');
    }

    /*
     * job = {
     *   output: 'artboard' | 'document' | 'inplace',
     *   sheets: [{ width, height, n }] (mm), labels, name,
     *   ids: [[itemId, ...] per piece],
     *   placements: [{ piece, copy, sheet, deg, tx, ty }]  (see engine.decode)
     * }
     */
    var apply = guard(function (job) {
        var src = app.activeDocument;
        if (IDENT.doc && src.name !== IDENT.doc) return fail('The pieces were loaded from "' + IDENT.doc + '". Switch to that document, or load the selection again.');
        var k = PT_MM * scaleOf(src), i, j, s, r, order = [], made = [], added = [];
        var pieces = [];
        for (i = 0; i < job.ids.length; i++) {
            pieces.push([]);
            for (j = 0; j < job.ids[i].length; j++) pieces[i].push(lookup(src, job.ids[i][j]));
        }

        var doc = src, toNew = job.output === 'document', shift = [0, 0], dk = k, rects = [], tmp;
        src.selection = null;

        if (toNew) {
            var big = 0;
            for (s = 0; s < job.sheets.length; s++) big = Math.max(big, job.sheets[s].width, job.sheets[s].height);
            if (big / PT_MM > 16383) return fail('Illustrator documents created by scripts are limited to 5779 mm per side. Use a shorter fabric.');
            if (scaleOf(src) !== 1) return fail('The "New document" output is not available for Large Canvas documents. Use "New artboard".');
            // Probe line that shows how coordinates shift between the two documents.
            var probe = tempPath(pieces[0][0].layer, [[0, 0], [10, 0]]);
            doc = app.documents.add(src.documentColorSpace, job.sheets[0].width / dk, job.sheets[0].height / dk);
            try {
                app.coordinateSystem = CoordinateSystem.DOCUMENTCOORDINATESYSTEM;
                tmp = probe.duplicate(doc.layers[0], ElementPlacement.PLACEATEND);
                shift = [tmp.pathPoints[0].anchor[0], tmp.pathPoints[0].anchor[1]];
                tmp.remove();
            } finally { probe.remove(); }
        }

        try {
            for (s = 0; s < job.sheets.length; s++) {
                var w = job.sheets[s].width / dk, h = job.sheets[s].height / dk;
                if (s === 0 && toNew) rects.push(doc.artboards[0].artboardRect);
                else if (s === 0 && job.output === 'inplace') {
                    i = doc.artboards.getActiveArtboardIndex();
                    r = doc.artboards[i].artboardRect;
                    r = [r[0], r[1], r[0] + w, r[1] - h];
                    doc.artboards[i].artboardRect = r;
                    rects.push(r);
                } else {
                    var ab = addArtboard(doc, w, h, 40);
                    added.push(ab.index);
                    try { doc.artboards[ab.index].name = (job.name || 'Nest') + ' ' + (s + 1); } catch (e0) {}
                    rects.push(ab.rect);
                }
            }

            // Turn origins, once per angle, on a layer that can be edited.
            var work = toNew ? doc.layers[0] : pieces[0][0].layer, cal = {}, layerMap = null;
            if (toNew) {
                doc.layers[0].name = 'fabricnest-temp';
                layerMap = copyLayers(src, doc, pieces);
                work = doc.layers.getByName('fabricnest-temp');
            }
            for (i = 0; i < job.placements.length; i++) {
                var dg = job.placements[i].deg;
                if (dg && !cal[dg]) cal[dg] = calibrate(work, dg);
            }

            // Duplicate everything before moving anything: copies start where the original is.
            for (i = 0; i < job.placements.length; i++) {
                var pl = job.placements[i], list = pieces[pl.piece], first = pl.copy === 0 && job.output === 'inplace';
                order[i] = [];
                for (j = 0; j < list.length; j++) {
                    var it = list[j];
                    if (!first) {
                        if (toNew) it = it.duplicate(layerMap['$' + list[j].layer.name], ElementPlacement.PLACEATEND);
                        else it = it.duplicate();
                        made.push(it);
                    }
                    order[i].push(it);
                }
            }
        } catch (err) {
            // Leave the document as it was.
            for (i = made.length - 1; i >= 0; i--) { try { made[i].remove(); } catch (e3) {} }
            for (i = added.length - 1; i >= 0; i--) { try { doc.artboards.remove(added[i]); } catch (e4) {} }
            if (toNew) { try { doc.close(SaveOptions.DONOTSAVECHANGES); } catch (e5) {} }
            throw err;
        }

        for (i = 0; i < job.placements.length; i++) {
            var q = job.placements[i], rc = rects[q.sheet], c = q.deg ? cal[q.deg] : null;
            // Target: turn(p) + t, with t in document points.
            var t = [rc[0] + q.tx / dk, rc[1] - q.ty / dk];
            var sh = turn(shift, q.deg);
            var dx = t[0] - sh[0] - (c ? c.off[0] : 0), dy = t[1] - sh[1] - (c ? c.off[1] : 0);
            for (j = 0; j < order[i].length; j++) {
                if (c) order[i][j].transform(c.m, true, true, true, true, 100, Transformation.DOCUMENTORIGIN);
                order[i][j].translate(dx, dy, true, true, true, true);
            }
        }

        if (toNew) {
            doc.layers.getByName('fabricnest-temp').remove();
        }
        if (job.labels) drawLabels(doc, job, rects, dk);
        if (added.length) { try { doc.artboards.setActiveArtboardIndex(added[0]); } catch (e6) {} }
        doc.selection = null;
        app.redraw();
        return '{"ok":true,"placed":' + job.placements.length + ',"doc":' + quote(doc.name) + '}';
    });

    /* Piece numbers on their own non-printing layer. */
    function drawLabels(doc, job, rects, k) {
        var l = doc.layers.add();
        l.name = 'Nest labels';
        for (var i = 0; i < job.labels.length; i++) {
            var a = job.labels[i], tf = l.textFrames.add();
            tf.contents = a.text;
            tf.textRange.characterAttributes.size = Math.max(4, a.size / k);
            tf.textRange.paragraphAttributes.justification = Justification.CENTER;
            tf.position = [rects[a.sheet][0] + a.x / k - tf.width / 2, rects[a.sheet][1] - a.y / k + tf.height / 2];
        }
        l.printable = false;
        l.locked = true;
    }

    return { read: read, artboard: artboard, apply: apply };
})();

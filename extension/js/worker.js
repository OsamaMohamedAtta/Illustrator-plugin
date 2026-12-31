/* Worker loop. Bundled with the engine into worker-bundle.js by tools/build.js.
   Workers live as long as the panel. They are told to stop, never terminated: killing busy
   workers can take down Illustrator's embedded browser, which restarts the whole panel.
   In:  { type: 'start', run, job, seed, trim } | { type: 'stop' }
   Out: { type: 'progress' | 'error', run, ... } */
/* global self, NestEngine */
(function () {
  'use strict';
  var current = null;

  function tick(me) {
    if (current !== me) return;                 // stopped, or replaced by a newer run
    try {
      if (!me.search) {
        me.ctx = NestEngine.prepare(me.job);
        me.search = NestEngine.createSearch(me.ctx, me.seed);
      }
      var s = me.search;
      if (s.run(80)) me.pending = true;
      var now = Date.now();
      if (me.pending || s.done || now - me.lastPost > 400) {
        self.postMessage({
          type: 'progress', run: me.run, tries: s.tries, done: s.done, cost: s.bestCost,
          result: me.pending && s.best ? NestEngine.decode(me.ctx, s.best, me.trim) : null
        });
        me.pending = false;
        me.lastPost = now;
      }
      if (s.done) { current = null; return; }
    } catch (err) {
      current = null;
      self.postMessage({ type: 'error', run: me.run, message: err.message });
      return;
    }
    setTimeout(function () { tick(me); }, 0);
  }

  self.onmessage = function (e) {
    var d = e.data;
    current = null;
    if (d.type !== 'start') return;
    current = { run: d.run, job: d.job, seed: d.seed, trim: !!d.trim, ctx: null, search: null, pending: false, lastPost: 0 };
    tick(current);
  };
})();

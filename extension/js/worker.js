/* Worker loop. Bundled with the engine into worker-bundle.js by tools/build.js. */
/* global self, NestEngine */
self.onmessage = function (e) {
  'use strict';
  var ctx, search, lastPost = 0;
  try {
    ctx = NestEngine.prepare(e.data.job);
    search = NestEngine.createSearch(ctx, e.data.seed);
  } catch (err) {
    self.postMessage({ type: 'error', message: err.message });
    return;
  }
  var trim = !!e.data.trim, pending = false;
  function tick() {
    try {
      if (search.run(80)) pending = true;
      var now = Date.now();
      if (pending || search.done || now - lastPost > 400) {
        self.postMessage({
          type: 'progress', tries: search.tries, done: search.done, cost: search.bestCost,
          result: pending && search.best ? NestEngine.decode(ctx, search.best, trim) : null
        });
        pending = false;
        lastPost = now;
      }
    } catch (err) {
      self.postMessage({ type: 'error', message: err.message });
      return;
    }
    if (!search.done) setTimeout(tick, 0);
  }
  tick();
};

// Sends a file to an order upload URL in 8 MB parts. Each part is its own request so a 100 MB video
// stays inside the Pages Function body limit. startUrl is the collection, for example
// /api/orders/<token>/uploads. options.headers carries the admin bearer token when this is the shop.
(function () {
  'use strict';

  function read(res) {
    return res.json().catch(function () { return {}; }).then(function (data) {
      if (!res.ok || data.ok === false) throw new Error((data && data.error) || ('Upload failed (' + res.status + ')'));
      return data;
    });
  }

  window.gssUploadFile = function (file, startUrl, options) {
    var opts = options || {};
    var headers = opts.headers || {};
    var onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : function () {};
    return fetch(startUrl, {
      method: 'POST',
      headers: Object.assign({ 'Content-Type': 'application/json' }, headers),
      body: JSON.stringify({ filename: file.name || 'file', bytes: file.size, role: opts.role || '' }),
    }).then(read).then(function (started) {
      var size = started.part_size;
      var count = started.part_count;
      var base = startUrl.replace(/\/$/, '') + '/' + started.upload_id;
      function next(i) {
        if (i >= count) return Promise.resolve();
        onProgress(i, count);
        var blob = file.slice(i * size, Math.min(file.size, (i + 1) * size));
        return fetch(base + '/' + (i + 1), {
          method: 'PUT',
          headers: Object.assign({ 'Content-Type': 'application/octet-stream' }, headers),
          body: blob,
        }).then(read).then(function () { return next(i + 1); });
      }
      return next(0).then(function () {
        onProgress(count, count);
        return fetch(base + '/complete', { method: 'POST', headers: headers }).then(read);
      });
    }).then(function (done) { return done.file; });
  };
})();

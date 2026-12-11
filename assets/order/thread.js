// Enhances the message form on the proof and order pages. With no file chosen, the form posts as usual.
// With files, each one is uploaded in parts first, then the form posts the text and the file ids.
(function () {
  'use strict';
  var form = document.getElementById('message-form');
  if (!form || !window.gssUploadFile) return;
  var input = document.getElementById('message-file');
  var status = document.getElementById('message-status');
  var wrap = document.getElementById('message-progress-wrap');
  var bar = document.getElementById('message-progress');
  var button = form.querySelector('button[type="submit"]');

  function roleFor(file) {
    if (/\.(mp4|mov|webm)$/i.test(file.name || '') || /^video\//.test(file.type || '')) return 'video';
    return 'art';
  }

  function say(text) {
    if (status) status.textContent = text;
  }

  form.addEventListener('submit', function (e) {
    var files = input && input.files ? Array.prototype.slice.call(input.files) : [];
    if (!files.length) return;
    e.preventDefault();
    if (input) input.removeAttribute('aria-invalid');
    if (files.length > 6) {
      say('You can attach up to 6 files.');
      if (input) input.setAttribute('aria-invalid', 'true');
      return;
    }
    var empty = files.some(function (file) { return !file.size; });
    if (empty) {
      say('That file is empty.');
      if (input) input.setAttribute('aria-invalid', 'true');
      return;
    }
    if (button) button.disabled = true;
    var base = form.getAttribute('data-upload');
    var ids = [];
    function one(index) {
      if (index >= files.length) return Promise.resolve();
      var file = files[index];
      return window.gssUploadFile(file, base, {
        role: roleFor(file),
        onProgress: function (done, total) {
          if (wrap) wrap.hidden = false;
          if (bar) {
            bar.max = total;
            bar.value = done;
          }
          say('Uploading ' + file.name + ', part ' + Math.min(total, done + 1) + ' of ' + total + '.');
        },
      }).then(function (stored) {
        ids.push(stored.id);
        return one(index + 1);
      });
    }
    one(0).then(function () {
      // form.submit() after the upload loses the user gesture, and Chrome then sends Origin: null.
      // Fetch keeps this page's origin, which is what the server checks.
      var data = new URLSearchParams();
      data.set('action', 'message');
      data.set('body', (document.getElementById('message-body') || {}).value || '');
      ids.forEach(function (id) { data.append('file_id', id); });
      return fetch(form.getAttribute('action') || form.action, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: data.toString(),
        credentials: 'same-origin',
      }).then(function (res) {
        if (res.redirected || res.ok) {
          window.location.assign(res.url);
          return;
        }
        return res.text().then(function (html) {
          document.open();
          document.write(html);
          document.close();
        });
      });
    }).catch(function (err) {
      say(err && err.message ? err.message : 'Upload failed.');
      if (input) input.setAttribute('aria-invalid', 'true');
      if (button) button.disabled = false;
      if (wrap) wrap.hidden = true;
    });
  });
})();

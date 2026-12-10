(function () {
  'use strict';
  var KEY = 'gss-admin-token';
  var $ = function (id) { return document.getElementById(id); };
  var token = sessionStorage.getItem(KEY) || '';

  function setStatus(el, text, bad) {
    el.textContent = text;
    el.classList.toggle('bad', !!bad);
  }

  function api(method, path, body, form) {
    if (!token) return Promise.reject(new Error('Enter your admin token first.'));
    var headers = { Authorization: 'Bearer ' + token };
    var payload;
    if (form) payload = form;
    else if (body) {
      headers['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    return fetch(path, {
      method: method,
      headers: headers,
      body: payload,
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (!res.ok || data.ok === false) throw new Error(data.error || 'Request failed (' + res.status + ')');
        return data;
      });
    });
  }

  var previewUrl = '';
  function showPreview(file) {
    var box = $('p-preview');
    if (!box) return;
    box.textContent = '';
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = '';
    if (!file) return;
    var name = document.createElement('p');
    name.className = 'adm-help';
    name.textContent = file.name + ' (' + Math.max(1, Math.round(file.size / 1024)) + ' KB)';
    box.appendChild(name);
    if (!/^image\/(png|jpeg|webp|gif)$/.test(file.type) && !/\.(png|jpe?g|webp|gif)$/i.test(file.name)) return;
    previewUrl = URL.createObjectURL(file);
    var img = document.createElement('img');
    img.className = 'adm-preview';
    img.alt = 'Preview of the proof file you are about to send';
    img.src = previewUrl;
    box.appendChild(img);
  }

  function clearProofProblem() {
    $('p-file').setCustomValidity('');
    $('p-url').setCustomValidity('');
    $('p-file').removeAttribute('aria-invalid');
    $('p-url').removeAttribute('aria-invalid');
    var out = $('proof-result');
    if (out.classList.contains('bad')) setStatus(out, '', false);
  }

  function setProofFile(file) {
    var input = $('p-file');
    try {
      var list = new DataTransfer();
      list.items.add(file);
      input.files = list.files;
    } catch (err) {
      setStatus($('proof-result'), 'Could not attach that drop. Use Choose file instead.', true);
      return;
    }
    clearProofProblem();
    showPreview(file);
  }

  function parseItems(text) {
    return text.split('\n').map(function (l) { return l.trim(); }).filter(Boolean).map(function (line) {
      if (line.indexOf('|') >= 0) {
        var p = line.split('|').map(function (s) { return s.trim(); });
        var cents = Math.round(parseFloat(String(p[2] || '').replace(/[$,]/g, '')) * 100);
        var item = { name: p[0], quantity: parseInt(p[1] || '1', 10), unit_amount_cents: cents };
        if (p[0].toLowerCase() === 'shipping') item.sku = 'shipping';
        return item;
      }
      var m = /^(\S+)(?:\s*[xX*]\s*(\d+))?$/.exec(line);
      if (!m) throw new Error('Could not read the item line: ' + line);
      return { sku: m[1], quantity: m[2] ? parseInt(m[2], 10) : 1 };
    });
  }

  function linkResult(el, label, url, extra) {
    el.classList.remove('bad');
    el.textContent = '';
    var a = document.createElement('a');
    a.href = url;
    a.textContent = url;
    a.target = '_blank';
    a.rel = 'noopener';
    el.appendChild(document.createTextNode(label + ' '));
    el.appendChild(a);
    if (extra) el.appendChild(document.createTextNode('\n' + extra));
  }

  function emailLine(data) {
    return data.email && data.email.sent ? 'Email sent to the customer.' : 'The email did NOT send' + (data.email && data.email.error ? ' (' + data.email.error + ')' : '') + '. Send the link yourself.';
  }

  function loadOrders() {
    return api('GET', '/api/admin/orders').then(function (data) {
      var body = $('orders');
      body.textContent = '';
      data.orders.forEach(function (o) {
        var tr = document.createElement('tr');
        tr.style.cursor = 'pointer';
        tr.title = 'Use this order number';
        tr.addEventListener('click', function () {
          $('p-order').value = o.id;
          $('t-order').value = o.id;
          if ($('m-order')) $('m-order').value = o.id;
          $('p-file').focus();
          loadThread(o.id);
        });
        [o.id, o.status === 'awaiting_proof' ? 'needs proof' : o.status, o.customer_email, '$' + (o.subtotal_cents / 100).toFixed(2), o.created_at.slice(0, 16).replace('T', ' ')].forEach(function (v) {
          var td = document.createElement('td');
          td.textContent = v;
          tr.appendChild(td);
        });
        body.appendChild(tr);
      });
    });
  }

  $('token-form').addEventListener('submit', function (e) {
    e.preventDefault();
    token = $('token').value.trim();
    sessionStorage.setItem(KEY, token);
    $('token').value = '';
    loadOrders().then(function () { setStatus($('token-status'), 'Token accepted.'); }).catch(function (err) { setStatus($('token-status'), err.message, true); });
  });

  $('create-form').addEventListener('submit', function (e) {
    e.preventDefault();
    var out = $('create-result');
    setStatus(out, 'Creating...');
    var urls = $('c-proof').value.split('\n').map(function (s) { return s.trim(); }).filter(Boolean);
    var payload;
    try {
      payload = { customer_email: $('c-email').value.trim(), customer_name: $('c-name').value.trim(), line_items: parseItems($('c-items').value), proof_image_urls: urls, proof_note: $('c-note').value.trim() };
    } catch (err) { setStatus(out, err.message, true); return; }
    api('POST', '/api/admin/orders', payload)
      .then(function (data) { linkResult(out, 'Order ' + data.order_id + ' created. Proof link:', data.proof_url, emailLine(data)); loadOrders(); })
      .catch(function (err) { setStatus(out, err.message, true); });
  });

  $('p-file').addEventListener('change', function () {
    clearProofProblem();
    showPreview($('p-file').files && $('p-file').files[0]);
  });

  (function wireDrop() {
    var drop = $('p-drop');
    var depth = 0;
    function clearDrop() {
      depth = 0;
      drop.classList.remove('over');
      $('p-drop-state').textContent = '';
    }
    drop.addEventListener('dragenter', function (e) {
      e.preventDefault();
      depth += 1;
      drop.classList.add('over');
      $('p-drop-state').textContent = 'Release to attach this file.';
    });
    drop.addEventListener('dragover', function (e) { e.preventDefault(); });
    drop.addEventListener('dragleave', function () {
      depth -= 1;
      if (depth <= 0) clearDrop();
    });
    drop.addEventListener('drop', function (e) {
      e.preventDefault();
      clearDrop();
      var file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (file) setProofFile(file);
    });
  })();

  $('p-url').addEventListener('input', function () {
    clearProofProblem();
  });

  $('proof-form').addEventListener('submit', function (e) {
    e.preventDefault();
    var out = $('proof-result');
    var fileInput = $('p-file');
    var urlInput = $('p-url');
    var file = fileInput.files && fileInput.files[0];
    var url = urlInput.value.trim();
    var problem = '';
    if (!file && !url) problem = 'Choose a proof file or paste an https link.';
    else if (file && file.size > 20 * 1024 * 1024) problem = 'That file is larger than 20 MB.';
    else if (file && file.size < 1) problem = 'That file is empty.';
    fileInput.setCustomValidity(problem || '');
    urlInput.setCustomValidity(!file && problem ? problem : '');
    if (problem) {
      var invalid = file ? fileInput : urlInput;
      invalid.setAttribute('aria-invalid', 'true');
      setStatus(out, problem, true);
      invalid.focus();
      $('proof-form').reportValidity();
      return;
    }
    fileInput.removeAttribute('aria-invalid');
    urlInput.removeAttribute('aria-invalid');
    var orderId = $('p-order').value.trim();
    var path = '/api/admin/orders/' + encodeURIComponent(orderId) + '/proof';
    var video = $('p-video') && $('p-video').files && $('p-video').files[0];
    function sendProof(videoFile) {
      if (file) {
        setStatus(out, 'Uploading...');
        var fd = new FormData();
        fd.append('file', file);
        if ($('p-note') && $('p-note').value) fd.append('proof_note', $('p-note').value);
        if (videoFile) fd.append('proof_video_id', videoFile.id);
        return api('POST', path, null, fd);
      }
      setStatus(out, 'Saving...');
      var payload = { proof_image_url: url };
      if (videoFile) payload.proof_video_id = videoFile.id;
      return api('POST', path, payload);
    }
    var pending = video ? (function () {
      if (!window.gssUploadFile) return Promise.reject(new Error('Upload script did not load.'));
      if (video.size > 100 * 1024 * 1024) return Promise.reject(new Error('That video is larger than 100 MB.'));
      if (!video.size) return Promise.reject(new Error('That video is empty.'));
      setStatus(out, 'Uploading video...');
      return window.gssUploadFile(video, '/api/admin/orders/' + encodeURIComponent(orderId) + '/uploads', {
        headers: { Authorization: 'Bearer ' + token },
        role: 'proof_video',
        onProgress: function (done, total) { setStatus(out, 'Uploading video, part ' + Math.min(total, done + 1) + ' of ' + total + '...'); },
      }).then(sendProof);
    })() : sendProof(null);
    var btn = $('p-submit');
    btn.disabled = true;
    pending.then(function (data) {
      linkResult(out, 'Proof version ' + data.proof_version + ' added. Link:', data.proof_url, emailLine(data));
      fileInput.value = '';
      showPreview(null);
      loadOrders();
    }).catch(function (err) {
      setStatus(out, err.message, true);
    }).then(function () {
      btn.disabled = false;
    });
  });

  $('track-form').addEventListener('submit', function (e) {
    e.preventDefault();
    var out = $('track-result');
    setStatus(out, 'Saving...');
    var payload = { carrier: $('t-carrier').value.trim(), tracking_number: $('t-number').value.trim() };
    if ($('t-url').value.trim()) payload.tracking_url = $('t-url').value.trim();
    api('POST', '/api/admin/orders/' + encodeURIComponent($('t-order').value.trim()) + '/tracking', payload)
      .then(function (data) { linkResult(out, 'Marked shipped. Customer status page:', data.order_url, emailLine(data)); loadOrders(); })
      .catch(function (err) { setStatus(out, err.message, true); });
  });

  $('refresh').addEventListener('click', function () {
    loadOrders().catch(function (err) { setStatus($('token-status'), err.message, true); });
  });

  function fileRole(file, walkaround) {
    var video = /\.(mp4|mov|webm)$/i.test(file.name || '') || /^video\//.test(file.type || '');
    if (walkaround) return 'proof_video';
    return video ? 'video' : 'art';
  }

  function renderThread(data) {
    var thread = $('m-thread');
    var files = $('m-files');
    if (!thread || !files) return;
    thread.textContent = '';
    files.textContent = '';
    var heading = document.createElement('h3');
    heading.textContent = 'Thread';
    thread.appendChild(heading);
    (data.messages || []).forEach(function (m) {
      var box = document.createElement('div');
      box.className = 'adm-msg';
      var who = document.createElement('p');
      var whoName = document.createElement('strong');
      whoName.textContent = m.author === 'admin' ? 'Get Seen Signs' : 'Customer';
      who.appendChild(whoName);
      who.appendChild(document.createTextNode(' ' + (m.created_at || '').replace('T', ' ').slice(0, 16)));
      box.appendChild(who);
      if (m.body) {
        var said = document.createElement('p');
        said.textContent = m.body;
        box.appendChild(said);
      }
      thread.appendChild(box);
    });
    if (!(data.messages || []).length) {
      var empty = document.createElement('p');
      empty.className = 'adm-help';
      empty.textContent = 'No messages yet.';
      thread.appendChild(empty);
    }
    var fileHeading = document.createElement('h3');
    fileHeading.textContent = 'Files';
    files.appendChild(fileHeading);
    (data.files || []).forEach(function (file) {
      var row = document.createElement('div');
      row.className = 'adm-msg';
      var title = document.createElement('p');
      title.textContent = file.filename + ' (' + Math.max(1, Math.round(file.bytes / 1024)) + ' KB, ' + file.role + ')';
      row.appendChild(title);
      if (file.dpi_text) {
        var note = document.createElement('p');
        note.className = 'adm-help';
        note.textContent = file.dpi_text;
        row.appendChild(note);
      }
      var link = document.createElement('button');
      link.type = 'button';
      link.className = 'btn btn-line btn-sm';
      link.textContent = (file.ext === 'mp4' || file.ext === 'webm') ? 'Play' : 'Download';
      link.addEventListener('click', function () { openFile(file, row); });
      row.appendChild(link);
      files.appendChild(row);
    });
  }

  function openFile(file, row) {
    fetch('/order-files/' + encodeURIComponent(file.id), { headers: { Authorization: 'Bearer ' + token } }).then(function (res) {
      if (!res.ok) throw new Error('Could not open that file.');
      return res.blob();
    }).then(function (blob) {
      var url = URL.createObjectURL(blob);
      if (file.ext === 'mp4' || file.ext === 'webm') {
        var video = document.createElement('video');
        video.controls = true;
        video.playsInline = true;
        video.setAttribute('playsinline', '');
        video.width = 640;
        video.height = 360;
        video.src = url;
        row.appendChild(video);
        return;
      }
      var a = document.createElement('a');
      a.href = url;
      a.download = file.filename || 'file';
      a.textContent = 'Save ' + (file.filename || 'file');
      row.appendChild(a);
      a.click();
    }).catch(function (err) { setStatus($('m-result'), err.message, true); });
  }

  function loadThread(id) {
    if (!id) return Promise.resolve();
    return api('GET', '/api/admin/orders/' + encodeURIComponent(id)).then(renderThread);
  }

  if ($('msg-form')) $('msg-form').addEventListener('submit', function (e) {
    e.preventDefault();
    var out = $('m-result');
    var orderId = $('m-order').value.trim();
    var chosen = $('m-file').files ? Array.prototype.slice.call($('m-file').files) : [];
    var walkaround = $('m-proof-video').checked;
    if (walkaround && !chosen.some(function (file) { return /\.(mp4|webm)$/i.test(file.name || ''); })) {
      setStatus(out, 'A proof walkaround must be an MP4 or WebM video.', true);
      return;
    }
    var btn = $('m-submit');
    btn.disabled = true;
    setStatus(out, chosen.length ? 'Uploading...' : 'Sending...');
    var ids = [];
    function one(index) {
      if (index >= chosen.length) return Promise.resolve();
      var file = chosen[index];
      return window.gssUploadFile(file, '/api/admin/orders/' + encodeURIComponent(orderId) + '/uploads', {
        headers: { Authorization: 'Bearer ' + token },
        role: fileRole(file, walkaround && /\.(mp4|webm)$/i.test(file.name || '')),
        onProgress: function (done, total) {
          var bar = $('message-progress');
          $('message-progress-wrap').hidden = false;
          if (bar) { bar.max = total; bar.value = done; }
          setStatus(out, 'Uploading ' + file.name + ', part ' + Math.min(total, done + 1) + ' of ' + total + '...');
        },
      }).then(function (stored) { ids.push(stored.id); return one(index + 1); });
    }
    one(0).then(function () {
      return api('POST', '/api/admin/orders/' + encodeURIComponent(orderId) + '/messages', { body: $('m-body').value, file_ids: ids });
    }).then(function (data) {
      $('message-progress-wrap').hidden = true;
      setStatus(out, data.email && data.email.sent ? 'Message sent. The customer was emailed.' : 'Message saved. The email did NOT send.');
      $('m-body').value = '';
      $('m-file').value = '';
      $('m-proof-video').checked = false;
      return loadThread(orderId);
    }).catch(function (err) {
      $('message-progress-wrap').hidden = true;
      setStatus(out, err.message, true);
    }).then(function () { btn.disabled = false; });
  });

  if (token) loadOrders().then(function () { setStatus($('token-status'), 'Using the token from this tab.'); }).catch(function (err) { setStatus($('token-status'), err.message, true); });
})();

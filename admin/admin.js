(function () {
  'use strict';
  var KEY = 'gss-admin-token';
  var $ = function (id) { return document.getElementById(id); };
  var token = '';
  var authMode = '';
  var lastPath = '';
  var pendingFocus = false;

  var STATUS_LABEL = {
    awaiting_proof: 'needs proof',
    proof_sent: 'Proof sent',
    revision_requested: 'Changes requested',
    approved: 'Approved',
    paid: 'Paid, in production',
    shipped: 'Shipped',
    delivered: 'Delivered',
  };

  function el(tag, attrs, kids) {
    var node = document.createElement(tag);
    attrs = attrs || {};
    Object.keys(attrs).forEach(function (key) {
      var value = attrs[key];
      if (value == null || value === false) return;
      if (key === 'class') node.className = value;
      else if (key === 'text') node.textContent = value;
      else if (key === 'for') node.htmlFor = value;
      else node.setAttribute(key, value === true ? '' : value);
    });
    (kids || []).forEach(function (kid) {
      if (kid == null || kid === false) return;
      node.appendChild(typeof kid === 'string' ? document.createTextNode(kid) : kid);
    });
    return node;
  }

  function setStatus(node, text, bad) {
    if (!node) return;
    node.textContent = text || '';
    node.classList.toggle('bad', !!bad);
  }

  function money(cents) {
    var n = Number(cents) || 0;
    return (n < 0 ? '-$' : '$') + (Math.abs(n) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  // The time zone this phone or computer is set to (like America/New_York). The server uses it for the week and
  // month cut-offs on the overview and Money pages.
  function deviceZone() {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/New_York';
    } catch (err) {
      return 'America/New_York';
    }
  }

  function when(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso);
    return new Intl.DateTimeFormat('en-US', {
      timeZoneName: 'short',
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    }).format(d);
  }

  function statusText(order) {
    if (order && order.delivered_at) return STATUS_LABEL.delivered;
    var status = order && order.status ? order.status : order;
    return STATUS_LABEL[status] || status || '';
  }

  function authHeaders() {
    if (authMode === 'access' || !token) return {};
    return { Authorization: 'Bearer ' + token };
  }

  function readJson(res) {
    return res.json().catch(function () { return {}; }).then(function (data) {
      return { res: res, data: data };
    });
  }

  function api(method, path, body, form) {
    if (authMode !== 'access' && !token) return Promise.reject(new Error('Enter your admin token first.'));
    var headers = authHeaders();
    var payload;
    if (form) payload = form;
    else if (body) {
      headers = Object.assign({ 'Content-Type': 'application/json' }, headers);
      payload = JSON.stringify(body);
    }
    return fetch(path, { method: method, headers: headers, body: payload }).then(readJson).then(function (out) {
      if (!out.res.ok || out.data.ok === false) throw new Error(out.data.error || 'Request failed (' + out.res.status + ')');
      return out.data;
    });
  }

  function parseHash() {
    var raw = (location.hash || '#/overview').replace(/^#/, '');
    if (raw.charAt(0) !== '/') raw = '/' + raw;
    var q = raw.indexOf('?');
    var path = (q === -1 ? raw : raw.slice(0, q)).replace(/\/+$/, '') || '/';
    var params = new URLSearchParams(q === -1 ? '' : raw.slice(q + 1));
    return { path: path, params: params };
  }

  function go(hash) {
    if (location.hash === hash) render();
    else location.hash = hash;
  }

  function markNav(path) {
    document.querySelectorAll('.adm-nav a').forEach(function (link) {
      var route = link.getAttribute('data-route');
      var on = path === route || path.indexOf(route + '/') === 0;
      if (on) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    });
  }

  function takeFocus() {
    if (!pendingFocus) return;
    pendingFocus = false;
    var heading = $('view') && $('view').querySelector('h1');
    if (!heading) return;
    heading.tabIndex = -1;
    heading.focus();
  }

  function parkTools() {
    ['create-card', 'proof-card', 'track-card', 'thread-card'].forEach(function (id) {
      var node = $(id);
      if (node && node.parentNode !== $('park')) $('park').appendChild(node);
    });
  }

  function clearView() {
    parkTools();
    $('view').textContent = '';
    setStatus($('view-status'), '', false);
  }

  function showApp(data) {
    $('boot').hidden = true;
    $('gate').hidden = true;
    $('shell').hidden = false;
    var who = $('who');
    who.textContent = '';
    if (data.auth === 'access' && data.email) {
      who.appendChild(document.createTextNode('Signed in as ' + data.email + ' '));
      who.appendChild(el('a', { href: '/cdn-cgi/access/logout', text: 'Log out' }));
    } else {
      who.appendChild(document.createTextNode('Signed in with admin token. '));
      var forget = el('button', { type: 'button', class: 'btn btn-line btn-sm', text: 'Forget token' });
      forget.addEventListener('click', function () {
        token = '';
        authMode = '';
        sessionStorage.removeItem(KEY);
        showGate('');
      });
      who.appendChild(forget);
    }
  }

  function showGate(message) {
    $('boot').hidden = true;
    $('shell').hidden = true;
    $('gate').hidden = false;
    if (message) setStatus($('token-status'), message, true);
    var field = $('token');
    if (field) field.focus();
  }

  function safeUrl(value) {
    try {
      var url = new URL(value, location.origin);
      if (url.protocol !== 'https:' && url.protocol !== 'http:') return '';
      if (url.protocol === 'http:' && url.origin !== location.origin) return '';
      return url.href;
    } catch (err) {
      return '';
    }
  }

  var COUNT_CARDS = [
    ['awaiting_proof', 'New', 'needs proof'],
    ['proof_sent', 'Proof sent', ''],
    ['revision_requested', 'Changes requested', ''],
    ['approved', 'Approved', ''],
    ['paid', 'Paid, in production', ''],
    ['shipped', 'Shipped', ''],
    ['delivered', 'Delivered', ''],
  ];

  function actionList(title, rows, empty) {
    var card = el('section', { class: 'adm-card' }, [el('h2', { text: title })]);
    if (!rows || !rows.length) {
      card.appendChild(el('p', { class: 'adm-help', text: empty }));
      return card;
    }
    rows.forEach(function (row) {
      var bits = [row.customer_name || row.customer_email || 'Customer'];
      if (row.product) bits.push(row.product);
      if (row.snippet) bits.push(row.snippet);
      card.appendChild(el('a', { class: 'adm-action', href: '#/orders/' + encodeURIComponent(row.id) }, [
        el('b', { text: row.id + ' · ' + when(row.created_at) }),
        el('span', { text: bits.join(' — ') }),
      ]));
    });
    return card;
  }

  function requestList(title, rows, path, empty) {
    var card = el('section', { class: 'adm-card' }, [el('h2', { text: title })]);
    if (!rows || !rows.length) {
      card.appendChild(el('p', { class: 'adm-help', text: empty }));
      return card;
    }
    rows.forEach(function (row) {
      card.appendChild(el('a', { class: 'adm-action', href: '#' + path + '/' + encodeURIComponent(row.ref) }, [
        el('b', { text: row.ref + ' · ' + when(row.created_at) }),
        el('span', { text: [row.customer_name || row.customer_email, row.product].filter(Boolean).join(' — ') }),
      ]));
    });
    return card;
  }

  function renderOverview(data) {
    document.title = 'Overview | Get Seen Signs';
    clearView();
    var view = $('view');
    view.appendChild(el('h1', { text: 'Overview' }));
    view.appendChild(el('p', { class: 'adm-help', text: 'Times are in your device\'s time zone. A paid order is in production until it ships.' }));
    var stats = el('div', { class: 'adm-stats' });
    COUNT_CARDS.forEach(function (card) {
      var count = data.counts && data.counts[card[0]];
      stats.appendChild(el('a', { class: 'adm-stat', href: '#/orders?status=' + card[0] }, [
        el('strong', { text: String(count || 0) }),
        el('span', { text: card[1] + (card[2] ? ' · ' + card[2] : '') }),
      ]));
    });
    var quotes = data.quote_requests || {};
    stats.appendChild(el('a', { class: 'adm-stat', href: '#/quotes' }, [
      el('strong', { text: String(quotes.total || 0) }),
      el('span', { text: 'Quote requests' + (quotes.by_status ? ' · ' + quotes.by_status.new + ' new, ' + quotes.by_status.won + ' won' : '') + (quotes.needs_attention ? ' · ' + quotes.needs_attention + ' not emailed' : '') }),
    ]));
    view.appendChild(stats);
    if (data.archived_orders) {
      view.appendChild(el('p', { class: 'adm-help' }, [
        document.createTextNode(data.archived_orders + (data.archived_orders === 1 ? ' archived order is' : ' archived orders are') + ' left out of these numbers. '),
        el('a', { href: '#/orders?archived=1', text: 'See archived orders' }),
      ]));
    }
    var revenue = data.revenue || {};
    view.appendChild(el('h2', { text: 'Paid' }));
    view.appendChild(el('div', { class: 'adm-money' }, [
      el('div', {}, [el('strong', { text: money(revenue.week_cents) }), el('span', { text: 'This week' })]),
      el('div', {}, [el('strong', { text: money(revenue.month_cents) }), el('span', { text: 'This month' })]),
      el('div', {}, [el('strong', { text: money(revenue.all_time_cents) }), el('span', { text: 'All time' })]),
    ]));
    var needs = data.needs_action || {};
    var split = el('div', { class: 'adm-split' });
    split.appendChild(actionList('New orders without a proof', needs.new_without_proof, 'No new orders are waiting on a proof.'));
    split.appendChild(actionList('Messages waiting on a reply', needs.messages_awaiting_reply, 'No customer messages are waiting.'));
    split.appendChild(actionList('Approved, not paid', needs.approved_not_paid, 'No approved orders are waiting on payment.'));
    split.appendChild(actionList('Paid, no tracking', needs.paid_no_tracking, 'Every paid order has tracking, or none are paid yet.'));
    split.appendChild(actionList('Supplier running late', needs.supplier_late, 'No supplier is past its ship-by date.'));
    split.appendChild(actionList('Paid, not sent to a supplier', needs.paid_no_supplier, 'Every paid order has a supplier.'));
    split.appendChild(requestList('Quotes not answered after a day', data.quotes_waiting, '/quotes', 'Every quote has been answered.'));
    split.appendChild(requestList('New reorder requests', data.reorders_new, '/reorders', 'No new reorder requests.'));
    view.appendChild(split);
    var signupCard = el('section', { class: 'adm-card' }, [el('h2', { text: 'Recent email signups' })]);
    var signups = data.recent_signups || [];
    if (!signups.length) signupCard.appendChild(el('p', { class: 'adm-help', text: 'No signups yet.' }));
    signups.forEach(function (row) {
      signupCard.appendChild(el('p', {}, [
        el('b', { text: row.email }),
        document.createTextNode(' · ' + when(row.created_at) + (row.source ? ' · ' + row.source : '')),
      ]));
    });
    signupCard.appendChild(el('p', {}, [el('a', { href: '#/signups', text: 'All signups' })]));
    view.appendChild(signupCard);
    takeFocus();
  }

  function sortButtons(params) {
    var current = (params.get('sort') || 'created') + ':' + (params.get('dir') || 'desc');
    var columns = [
      ['created', 'Order'],
      ['customer', 'Customer'],
      ['activity', 'Activity'],
      ['total', 'Total'],
      ['status', 'Status'],
    ];
    return columns.map(function (col) {
      var dir = params.get('sort') === col[0] && (params.get('dir') || 'desc') === 'asc' ? 'desc' : 'asc';
      if (params.get('sort') !== col[0] && (col[0] === 'created' || col[0] === 'activity' || col[0] === 'total')) dir = 'desc';
      if (params.get('sort') !== col[0]) dir = col[0] === 'customer' || col[0] === 'status' ? 'asc' : 'desc';
      var th = el('th', { scope: 'col' });
      if (params.get('sort') === col[0] || (!params.get('sort') && col[0] === 'created')) {
        th.setAttribute('aria-sort', (params.get('dir') || 'desc') === 'asc' ? 'ascending' : 'descending');
      }
      var button = el('button', { type: 'button', text: col[1], 'aria-description': 'Sortable' });
      button.addEventListener('click', function () {
        var next = new URLSearchParams(params);
        var active = (next.get('sort') || 'created') === col[0];
        var nowDir = next.get('dir') || 'desc';
        next.set('sort', col[0]);
        next.set('dir', active ? (nowDir === 'asc' ? 'desc' : 'asc') : dir);
        go(ordersHash(next));
      });
      th.appendChild(button);
      return th;
    });
  }

  function ordersHash(params) {
    var q = new URLSearchParams();
    ['q', 'status', 'from', 'to', 'archived', 'sort', 'dir'].forEach(function (key) {
      var value = params.get(key);
      if (!value) return;
      if (key === 'sort' && value === 'created' && (params.get('dir') || 'desc') === 'desc') return;
      if (key === 'dir' && value === 'desc' && (params.get('sort') || 'created') === 'created') return;
      q.set(key, value);
    });
    var text = q.toString();
    return '#/orders' + (text ? '?' + text : '');
  }

  function renderOrders(params, data) {
    document.title = 'Orders | Get Seen Signs';
    clearView();
    var view = $('view');
    view.appendChild(el('h1', { text: params.get('archived') === '1' ? 'Archived orders' : 'Orders' }));
    view.appendChild(el('p', { class: 'adm-help', text: params.get('archived') === '1'
      ? 'Archived orders are hidden from the dashboard, counts and revenue. Open one to restore it.'
      : 'Archived orders (test orders and the like) are hidden here and left out of the counts and revenue.' }));
    var form = el('form', { class: 'adm-filters' });
    var search = el('input', { type: 'search', name: 'q', value: params.get('q') || '', placeholder: 'Name, email, order, product' });
    var status = el('select', { name: 'status' });
    [
      ['', 'All statuses'],
      ['awaiting_proof', 'needs proof'],
      ['proof_sent', 'Proof sent'],
      ['revision_requested', 'Changes requested'],
      ['approved', 'Approved'],
      ['paid', 'Paid, in production'],
      ['shipped', 'Shipped'],
      ['delivered', 'Delivered'],
    ].forEach(function (pair) {
      var opt = el('option', { value: pair[0], text: pair[1] });
      if ((params.get('status') || '') === pair[0]) opt.selected = true;
      status.appendChild(opt);
    });
    var sort = el('select', { name: 'sort' });
    [
      ['created:desc', 'Newest'],
      ['created:asc', 'Oldest'],
      ['activity:desc', 'Latest activity'],
      ['total:desc', 'Total, high to low'],
      ['total:asc', 'Total, low to high'],
      ['customer:asc', 'Customer A to Z'],
      ['status:asc', 'Status'],
    ].forEach(function (pair) {
      var opt = el('option', { value: pair[0], text: pair[1] });
      var current = (params.get('sort') || 'created') + ':' + (params.get('dir') || 'desc');
      if (current === pair[0]) opt.selected = true;
      sort.appendChild(opt);
    });
    form.appendChild(el('label', { text: 'Search' }, [search]));
    form.appendChild(el('label', { text: 'Status' }, [status]));
    form.appendChild(el('label', { text: 'From' }, [el('input', { type: 'date', name: 'from', value: params.get('from') || '' })]));
    form.appendChild(el('label', { text: 'To' }, [el('input', { type: 'date', name: 'to', value: params.get('to') || '' })]));
    form.appendChild(el('label', { text: 'Sort' }, [sort]));
    var showArchived = el('input', { type: 'checkbox', id: 'o-archived', name: 'archived', value: '1' });
    showArchived.checked = params.get('archived') === '1';
    form.appendChild(el('label', { class: 'adm-check', for: 'o-archived' }, [showArchived, 'Archived orders only']));
    form.appendChild(el('button', { class: 'btn btn-y btn-sm', type: 'submit', text: 'Apply' }));
    form.addEventListener('submit', function (event) {
      event.preventDefault();
      var next = new URLSearchParams();
      var fields = new FormData(form);
      ['q', 'status', 'from', 'to', 'archived'].forEach(function (key) {
        var value = String(fields.get(key) || '').trim();
        if (value) next.set(key, value);
      });
      var chosen = String(fields.get('sort') || 'created:desc').split(':');
      next.set('sort', chosen[0] || 'created');
      next.set('dir', chosen[1] || 'desc');
      go(ordersHash(next));
    });
    view.appendChild(form);

    var orders = (data && data.orders) || [];
    view.appendChild(el('p', { class: 'adm-help', text: orders.length + ' shown' + (data && data.match_count > orders.length ? ' of ' + data.match_count : '') + '.' }));
    var wrap = el('div', { class: 'adm-scroll', tabindex: '0', role: 'region', 'aria-labelledby': 'orders-caption' });
    var table = el('table', { class: 'adm-table', id: 'orders-table' });
    var caption = el('caption', { id: 'orders-caption', text: 'Orders' });
    table.appendChild(caption);
    var head = el('tr', {}, sortButtons(params).concat([el('th', { scope: 'col', text: 'Product' })]));
    table.appendChild(el('thead', {}, [head]));
    var body = el('tbody');
    if (!orders.length) {
      body.appendChild(el('tr', {}, [el('td', { colspan: '6', text: 'No orders match.' })]));
    }
    orders.forEach(function (o) {
      var tr = el('tr');
      var link = el('a', { href: '#/orders/' + encodeURIComponent(o.id), text: o.id });
      var th = el('th', { scope: 'row' }, [link, el('div', { class: 'adm-help', text: when(o.created_at) })]);
      tr.appendChild(th);
      tr.addEventListener('click', function (event) {
        if (event.target.closest && event.target.closest('a')) return;
        $('p-order').value = o.id;
        location.hash = '#/orders/' + encodeURIComponent(o.id);
      });
      [
        ['Customer', (o.customer_name || '') + (o.customer_name && o.customer_email ? ' · ' : '') + (o.customer_email || '')],
        ['Activity', when(o.last_activity || o.updated_at)],
        ['Total', money(o.total_cents != null ? o.total_cents : o.subtotal_cents)],
        ['Status', statusText(o) + (o.archived_at ? ' · Archived' : '')],
        ['Product', o.product || ''],
      ].forEach(function (cell) {
        tr.appendChild(el('td', { 'data-label': cell[0], text: cell[1] }));
      });
      body.appendChild(tr);
    });
    table.appendChild(body);
    wrap.appendChild(table);
    view.appendChild(wrap);
    view.appendChild($('create-card'));
    if (prefill) {
      $('c-email').value = prefill.email;
      $('c-name').value = prefill.name;
      $('c-note').value = '';
      $('c-items').placeholder = prefill.note + '\n' + $('c-items').placeholder;
      var box = $('create-card').querySelector('details');
      if (box) box.open = true;
      setStatus($('create-result'), prefill.note + '. Add the items and proof, then create the order.', false);
      prefill = null;
      $('c-items').focus();
      return;
    }
    takeFocus();
  }

  function lineTable(items) {
    var table = el('table', { class: 'adm-items' });
    table.appendChild(el('thead', {}, [el('tr', {}, [
      el('th', { scope: 'col', text: 'Item' }),
      el('th', { scope: 'col', text: 'Qty' }),
      el('th', { scope: 'col', text: 'Each' }),
      el('th', { scope: 'col', text: 'Line' }),
    ])]));
    var body = el('tbody');
    (items || []).forEach(function (item) {
      var qty = Number(item.quantity) || 0;
      var each = Number(item.unit_amount_cents) || 0;
      var name = item.name || item.sku || 'Item';
      var extra = item.description ? ' — ' + item.description : '';
      body.appendChild(el('tr', {}, [
        el('td', { text: name + extra }),
        el('td', { text: String(qty || '') }),
        el('td', { text: money(each) }),
        el('td', { text: money(each * qty) }),
      ]));
    });
    table.appendChild(body);
    return table;
  }

  function addressText(shipping) {
    if (!shipping || typeof shipping !== 'object') return '';
    var customer = shipping.customer || {};
    var ship = shipping.shipping || {};
    var address = customer.address || ship.address;
    if (!address) return '';
    var lines = [];
    if (address.line1) lines.push(address.line1);
    if (address.line2) lines.push(address.line2);
    var city = [address.city, address.state, address.postal_code].filter(Boolean).join(' ');
    if (city) lines.push(city);
    return lines.join(', ');
  }

  function addDef(dl, label, value) {
    if (!value) return;
    dl.appendChild(el('dt', { text: label }));
    dl.appendChild(el('dd', { text: value }));
  }

  function fillSummary(data) {
    var box = $('order-summary');
    if (!box) return;
    box.textContent = '';
    var order = data.order || {};
    var fields = data.request && data.request.fields ? data.request.fields : {};
    var shipping = order.shipping || {};
    var customer = shipping.customer || {};
    box.appendChild(el('h1', { text: order.id || 'Order' }));
    box.appendChild(quickBar());
    box.appendChild(archiveBar(order.id, data));
    box.appendChild(el('p', { class: 'adm-pills' }, [el('span', { class: 'adm-pill', text: statusText({ status: order.status, delivered_at: (data.emails || []).some(function (mail) { return mail.kind === 'delivered'; }) ? 'yes' : '' }) })]));
    var dl = el('dl', { class: 'adm-dl' });
    addDef(dl, 'Name', order.customer_name);
    if (order.customer_email) {
      dl.appendChild(el('dt', { text: 'Email' }));
      dl.appendChild(el('dd', {}, [el('a', { href: '#/customers/' + encodeURIComponent(order.customer_email.toLowerCase()), text: order.customer_email })]));
    }
    addDef(dl, 'Phone', customer.phone || fields.phone || '');
    addDef(dl, 'Needed by', fields.eventDate || fields.needed_by || '');
    addDef(dl, 'Ship to', addressText(shipping));
    addDef(dl, 'Placed', when(order.created_at));
    addDef(dl, 'Paid', when(order.paid_at));
    addDef(dl, 'Total', order.amount_total_cents != null ? money(order.amount_total_cents) : money(order.subtotal_cents));
    if (order.amount_tax_cents) addDef(dl, 'Tax', money(order.amount_tax_cents));
    box.appendChild(dl);
    if (order.notes) box.appendChild(el('p', { text: order.notes }));
    if (fields.notes) box.appendChild(el('p', { class: 'adm-help', text: 'Customer notes: ' + fields.notes }));
    box.appendChild(el('h2', { text: 'Items' }));
    box.appendChild(lineTable(order.items || []));
    box.appendChild(el('h2', { text: 'Proofs' }));
    var proofs = data.proofs || [];
    if (!proofs.length) box.appendChild(el('p', { class: 'adm-help', text: 'No proof yet.' }));
    proofs.forEach(function (proof) {
      var block = el('article', { class: 'adm-msg' });
      block.appendChild(el('p', {}, [el('strong', { text: 'Version ' + proof.version }), document.createTextNode(' · ' + when(proof.created_at))]));
      if (proof.note) block.appendChild(el('p', { text: proof.note }));
      (proof.files || []).forEach(function (file) {
        var href = safeUrl(file.url);
        if (!href) return;
        var type = file.content_type || '';
        if (type.indexOf('image/') === 0) {
          block.appendChild(el('img', { class: 'adm-preview', alt: 'Proof version ' + proof.version, src: href }));
        }
        var link = el('a', { href: href, text: type.indexOf('pdf') >= 0 ? 'Open proof (PDF)' : 'Open proof file' });
        link.target = '_blank';
        link.rel = 'noopener';
        block.appendChild(el('p', {}, [link]));
      });
      box.appendChild(block);
    });
    if ((data.shipments || []).length) {
      box.appendChild(el('h2', { text: 'Shipments' }));
      data.shipments.forEach(function (shipment) {
        var line = shipment.carrier + ' ' + shipment.tracking_number;
        var p = el('p', { text: line + (shipment.created_at ? ' · ' + when(shipment.created_at) : '') });
        box.appendChild(p);
        var href = safeUrl(shipment.tracking_url);
        if (href) {
          var a = el('a', { href: href, text: 'Tracking link' });
          a.target = '_blank';
          a.rel = 'noopener';
          box.appendChild(el('p', {}, [a]));
        }
      });
    }
    if ((data.revisions || []).length) {
      box.appendChild(el('h2', { text: 'Change requests' }));
      data.revisions.forEach(function (rev) {
        box.appendChild(el('p', { class: 'adm-msg', text: when(rev.created_at) + ' — ' + (rev.comment || '') }));
      });
    }
    if (data.evidence_packet) {
      var details = el('details', {}, [el('summary', { text: 'Payment evidence' }), el('pre', { class: 'adm-pre', text: data.evidence_packet })]);
      box.appendChild(details);
    }
  }

  function archiveBar(id, data) {
    var bar = el('div', { class: 'adm-card adm-archive' + (data.archived ? ' is-archived' : '') });
    var out = el('p', { class: 'adm-status', role: 'status' });
    if (data.archived) {
      bar.appendChild(el('p', {}, [el('b', { text: 'Archived ' + when(data.archived.archived_at) + '.' }), document.createTextNode(' Hidden from the dashboard, counts and revenue. Nothing was deleted.')]));
      var restore = el('button', { type: 'button', class: 'btn btn-line btn-sm', text: 'Restore to orders' });
      restore.addEventListener('click', function () {
        restore.disabled = true;
        api('POST', '/api/admin/orders/' + encodeURIComponent(id) + '/archive', { archived: false }).then(function () {
          return loadDetail(id);
        }).catch(function (err) { restore.disabled = false; setStatus(out, err.message, true); });
      });
      var actions = el('div', { class: 'adm-actions' }, [restore]);
      if (data.can_delete) {
        var del = el('button', { type: 'button', class: 'btn btn-line btn-sm adm-danger', text: 'Delete for good' });
        del.addEventListener('click', function () {
          var typed = window.prompt('Delete ' + id + ' for good?\n\nThis removes the order, its proofs, messages and files. It cannot be undone.\n\nType the order number to confirm:');
          if (typed == null) return;
          if (typed.trim().toUpperCase() !== id) { setStatus(out, 'The order number did not match. Nothing was deleted.', true); return; }
          del.disabled = true;
          setStatus(out, 'Deleting…', false);
          api('DELETE', '/api/admin/orders/' + encodeURIComponent(id), { confirm: typed.trim() }).then(function () {
            go('#/orders?archived=1');
          }).catch(function (err) { del.disabled = false; setStatus(out, err.message, true); });
        });
        actions.appendChild(del);
      } else {
        bar.appendChild(el('p', { class: 'adm-help', text: 'This order was approved or paid, so its records are kept as payment evidence. It stays archived and cannot be deleted.' }));
      }
      bar.appendChild(actions);
    } else {
      var archive = el('button', { type: 'button', class: 'btn btn-line btn-sm', text: 'Archive (hide test order)' });
      archive.addEventListener('click', function () {
        if (!window.confirm('Archive ' + id + '?\n\nIt will be hidden from the orders list, counts and revenue. Nothing is deleted or emailed, and you can restore it any time.')) return;
        archive.disabled = true;
        api('POST', '/api/admin/orders/' + encodeURIComponent(id) + '/archive', { archived: true }).then(function () {
          return loadDetail(id);
        }).catch(function (err) { archive.disabled = false; setStatus(out, err.message, true); });
      });
      bar.appendChild(el('div', { class: 'adm-actions' }, [archive]));
    }
    bar.appendChild(out);
    return bar;
  }

  function showDetail(id) {
    document.title = id + ' | Get Seen Signs';
    clearView();
    var view = $('view');
    view.appendChild(el('p', {}, [el('a', { href: '#/orders', text: 'All orders' })]));
    view.appendChild(el('div', { id: 'order-summary' }, [el('h1', { text: id })]));
    view.appendChild($('proof-card'));
    view.appendChild($('track-card'));
    view.appendChild($('thread-card'));
    view.appendChild(el('div', { id: 'order-extra' }));
    $('p-order').value = id;
    $('t-order').value = id;
    if ($('m-order')) $('m-order').value = id;
    setStatus($('proof-result'), '', false);
    setStatus($('track-result'), '', false);
    setStatus($('m-result'), '', false);
    setStatus($('deliver-result'), '', false);
    setStatus($('view-status'), 'Loading ' + id + '…', false);
    loadDetail(id).then(function () {
      setStatus($('view-status'), '', false);
      takeFocus();
    }).catch(function (err) {
      setStatus($('view-status'), err.message, true);
      takeFocus();
    });
  }

  // ----- shared bits for lists -----

  var FOLLOW_LABEL = { new: 'New', quoted: 'Quoted', won: 'Won', lost: 'Lost' };

  function table(caption, headers, rows, emptyText, captionId) {
    var wrap = el('div', { class: 'adm-scroll', tabindex: '0', role: 'region', 'aria-labelledby': captionId });
    var t = el('table', { class: 'adm-table' });
    t.appendChild(el('caption', { id: captionId, text: caption }));
    t.appendChild(el('thead', {}, [el('tr', {}, headers.map(function (label) { return el('th', { scope: 'col', text: label }); }))]));
    var body = el('tbody');
    if (!rows.length) body.appendChild(el('tr', {}, [el('td', { colspan: String(headers.length), text: emptyText })]));
    rows.forEach(function (tr) { body.appendChild(tr); });
    t.appendChild(body);
    wrap.appendChild(t);
    return wrap;
  }

  function clickRow(href, cells) {
    var tr = el('tr', { class: 'adm-click' }, cells);
    tr.addEventListener('click', function (event) {
      if (event.target.closest && event.target.closest('a,button,input,select')) return;
      location.hash = href;
    });
    return tr;
  }

  function filterForm(fields, onApply) {
    var form = el('form', { class: 'adm-filters' });
    fields.forEach(function (f) { form.appendChild(f); });
    form.appendChild(el('button', { class: 'btn btn-line btn-sm', type: 'submit', text: 'Apply' }));
    form.addEventListener('submit', function (event) { event.preventDefault(); onApply(new FormData(form)); });
    return form;
  }

  function checkbox(id, name, label, checked) {
    var box = el('input', { type: 'checkbox', id: id, name: name, value: '1' });
    box.checked = !!checked;
    return el('label', { class: 'adm-check', for: id }, [box, label]);
  }

  function hashWith(base, data, keys) {
    var q = new URLSearchParams();
    keys.forEach(function (key) {
      var value = String(data.get(key) || '').trim();
      if (value) q.set(key, value);
    });
    var text = q.toString();
    return base + (text ? '?' + text : '');
  }

  function copyButton(label, text) {
    var button = el('button', { type: 'button', class: 'btn btn-line btn-sm', text: label });
    button.addEventListener('click', function () {
      var done = function () { setStatus($('view-status'), label.replace(/^Copy /, '') + ' copied.', false); };
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, function () { window.prompt('Copy this:', text); });
      else window.prompt('Copy this:', text);
    });
    return button;
  }

  function notesCard(kind, ref, notes) {
    var card = el('section', { class: 'adm-card', id: 'notes-card' }, [el('h2', { text: 'Private notes' })]);
    card.appendChild(el('p', { class: 'adm-help', text: 'Only you see these. Customers never do.' }));
    var form = el('form', { class: 'adm-grid' });
    var area = el('textarea', { rows: '3', maxlength: '2000', 'aria-label': 'New note' });
    form.appendChild(el('label', { class: 'wide' }, ['Add a note', area]));
    form.appendChild(el('div', { class: 'wide' }, [el('button', { class: 'btn btn-line btn-sm', type: 'submit', text: 'Save note' })]));
    var out = el('p', { class: 'adm-status', role: 'status' });
    var list = el('div');
    function draw(rows) {
      list.textContent = '';
      if (!rows.length) list.appendChild(el('p', { class: 'adm-help', text: 'No notes yet.' }));
      rows.forEach(function (n) {
        list.appendChild(el('article', { class: 'adm-msg' }, [
          el('p', { class: 'adm-help', text: when(n.created_at) + (n.author ? ' · ' + n.author : '') }),
          el('p', { class: 'adm-pre-wrap', text: n.body }),
        ]));
      });
    }
    form.addEventListener('submit', function (event) {
      event.preventDefault();
      if (!area.value.trim()) { setStatus(out, 'Write a note first.', true); return; }
      api('POST', '/api/admin/notes', { kind: kind, ref: ref, body: area.value }).then(function (data) {
        area.value = '';
        setStatus(out, 'Saved.', false);
        draw(data.notes || []);
      }).catch(function (err) { setStatus(out, err.message, true); });
    });
    card.appendChild(form);
    card.appendChild(out);
    card.appendChild(list);
    draw(notes || []);
    return card;
  }

  // ----- signups -----

  function renderSignups(params, rows) {
    document.title = 'Email signups | Get Seen Signs';
    clearView();
    var view = $('view');
    var archived = params.get('archived') === '1';
    view.appendChild(el('h1', { text: archived ? 'Archived signups' : 'Email signups' }));
    view.appendChild(filterForm([checkbox('s-arch', 'archived', 'Archived only (spam, tests)', archived)], function (data) {
      go(hashWith('#/signups', data, ['archived']));
    }));
    var download = el('button', { type: 'button', class: 'btn btn-y btn-sm', text: 'Download CSV' });
    download.addEventListener('click', function () {
      setStatus($('view-status'), 'Preparing the file…', false);
      fetch('/api/admin/email-signups?format=csv', { headers: authHeaders() }).then(function (res) {
        if (!res.ok) throw new Error('Could not export signups.');
        return res.blob();
      }).then(function (blob) {
        var url = URL.createObjectURL(blob);
        var a = el('a', { href: url });
        a.download = 'email-signups.csv';
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
        setStatus($('view-status'), 'Download started.', false);
      }).catch(function (err) {
        setStatus($('view-status'), err.message, true);
      });
    });
    if (!archived) view.appendChild(el('p', {}, [download, document.createTextNode(' Archived signups are left out of the file.')]));
    var trs = rows.map(function (row) {
      var toggle = el('button', { type: 'button', class: 'btn btn-line btn-sm', text: archived ? 'Restore' : 'Archive' });
      toggle.addEventListener('click', function () {
        toggle.disabled = true;
        api('POST', '/api/admin/records/signup/' + encodeURIComponent(row.email), { archived: !archived }).then(render).catch(function (err) {
          toggle.disabled = false;
          setStatus($('view-status'), err.message, true);
        });
      });
      return el('tr', {}, [
        el('th', { scope: 'row', text: row.email }),
        el('td', { 'data-label': 'Signed up', text: when(row.created_at) }),
        el('td', { 'data-label': 'Source', text: row.source || '' }),
        el('td', { 'data-label': 'Welcome', text: row.welcome_status || '' }),
        el('td', { 'data-label': 'Code', text: row.promo_code || '—' }),
        el('td', { 'data-label': '' }, [toggle]),
      ]);
    });
    view.appendChild(table('Email signups', ['Email', 'Signed up', 'Source', 'Welcome', 'Code', ''], trs, archived ? 'No archived signups.' : 'No signups yet.', 'signup-caption'));
    takeFocus();
  }

  // ----- quote and reorder requests -----

  function shopEmailLabel(value) {
    if (value === 'sent') return 'Emailed';
    return 'Not emailed';
  }

  var REQUESTS = {
    quote: { path: '/quotes', api: '/api/admin/quote-requests', title: 'Quote requests', one: 'Quote request', back: 'All quote requests' },
    reorder: { path: '/reorders', api: '/api/admin/reorder-requests', title: 'Reorder requests', one: 'Reorder request', back: 'All reorder requests' },
  };

  function renderRequests(kind, params, rows) {
    var spec = REQUESTS[kind];
    var archived = params.get('archived') === '1';
    document.title = spec.title + ' | Get Seen Signs';
    clearView();
    var view = $('view');
    view.appendChild(el('h1', { text: (archived ? 'Archived ' + spec.title.toLowerCase() : spec.title) }));
    view.appendChild(el('p', { class: 'adm-help', text: 'Click a row to open it. Mark each one Quoted when you send a price, then Won or Lost. Archive spam and tests.' }));
    var status = el('select', { name: 'status' });
    [['', 'Any status'], ['new', 'New, not answered'], ['quoted', 'Quoted'], ['won', 'Won'], ['lost', 'Lost']].forEach(function (pair) {
      var opt = el('option', { value: pair[0], text: pair[1] });
      if ((params.get('status') || '') === pair[0]) opt.selected = true;
      status.appendChild(opt);
    });
    view.appendChild(filterForm([
      el('label', { text: 'Status' }, [status]),
      checkbox('r-open', 'needs_attention', 'Only ones not emailed to the shop', params.get('needs_attention') === '1'),
      checkbox('r-arch', 'archived', 'Archived only', archived),
    ], function (data) { go(hashWith('#' + spec.path, data, ['status', 'needs_attention', 'archived'])); }));
    var trs = rows.map(function (row) {
      var href = '#' + spec.path + '/' + encodeURIComponent(row.ref);
      var what = kind === 'quote'
        ? [row.product, row.quantity ? 'qty ' + row.quantity : '', row.size, row.needed_by ? 'by ' + row.needed_by : ''].filter(Boolean).join(' · ')
        : [row.org_name, row.previous_order ? 'last order ' + row.previous_order : ''].filter(Boolean).join(' · ');
      var price = row.quoted_cents != null ? ' · ' + money(row.quoted_cents) : '';
      return clickRow(href, [
        el('th', { scope: 'row' }, [el('a', { href: href, text: row.ref })]),
        el('td', { 'data-label': 'When', text: when(row.created_at) }),
        el('td', { 'data-label': 'Customer', text: (row.customer_name || '') + (row.customer_email ? ' · ' + row.customer_email : '') }),
        el('td', { 'data-label': kind === 'quote' ? 'Product' : 'Organization', text: what }),
        el('td', { 'data-label': 'Status' }, [el('span', { class: 'adm-pill adm-f-' + (row.follow_status || 'new'), text: (FOLLOW_LABEL[row.follow_status] || 'New') + price })]),
        el('td', { 'data-label': 'Shop email', text: shopEmailLabel(row.shop_email) }),
      ]);
    });
    view.appendChild(table(spec.title, ['Reference', 'When', 'Customer', kind === 'quote' ? 'Product' : 'Organization', 'Status', 'Shop email'], trs, 'None match.', kind + '-caption'));
    takeFocus();
  }

  var prefill = null;

  function renderRequestDetail(kind, data) {
    var spec = REQUESTS[kind];
    var q = data.record || {};
    var meta = data.meta || {};
    document.title = q.ref + ' | Get Seen Signs';
    clearView();
    var view = $('view');
    view.appendChild(el('p', {}, [el('a', { href: '#' + spec.path, text: spec.back })]));
    view.appendChild(el('h1', { text: spec.one + ' ' + q.ref }));
    view.appendChild(el('p', { class: 'adm-pills' }, [
      el('span', { class: 'adm-pill adm-f-' + (meta.status || 'new'), text: FOLLOW_LABEL[meta.status] || 'New' }),
      el('span', { class: 'adm-pill', text: shopEmailLabel(q.shop_email) + ' to the shop' }),
      meta.archived_at ? el('span', { class: 'adm-pill', text: 'Archived' }) : null,
    ]));

    var follow = el('section', { class: 'adm-card' }, [el('h2', { text: 'Follow-up' })]);
    var form = el('form', { class: 'adm-grid' });
    var status = el('select', { name: 'status' });
    ['new', 'quoted', 'won', 'lost'].forEach(function (s) {
      var opt = el('option', { value: s, text: FOLLOW_LABEL[s] });
      if ((meta.status || 'new') === s) opt.selected = true;
      status.appendChild(opt);
    });
    var price = el('input', { type: 'text', name: 'quoted', inputmode: 'decimal', placeholder: '0.00', value: meta.quoted_cents != null ? (meta.quoted_cents / 100).toFixed(2) : '' });
    form.appendChild(el('label', { text: 'Status' }, [status]));
    form.appendChild(el('label', { text: 'Quoted price ($)' }, [price]));
    form.appendChild(el('div', { class: 'wide' }, [el('button', { class: 'btn btn-y btn-sm', type: 'submit', text: 'Save follow-up' })]));
    var out = el('p', { class: 'adm-status', role: 'status' });
    form.addEventListener('submit', function (event) {
      event.preventDefault();
      api('POST', '/api/admin/records/' + kind + '/' + encodeURIComponent(q.ref), { status: status.value, quoted_dollars: price.value.trim() === '' ? null : price.value }).then(function () {
        render();
      }).catch(function (err) { setStatus(out, err.message, true); });
    });
    follow.appendChild(form);
    follow.appendChild(out);
    view.appendChild(follow);

    var card = el('section', { class: 'adm-card' }, [el('h2', { text: 'What they asked for' })]);
    var dl = el('dl', { class: 'adm-dl' });
    addDef(dl, 'Received', when(q.created_at));
    addDef(dl, 'Name', q.customer_name);
    addDef(dl, 'Organization', q.org_name);
    addDef(dl, 'Email', q.customer_email);
    addDef(dl, 'Phone', q.phone);
    addDef(dl, 'Product', q.product);
    addDef(dl, 'Quantity', q.quantity);
    addDef(dl, 'Size', q.size);
    addDef(dl, 'Needed by', q.needed_by);
    addDef(dl, 'Previous order', q.previous_order);
    addDef(dl, 'Confirmation to customer', q.customer_email_status === 'sent' ? 'Sent' : (q.customer_email_status || ''));
    card.appendChild(dl);
    card.appendChild(el('h2', { text: 'Details' }));
    card.appendChild(el('p', { class: 'adm-pre-wrap', text: q.details || q.notes || 'No details given.' }));
    if (q.email_error) card.appendChild(el('p', { class: 'adm-help bad', text: 'Email problem: ' + q.email_error }));
    var actions = el('div', { class: 'adm-actions' });
    if (q.customer_email) {
      actions.appendChild(copyButton('Copy email address', q.customer_email));
      var hi = 'Subject: Your Get Seen Signs ' + (kind === 'quote' ? 'quote' : 'reorder') + ' ' + q.ref + (q.product ? ' (' + q.product + ')' : '') + '\n\nHi ' + (q.customer_name ? q.customer_name.split(' ')[0] : 'there') + ',\n\nThanks for your ' + (kind === 'quote' ? 'quote request for ' + (q.product || 'your order') + (q.quantity ? ' (qty ' + q.quantity + ')' : '') : 'reorder request') + '.\n\n';
      actions.appendChild(copyButton('Copy reply start', hi));
    }
    var start = el('button', { type: 'button', class: 'btn btn-line btn-sm', text: 'Start an order for this customer' });
    start.addEventListener('click', function () {
      var note = [q.product || q.org_name, q.quantity ? 'qty ' + q.quantity : '', q.size].filter(Boolean).join(', ');
      prefill = { email: q.customer_email || '', name: q.customer_name || '', note: 'From ' + q.ref + (note ? ': ' + note : '') };
      if ((meta.status || 'new') !== 'won') api('POST', '/api/admin/records/' + kind + '/' + encodeURIComponent(q.ref), { status: 'won' }).catch(function () {});
      go('#/orders');
    });
    actions.appendChild(start);
    var arch = el('button', { type: 'button', class: 'btn btn-line btn-sm', text: meta.archived_at ? 'Restore' : 'Archive (spam or test)' });
    arch.addEventListener('click', function () {
      api('POST', '/api/admin/records/' + kind + '/' + encodeURIComponent(q.ref), { archived: !meta.archived_at }).then(render).catch(function (err) { setStatus(out, err.message, true); });
    });
    actions.appendChild(arch);
    card.appendChild(actions);
    card.appendChild(el('p', { class: 'adm-help', text: 'Copy the email and the reply start into a new email from sales@getseensignsco.com, then set the status to Quoted. Start an order marks it Won and opens the new order form with the name and email filled in.' }));
    view.appendChild(card);

    if ((data.orders || []).length) {
      var past = el('section', { class: 'adm-card' }, [el('h2', { text: 'Orders from this email' })]);
      data.orders.forEach(function (o) {
        past.appendChild(el('a', { class: 'adm-action', href: '#/orders/' + encodeURIComponent(o.id) }, [
          el('b', { text: o.id + ' · ' + when(o.created_at) }),
          el('span', { text: statusText(o.status) + ' — ' + money(o.total_cents) }),
        ]));
      });
      view.appendChild(past);
    }
    view.appendChild(notesCard(kind, q.ref, data.notes));
    takeFocus();
  }

  // ----- proof approval links -----

  var APPROVAL_LABEL = { sent: 'Sent, waiting', changes_requested: 'Changes requested', approved: 'Approved' };

  function renderApprovals(params, rows) {
    document.title = 'Proof approvals | Get Seen Signs';
    clearView();
    var view = $('view');
    view.appendChild(el('h1', { text: 'Proof approval links' }));
    view.appendChild(el('p', { class: 'adm-help', text: 'Stand-alone "Approve your proof" pages (PA- numbers) for jobs that are not website orders, like Etsy or phone orders. Nothing is emailed: copy the link to the customer yourself.' }));
    var status = el('select', { name: 'status' });
    [['', 'Any status'], ['sent', 'Sent, waiting'], ['changes_requested', 'Changes requested'], ['approved', 'Approved']].forEach(function (pair) {
      var opt = el('option', { value: pair[0], text: pair[1] });
      if ((params.get('status') || '') === pair[0]) opt.selected = true;
      status.appendChild(opt);
    });
    view.appendChild(filterForm([el('label', { text: 'Status' }, [status])], function (data) { go(hashWith('#/approvals', data, ['status'])); }));
    var create = el('section', { class: 'adm-card' });
    var details = el('details', {}, [el('summary', { text: 'New approval link' })]);
    var form = el('form', { class: 'adm-grid' });
    var name = el('input', { type: 'text', required: true });
    var email = el('input', { type: 'email' });
    var desc = el('textarea', { rows: '3', required: true });
    var proof = el('input', { type: 'url', required: true, placeholder: 'https://' });
    form.appendChild(el('label', { text: 'Customer name' }, [name]));
    form.appendChild(el('label', { text: 'Customer email (optional)' }, [email]));
    form.appendChild(el('label', { class: 'wide', text: 'Order description shown on the page' }, [desc]));
    form.appendChild(el('label', { class: 'wide', text: 'Proof image or PDF link (https)' }, [proof]));
    form.appendChild(el('div', { class: 'wide' }, [el('button', { class: 'btn btn-y btn-sm', type: 'submit', text: 'Create link' })]));
    var out = el('div', { class: 'adm-result', role: 'status' });
    form.addEventListener('submit', function (event) {
      event.preventDefault();
      api('POST', '/api/admin/proof-approvals', { customer_name: name.value, customer_email: email.value, order_description: desc.value, proof_url: proof.value }).then(function (data) {
        out.textContent = '';
        out.appendChild(el('p', { text: data.ref + ' created. Send this link to the customer:' }));
        out.appendChild(el('p', { class: 'adm-pre-wrap', text: data.approve_url }));
        out.appendChild(copyButton('Copy link', data.approve_url));
      }).catch(function (err) { setStatus(out, err.message, true); });
    });
    details.appendChild(form);
    details.appendChild(out);
    create.appendChild(details);
    view.appendChild(create);
    var trs = rows.map(function (row) {
      var href = '#/approvals/' + encodeURIComponent(row.ref);
      return clickRow(href, [
        el('th', { scope: 'row' }, [el('a', { href: href, text: row.ref })]),
        el('td', { 'data-label': 'Created', text: when(row.created_at) }),
        el('td', { 'data-label': 'Customer', text: (row.customer_name || '') + (row.customer_email ? ' · ' + row.customer_email : '') }),
        el('td', { 'data-label': 'Status', text: APPROVAL_LABEL[row.status] || row.status || '' }),
        el('td', { 'data-label': 'Updated', text: when(row.approved_at || row.changes_requested_at || row.updated_at) }),
      ]);
    });
    view.appendChild(table('Proof approvals', ['Reference', 'Created', 'Customer', 'Status', 'Updated'], trs, 'No approval links yet.', 'approval-caption'));
    takeFocus();
  }

  function renderApprovalDetail(a) {
    document.title = a.ref + ' | Get Seen Signs';
    clearView();
    var view = $('view');
    view.appendChild(el('p', {}, [el('a', { href: '#/approvals', text: 'All approval links' })]));
    view.appendChild(el('h1', { text: 'Approval ' + a.ref }));
    view.appendChild(el('p', { class: 'adm-pills' }, [el('span', { class: 'adm-pill', text: APPROVAL_LABEL[a.status] || a.status })]));
    var card = el('section', { class: 'adm-card' });
    var dl = el('dl', { class: 'adm-dl' });
    addDef(dl, 'Customer', a.customer_name);
    addDef(dl, 'Email', a.customer_email || a.ship_email);
    addDef(dl, 'Created', when(a.created_at));
    addDef(dl, 'Approved', when(a.approved_at));
    addDef(dl, 'Changes asked', when(a.changes_requested_at));
    var ship = [a.ship_name, a.ship_company, a.ship_street1, a.ship_street2, [a.ship_city, a.ship_state, a.ship_zip].filter(Boolean).join(' ')].filter(Boolean).join(', ');
    addDef(dl, 'Ship to', ship);
    addDef(dl, 'Phone', a.ship_phone);
    card.appendChild(dl);
    card.appendChild(el('h2', { text: 'Order' }));
    card.appendChild(el('p', { class: 'adm-pre-wrap', text: a.order_description || '' }));
    if (a.notes) { card.appendChild(el('h2', { text: 'Customer notes' })); card.appendChild(el('p', { class: 'adm-pre-wrap', text: a.notes })); }
    var proof = safeUrl(a.proof_url);
    if (proof) {
      var link = el('a', { href: proof, text: 'Open proof' });
      link.target = '_blank';
      link.rel = 'noopener';
      card.appendChild(el('p', {}, [link]));
    }
    if (a.approve_url) card.appendChild(el('div', { class: 'adm-actions' }, [copyButton('Copy approval link', a.approve_url)]));
    view.appendChild(card);
    takeFocus();
  }

  // ----- follow-up emails: proof reminders and review requests -----

  function renderFollowups(reminders, reviews) {
    document.title = 'Follow-up emails | Get Seen Signs';
    clearView();
    var view = $('view');
    view.appendChild(el('h1', { text: 'Follow-up emails' }));
    view.appendChild(el('p', { class: 'adm-help', text: 'These go to customers only when you press Send. Each order gets each email once.' }));
    function block(title, help, rows, dateKey, path, sendLabel) {
      var card = el('section', { class: 'adm-card' }, [el('h2', { text: title }), el('p', { class: 'adm-help', text: help })]);
      if (!rows.length) card.appendChild(el('p', { text: 'Nothing is due.' }));
      rows.forEach(function (r) {
        card.appendChild(el('a', { class: 'adm-action', href: '#/orders/' + encodeURIComponent(r.order_id) }, [el('b', { text: r.order_id }), el('span', { text: when(r[dateKey]) })]));
      });
      var out = el('p', { class: 'adm-status', role: 'status' });
      if (rows.length) {
        var send = el('button', { type: 'button', class: 'btn btn-y btn-sm', text: sendLabel + ' (' + rows.length + ')' });
        send.addEventListener('click', function () {
          if (!window.confirm(sendLabel + ' to ' + rows.length + (rows.length === 1 ? ' customer' : ' customers') + ' now?')) return;
          send.disabled = true;
          api('POST', path).then(function (data) {
            setStatus(out, data.sent + ' sent.', false);
            setTimeout(render, 800);
          }).catch(function (err) { send.disabled = false; setStatus(out, err.message, true); });
        });
        card.appendChild(el('div', { class: 'adm-actions' }, [send]));
      }
      card.appendChild(out);
      return card;
    }
    view.appendChild(block('Proof reminders due', 'Proofs sent ' + (reminders.delay_hours || 72) + '+ hours ago with no answer.', reminders.due || [], 'proof_sent_at', '/api/admin/proof-reminders', 'Send proof reminders'));
    view.appendChild(block('Review requests due', 'Orders delivered ' + (reviews.delay_hours || 24) + '+ hours ago.', reviews.due || [], 'delivered_at', '/api/admin/review-requests', 'Send review requests'));
    takeFocus();
  }

  // ----- admin log -----

  function renderLog(rows) {
    document.title = 'Activity log | Get Seen Signs';
    clearView();
    var view = $('view');
    view.appendChild(el('h1', { text: 'Activity log' }));
    view.appendChild(el('p', { class: 'adm-help', text: 'Who changed what in this dashboard, newest first.' }));
    var trs = rows.map(function (r) {
      var target = r.ref ? (r.kind === 'order' ? el('a', { href: '#/orders/' + encodeURIComponent(r.ref), text: r.ref }) : r.kind === 'quote' ? el('a', { href: '#/quotes/' + encodeURIComponent(r.ref), text: r.ref }) : r.kind === 'reorder' ? el('a', { href: '#/reorders/' + encodeURIComponent(r.ref), text: r.ref }) : r.ref) : '';
      return el('tr', {}, [
        el('th', { scope: 'row', text: when(r.at) }),
        el('td', { 'data-label': 'Who', text: r.actor }),
        el('td', { 'data-label': 'What', text: r.action.replace(/_/g, ' ') }),
        el('td', { 'data-label': 'Record' }, [target]),
        el('td', { 'data-label': 'Detail', text: r.detail }),
      ]);
    });
    view.appendChild(table('Activity log', ['When', 'Who', 'What', 'Record', 'Detail'], trs, 'Nothing logged yet.', 'log-caption'));
    takeFocus();
  }

  // ----- supplier details on an order -----

  var SUPPLIERS = ['CFM', 'B2Sign', 'Other'];

  function supplierCard(id, data) {
    var s = data.supplier || {};
    var card = el('section', { class: 'adm-card', id: 'supplier-card' }, [el('h2', { text: 'Supplier and cost' })]);
    card.appendChild(el('p', { class: 'adm-help', text: 'Who is making this order and what it cost us. The cost feeds the Money page. Past the ship-by date with no tracking, the order shows on the overview as running late.' }));
    var form = el('form', { class: 'adm-grid' });
    var who = el('select', { name: 'supplier' }, [el('option', { value: '', text: 'Not sent yet' })]);
    SUPPLIERS.forEach(function (name) {
      var opt = el('option', { value: name, text: name });
      if (s.supplier === name) opt.selected = true;
      who.appendChild(opt);
    });
    if (s.supplier && SUPPLIERS.indexOf(s.supplier) === -1) who.appendChild(el('option', { value: s.supplier, text: s.supplier, selected: true }));
    var ref = el('input', { type: 'text', name: 'supplier_order', maxlength: '80', value: s.supplier_order || '', autocomplete: 'off' });
    var cost = el('input', { type: 'text', name: 'cost', inputmode: 'decimal', placeholder: '0.00', value: s.cost_cents != null ? (s.cost_cents / 100).toFixed(2) : '' });
    var shipBy = el('input', { type: 'date', name: 'ship_by', value: s.ship_by || '' });
    form.appendChild(el('label', { text: 'Supplier' }, [who]));
    form.appendChild(el('label', { text: 'Their order number' }, [ref]));
    form.appendChild(el('label', { text: 'Our cost, delivered ($)' }, [cost]));
    form.appendChild(el('label', { text: 'Should ship by' }, [shipBy]));
    form.appendChild(el('div', { class: 'wide' }, [el('button', { class: 'btn btn-line btn-sm', type: 'submit', text: 'Save supplier details' })]));
    var out = el('p', { class: 'adm-status', role: 'status' });
    var order = data.order || {};
    var paid = order.amount_total_cents != null ? order.amount_total_cents - (order.amount_tax_cents || 0) : null;
    function profitLine(costCents) {
      if (paid == null || costCents == null) return '';
      var fee = Math.round((order.amount_total_cents || 0) * 0.029) + 30;
      var profit = paid - costCents - fee;
      return 'Profit about ' + money(profit) + ' (' + (paid ? Math.round(profit / paid * 100) : 0) + '%) after the supplier cost and a ' + money(fee) + ' Stripe fee estimate.';
    }
    var profit = el('p', { class: 'adm-help', text: profitLine(s.cost_cents != null ? s.cost_cents : null) });
    form.addEventListener('submit', function (event) {
      event.preventDefault();
      api('POST', '/api/admin/orders/' + encodeURIComponent(id) + '/supplier', { supplier: who.value, supplier_order: ref.value, cost_dollars: cost.value, ship_by: shipBy.value }).then(function (res) {
        setStatus(out, 'Saved.', false);
        profit.textContent = profitLine(res.supplier && res.supplier.cost_cents != null ? res.supplier.cost_cents : null);
      }).catch(function (err) { setStatus(out, err.message, true); });
    });
    card.appendChild(form);
    card.appendChild(profit);
    card.appendChild(out);
    return card;
  }

  function quickBar() {
    var links = [['#send-proof-h', 'Send proof'], ['#track-card', 'Tracking'], ['#thread-card', 'Messages'], ['#supplier-card', 'Supplier'], ['#notes-card', 'Notes']];
    var bar = el('nav', { class: 'adm-quick', 'aria-label': 'Jump to' });
    links.forEach(function (pair) {
      var a = el('a', { href: '#', text: pair[1] });
      a.addEventListener('click', function (event) {
        event.preventDefault();
        var target = document.querySelector(pair[0]);
        if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
      bar.appendChild(a);
    });
    return bar;
  }

  // ----- customers -----

  function renderCustomers(rows) {
    document.title = 'Customers | Get Seen Signs';
    clearView();
    var view = $('view');
    view.appendChild(el('h1', { text: 'Customers' }));
    view.appendChild(el('p', { class: 'adm-help', text: 'Everyone who ordered, asked for a quote or a reorder, or got an approval link, by email address. Repeat means two or more orders, or an order plus a quote or reorder.' }));
    var trs = rows.map(function (c) {
      var href = '#/customers/' + encodeURIComponent(c.email);
      var bits = [];
      if (c.orders) bits.push(c.orders + (c.orders === 1 ? ' order' : ' orders'));
      if (c.quotes) bits.push(c.quotes + (c.quotes === 1 ? ' quote' : ' quotes'));
      if (c.reorders) bits.push(c.reorders + (c.reorders === 1 ? ' reorder' : ' reorders'));
      if (c.approvals) bits.push(c.approvals + ' approval');
      return clickRow(href, [
        el('th', { scope: 'row' }, [el('a', { href: href, text: c.name || c.email })]),
        el('td', { 'data-label': 'Email', text: c.email }),
        el('td', { 'data-label': 'History', text: bits.join(', ') }),
        el('td', { 'data-label': 'Paid', text: money(c.paid_cents) }),
        el('td', { 'data-label': 'Last seen', text: when(c.last_seen) }),
        el('td', { 'data-label': 'Tag' }, [c.repeat ? el('span', { class: 'adm-pill adm-f-won', text: 'Repeat' }) : '']),
      ]);
    });
    view.appendChild(table('Customers', ['Name', 'Email', 'History', 'Paid', 'Last seen', 'Tag'], trs, 'No customers yet.', 'cust-caption'));
    takeFocus();
  }

  function renderCustomer(data) {
    var c = data.customer || {};
    document.title = (c.name || c.email) + ' | Get Seen Signs';
    clearView();
    var view = $('view');
    view.appendChild(el('p', {}, [el('a', { href: '#/customers', text: 'All customers' })]));
    view.appendChild(el('h1', { text: c.name || c.email }));
    view.appendChild(el('p', { class: 'adm-pills' }, [c.repeat ? el('span', { class: 'adm-pill adm-f-won', text: 'Repeat customer' }) : null, el('span', { class: 'adm-pill', text: money(c.paid_cents) + ' paid' })]));
    var dl = el('dl', { class: 'adm-dl' });
    addDef(dl, 'Email', c.email);
    addDef(dl, 'On the email list since', when(c.signed_up));
    view.appendChild(el('section', { class: 'adm-card' }, [dl, el('div', { class: 'adm-actions' }, [copyButton('Copy email address', c.email)])]));
    function list(title, rows, make) {
      if (!rows || !rows.length) return;
      var card = el('section', { class: 'adm-card' }, [el('h2', { text: title })]);
      rows.forEach(function (r) { card.appendChild(make(r)); });
      view.appendChild(card);
    }
    list('Orders', data.orders, function (o) {
      return el('a', { class: 'adm-action', href: '#/orders/' + encodeURIComponent(o.id) }, [el('b', { text: o.id + ' · ' + when(o.created_at) + (o.archived_at ? ' · archived' : '') }), el('span', { text: statusText(o.status) + ' — ' + money(o.total_cents) })]);
    });
    list('Quote requests', data.quotes, function (q) {
      return el('a', { class: 'adm-action', href: '#/quotes/' + encodeURIComponent(q.ref) }, [el('b', { text: q.ref + ' · ' + when(q.created_at) }), el('span', { text: [q.product, FOLLOW_LABEL[q.follow_status]].filter(Boolean).join(' — ') })]);
    });
    list('Reorder requests', data.reorders, function (r) {
      return el('a', { class: 'adm-action', href: '#/reorders/' + encodeURIComponent(r.ref) }, [el('b', { text: r.ref + ' · ' + when(r.created_at) }), el('span', { text: [r.org_name, FOLLOW_LABEL[r.follow_status]].filter(Boolean).join(' — ') })]);
    });
    list('Approval links', data.approvals, function (a) {
      return el('a', { class: 'adm-action', href: '#/approvals/' + encodeURIComponent(a.ref) }, [el('b', { text: a.ref + ' · ' + when(a.created_at) }), el('span', { text: APPROVAL_LABEL[a.status] || a.status })]);
    });
    takeFocus();
  }

  // ----- search -----

  function renderSearch(q, data) {
    document.title = 'Search | Get Seen Signs';
    clearView();
    var view = $('view');
    view.appendChild(el('h1', { text: 'Search: ' + q }));
    var any = false;
    function group(title, rows, make) {
      if (!rows || !rows.length) return;
      any = true;
      var card = el('section', { class: 'adm-card' }, [el('h2', { text: title + ' (' + rows.length + ')' })]);
      rows.forEach(function (r) { card.appendChild(make(r)); });
      view.appendChild(card);
    }
    function item(href, head, sub) { return el('a', { class: 'adm-action', href: href }, [el('b', { text: head }), el('span', { text: sub })]); }
    group('Orders', data.orders, function (o) { return item('#/orders/' + encodeURIComponent(o.id), o.id + ' · ' + when(o.created_at) + (o.archived_at ? ' · archived' : ''), [o.customer_name, o.customer_email, statusText(o.status)].filter(Boolean).join(' — ')); });
    group('Quote requests', data.quotes, function (r) { return item('#/quotes/' + encodeURIComponent(r.ref), r.ref + ' · ' + when(r.created_at) + (r.archived_at ? ' · archived' : ''), [r.customer_name, r.customer_email, r.product].filter(Boolean).join(' — ')); });
    group('Reorder requests', data.reorders, function (r) { return item('#/reorders/' + encodeURIComponent(r.ref), r.ref + ' · ' + when(r.created_at) + (r.archived_at ? ' · archived' : ''), [r.customer_name, r.org_name, r.customer_email].filter(Boolean).join(' — ')); });
    group('Approval links', data.approvals, function (r) { return item('#/approvals/' + encodeURIComponent(r.ref), r.ref + ' · ' + when(r.created_at), [r.customer_name, r.customer_email, APPROVAL_LABEL[r.status]].filter(Boolean).join(' — ')); });
    group('Email signups', data.signups, function (r) { return item('#/customers/' + encodeURIComponent(r.email), r.email, when(r.created_at) + (r.source ? ' · ' + r.source : '')); });
    if (!any) view.appendChild(el('p', { text: 'Nothing matches.' }));
    takeFocus();
  }

  // ----- money -----

  function renderMoney(data) {
    document.title = 'Money | Get Seen Signs';
    clearView();
    var view = $('view');
    view.appendChild(el('h1', { text: 'Money' }));
    view.appendChild(el('p', { class: 'adm-help', text: 'Paid website orders by month, in your device\'s time zone. Archived orders are left out. Stripe fees are an estimate (2.9% + $0.30 per order). Profit is sales before tax, minus the supplier cost you entered on each order, minus Stripe fees. Etsy sales are not in here.' }));
    var t = data.total || {};
    view.appendChild(el('div', { class: 'adm-money' }, [
      el('div', {}, [el('strong', { text: money(t.net_sales_cents) }), el('span', { text: 'Sales before tax, 12 months' })]),
      el('div', {}, [el('strong', { text: money(t.supplier_cost_cents + t.stripe_fee_cents) }), el('span', { text: 'Supplier cost and Stripe fees' })]),
      el('div', {}, [el('strong', { text: money(t.profit_cents) }), el('span', { text: 'Profit' })]),
    ]));
    if (t.orders_missing_cost) view.appendChild(el('p', { class: 'adm-help bad', text: t.orders_missing_cost + (t.orders_missing_cost === 1 ? ' paid order has' : ' paid orders have') + ' no supplier cost entered, so profit is shown too high. Add it under Supplier and cost on each order.' }));
    var download = el('button', { type: 'button', class: 'btn btn-y btn-sm', text: 'Download CSV for taxes' });
    download.addEventListener('click', function () {
      fetch('/api/admin/money?format=csv&tz=' + encodeURIComponent(deviceZone()), { headers: authHeaders() }).then(function (res) {
        if (!res.ok) throw new Error('Could not export.');
        return res.blob();
      }).then(function (blob) {
        var url = URL.createObjectURL(blob);
        var a = el('a', { href: url });
        a.download = 'gss-money.csv';
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
      }).catch(function (err) { setStatus($('view-status'), err.message, true); });
    });
    view.appendChild(el('p', {}, [download]));
    var trs = (data.months || []).map(function (r) {
      return el('tr', {}, [
        el('th', { scope: 'row', text: r.month }),
        el('td', { 'data-label': 'Orders', text: String(r.orders) }),
        el('td', { 'data-label': 'Sales', text: money(r.sales_cents) }),
        el('td', { 'data-label': 'Tax', text: money(r.tax_cents) }),
        el('td', { 'data-label': 'Supplier cost', text: money(r.supplier_cost_cents) + (r.orders_missing_cost ? ' (' + r.orders_missing_cost + ' missing)' : '') }),
        el('td', { 'data-label': 'Stripe fees', text: money(r.stripe_fee_cents) }),
        el('td', { 'data-label': 'Profit', text: money(r.profit_cents) }),
      ]);
    });
    view.appendChild(table('By month', ['Month', 'Orders', 'Sales', 'Tax', 'Supplier cost', 'Stripe fees', 'Profit'], trs, 'No paid orders yet.', 'money-caption'));
    takeFocus();
  }

  function load(label, path, then) {
    setStatus($('view-status'), 'Loading ' + label + '…', false);
    return api('GET', path).then(function (data) {
      setStatus($('view-status'), '', false);
      then(data);
    }).catch(function (err) { clearView(); setStatus($('view-status'), err.message, true); });
  }

  function render() {
    if (!authMode) return;
    var parsed = parseHash();
    var pathChanged = parsed.path !== lastPath;
    lastPath = parsed.path;
    pendingFocus = pathChanged;
    markNav(parsed.path);
    var p = parsed.path;
    var m;
    var query = parsed.params.toString();
    var qs = query ? '?' + query : '';
    if (p === '/' || p === '/overview') {
      load('overview', '/api/admin/overview?tz=' + encodeURIComponent(deviceZone()), renderOverview);
    } else if ((m = /^\/orders\/([^/]+)$/.exec(p))) {
      showDetail(decodeURIComponent(m[1]));
    } else if (p === '/orders') {
      load('orders', '/api/admin/orders' + qs, function (data) { renderOrders(parsed.params, data); });
    } else if (p === '/signups') {
      load('signups', '/api/admin/email-signups' + (parsed.params.get('archived') === '1' ? '?archived=1' : ''), function (data) { renderSignups(parsed.params, data.signups || []); });
    } else if ((m = /^\/(quotes|reorders)\/([^/]+)$/.exec(p))) {
      var kind = m[1] === 'quotes' ? 'quote' : 'reorder';
      load(REQUESTS[kind].one.toLowerCase(), '/api/admin/records/' + kind + '/' + encodeURIComponent(decodeURIComponent(m[2])), function (data) { renderRequestDetail(kind, data); });
    } else if (p === '/quotes' || p === '/reorders') {
      var k = p === '/quotes' ? 'quote' : 'reorder';
      load(REQUESTS[k].title.toLowerCase(), REQUESTS[k].api + qs, function (data) { renderRequests(k, parsed.params, data.requests || []); });
    } else if ((m = /^\/approvals\/([^/]+)$/.exec(p))) {
      load('approval', '/api/admin/proof-approvals/' + encodeURIComponent(decodeURIComponent(m[1])), function (data) { renderApprovalDetail(data.approval || {}); });
    } else if (p === '/approvals') {
      load('approval links', '/api/admin/proof-approvals' + (parsed.params.get('status') ? '?status=' + encodeURIComponent(parsed.params.get('status')) : ''), function (data) { renderApprovals(parsed.params, data.approvals || []); });
    } else if (p === '/followups') {
      setStatus($('view-status'), 'Loading follow-ups…', false);
      Promise.all([api('GET', '/api/admin/proof-reminders'), api('GET', '/api/admin/review-requests')]).then(function (both) {
        setStatus($('view-status'), '', false);
        renderFollowups(both[0], both[1]);
      }).catch(function (err) { setStatus($('view-status'), err.message, true); });
    } else if ((m = /^\/customers\/([^/]+)$/.exec(p))) {
      load('customer', '/api/admin/customers?email=' + encodeURIComponent(decodeURIComponent(m[1])), renderCustomer);
    } else if (p === '/customers') {
      load('customers', '/api/admin/customers', function (data) { renderCustomers(data.customers || []); });
    } else if (p === '/search') {
      var term = parsed.params.get('q') || '';
      if ($('top-search')) $('top-search').value = term;
      load('results', '/api/admin/search?q=' + encodeURIComponent(term), function (data) { renderSearch(term, data); });
    } else if (p === '/money') {
      load('money', '/api/admin/money?tz=' + encodeURIComponent(deviceZone()), renderMoney);
    } else if (p === '/log') {
      load('activity log', '/api/admin/log', function (data) { renderLog(data.entries || []); });
    } else {
      go('#/overview');
    }
  }

  // ----- proof, tracking, messages: same calls as the previous single page -----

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
    return text.split('\n').map(function (line) { return line.trim(); }).filter(Boolean).map(function (line) {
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

  function linkResult(node, label, url, extra) {
    node.classList.remove('bad');
    node.textContent = '';
    var a = document.createElement('a');
    a.href = url;
    a.textContent = url;
    a.target = '_blank';
    a.rel = 'noopener';
    node.appendChild(document.createTextNode(label + ' '));
    node.appendChild(a);
    if (extra) node.appendChild(document.createTextNode('\n' + extra));
  }

  function emailLine(data) {
    return data.email && data.email.sent ? 'Email sent to the customer.' : 'The email did NOT send' + (data.email && data.email.error ? ' (' + data.email.error + ')' : '') + '. Send the link yourself.';
  }

  $('token-form').addEventListener('submit', function (event) {
    event.preventDefault();
    token = $('token').value.trim();
    sessionStorage.setItem(KEY, token);
    $('token').value = '';
    authMode = 'token';
    api('GET', '/api/admin/session').then(function (data) {
      authMode = data.auth === 'access' ? 'access' : 'token';
      showApp(data);
      if (!location.hash || location.hash === '#') {
        location.hash = '#/overview';
        return;
      }
      render();
    }).catch(function (err) {
      authMode = '';
      token = '';
      sessionStorage.removeItem(KEY);
      setStatus($('token-status'), err.message, true);
    });
  });

  $('create-form').addEventListener('submit', function (event) {
    event.preventDefault();
    var out = $('create-result');
    setStatus(out, 'Creating...');
    var urls = $('c-proof').value.split('\n').map(function (s) { return s.trim(); }).filter(Boolean);
    var payload;
    try {
      payload = { customer_email: $('c-email').value.trim(), customer_name: $('c-name').value.trim(), line_items: parseItems($('c-items').value), proof_image_urls: urls, proof_note: $('c-note').value.trim() };
    } catch (err) { setStatus(out, err.message, true); return; }
    api('POST', '/api/admin/orders', payload).then(function (data) {
      linkResult(out, 'Order ' + data.order_id + ' created. Proof link:', data.proof_url, emailLine(data));
      $('p-order').value = data.order_id;
      if (location.hash.indexOf('#/orders') === 0 && location.hash.indexOf('#/orders/') !== 0) render();
    }).catch(function (err) { setStatus(out, err.message, true); });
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
    drop.addEventListener('dragenter', function (event) {
      event.preventDefault();
      depth += 1;
      drop.classList.add('over');
      $('p-drop-state').textContent = 'Release to attach this file.';
    });
    drop.addEventListener('dragover', function (event) { event.preventDefault(); });
    drop.addEventListener('dragleave', function () {
      depth -= 1;
      if (depth <= 0) clearDrop();
    });
    drop.addEventListener('drop', function (event) {
      event.preventDefault();
      clearDrop();
      var file = event.dataTransfer && event.dataTransfer.files && event.dataTransfer.files[0];
      if (file) setProofFile(file);
    });
  })();

  $('p-url').addEventListener('input', clearProofProblem);

  $('proof-form').addEventListener('submit', function (event) {
    event.preventDefault();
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
      if ($('p-note') && $('p-note').value) payload.proof_note = $('p-note').value.trim();
      if (videoFile) payload.proof_video_id = videoFile.id;
      return api('POST', path, payload);
    }
    var pending = video ? (function () {
      if (!window.gssUploadFile) return Promise.reject(new Error('Upload script did not load.'));
      if (video.size > 100 * 1024 * 1024) return Promise.reject(new Error('That video is larger than 100 MB.'));
      if (!video.size) return Promise.reject(new Error('That video is empty.'));
      setStatus(out, 'Uploading video...');
      return window.gssUploadFile(video, '/api/admin/orders/' + encodeURIComponent(orderId) + '/uploads', {
        headers: authHeaders(),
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
      return loadDetail(orderId);
    }).catch(function (err) {
      setStatus(out, err.message, true);
    }).then(function () {
      btn.disabled = false;
    });
  });

  $('track-form').addEventListener('submit', function (event) {
    event.preventDefault();
    var out = $('track-result');
    setStatus(out, 'Saving...');
    var orderId = $('t-order').value.trim();
    var payload = { carrier: $('t-carrier').value.trim(), tracking_number: $('t-number').value.trim() };
    if ($('t-url').value.trim()) payload.tracking_url = $('t-url').value.trim();
    api('POST', '/api/admin/orders/' + encodeURIComponent(orderId) + '/tracking', payload).then(function (data) {
      linkResult(out, 'Marked shipped. Customer status page:', data.order_url, emailLine(data));
      return loadDetail(orderId);
    }).catch(function (err) { setStatus(out, err.message, true); });
  });

  function postOrderAction(path, body, pending) {
    var orderId = $('t-order').value.trim();
    setStatus($('deliver-result'), pending, false);
    api('POST', '/api/admin/orders/' + encodeURIComponent(orderId) + path, body || {}).then(function (data) {
      var line = data.delivered_at ? 'Delivered at ' + when(data.delivered_at) + '.' : (data.email && data.email.sent ? 'Review request sent.' : 'Saved.');
      if (data.email && data.email.sent === false) line = 'The email did NOT send' + (data.email.error ? ' (' + data.email.error + ')' : '') + '.';
      setStatus($('deliver-result'), line, false);
      return loadDetail(orderId);
    }).catch(function (err) { setStatus($('deliver-result'), err.message, true); });
  }

  $('mark-delivered').addEventListener('click', function () { postOrderAction('/delivered', {}, 'Saving...'); });
  $('send-review').addEventListener('click', function () { postOrderAction('/review-request', {}, 'Sending...'); });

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
    thread.appendChild(el('h3', { text: 'Thread' }));
    (data.messages || []).forEach(function (m) {
      var box = el('div', { class: 'adm-msg' });
      var who = document.createElement('p');
      var whoName = document.createElement('strong');
      whoName.textContent = m.author === 'admin' ? 'Get Seen Signs' : 'Customer';
      who.appendChild(whoName);
      who.appendChild(document.createTextNode(' ' + when(m.created_at)));
      box.appendChild(who);
      if (m.body) box.appendChild(el('p', { text: m.body }));
      (m.attachments || []).forEach(function (file) {
        if (!file || !file.filename) return;
        box.appendChild(el('p', { class: 'adm-help', text: file.filename }));
      });
      thread.appendChild(box);
    });
    if (!(data.messages || []).length) thread.appendChild(el('p', { class: 'adm-help', text: 'No messages yet.' }));
    files.appendChild(el('h3', { text: 'Files' }));
    (data.files || []).forEach(function (file) {
      var row = el('div', { class: 'adm-msg' });
      row.appendChild(el('p', { text: file.filename + ' (' + Math.max(1, Math.round(file.bytes / 1024)) + ' KB, ' + file.role + ')' }));
      if (file.dpi_text) row.appendChild(el('p', { class: 'adm-help', text: file.dpi_text }));
      var link = el('button', { type: 'button', class: 'btn btn-line btn-sm', text: (file.ext === 'mp4' || file.ext === 'webm') ? 'Play' : 'Download' });
      link.addEventListener('click', function () { openFile(file, row); });
      row.appendChild(link);
      files.appendChild(row);
    });
    if (!(data.files || []).length) files.appendChild(el('p', { class: 'adm-help', text: 'No files yet.' }));
  }

  function openFile(file, row) {
    fetch('/order-files/' + encodeURIComponent(file.id), { headers: authHeaders() }).then(function (res) {
      if (!res.ok) throw new Error('Could not open that file.');
      return res.blob();
    }).then(function (blob) {
      var url = URL.createObjectURL(blob);
      if (file.ext === 'mp4' || file.ext === 'webm') {
        var video = document.createElement('video');
        video.controls = true;
        video.playsInline = true;
        video.setAttribute('playsinline', '');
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

  function loadDetail(id) {
    if (!id) return Promise.resolve();
    return api('GET', '/api/admin/orders/' + encodeURIComponent(id)).then(function (data) {
      fillSummary(data);
      renderThread(data);
      var extra = $('order-extra');
      if (extra) {
        extra.textContent = '';
        extra.appendChild(supplierCard(id, data));
        extra.appendChild(notesCard('order', id, data.notes));
      }
      return data;
    });
  }

  if ($('msg-form')) $('msg-form').addEventListener('submit', function (event) {
    event.preventDefault();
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
        headers: authHeaders(),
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
      return loadDetail(orderId);
    }).catch(function (err) {
      $('message-progress-wrap').hidden = true;
      setStatus(out, err.message, true);
    }).then(function () { btn.disabled = false; });
  });

  function boot() {
    token = sessionStorage.getItem(KEY) || '';
    if (token) authMode = 'token';
    var headers = token ? { Authorization: 'Bearer ' + token } : {};
    fetch('/api/admin/session', { headers: headers }).then(readJson).then(function (out) {
      if (out.res.ok && out.data.ok) {
        authMode = out.data.auth === 'access' ? 'access' : 'token';
        showApp(out.data);
        if (!location.hash) {
          location.hash = '#/overview';
          return;
        }
        render();
        return;
      }
      authMode = '';
      token = '';
      showGate(out.res.status === 503 ? 'Admin is not configured.' : '');
    }).catch(function () {
      showGate('Could not reach the admin API.');
    });
  }

  if ($('top-search-form')) $('top-search-form').addEventListener('submit', function (event) {
    event.preventDefault();
    var term = $('top-search').value.trim();
    if (term.length < 2) return;
    go('#/search?q=' + encodeURIComponent(term));
  });

  window.addEventListener('hashchange', render);
  boot();
})();

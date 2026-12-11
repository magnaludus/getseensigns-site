// Shared customer-page helpers: load the thread onto the proof and order pages, and accept a message
// posted from those forms. The token in the page URL is the only customer credential.

import { listOrderFiles, inlineProofVideos, storeWholeFile, PART_SIZE, customerFileUrl } from './order-files.js';
import { listOrderMessages, messageFiles, postOrderMessage } from './order-messages.js';
import { sendShopAlert } from './emails.js';
import { linksFor } from './orders.js';
import { baseUrl, redirect } from './util.js';

export async function threadView(db, order, request) {
  const files = await listOrderFiles(db, order.id);
  const messages = messageFiles(await listOrderMessages(db, order.id), files);
  const url = new URL(request.url);
  return {
    messages,
    files,
    videos: inlineProofVideos(files),
    threadNotice: url.searchParams.get('message') === 'sent' ? 'Message sent. We will reply by email.' : '',
  };
}

export async function readPostedForm(request) {
  let data;
  try {
    data = await request.formData();
  } catch (_) {
    return { error: true };
  }
  const form = { file_ids: [] };
  for (const [key, value] of data.entries()) {
    if (key === 'file_id' && typeof value === 'string' && value.trim()) form.file_ids.push(value.trim());
    else if (key === 'file' && value && typeof value.arrayBuffer === 'function' && value.size > 0 && !form.upload) form.upload = value;
    else if (typeof value === 'string' && form[key] == null) form[key] = value;
  }
  return { form };
}

export async function acceptCustomerMessage(db, env, request, order, form, now, ctx, page) {
  const ids = (form.file_ids || []).slice();
  const typed = typeof form.body === 'string' ? form.body : '';
  if (form.upload) {
    if (form.upload.size > PART_SIZE) {
      return { error: 'That file is over 8 MB. With JavaScript on, this page sends large files in parts (art up to 50 MB, video up to 100 MB).', status: 413, threadBody: typed };
    }
    let bytes;
    try {
      bytes = new Uint8Array(await form.upload.arrayBuffer());
    } catch (_) {
      return { error: 'We could not read that file. Please try again.', status: 400, threadBody: typed };
    }
    const stored = await storeWholeFile(db, env, { order, author: 'customer', filename: form.upload.name || 'file', bytes, now });
    if (stored.error) return { error: stored.error, status: stored.status || 400, threadBody: typed };
    ids.push(stored.file.id);
  }
  const posted = await postOrderMessage(db, { order, author: 'customer', body: typed, fileIds: ids, now });
  if (posted.error) return { error: posted.error, status: posted.status || 400, threadBody: typed };
  const base = baseUrl(request, env);
  const links = linksFor(base, order);
  const lines = ['Order ' + order.id + ' (' + order.customer_email + ')', '', 'Message:'].concat((posted.message.body || '(no text, files attached)').split('\n'));
  for (const file of posted.files) lines.push('File: ' + file.filename + ' ' + customerFileUrl(base, file.id, order.token));
  lines.push('', 'Proof page: ' + links.proof);
  const mail = sendShopAlert(env, db, order.id, 'customer_message', 'New message on order ' + order.id, lines, now, {
    email: order.customer_email,
    name: order.customer_name || 'Customer',
  });
  if (ctx && ctx.waitUntil) ctx.waitUntil(mail);
  else await mail;
  const back = page === 'order' ? links.order : links.proof;
  return { response: redirect(back + '?message=sent#messages') };
}

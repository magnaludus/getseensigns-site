import { json } from '../../../_lib/util.js';
import { customerAuthed, uploadStart } from '../../../_lib/order-upload-http.js';

export async function onRequestPost(context) {
  try {
    const auth = await customerAuthed(context.request, context.env, context.params.token);
    if (auth.error) return auth.error;
    return await uploadStart(context.request, context.env, auth.db, auth.order, 'customer', context.now instanceof Date ? context.now : new Date());
  } catch (err) {
    console.error('customer upload start failed: ' + err.message);
    return json({ ok: false, error: 'server error' }, 500);
  }
}

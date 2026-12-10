import { json } from '../../../../../_lib/util.js';
import { customerAuthed, uploadComplete } from '../../../../../_lib/order-upload-http.js';

export async function onRequestPost(context) {
  try {
    const auth = await customerAuthed(context.request, context.env, context.params.token);
    if (auth.error) return auth.error;
    return await uploadComplete(context.env, auth.db, auth.order, 'customer', context.params.uploadId, context.now instanceof Date ? context.now : new Date());
  } catch (err) {
    console.error('customer upload complete failed: ' + err.message);
    return json({ ok: false, error: 'server error' }, 500);
  }
}

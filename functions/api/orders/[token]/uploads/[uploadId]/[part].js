import { json } from '../../../../../_lib/util.js';
import { customerAuthed, uploadPart } from '../../../../../_lib/order-upload-http.js';

export async function onRequestPut(context) {
  try {
    const auth = await customerAuthed(context.request, context.env, context.params.token);
    if (auth.error) return auth.error;
    return await uploadPart(context.request, context.env, auth.db, auth.order, 'customer', context.params.uploadId, context.params.part);
  } catch (err) {
    console.error('customer upload part failed: ' + err.message);
    return json({ ok: false, error: 'server error' }, 500);
  }
}

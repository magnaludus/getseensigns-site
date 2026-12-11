// A customer file or walkaround video. The id is not enough: the request needs the order token
// (the same secret as /proof/<token>) or the admin bearer token. SVG and other active formats
// are always downloaded, never rendered inline.

import { notFoundFile, serveOrderFile } from '../_lib/order-files.js';

export async function onRequest(context) {
  try {
    return await serveOrderFile(context.request, context.env, context.params.id);
  } catch (err) {
    console.error('order file read failed: ' + err.message);
    return notFoundFile();
  }
}

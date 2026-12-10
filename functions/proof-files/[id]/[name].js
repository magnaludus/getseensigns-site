// Public, read-only proof file. The path is the secret: /proof-files/<32 hex>/<order id>.<ext>
// No index, no listing, no upload.

import { serveProofFile } from '../../_lib/proof-files.js';

export async function onRequest(context) {
  try {
    return await serveProofFile(context.request, context.env, context.params.id, context.params.name);
  } catch (_) {
    console.error('proof file read failed');
    return new Response('This file is temporarily unavailable.', {
      status: 503,
      headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Robots-Tag': 'noindex, nofollow' },
    });
  }
}

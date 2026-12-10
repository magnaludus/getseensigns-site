// /proof-files is not a list. Files are served only at /proof-files/<id>/<name>.

import { notFoundProof } from '../_lib/proof-files.js';

export function onRequest() {
  return notFoundProof();
}

// /proof-files/<id> is not a list. Only the full file path answers.

import { notFoundProof } from '../_lib/proof-files.js';

export function onRequest() {
  return notFoundProof();
}

// No listing. File ids are reached only at /order-files/<id>.

const HEADERS = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'X-Robots-Tag': 'noindex, nofollow',
};

export function onRequest() {
  return new Response('Not found', { status: 404, headers: HEADERS });
}

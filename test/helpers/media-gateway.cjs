// No network fallback. Record synthetic requests on a separate pipe so the
// tests can inspect both clients even when they catch a download failure.
const { writeSync } = require('node:fs');
const { urls, catalog, failure } = JSON.parse(process.env.MEDIA_FIXTURE);
const timeout = global.setTimeout;
global.setTimeout = (fn, ms, ...args) => timeout(fn, ms === 5000 ? 0 : ms, ...args);
global.fetch = async (input, options = {}) => {
  const url = new URL(input);
  const auth = new Headers(options.headers).get('authorization');
  writeSync(3, JSON.stringify({
    url: String(input), auth: auth === null ? 'none' : auth === 'Bearer synthetic' ? 'key' : 'unexpected',
    redirect: options.redirect, body: options.body && JSON.parse(options.body),
  }) + '\n');
  if (url.pathname.endsWith('/api/pricing')) return Response.json(catalog);
  if (options.method === 'POST') return Response.json({ task_id: 'task_123' });
  if (/\/(?:video\/generations|images\/tasks)\/task_123$/.test(url.pathname)) {
    return Response.json({ data: { status: 'SUCCESS', data: { result: { images: [{ url: urls }] } } } });
  }
  if (failure === 'redirect') return Response.redirect('https://cdn.example/image?signature=private', 302);
  if (failure === 'transport') throw new TypeError('Error fetching ' + input);
  if (failure === 'http') return new Response('Denied ' + input, { status: 403 });
  return new Response('fixture', { headers: { 'Content-Type': 'image/png' } });
};

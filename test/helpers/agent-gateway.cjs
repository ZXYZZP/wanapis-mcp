// Even when the OS allows a real loopback server, fail closed on any unexpected
// destination. Restricted runners can use the same gateway via the fork IPC pipe.
const realFetch = global.fetch;
const base = process.env.WANAPIS_AGENT_GLOBAL_BASE_URL;
const origin = base && new URL(base).origin;
const pending = new Map();
let sequence = 0;
if (process.env.AGENT_RECORD_WAITS) {
  // Run long backoff sequences without slowing down the suite. Real watch
  // timeouts and pending-to-paid transitions are tested separately.
  require('node:timers/promises').setTimeout = async (ms) => process.send({ wait: ms });
  require('node:module').syncBuiltinESMExports();
}
if (process.env.AGENT_MOCK_IPC) {
  process.on('message', ({ id, reply }) => {
    pending.get(id)(reply);
    pending.delete(id);
    if (!pending.size) process.channel.unref();
  });
  // A one-shot CLI process should exit normally once all replies have arrived.
  process.channel.unref();
}

global.fetch = async (input, init) => {
  if (!origin) process.exit(97); // Offline guides and documentation RPCs must never fetch.
  const url = new URL(input);
  if (url.hostname !== '127.0.0.1' || url.origin !== origin || init.redirect !== 'error') {
    throw new Error('Only direct mock requests are allowed');
  }
  if (!process.env.AGENT_MOCK_IPC) return realFetch(input, init);
  const id = ++sequence;
  const reply = await new Promise((resolve) => {
    process.channel.ref();
    pending.set(id, resolve);
    process.send({ id, request: {
      method: init.method, path: url.pathname + url.search,
      headers: Object.fromEntries(new Headers(init.headers)), body: init.body,
    } });
  });
  if (reply.drop) throw new TypeError('socket closed');
  return new Response(JSON.stringify(reply.data), { status: reply.status, headers: reply.headers });
};

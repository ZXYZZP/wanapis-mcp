// Even when the OS allows a real loopback server, fail closed on any unexpected
// destination. Restricted runners can use the same gateway via the fork IPC pipe.
const realFetch = global.fetch;
const origin = new URL(process.env.WANAPIS_AGENT_GLOBAL_BASE_URL).origin;
const pending = new Map();
let sequence = 0;
if (process.env.AGENT_MOCK_IPC) {
  process.on('message', ({ id, reply }) => {
    pending.get(id)(reply);
    pending.delete(id);
  });
}

global.fetch = async (input, init) => {
  const url = new URL(input);
  if (url.hostname !== '127.0.0.1' || url.origin !== origin || init.redirect !== 'error') {
    throw new Error('Only direct mock requests are allowed');
  }
  if (!process.env.AGENT_MOCK_IPC) return realFetch(input, init);
  const id = ++sequence;
  const reply = await new Promise((resolve) => {
    pending.set(id, resolve);
    process.send({ id, request: {
      method: init.method, path: url.pathname + url.search,
      headers: Object.fromEntries(new Headers(init.headers)), body: init.body,
    } });
  });
  if (reply.drop) throw new TypeError('socket closed');
  return new Response(JSON.stringify(reply.data), { status: reply.status, headers: reply.headers });
};

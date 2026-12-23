// Both entry points poll the same synthetic task. Never contact a live gateway.
const assert = require('node:assert/strict');

global.fetch = async (url, options) => {
  assert.equal(String(url), process.env.EXPECT_ORIGIN + '/v1/video/generations/env-test');
  assert.equal(new Headers(options.headers).get('authorization'), 'Bearer fixture-key');
  return new Response(JSON.stringify({ data: { status: 'queued' } }));
};

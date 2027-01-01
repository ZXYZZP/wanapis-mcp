import { BlockList } from 'node:net';

// Parse without including a possibly signed URL in an exception.
function mediaUrl(value) {
  if (typeof value !== 'string' || !/^https?:\/\/[^/?#@]+(?:[/?#]|$)/i.test(value) || /[\s\\\x00-\x1f\x7f]/.test(value)) return null;
  try { return new URL(value); } catch { return null; }
}

const apiOrigins = new Set(['https://api.wanapis.com', 'https://api.wanapi.ai']);
const gatewayOrigins = new Set([...apiOrigins, 'https://console.wanapis.com', 'https://console.wanapi.ai']);

function isTaskResult(path, taskId) {
  if (typeof taskId !== 'string' || !/^[A-Za-z0-9_-]+$/.test(taskId)) return false;
  if (path === `/v1/videos/${taskId}/content`) return true;
  const route = `/api/task-media/${taskId}?`;
  return path.startsWith(route) && /^(?:kind=(?:image|video)&index=\d+|index=\d+&kind=(?:image|video))$/.test(path.slice(route.length));
}

// A result is untrusted even when it arrived in an authenticated task response.
// Bind to the polled ID, never to an ID asserted by the payload or a file name.
function resultTarget(value, baseUrl, taskId) {
  const source = mediaUrl(value);
  const base = new URL(baseUrl);
  if (!source) throw new Error('Invalid media download URL');
  const sameOrigin = source.origin === base.origin;
  const path = source.pathname + source.search;
  // Do not authorize paths that only match after URL normalization (e.g. ../).
  const canonical = value === source.origin + path;
  const prefix = base.pathname.replace(/\/+$/, '');
  const matches = canonical && isTaskResult(path, taskId);
  if (matches && apiOrigins.has(source.origin) && gatewayOrigins.has(base.origin) && !prefix) {
    return { url: base.origin + path, authenticated: true };
  }
  // Keep community gateways' existing same-origin media routes under their
  // configured prefix. A known task route must still match the polled ID.
  const relative = path.startsWith(prefix + '/') ? path.slice(prefix.length) : null;
  const communityRoute = relative && !gatewayOrigins.has(base.origin) &&
    !/^\/(?:api\/task-media|v1\/videos)(?:\/|$)/.test(relative);
  const authenticated = sameOrigin && canonical && Boolean(matches || communityRoute || (relative && isTaskResult(relative, taskId)));
  return { url: value, authenticated, unbound: matches && gatewayOrigins.has(source.origin) && !authenticated };
}

export function taskMedia(urls, baseUrl, taskId, saveOption) {
  const results = urls.map((url) => resultTarget(url, baseUrl, taskId));
  let note;
  if (results.some(r => r.unbound)) {
    note = 'Gateway results need authentication. Check the API base URL. The key cannot be sent to another origin.';
  } else if (results.some(r => r.authenticated)) {
    note = `Gateway image and video URLs need the WanAPIs key (browser access returns 401). Use ${saveOption} to download before expiry.`;
  }
  return { urls: [...new Set(results.map(r => r.url))], note };
}

export async function fetchMedia(value, baseUrl, apiKey, taskId) {
  const { url, authenticated } = resultTarget(value, baseUrl, taskId);
  if (authenticated && !apiKey) throw new Error('Gateway media requires a WanAPIs API key');
  let res;
  try {
    res = await fetch(url, authenticated ? {
      headers: { Authorization: `Bearer ${apiKey}` }, redirect: 'error',
    } : {});
    if (res.ok) {
      const type = (res.headers.get('content-type') || '').split(';')[0].trim();
      return { buffer: Buffer.from(await res.arrayBuffer()), type };
    }
  } catch {
    // Transport errors can contain the full signed URL or redirect location.
    throw new Error('Media download failed. Check the connection and retry the existing task.');
  }
  if (res.status === 401) throw new Error('Media download failed (HTTP 401). Check the configured gateway and API key.');
  throw new Error(`Media download failed (HTTP ${res.status})`);
}

// URL normalizes alternate IPv4 spellings. BlockList also handles IPv4-mapped IPv6.
// This is a local preflight only. DNS and redirect checks belong at fetch time.
const nonpublic = new BlockList();
for (const [address, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3],
  ['::', 96], ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8],
]) nonpublic.addSubnet(address, bits, address.includes(':') ? 'ipv6' : 'ipv4');

function nonpublicHost(hostname) {
  const host = hostname.replace(/\.+$/, '');
  if (host.startsWith('[')) return nonpublic.check(host.slice(1, -1), 'ipv6');
  if (/^[\d.]+$/.test(host)) return nonpublic.check(host);
  return !host.includes('.') || /\.(?:localhost|local|internal|localdomain|lan|home\.arpa)$/.test(host);
}

export function validateReferenceUrl(value, httpsOnly = false) {
  const url = value.length <= 8192 && mediaUrl(value);
  if (!url || nonpublicHost(url.hostname) ||
      (httpsOnly && (url.protocol !== 'https:' || /^\/v1\/media(?:\/|$)/.test(url.pathname)))) {
    throw new Error(httpsOnly ? 'This model requires public HTTPS references' :
      'Use a publicly reachable HTTP(S) reference URL without embedded credentials');
  }
}

import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

export const PROFILE_NAME = /^[a-zA-Z0-9._-]{1,64}$/;
const randomHex = (bytes) => randomBytes(bytes).toString('hex');

// Only errors with locally authored messages may cross the MCP or CLI boundary.
export class AgentError extends Error {}

export function redactSecrets(text, secrets = []) {
  let safe = String(text);
  for (const secret of typeof secrets === 'string' ? [secrets] : Object.values(secrets)) {
    if (typeof secret === 'string' && secret) safe = safe.replaceAll(secret, '[REDACTED]');
  }
  return safe.replace(/(?<![a-z0-9])sk-[a-z0-9._-]+/gi, '[REDACTED]')
    .replace(/((?:setup_token|x-wanapi-setup)["']?\s*[:=]\s*["']?)[^\s"',}]+/gi, '$1[REDACTED]');
}

// Reject the whole response on a reflection. Rewriting a hosted link or QR code
// in place could silently change what the user pays for.
export function assertPublic(value, secrets) {
  const json = JSON.stringify(value);
  if (redactSecrets(json, secrets) !== json || /"api_?key"\s*:|setup_?token|sk-[a-z0-9]{48}/i.test(json)) {
    throw new AgentError('Unsafe response withheld');
  }
}

// Prompts can mention a profile before it exists. Reject credential-shaped
// aliases without having to open a store or interpolate the rejected value.
export function assertProfileName(profile) {
  if (typeof profile !== 'string' || !PROFILE_NAME.test(profile) || /^[a-f0-9]{64}$/i.test(profile)) {
    throw new AgentError('Invalid profile name');
  }
  assertPublic(profile);
}

/**
 * SecretStore: synchronous getSecret(key) -> string | undefined,
 * setSecret(key, value) and deleteSecret(key). A persistent adapter can also
 * supply transaction(fn) to commit several keys in a single replacement.
 */
export class InMemorySecretStore {
  #values;
  constructor(entries) { this.#values = new Map(entries); }
  getSecret(key) { return this.#values.get(key); }
  setSecret(key, value) { this.#values.set(key, value); }
  deleteSecret(key) { this.#values.delete(key); }
  entries() { return this.#values.entries(); }
}

export class EncryptedFileSecretStore {
  #path;
  #key;

  constructor({ storePath, encryptionKey } = {}) {
    if (!storePath || typeof encryptionKey !== 'string' || !/^[a-fA-F0-9]{64}$/.test(encryptionKey)) {
      throw new AgentError('Encrypted profiles require a storePath and a 32-byte hex WANAPIS_PROFILE_ENCRYPTION_KEY');
    }
    this.#path = resolve(storePath);
    this.#key = Buffer.from(encryptionKey, 'hex');
  }

  #load() {
    let stat;
    try { stat = lstatSync(this.#path); }
    catch (e) {
      if (e.code === 'ENOENT') return new InMemorySecretStore();
      throw e;
    }
    if (!stat.isFile() || (stat.mode & 0o777) !== 0o600) throw new AgentError('Profile file must be private (0600)');
    const { version, iv, tag, ciphertext } = JSON.parse(readFileSync(this.#path, 'utf8'));
    if (version !== 1) throw new AgentError('Unsupported profile file version');
    const cipher = createDecipheriv('aes-256-gcm', this.#key, Buffer.from(iv, 'base64'), { authTagLength: 16 });
    cipher.setAuthTag(Buffer.from(tag, 'base64'));
    const bytes = Buffer.concat([cipher.update(ciphertext, 'base64'), cipher.final()]);
    return new InMemorySecretStore(JSON.parse(bytes.toString('utf8')));
  }

  #save(payload) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.#key, iv);
    const ciphertext = Buffer.concat([cipher.update(payload, 'utf8'), cipher.final()]);
    const envelope = JSON.stringify({
      version: 1, iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'),
      ciphertext: ciphertext.toString('base64'),
    });
    const tmp = this.#path + '.' + randomHex(12) + '.tmp';
    try {
      writeFileSync(tmp, envelope, { flag: 'wx', mode: 0o600 });
      renameSync(tmp, this.#path);
    } finally {
      try { unlinkSync(tmp); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    }
  }

  transaction(fn) {
    const dir = dirname(this.#path);
    const lock = this.#path + '.lock';
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const stat = lstatSync(dir);
      if (!stat.isDirectory() || (stat.mode & 0o777) !== 0o700) {
        throw new AgentError('Use a dedicated private profile directory (0700)');
      }
      // Short local lock only. Never hold it during a gateway request.
      try { mkdirSync(lock, { mode: 0o700 }); }
      catch (e) {
        if (e.code === 'EEXIST') throw new AgentError('Profile store busy. Retry later.');
        throw e;
      }
      try {
        const store = this.#load();
        const before = JSON.stringify([...store.entries()]);
        const result = fn(store);
        const after = JSON.stringify([...store.entries()]);
        if (after !== before) this.#save(after);
        return result;
      } finally { rmdirSync(lock); }
    } catch (e) {
      if (e instanceof AgentError) throw e;
      throw new AgentError('Cannot read or write encrypted profiles. Check the key and file permissions.');
    }
  }

  getSecret(key) { return this.transaction((store) => store.getSecret(key)); }
  setSecret(key, value) { this.transaction((store) => store.setSecret(key, value)); }
  deleteSecret(key) { this.transaction((store) => store.deleteSecret(key)); }
}

export class ProfileStore {
  #store;

  constructor({ secretStore, storePath, encryptionKey } = {}) {
    this.#store = secretStore ?? (storePath
      ? new EncryptedFileSecretStore({ storePath, encryptionKey })
      : new InMemorySecretStore());
  }

  #access(profile, fn) {
    if (typeof profile !== 'string' || !PROFILE_NAME.test(profile)) throw new AgentError('Invalid profile name');
    const run = (store) => {
      const saved = store.getSecret('state');
      const state = saved ? JSON.parse(saved) : {
        install_id: randomHex(16), profiles: {}, idempotency: {}, orders: {},
      };
      const metadata = Object.hasOwn(state.profiles, profile) ? state.profiles[profile] : undefined;
      const result = fn(state, store, metadata);
      const next = JSON.stringify(state);
      if (next !== saved) store.setSecret('state', next);
      return result;
    };
    return this.#store.transaction ? this.#store.transaction(run) : run(this.#store);
  }

  beginOnboard(site, profile) {
    return this.#access(profile, (state, store, existing) => {
      if (existing) throw new AgentError('Profile already exists. Choose a new profile name.');
      const opKey = 'onboard:' + site + ':' + profile;
      return { installId: state.install_id, idempotencyKey: state.idempotency[opKey] ??= randomHex(32) };
    });
  }

  saveProfile(profile, metadata, apiKey, setupToken) {
    this.#access(profile, (state, store, existing) => {
      if (existing) throw new AgentError('Profile already exists. Choose a new profile name.');
      const { site, base_url, account_claim_url, topup_endpoint, expires_at, status } = metadata;
      const record = { site, base_url, account_claim_url, topup_endpoint, expires_at, status, created_at: Math.floor(Date.now() / 1000) };
      // Define an own property even for legal aliases such as "__proto__".
      Object.defineProperty(state.profiles, profile, { value: record, enumerable: true });
      store.setSecret('api_key:' + profile, apiKey);
      store.setSecret('setup_token:' + profile, setupToken);
      delete state.idempotency['onboard:' + site + ':' + profile];
    });
  }

  getProfile(profile) {
    return this.#access(profile, (state, store, metadata) => {
      if (!metadata) throw new AgentError('Profile not found');
      const apiKey = store.getSecret('api_key:' + profile);
      const setupToken = store.getSecret('setup_token:' + profile);
      if (!apiKey || (metadata.status !== 'paid' && !setupToken)) throw new AgentError('Missing profile credentials');
      return { metadata, apiKey, setupToken };
    });
  }

  beginTopup(profile, amount, currency) {
    return this.#access(profile, (state) => {
      const opKey = 'topup:' + profile + ':' + currency + ':' + amount;
      return { opKey, installId: state.install_id, idempotencyKey: state.idempotency[opKey] ??= randomHex(32) };
    });
  }

  rememberOrder(profile, { opKey, idempotencyKey }, orderId) {
    this.#access(profile, (state) => {
      if (state.idempotency[opKey] !== idempotencyKey || (state.orders[opKey] && state.orders[opKey] !== orderId)) {
        throw new AgentError('Top-up operation changed. Check the original order.');
      }
      state.orders[opKey] = orderId;
    });
  }

  closeTopup(profile, { opKey, idempotencyKey }) {
    this.#access(profile, (state) => {
      // A late response from a second MCP process must not erase a newer retry key.
      if (state.idempotency[opKey] !== idempotencyKey) return;
      delete state.idempotency[opKey];
      delete state.orders[opKey];
    });
  }

  finishOrder(profile, orderId, status) {
    this.#access(profile, (state, store, metadata) => {
      for (const [opKey, id] of Object.entries(state.orders)) {
        if (id !== orderId || !opKey.startsWith('topup:' + profile + ':')) continue;
        delete state.idempotency[opKey];
        delete state.orders[opKey];
      }
      if (status === 'paid') {
        store.deleteSecret('setup_token:' + profile);
        metadata.status = 'paid';
      }
    });
  }
}

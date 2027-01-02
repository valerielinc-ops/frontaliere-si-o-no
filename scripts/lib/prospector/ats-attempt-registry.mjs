/**
 * Private memory of the P11 live attempts (#22851): one immutable object per attempted tenant,
 * named by a keyed fingerprint. Tenant keys are guessable, so a plain hash would be reversible.
 * Objects expire through the bucket lifecycle: nothing here deletes or overwrites.
 * An unusable registry never stops the observation and never reads as "no attempts yet".
 */
import { createHmac, hkdfSync } from 'node:crypto';
import { getServiceAccountAccessToken } from '../google-service-account-token.mjs';
import { boundedBody } from './sources/overture.mjs';

const BUCKET = 'frontaliere-ticino-prospector-private';
const PREFIX = 'ats-attempts/v1/';
const OBJECT_NAME = /^ats-attempts\/v1\/([a-f0-9]{16})\/[a-z.]+\/[a-f0-9]{64}\.json$/;
const SCOPE = 'https://www.googleapis.com/auth/devstorage.read_write';
const STORAGE = 'https://storage.googleapis.com';
const RETENTION_DAYS = 90;
const MAX_PAGES = 4;
const MAX_TRIES = 3;
const PHASE_MS = 15_000;
const MAX_RESPONSE = 1024 * 1024;

class RegistryError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

/** The bucket must still be private and expiring before a run trusts it or writes to it. */
function assertPrivateAndExpiring(bucket) {
  const { publicAccessPrevention, uniformBucketLevelAccess } = bucket.iamConfiguration ?? {};
  const expires = (bucket.lifecycle?.rule ?? []).some(({ action, condition }) => action?.type === 'Delete'
    && Object.keys(condition ?? {}).join() === 'age' && condition.age > 0 && condition.age <= RETENTION_DAYS);
  if (publicAccessPrevention !== 'enforced' || uniformBucketLevelAccess?.enabled !== true || !expires
      || bucket.versioning?.enabled === true || Number(bucket.softDeletePolicy?.retentionDurationSeconds) !== 0) {
    throw new RegistryError('bucket_policy');
  }
}

function fingerprints(credentials) {
  // Derived from the job credential: no extra secret to store, and only its holders can recompute it.
  const secret = Buffer.from(hkdfSync('sha256', credentials.private_key, BUCKET, PREFIX, 32));
  const mac = (value) => createHmac('sha256', secret).update(JSON.stringify(value)).digest('hex');
  const keyId = mac('key-id').slice(0, 16);
  return { keyId, objectName: (provider, key) => `${PREFIX}${keyId}/${provider}/${mac([provider, key])}.json` };
}

function storageClient(token, report, { fetchImpl, sleep }) {
  return async function request(path, { signal, limit = MAX_RESPONSE, ...init } = {}) {
    for (let attempt = 1; ; attempt += 1) {
      let code;
      try {
        report.requests += 1;
        const response = await fetchImpl(STORAGE + path, {
          ...init, signal, redirect: 'error', headers: { ...init.headers, Authorization: `Bearer ${token}` },
        });
        if (response.ok) return { status: response.status, json: JSON.parse(await boundedBody(response, limit)) };
        void response.body?.cancel().catch(() => {});
        if (response.status === 412) return { status: 412 };
        code = `http_${response.status}`;
        if (response.status !== 429 && response.status < 500) throw new RegistryError(code);
      } catch (error) {
        if (error instanceof RegistryError) throw error;
        code = signal.aborted ? 'timeout' : 'network_error';
      }
      if (signal.aborted || attempt >= MAX_TRIES) throw new RegistryError(code);
      await sleep(250 * 2 ** attempt);
    }
  };
}

async function listAttempts(request, signal) {
  const names = new Set();
  let pageToken;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const query = new URLSearchParams({ prefix: PREFIX, maxResults: '1000', fields: 'items(name),nextPageToken' });
    if (pageToken) query.set('pageToken', pageToken);
    const { json } = await request(`/storage/v1/b/${BUCKET}/o?${query}`, { signal });
    for (const { name } of json.items ?? []) {
      if (!OBJECT_NAME.test(name)) throw new RegistryError('invalid_listing');
      names.add(name);
    }
    pageToken = json.nextPageToken;
    if (!pageToken) return names;
  }
  // A truncated list would silently repeat attempts.
  throw new RegistryError('too_many_entries');
}

/** Never throws: `sampling` is present only when the whole history was read. */
export async function openAttemptRegistry(keys, {
  credentials, checkpoint, now = new Date(), fetchImpl = fetch, accessToken = getServiceAccountAccessToken,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), phaseMs = PHASE_MS,
} = {}) {
  const period = now.toISOString().slice(0, 7);
  const report = { status: 'unavailable', period, requests: 0 };
  const unavailable = (reason) => ({ report: { ...report, reason }, record: async () => {} });
  if (!credentials?.client_email || !credentials?.private_key) return unavailable('credentials_missing');
  try {
    const signal = AbortSignal.timeout(phaseMs);
    const expired = new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(new RegistryError('timeout')), { once: true });
    });
    expired.catch(() => {});
    const token = await Promise.race([
      accessToken(credentials, SCOPE).catch(() => { throw new RegistryError('token'); }), expired,
    ]);
    const request = storageClient(token, report, { fetchImpl, sleep });
    const fields = 'iamConfiguration,lifecycle,softDeletePolicy,versioning';
    assertPrivateAndExpiring((await request(`/storage/v1/b/${BUCKET}?fields=${fields}`, { signal })).json);
    const names = await listAttempts(request, signal);

    const { keyId, objectName } = fingerprints(credentials);
    const excluded = Object.fromEntries(Object.entries(keys).map(([provider, values]) => [
      provider, new Set(values.filter((key) => names.has(objectName(provider, key)))),
    ]));
    const current = [...names].filter((name) => name.startsWith(`${PREFIX}${keyId}/`)).length;
    Object.assign(report, {
      status: 'ok', known: current, other_key: names.size - current, recorded: 0, already_recorded: 0, write_failed: 0,
    });

    return {
      report,
      sampling: { period, excluded },
      async record(attempts) {
        const writeSignal = AbortSignal.timeout(phaseMs);
        await Promise.all(attempts.map(async ({ provider, key, outcome, reason }) => {
          // Generation 0 makes a repeated write a no-op.
          const query = new URLSearchParams({
            name: objectName(provider, key), uploadType: 'media', ifGenerationMatch: '0', fields: 'generation',
          });
          try {
            const { status } = await request(`/upload/storage/v1/b/${BUCKET}/o?${query}`, {
              method: 'POST', signal: writeSignal, headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ version: 1, provider, period, outcome, reason, checkpoint }),
            });
            report[status === 412 ? 'already_recorded' : 'recorded'] += 1;
          } catch {
            report.write_failed += 1;
            report.status = 'partial';
          }
        }));
      },
    };
  } catch (error) {
    return unavailable(error instanceof RegistryError ? error.code : 'unexpected');
  }
}

/**
 * What the run must say aloud; null when every past attempt was comparable and every new one was stored.
 * @param {Record<string, any>} report
 */
export function registryWarning({ status, reason, write_failed: writeFailed, other_key: otherKey }) {
  if (status === 'unavailable') {
    return `registro non utilizzabile (${reason}): selezione storica, tentativi né esclusi né registrati`;
  }
  const notes = [];
  if (writeFailed) notes.push(`${writeFailed} tentativi non registrati: il prossimo giro può ripeterli`);
  if (otherKey) notes.push(`${otherKey} tentativi registrati con un'altra chiave: non confrontabili, possono ripetersi`);
  return notes.join('; ') || null;
}

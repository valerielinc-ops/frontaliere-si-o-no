/**
 * Credenziali ambientali dei Cloud Run Jobs (nessuna chiave JSON).
 *
 * Un task di `crawler-wave` gira come service account `crawler-runner` e
 * riceve il token dal metadata server. Gli script dei crawler, nati per
 * GitHub Actions, pretendono invece `GOOGLE_APPLICATION_CREDENTIALS` o
 * `FIREBASE_SERVICE_ACCOUNT_JSON`: questo modulo e' l'unico punto che decide
 * quando il ramo "credenziali ambientali" e' ammesso, cosi' i chiamanti non
 * duplicano la regola.
 *
 * Regola: ramo ammesso SOLO se il processo gira in un Cloud Run Job
 * (`CLOUD_RUN_JOB` impostata) e nessuna delle due variabili storiche e'
 * presente. Una variabile storica esplicita vince sempre.
 */

export const METADATA_TOKEN_URL =
  'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token';
export const DEFAULT_CLOUD_PROJECT_ID = 'frontaliere-ticino';

export function isCloudRunJob(env = process.env) {
  return typeof env.CLOUD_RUN_JOB === 'string' && env.CLOUD_RUN_JOB.length > 0;
}

/** True when this process must authenticate through the metadata server. */
export function usesAmbientCloudCredentials(env = process.env) {
  if (!isCloudRunJob(env)) return false;
  if (typeof env.GOOGLE_APPLICATION_CREDENTIALS === 'string' && env.GOOGLE_APPLICATION_CREDENTIALS.length > 0) return false;
  if (typeof env.FIREBASE_SERVICE_ACCOUNT_JSON === 'string' && env.FIREBASE_SERVICE_ACCOUNT_JSON.length > 0) return false;
  return true;
}

export function ambientCloudProjectId(env = process.env) {
  return env.GOOGLE_CLOUD_PROJECT || env.GCLOUD_PROJECT || DEFAULT_CLOUD_PROJECT_ID;
}

/**
 * Access token of the job's service account. `fetchImpl` is injectable for
 * tests; the metadata server only answers inside Google Cloud.
 */
export async function fetchMetadataAccessToken({
  fetchImpl = fetch,
  timeoutMs = 5_000,
  url = METADATA_TOKEN_URL,
} = {}) {
  const response = await fetchImpl(url, {
    headers: { 'Metadata-Flavor': 'Google' },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) {
    const error = new Error(`metadata server token request failed (HTTP ${response.status})`);
    error.status = response.status;
    throw error;
  }
  const body = await response.json();
  if (typeof body?.access_token !== 'string' || body.access_token.length === 0) {
    throw new Error('metadata server token response has no access_token');
  }
  return body.access_token;
}

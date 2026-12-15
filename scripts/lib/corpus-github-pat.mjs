import { readFile } from 'node:fs/promises';
import { getServiceAccountAccessToken } from './google-service-account-token.mjs';
import { CORPUS_PAT_REMOTE_CONFIG } from './corpus-identity.mjs';
import { REMOTE_CONFIG_SCOPE, remoteConfigTemplateUrl } from './remote-config-template-url.mjs';
import { CONSOLATO_SYNC_PAUSED } from '../ci/lib/corpus-account-pause.mjs';

// Namespace and key of the corpus PAT come from `corpus-identity.json`.
const PARAMETER = CORPUS_PAT_REMOTE_CONFIG.key;

/**
 * Name of the environment variable that carries the corpus PAT inside a job once
 * `scripts/ci/export-corpus-github-pat.mjs` (or a caller) has loaded it. It replaces
 * the former per-account variable: the name no longer says whose token it is.
 */
export const CORPUS_PAT_ENV = 'CORPUS_GITHUB_PAT';

/** Resolve the corpus PAT only while the former corpus transport is enabled. */
export async function resolveCorpusGitHubPat(env = process.env, deps = {}) {
  if (CONSOLATO_SYNC_PAUSED) throw new CorpusGitHubPatUnavailable('corpus_paused', null);
  const present = env[CORPUS_PAT_ENV];
  if (typeof present === 'string' && present.trim()) return present.trim();
  return readCorpusGitHubPat(env, deps);
}

class CorpusGitHubPatUnavailable extends Error {
  constructor(stage, status) {
    super('corpus_server_remote_config_auth_unavailable');
    this.stage = stage;
    this.status = status;
  }
}

/** Safe details for callers that need to diagnose a failed corpus credential read. */
export function corpusGitHubPatFailure(error) {
  return error instanceof CorpusGitHubPatUnavailable
    ? { stage: error.stage, status: error.status }
    : null;
}

export async function readCorpusGitHubPat(env = process.env, {
  fetchImpl = fetch,
  getAccessToken = getServiceAccountAccessToken,
} = {}) {
  if (CONSOLATO_SYNC_PAUSED) throw new CorpusGitHubPatUnavailable('corpus_paused', null);
  let stage = 'firebase_credentials';
  let status = null;
  try {
    const credentials = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT_JSON
      || await readFile(env.GOOGLE_APPLICATION_CREDENTIALS, 'utf8'));
    if (typeof credentials.project_id !== 'string' || !credentials.project_id) {
      throw new Error('firebase_project_missing');
    }

    stage = 'firebase_access_token';
    const accessToken = await getAccessToken(credentials, REMOTE_CONFIG_SCOPE);
    stage = 'remote_config_request';
    const endpoint = new URL(remoteConfigTemplateUrl(credentials.project_id, CORPUS_PAT_REMOTE_CONFIG.namespace));
    endpoint.searchParams.set('project', `projects/${credentials.project_id}`);
    const response = await fetchImpl(endpoint, {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) {
      status = response.status;
      throw new Error('server_remote_config_unavailable');
    }

    stage = 'remote_config_template';
    const template = await response.json();
    if (!template || typeof template !== 'object' || Array.isArray(template)) {
      throw new Error('server_remote_config_template_invalid');
    }
    const containers = [template, ...Object.values(template.parameterGroups ?? {})];
    stage = 'remote_config_parameter';
    const parameter = containers.find(({ parameters }) => Object.hasOwn(parameters ?? {}, PARAMETER));
    const token = parameter?.parameters[PARAMETER]?.defaultValue?.value;
    if (typeof token !== 'string' || !token.trim()) throw new Error('corpus_pat_missing');
    return token.trim();
  } catch {
    // Neither the response body nor the service account may enter diagnostics.
    throw new CorpusGitHubPatUnavailable(stage, status);
  }
}

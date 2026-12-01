import { readFile } from 'node:fs/promises';
import { getServiceAccountAccessToken } from './google-service-account-token.mjs';
import { REMOTE_CONFIG_SCOPE, remoteConfigTemplateUrl } from './remote-config-template-url.mjs';

const PARAMETER = 'GITHUB_PAT_CONSOLATOLIECHTENSTEIN_ART';

export async function readCorpusGitHubPat(env = process.env, {
  fetchImpl = fetch,
  getAccessToken = getServiceAccountAccessToken,
} = {}) {
  try {
    const credentials = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT_JSON
      || await readFile(env.GOOGLE_APPLICATION_CREDENTIALS, 'utf8'));
    if (typeof credentials.project_id !== 'string' || !credentials.project_id) {
      throw new Error('firebase_project_missing');
    }

    const accessToken = await getAccessToken(credentials, REMOTE_CONFIG_SCOPE);
    const endpoint = new URL(remoteConfigTemplateUrl(credentials.project_id, 'firebase-server'));
    endpoint.searchParams.set('project', `projects/${credentials.project_id}`);
    const response = await fetchImpl(endpoint, {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new Error('server_remote_config_unavailable');

    const template = await response.json();
    const containers = [template, ...Object.values(template.parameterGroups ?? {})];
    const parameter = containers.find(({ parameters }) => Object.hasOwn(parameters ?? {}, PARAMETER));
    const token = parameter?.parameters[PARAMETER]?.defaultValue?.value;
    if (typeof token !== 'string' || !token.trim()) throw new Error('corpus_pat_missing');
    return token.trim();
  } catch {
    // Neither the response body nor the service account may enter diagnostics.
    throw new Error('corpus_server_remote_config_auth_unavailable');
  }
}

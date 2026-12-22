import { getServiceAccountAccessToken } from './google-service-account-token.mjs';
import { RC_SCOPE, remoteConfigTemplateUrl, updateRcTemplateWithEtag } from './remote-config-admin.mjs';

const PROJECT = 'frontaliere-ticino';
const TOKEN = 'SERVER_THREADS_ACCESS_TOKEN';

function exactValue(template, name, expected) {
  const parameter = template.parameters?.[name];
  return parameter?.defaultValue?.value === expected
    && !Object.keys(parameter?.conditionalValues ?? {}).length
    && !Object.values(template.parameterGroups ?? {}).some((group) => Object.hasOwn(group.parameters ?? {}, name));
}

export function stageThreadsToken(template, { previous, replacement, appId }) {
  if (!previous || !replacement || previous === replacement || !appId
    || !exactValue(template, TOKEN, previous) || !exactValue(template, 'THREADS_APP_ID', appId)) {
    return { error: 'threads-token-binding-changed' };
  }
  const next = structuredClone(template);
  next.parameters[TOKEN].defaultValue.value = replacement;
  return { changed: true, template: next };
}

async function boundTemplates(credentials, fetchImpl, getAccessToken) {
  if (credentials?.project_id !== PROJECT) return null;
  const accessToken = await getAccessToken(credentials, RC_SCOPE);
  const headers = { Authorization: 'Bearer ' + accessToken, 'Accept-Encoding': 'gzip' };
  const read = async (namespace) => {
    const response = await fetchImpl(remoteConfigTemplateUrl(PROJECT, namespace), {
      headers, redirect: 'error', signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok || !response.headers.get('etag')) throw new Error('threads-token-template-unavailable');
    return response.json();
  };
  const modeAllowed = async () => exactValue(await read('firebase'), 'SOCIAL_TOKEN_REAUTH_MODE', 'live');
  return { accessToken, modeAllowed, read };
}

export async function checkThreadsTokenBinding({
  credentials, previous, appId, fetchImpl = fetch, getAccessToken = getServiceAccountAccessToken,
}) {
  if (!previous || !appId) return false;
  const templates = await boundTemplates(credentials, fetchImpl, getAccessToken);
  if (!templates || !await templates.modeAllowed()) return false;
  const server = await templates.read('firebase-server');
  return exactValue(server, TOKEN, previous) && exactValue(server, 'THREADS_APP_ID', appId);
}

/** The only operation allowed against Remote Config is a CAS of the observed token. */
export async function updateThreadsToken({
  credentials, previous, replacement, appId, fetchImpl = fetch,
  getAccessToken = getServiceAccountAccessToken, update = updateRcTemplateWithEtag,
}) {
  const templates = await boundTemplates(credentials, fetchImpl, getAccessToken);
  if (!templates) return false;
  const { accessToken, modeAllowed, read } = templates;
  const boundFetch = async (url, options) => {
    if (options.method === 'PUT' && !await modeAllowed()) throw new Error('threads-token-mode-changed');
    return fetchImpl(url, { ...options, redirect: 'error' });
  };
  const args = {
    credentials, namespace: 'firebase-server', attempts: 1, fetchImpl: boundFetch,
    getAccessToken: async () => accessToken,
    stage: (template) => stageThreadsToken(template, { previous, replacement, appId }),
    versionDescription: 'Rinnovo settimanale token Threads',
  };
  const validation = await update({ ...args, validateOnly: true });
  if (!validation.ok || !validation.validated) return false;
  const write = await update(args);
  if (!write.ok && !write.ambiguous) return false;
  const serverTemplate = await read('firebase-server');
  return exactValue(serverTemplate, TOKEN, replacement) && exactValue(serverTemplate, 'THREADS_APP_ID', appId);
}

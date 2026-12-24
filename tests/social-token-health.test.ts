import { describe, expect, it, vi } from 'vitest';
import { collectTokenHealth, reconcileTokenHealth, renewThreadsIfDue } from '../scripts/social-token-health.mjs';
import { stageThreadsToken, updateThreadsToken } from '../scripts/lib/social-threads-token-store.mjs';
import { YOUTUBE_CHANNEL } from '../scripts/social-video-publish/youtube.mjs';

const now = new Date();
const secondsFromNow = (days = 0) => Math.floor(now.getTime() / 1000) + days * 86400;
const env = {
  FB_PAGE_ID: 'page',
  FB_PAGE_ACCESS_TOKEN: 'fb-token',
  SOCIAL_TOKEN_HEALTH_FACEBOOK_DEBUG_TOKEN: 'fb-debug',
  LINKEDIN_MEMBER_ACCESS_TOKEN: 'li-token',
  LINKEDIN_MEMBER_CLIENT_ID: 'li-app',
  LINKEDIN_MEMBER_CLIENT_SECRET: 'li-secret',
  THREADS_APP_ID: 'th-app',
  SERVER_THREADS_ACCESS_TOKEN: 'th-token',
  YOUTUBE_CLIENT_ID: 'yt-app',
  SERVER_YOUTUBE_CLIENT_SECRET: 'yt-secret',
  SERVER_YOUTUBE_REFRESH_TOKEN: 'yt-refresh',
};

function mockApi(overrides: Record<string, () => Response> = {}) {
  return vi.fn<typeof fetch>(async (input, options) => {
    const url = new URL(String(input));
    expect(options?.redirect).toBe('error');
    const key = url.hostname + url.pathname;
    if (overrides[key]) return overrides[key]();
    switch (url.hostname) {
      case 'graph.facebook.com':
        expect(url.searchParams.get('input_token')).toBe('fb-token');
        expect(new Headers(options?.headers).get('Authorization')).toBe('Bearer fb-debug');
        return Response.json({ data: { profile_id: 'page', expires_at: 0, is_valid: true } });
      case 'www.linkedin.com':
        return Response.json({ client_id: 'li-app', active: true, scope: 'w_member_social', expires_at: secondsFromNow(8) });
      case 'graph.threads.net':
        return url.pathname === '/debug_token'
          ? Response.json({ data: { app_id: 'th-app', user_id: '7654', issued_at: secondsFromNow(-2), expires_at: secondsFromNow(58), is_valid: true, scopes: ['threads_basic', 'threads_content_publish'] } })
          : Response.json({ id: '7654', username: 'frontaliereticino' });
      case 'oauth2.googleapis.com':
        return Response.json({ access_token: 'yt-access' });
      case 'www.googleapis.com':
        return Response.json({ items: [{ id: YOUTUBE_CHANNEL }] });
      default:
        throw new Error('Endpoint inatteso');
    }
  });
}

describe('controllo social token', () => {
  it('senza il secret dedicato controlla Facebook col token di Pagina', async () => {
    const api = mockApi();
    const seen: string[] = [];
    const fetchImpl = vi.fn<typeof fetch>(async (input, options) => {
      if (new URL(String(input)).hostname !== 'graph.facebook.com') return api(input, options);
      seen.push(new Headers(options?.headers).get('Authorization') ?? '');
      return Response.json({ data: { profile_id: 'page', expires_at: 0, is_valid: true } });
    });
    const { SOCIAL_TOKEN_HEALTH_FACEBOOK_DEBUG_TOKEN: _omit, ...withoutDebug } = env;
    const health = await collectTokenHealth({ env: withoutDebug, now, fetchImpl });
    expect(health.Facebook).toBe('ok');
    expect(seen).toEqual(['Bearer fb-token']);
  });

  it('riconosce quattro canali confermati e restituisce solo stati chiusi', async () => {
    const fetchImpl = mockApi();
    await expect(collectTokenHealth({ env, now, fetchImpl })).resolves.toEqual({
      Facebook: 'ok', LinkedIn: 'ok', Threads: 'ok', YouTube: 'ok',
    });
    expect(fetchImpl).toHaveBeenCalledTimes(6);
  });

  it('non prova a leggere credenziali o fornitori mancanti', async () => {
    const fetchImpl = vi.fn<typeof fetch>();
    await expect(collectTokenHealth({ env: { FB_PAGE_ID: 'page' }, now, fetchImpl })).resolves.toEqual({
      Facebook: 'missing-config', LinkedIn: 'missing-config', Threads: 'missing-config', YouTube: 'missing-config',
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('distingue scadenza e rifiuto autorevole del refresh da errori di trasporto o credenziali non attestate', async () => {
    const fetchImpl = mockApi({
      'www.linkedin.com/oauth/v2/introspectToken': () => Response.json({ client_id: 'li-app', scope: 'w_member_social', active: true, expires_at: secondsFromNow(6) }),
      'graph.threads.net/debug_token': () => Response.json({ data: { app_id: 'other-app', user_id: '7654', expires_at: secondsFromNow(0), is_valid: true } }),
      'oauth2.googleapis.com/token': () => Response.json({ error: 'invalid_grant', error_description: 'risposta da non riportare' }, { status: 400 }),
    });
    await expect(collectTokenHealth({ env, now, fetchImpl })).resolves.toEqual({
      Facebook: 'ok', LinkedIn: 'expiring', Threads: 'unavailable', YouTube: 'refresh-failed',
    });
    const unavailable = mockApi({ 'oauth2.googleapis.com/token': () => { throw new Error('risposta da non riportare'); } });
    await expect(collectTokenHealth({ env, now, fetchImpl: unavailable })).resolves.toMatchObject({ YouTube: 'unavailable' });
  });

  it('apre soltanto su scadenza o rinnovo fallito e chiude soltanto con prova positiva sullo stesso titolo', async () => {
    const health = { Facebook: 'missing-config', LinkedIn: 'expiring', Threads: 'ok', YouTube: 'refresh-failed' };
    const openIssue = vi.fn();
    const closeIssue = vi.fn();
    await reconcileTokenHealth({ health, openIssue, closeIssue, resolve: false });
    expect(openIssue.mock.calls.map(([issue]) => issue.title)).toEqual(['Social token health: LinkedIn', 'Social token health: YouTube']);
    expect(closeIssue).not.toHaveBeenCalled();
    await reconcileTokenHealth({ health, openIssue, closeIssue, resolve: true });
    expect(closeIssue).toHaveBeenCalledExactlyOnceWith('Social token health: Threads', { workflow: 'Social token health', exactTitle: true });
    await expect(reconcileTokenHealth({ health: { ...health, YouTube: 'imprevisto' }, openIssue, closeIssue, resolve: true })).rejects.toThrow('non valida');
  });
});

describe('rinnovo settimanale Threads', () => {
  const observed = { status: 'ok', accountId: '7654', issuedAt: now.getTime() - 2 * 86400000, expiresAt: now.getTime() + 58 * 86400000 };
  it('richiede età >24 ore e binding RC prima della rete', async () => {
    const refresh = vi.fn();
    const store = vi.fn();
    const preflight = vi.fn(async () => false);
    const params = { env, now, observed, refresh, store, preflight, fetchImpl: mockApi() };
    await expect(renewThreadsIfDue({ ...params, observed: { ...observed, issuedAt: now.getTime() - 86400000 } })).resolves.toBe('ok');
    expect(preflight).not.toHaveBeenCalled();
    await expect(renewThreadsIfDue(params)).resolves.toBe('refresh-failed');
    expect(refresh).not.toHaveBeenCalled();
    expect(store).not.toHaveBeenCalled();
  });

  it('salva solo un token attestato sullo stesso account, con scadenza estesa', async () => {
    const refresh = vi.fn(async () => ({ accessToken: 'new-token' }));
    const store = vi.fn(async () => true);
    const preflight = vi.fn(async () => true);
    const fetchImpl = mockApi({
      'graph.threads.net/debug_token': () => Response.json({ data: {
        app_id: 'th-app', user_id: '7654', issued_at: secondsFromNow(), expires_at: secondsFromNow(60),
        is_valid: true, scopes: ['threads_basic', 'threads_content_publish'],
      } }),
    });
    const params = { env, now, observed, refresh, store, preflight, fetchImpl };
    await expect(renewThreadsIfDue(params)).resolves.toBe('ok');
    expect(store).toHaveBeenCalledExactlyOnceWith({ previous: 'th-token', replacement: 'new-token', appId: 'th-app' });
    store.mockClear();
    await expect(renewThreadsIfDue({ ...params, observed: { ...observed, accountId: '8765' } })).resolves.toBe('refresh-failed');
    expect(store).not.toHaveBeenCalled();
  });

  it('il CAS accetta solo il token osservato nel template server e preserva gli altri parametri', () => {
    const template = { parameters: {
      THREADS_APP_ID: { defaultValue: { value: 'th-app' } },
      SERVER_THREADS_ACCESS_TOKEN: { defaultValue: { value: 'th-token' }, description: 'stable' },
      UNRELATED: { defaultValue: { value: 'stay' } },
    } };
    const change = { previous: 'th-token', replacement: 'new-token', appId: 'th-app' };
    expect(stageThreadsToken(template, change)).toEqual({
      changed: true,
      template: { parameters: { ...template.parameters, SERVER_THREADS_ACCESS_TOKEN: { defaultValue: { value: 'new-token' }, description: 'stable' } } },
    });
    expect(template.parameters.SERVER_THREADS_ACCESS_TOKEN.defaultValue.value).toBe('th-token');
    expect(stageThreadsToken(template, { ...change, previous: 'concurrent-token' })).toHaveProperty('error');
    const duplicate = { ...template, parameterGroups: { x: { parameters: { SERVER_THREADS_ACCESS_TOKEN: { defaultValue: { value: 'shadow' } } } } } };
    expect(stageThreadsToken(duplicate, change)).toHaveProperty('error');
  });
  it('usa If-Match e rilegge il server dopo la scrittura, senza PUT quando il modo è cambiato', async () => {
    const parameters = {
      THREADS_APP_ID: { defaultValue: { value: 'th-app' } },
      SERVER_THREADS_ACCESS_TOKEN: { defaultValue: { value: 'th-token' } },
    };
    let allowed = true;
    const writes: string[] = [];
    let current = structuredClone(parameters);
    const fetchImpl = vi.fn<typeof fetch>(async (input, options) => {
      const url = new URL(String(input));
      const server = url.pathname.includes('/namespaces/firebase-server/');
      expect(options?.redirect).toBe('error');
      if (!server) return Response.json({
        parameters: { SOCIAL_TOKEN_REAUTH_MODE: { defaultValue: { value: allowed ? 'live' : 'dry' } } },
      }, { headers: { ETag: 'client-etag' } });
      if (options?.method !== 'PUT') return Response.json({ parameters: current }, { headers: { ETag: 'server-etag' } });
      expect(new Headers(options.headers).get('If-Match')).toBe('server-etag');
      if (url.searchParams.get('validate_only') === 'true') writes.push('validate');
      else {
        writes.push('publish');
        current = JSON.parse(String(options.body)).parameters;
      }
      return Response.json({});
    });
    const params = {
      credentials: { project_id: 'frontaliere-ticino' }, previous: 'th-token', replacement: 'new-token', appId: 'th-app',
      fetchImpl, getAccessToken: vi.fn(async () => 'fixture'),
    };
    allowed = false;
    await expect(updateThreadsToken(params)).resolves.toBe(false);
    expect(writes).toEqual([]);
    allowed = true;
    await expect(updateThreadsToken(params)).resolves.toBe(true);
    expect(writes).toEqual(['validate', 'publish']);
    expect(current.SERVER_THREADS_ACCESS_TOKEN.defaultValue.value).toBe('new-token');
  });

});

describe('bootstrap Remote Config del workflow', () => {
  it('distingue gli errori senza esporre credenziali e conserva il caso positivo', async () => {
    const { readFileSync } = await import('node:fs');
    const { spawnSync } = await import('node:child_process');
    const workflow = readFileSync('.github/workflows/social-token-health.yml', 'utf8');
    const source = workflow.split("<<'NODE'\n")[1].split('          NODE')[0]
      .replace(/^          /gm, '')
      .replace(/import \{ getServiceAccountAccessToken \}[^\n]+/, "const getServiceAccountAccessToken = async () => { if (process.env.FAIL_TOKEN) throw new Error('sensitive-marker'); return 'ok'; };")
      .replace(/import \{ REMOTE_CONFIG_SCOPE \}[^\n]+/, "const REMOTE_CONFIG_SCOPE = 'scope';");
    const cases = [
      ['invalid-sensitive-marker', '', 'RC_BOOTSTRAP_INVALID_JSON'],
      ['{"project_id":"sensitive-marker"}', '', 'RC_BOOTSTRAP_PROJECT_MISMATCH'],
      ['{"project_id":"frontaliere-ticino"}', '1', 'RC_BOOTSTRAP_TOKEN_EXCHANGE_FAILED'],
      ['{"project_id":"frontaliere-ticino"}', '', 'ok'],
    ];
    for (const [credential, fail, expected] of cases) {
      const result = spawnSync(process.execPath, ['--input-type=module', '-e', source], {
        encoding: 'utf8', env: { ...process.env, FIREBASE_SERVICE_ACCOUNT_JSON: credential, REMOTE_CONFIG_PROJECT_ID: 'frontaliere-ticino', FAIL_TOKEN: fail },
      });
      expect(result.status).toBe(expected === 'ok' ? 0 : 1);
      expect(result.stdout + result.stderr).toContain(expected);
      expect(result.stdout + result.stderr).not.toContain('sensitive-marker');
    }
  });
});

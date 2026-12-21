import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { test } from 'vitest';

const loader = fileURLToPath(new URL('../scripts/load-rc-env.mjs', import.meta.url));
const key = 'GOOGLE_PLACES_SERVER_API_KEY';
const args = [`--only-env=${key}`];
const serverValue = 'synthetic-server-value';
const clientValue = 'synthetic-client-collision';
const failureValue = 'synthetic-provider-error-body';

interface RunOptions {
  serverStatus?: number;
  value?: string | null;
  local?: boolean;
  noEnvFile?: boolean;
  preset?: boolean;
  jwt?: boolean;
}

function run(testArgs: string[], { serverStatus = 200, value = serverValue, local = false, noEnvFile = false, preset = false, jwt = false }: RunOptions = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'places-server-rc-'));
  try {
    const envFile = join(dir, 'github-env');
    const requestsFile = join(dir, 'requests');
    const preload = join(dir, 'fake-fetch.mjs');
    const serverParameters = value === null ? {} : { [key]: { defaultValue: { value } } };
    const serverTemplate = jwt
      ? { parameterGroups: { places: { parameters: serverParameters } } }
      : { parameters: serverParameters };
    writeFileSync(preload, `
      import { appendFileSync } from 'node:fs';
      globalThis.fetch = async (url, { headers } = {}) => {
        const location = new URL(url);
        appendFileSync(${JSON.stringify(requestsFile)}, location.pathname + '\\n');
        if (location.hostname === 'oauth2.googleapis.com') {
          return Response.json({ access_token: 'synthetic-token' });
        }
        if (location.hostname !== 'firebaseremoteconfig.googleapis.com'
          || new Headers(headers).get('authorization') !== 'Bearer synthetic-token') {
          throw new Error('unexpected fixture request');
        }
        if (location.pathname === '/v1/projects/test-project/namespaces/firebase-server/remoteConfig') {
          return Response.json(${JSON.stringify(serverStatus === 200
            ? serverTemplate
            : { error: { message: failureValue } })}, { status: ${serverStatus} });
        }
        if (location.pathname !== '/v1/projects/test-project/remoteConfig') throw new Error('unexpected namespace');
        return Response.json({ parameters: {
          ${key}: { defaultValue: { value: ${JSON.stringify(clientValue)} } },
          GOOGLE_MAPS_API_KEY: { defaultValue: { value: 'synthetic-legacy-value' } },
        } });
      };
    `);
    const env: NodeJS.ProcessEnv = {};
    if (!local) env.GITHUB_ACTIONS = 'true';
    if (!noEnvFile) env.GITHUB_ENV = envFile;
    if (preset) env[key] = 'synthetic-existing-value';
    if (jwt) {
      const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
      env.GOOGLE_APPLICATION_CREDENTIALS = join(dir, 'credentials.json');
      writeFileSync(env.GOOGLE_APPLICATION_CREDENTIALS, JSON.stringify({
        type: 'service_account', project_id: 'test-project', client_email: 'loader@example.invalid', private_key: privateKey,
      }), { mode: 0o600 });
    } else {
      env.REMOTE_CONFIG_ACCESS_TOKEN = env.CORPUS_REMOTE_CONFIG_ACCESS_TOKEN = 'synthetic-token';
      env.REMOTE_CONFIG_PROJECT_ID = env.CORPUS_REMOTE_CONFIG_PROJECT_ID = 'test-project';
    }
    const result = spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, loader, ...testArgs], {
      env, encoding: 'utf8', timeout: 10_000,
    });
    if (result.error) throw result.error;
    const readIfPresent = (file: string) => existsSync(file) ? readFileSync(file, 'utf8') : '';
    return { ...result, requests: readIfPresent(requestsFile).trim().split('\n').filter(Boolean), exported: readIfPresent(envFile) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const serverPath = '/v1/projects/test-project/namespaces/firebase-server/remoteConfig';

test('exports only the scoped Places key and reads only the authenticated server namespace', () => {
  for (const jwt of [false, true]) {
    const result = run(args, { jwt });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(result.requests, jwt ? ['/token', serverPath] : [serverPath]);
    assert.deepEqual(result.stdout.trim().split('\n'), [`::add-mask::${serverValue}`]);
    const lines = result.exported.trimEnd().split('\n');
    const delimiter = lines[0].startsWith(`${key}<<`) ? lines[0].slice(key.length + 2) : null;
    assert.deepEqual(lines, delimiter
      ? [`${key}<<${delimiter}`, serverValue, delimiter]
      : [`${key}=${serverValue}`]);
  }
});

test('preserves the client loader without exporting an identically named client value', () => {
  const result = run([]);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.requests, ['/v1/projects/test-project/remoteConfig']);
  assert.match(result.exported, /GOOGLE_MAPS_API_KEY/);
  assert.ok(!(result.exported + result.stdout + result.stderr).includes(clientValue));
});

test('rejects mixed scopes and local output without reading Remote Config', () => {
  const mixed = run([`${args[0]},GOOGLE_MAPS_API_KEY`]);
  assert.equal(mixed.status, 1);
  for (const result of [mixed, run(args, { local: true }), run(args, { local: true, noEnvFile: true }), run(args, { noEnvFile: true })]) {
    assert.deepEqual(result.requests, []);
    assert.equal(result.exported, '');
    assert.equal(result.stdout, '');
  }
});

test('server failure and invalid values stay closed without a client retry or payload in the logs', () => {
  for (const options of [{ serverStatus: 403 }, { value: null }, { value: '' }, { value: '   ' }, { value: '1' }, { value: 'bad\nOTHER=value' }]) {
    const result = run(args, options);
    assert.equal(result.status, 0);
    assert.deepEqual(result.requests, [serverPath]);
    assert.equal(result.exported, '');
    assert.equal(result.stdout, '');
    assert.doesNotMatch(result.stderr, /synthetic-provider-error-body|OTHER=value|synthetic-client-collision/);
  }
});

test('an existing job variable takes precedence without a Remote Config request', () => {
  const result = run(args, { preset: true });
  assert.equal(result.status, 0);
  assert.deepEqual(result.requests, []);
  assert.equal(result.exported, '');
});

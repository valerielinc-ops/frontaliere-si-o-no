import { generateKeyPairSync, sign } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleDataPipelineLease } from '../functions/src/dataPipelineLease.js';
import {
  GITHUB_ACTIONS_OIDC_ISSUER,
  GENERATION_SLOT_CLAIM_AUDIENCE,
  resetGithubActionsOidcStateForTests,
  verifyGithubActionsIdToken,
} from '../functions/src/githubActionsOidc.js';
import { LOOP_CLOCK_CORPUS_REPOSITORY } from '../functions/src/loopClockTable.js';

const leaseAudience = 'https://europe-west6-frontaliere-ticino.cloudfunctions.net/claimDataPipelineLease';
const shadowRef = 'refs/heads/crawler-generation-shadow-123456-1';
const repository = LOOP_CLOCK_CORPUS_REPOSITORY;
const immutableRepository = 'consolatoliechtenstein-art@363408394/frontaliere-articles@1478953271';
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'lease-test-key', alg: 'RS256', use: 'sig' };

function workflowRef(workflow: string, ref: string) {
  return `${repository}/.github/workflows/${workflow}@${ref}`;
}

function withRef(ref: string, workflow = 'crawler-group-01.yml') {
  return { ref, sub: `repo:${immutableRepository}:ref:${ref}`, workflow_ref: workflowRef(workflow, ref) };
}

function signedToken(overrides: Record<string, string> = {}) {
  const now = Math.floor(Date.now() / 1000);
  const claims = {
    iss: GITHUB_ACTIONS_OIDC_ISSUER,
    aud: leaseAudience,
    repository,
    repository_id: '1478953271',
    repository_owner_id: '363408394',
    event_name: 'workflow_dispatch',
    run_id: '987654',
    run_attempt: '2',
    iat: now,
    exp: now + 300,
    ...withRef(shadowRef),
    ...overrides,
  };
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const input = `${encode({ alg: 'RS256', kid: jwk.kid })}.${encode(claims)}`;
  return `${input}.${sign('RSA-SHA256', Buffer.from(input), privateKey).toString('base64url')}`;
}

async function acquire(token: string) {
  const get = vi.fn(async () => ({ exists: false }));
  const set = vi.fn();
  const ref = { get };
  const doc = vi.fn((_path: string) => ref);
  const getDb = vi.fn(() => ({
    doc,
    runTransaction: async (callback: (transaction: { get: typeof get; set: typeof set }) => unknown) =>
      callback({ get, set }),
  }));
  const json = vi.fn();
  const status = vi.fn(() => ({ json }));
  await handleDataPipelineLease(
    { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: { action: 'acquire', scope: 'group' } },
    { status },
    getDb,
  );
  return { status, json, getDb, doc, set };
}

describe('crawler lease GitHub Actions OIDC', () => {
  beforeEach(() => {
    resetGithubActionsOidcStateForTests();
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ keys: [jwk] }))));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    resetGithubActionsOidcStateForTests();
  });

  it.each([
    ['shadow', shadowRef, '25'],
    ['main', 'refs/heads/main', '01'],
  ])('uses the canonical group workflow identity on %s', async (_kind, ref, group) => {
    const workflow = `crawler-group-${group}.yml`;
    const response = await acquire(signedToken(withRef(ref, workflow)));
    expect(response.status).toHaveBeenCalledWith(200);
    expect(response.json).toHaveBeenCalledWith(expect.objectContaining({ acquired: true }));
    expect(response.doc).toHaveBeenCalledWith(`ci_leases/crawler-group-live-${group}`);
    expect(response.set).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      owner: `${repository}:${workflow}:987654:2`,
      workflow,
    }));
  });

  it('retains the legacy subject on main', async () => {
    const ref = 'refs/heads/main';
    const response = await acquire(signedToken({ ...withRef(ref), sub: `repo:${repository}:ref:${ref}` }));
    expect(response.status).toHaveBeenCalledWith(200);
    expect(response.doc).toHaveBeenCalledWith('ci_leases/crawler-group-live-01');
  });

  const forbiddenClaims: Array<[string, Record<string, string>]> = [
    ['unprotected branch', withRef('refs/heads/crawler-generation-123456-1')],
    ['noncanonical token', withRef('refs/heads/crawler-generation-shadow-0123456-1')],
    ['lookalike prefix', withRef('refs/heads/crawler-generation-shadow-123456-1/other')],
    ['different subject ref', { sub: `repo:${immutableRepository}:ref:refs/heads/main` }],
    ['legacy shadow subject', { sub: `repo:${repository}:ref:${shadowRef}` }],
    ['different embedded owner ID', { sub: `repo:consolatoliechtenstein-art@1/frontaliere-articles@1478953271:ref:${shadowRef}` }],
    ['different embedded repository ID', { sub: `repo:consolatoliechtenstein-art@363408394/frontaliere-articles@1:ref:${shadowRef}` }],
    ['different workflow ref', { workflow_ref: workflowRef('crawler-group-01.yml', 'refs/heads/main') }],
    ['different owner ID', { repository_owner_id: '1' }],
    ['different repository ID', { repository_id: '1' }],
    ['different repository name', { repository: 'other/frontaliere-articles' }],
    ['wrong event', { event_name: 'push' }],
    ['outside the workflow roster', withRef(shadowRef, 'crawler-group-26.yml')],
    ['another workflow', withRef(shadowRef, 'generate-article.yml')],
  ];

  it.each(forbiddenClaims)('rejects %s before accessing Firestore', async (_kind, claims) => {
    const response = await acquire(signedToken(claims));
    expect(response.status).toHaveBeenCalledWith(401);
    expect(response.getDb).not.toHaveBeenCalled();
  });

  it('retains the main-only editorial authorization', async () => {
    const options = { audience: GENERATION_SLOT_CLAIM_AUDIENCE };
    const editorialToken = (ref: string) => signedToken({
      ...withRef(ref, 'generate-article.yml'),
      aud: options.audience,
    });
    expect(await verifyGithubActionsIdToken(editorialToken('refs/heads/main'), options)).not.toBeNull();
    expect(await verifyGithubActionsIdToken(editorialToken(shadowRef), options)).toBeNull();
  });
});

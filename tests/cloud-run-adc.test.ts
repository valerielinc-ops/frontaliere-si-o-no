import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ambientCloudProjectId,
  fetchMetadataAccessToken,
  isCloudRunJob,
  usesAmbientCloudCredentials,
} from '../scripts/lib/global-data-pipeline-lease.mjs';
import { acquireLease, releaseLease } from '../scripts/lib/global-data-pipeline-lease.mjs';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

describe('credenziali ambientali dei Cloud Run Jobs', () => {
  it('il ramo ADC e\' ammesso solo in un Cloud Run Job senza chiavi esplicite', () => {
    expect(isCloudRunJob({})).toBe(false);
    expect(usesAmbientCloudCredentials({})).toBe(false);
    expect(usesAmbientCloudCredentials({ CLOUD_RUN_JOB: 'crawler-wave' })).toBe(true);
    expect(usesAmbientCloudCredentials({ CLOUD_RUN_JOB: 'crawler-wave', GOOGLE_APPLICATION_CREDENTIALS: '/tmp/sa.json' })).toBe(false);
    expect(usesAmbientCloudCredentials({ CLOUD_RUN_JOB: 'crawler-wave', FIREBASE_SERVICE_ACCOUNT_JSON: '{}' })).toBe(false);
    expect(usesAmbientCloudCredentials({ GOOGLE_CLOUD_PROJECT: 'frontaliere-ticino' })).toBe(false);
  });

  it('il progetto di default e\' frontaliere-ticino', () => {
    expect(ambientCloudProjectId({})).toBe('frontaliere-ticino');
    expect(ambientCloudProjectId({ GOOGLE_CLOUD_PROJECT: 'altro' })).toBe('altro');
  });

  it('legge il token dal metadata server con l\'header Metadata-Flavor', async () => {
    const fetchImpl = vi.fn(async () => json(200, { access_token: 'tok', expires_in: 3000 }));
    await expect(fetchMetadataAccessToken({ fetchImpl })).resolves.toBe('tok');
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token');
    expect((init.headers as Record<string, string>)['Metadata-Flavor']).toBe('Google');
  });

  it('un errore del metadata server non produce un token', async () => {
    await expect(fetchMetadataAccessToken({ fetchImpl: async () => json(404, {}) })).rejects.toThrow();
    await expect(fetchMetadataAccessToken({ fetchImpl: async () => json(200, {}) })).rejects.toThrow();
  });
});

describe('lease dati con credenziali ambientali', () => {
  const saved = { ...process.env };
  afterEach(() => {
    vi.unstubAllGlobals();
    process.env = { ...saved };
  });

  function ambientEnv() {
    delete process.env.GOOGLE_APPLICATION_CREDENTIALS;
    delete process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
    delete process.env.DATA_PIPELINE_LEASE_AUTH;
    process.env.CLOUD_RUN_JOB = 'crawler-wave';
    process.env.GOOGLE_CLOUD_PROJECT = 'frontaliere-ticino';
  }

  function stubCloud(documentResponse: () => Response, urls: string[], auth: string[]) {
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
      urls.push(url);
      const headers = (init.headers ?? {}) as Record<string, string>;
      if (url.startsWith('http://metadata.google.internal/')) return json(200, { access_token: 'metadata-token' });
      if (headers.Authorization) auth.push(headers.Authorization);
      if (url.endsWith(':beginTransaction')) return json(200, { transaction: 'tx' });
      if (url.endsWith(':commit')) return json(200, { writeResults: [{}] });
      return documentResponse();
    }));
  }

  it('acquisisce la lease con il token del metadata server, senza JWT ne\' scambio OAuth', async () => {
    ambientEnv();
    const urls: string[] = [];
    const auth: string[] = [];
    stubCloud(() => json(404, { error: { code: 404, status: 'NOT_FOUND' } }), urls, auth);
    const result = await acquireLease({ owner: 'cloud-run:crawler-wave:1:07', leaseDoc: 'ci_leases/crawler-group-live-07', waitMs: 0, ttlMs: 60_000 });
    expect(result.acquired).toBe(true);
    expect(urls.some((url) => url.includes('oauth2.googleapis.com'))).toBe(false);
    expect(urls.some((url) => url.includes('/projects/frontaliere-ticino/databases/(default)/documents'))).toBe(true);
    expect(auth.length).toBeGreaterThan(0);
    expect(new Set(auth)).toEqual(new Set(['Bearer metadata-token']));
  });

  it('rilascia la lease con lo stesso ramo', async () => {
    ambientEnv();
    const urls: string[] = [];
    const auth: string[] = [];
    stubCloud(() => json(200, {
      updateTime: '2026-12-14T12:00:00.000Z',
      fields: {
        owner: { stringValue: 'cloud-run:crawler-wave:1:07' },
        repo: { stringValue: 'cloud-run' },
        workflow: { stringValue: 'w' },
        runId: { stringValue: '1' },
        acquiredAt: { timestampValue: new Date().toISOString() },
        heartbeatAt: { timestampValue: new Date().toISOString() },
        expiresAt: { timestampValue: new Date(Date.now() + 3_600_000).toISOString() },
      },
    }), urls, auth);
    await releaseLease({ owner: 'cloud-run:crawler-wave:1:07', leaseDoc: 'ci_leases/crawler-group-live-07', ttlMs: 60_000, waitMs: 0 });
    expect(urls.some((url) => url.includes('oauth2.googleapis.com'))).toBe(false);
    expect(new Set(auth)).toEqual(new Set(['Bearer metadata-token']));
  });

  it('fuori da un Cloud Run Job senza chiavi la lease continua a fallire', async () => {
    delete process.env.CLOUD_RUN_JOB;
    delete process.env.GOOGLE_APPLICATION_CREDENTIALS;
    delete process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
    delete process.env.DATA_PIPELINE_LEASE_AUTH;
    await expect(acquireLease({ owner: 'x', leaseDoc: 'ci_leases/t', waitMs: 0, ttlMs: 1000 })).rejects.toThrow();
  });
});

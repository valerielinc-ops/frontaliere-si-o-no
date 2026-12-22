import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
 ARTICLE_DETAIL_LAYOUT_ENABLED as FLAG,
 ARTICLE_LAYOUT_CONFIG_FETCHED_AT_HEADER as STAMP,
 resolveArticleLayoutPreviewExpiry,
} from '../packages/articles/engine/shared/articleLayoutExperiment';

const { getTemplate } = vi.hoisted(() => ({ getTemplate: vi.fn() }));
vi.mock('firebase-admin/remote-config', () => ({
 getRemoteConfig: () => ({ getTemplate }),
}));

const ttlMs = 300_000;
const template = (value?: string) => ({
 parameters: {
  ...(value === undefined ? {} : { [FLAG]: { defaultValue: { value } } }),
  AUTHGATE_HEADLINE_VARIANT: { defaultValue: { value: 'published' } },
  PRIVATE_PARAMETER: { defaultValue: { value: 'private-sentinel' } },
 },
});

async function readPublicConfig() {
 const { servePublicConfig } = await import('../functions/src/publicConfig.js');
 const headers = new Headers();
 const result = { headers, status: 0, body: {} as Record<string, string> };
 const response = {
  set: (name: string, value: string) => headers.set(name, value),
  status: (value: number) => {
   result.status = value;
   return response;
  },
  json: (body: Record<string, string>) => { result.body = body; },
 };
 await servePublicConfig({}, response);
 return result;
}

beforeEach(() => {
 vi.useFakeTimers();
 vi.resetModules();
 getTemplate.mockReset();
});

afterEach(() => {
 vi.restoreAllMocks();
 vi.useRealTimers();
});

describe('public article layout snapshot freshness', () => {
 it('coalesces cold reads and exposes only the timestamp header on unchanged JSON', async () => {
  const start = Date.now();
  getTemplate.mockResolvedValueOnce(template('true'));
  const responses = await Promise.all([readPublicConfig(), readPublicConfig()]);

  expect(getTemplate).toHaveBeenCalledTimes(1);
  for (const { headers, status, body } of responses) {
   expect(status).toBe(200);
   expect(body).toEqual({ [FLAG]: 'true', AUTHGATE_HEADLINE_VARIANT: 'published' });
   expect(headers.get(STAMP)).toBe(String(start));
   expect(headers.get('Access-Control-Expose-Headers')).toBe(STAMP);
   expect(headers.get('Cache-Control')).toBe('public, max-age=300, s-maxage=300');
   expect(resolveArticleLayoutPreviewExpiry(body[FLAG], headers, start, ttlMs)).toBe(start + ttlMs);
  }
  const index = readFileSync(new URL('../functions/index.js', import.meta.url), 'utf8');
  expect(index.match(/export const getPublicConfig = onRequest\([\s\S]+?\n\);/)?.[0])
   .toMatch(/cors: true,[\s\S]+servePublicConfig,/);
 });

 it('keeps flag and timestamp paired even when the refresh completes during response assembly', async () => {
  const original = Date.now();
  getTemplate.mockResolvedValueOnce(template('true')).mockResolvedValueOnce(template('false'));
  await readPublicConfig();
  const nextRead = original + ttlMs + 1;
  vi.setSystemTime(nextRead);

  const inProgress = await readPublicConfig();
  expect(inProgress.body[FLAG]).toBe('true');
  expect(inProgress.headers.get(STAMP)).toBe(String(original));
  const subsequent = await readPublicConfig();
  expect(subsequent.body[FLAG]).toBe('false');
  expect(subsequent.headers.get(STAMP)).toBe(String(nextRead));
 });

 it('returns one stale flag and stamp pair while a refresh replaces the cached snapshot', async () => {
  const original = Date.now();
  getTemplate.mockResolvedValueOnce(template('true'));
  await readPublicConfig();
  vi.setSystemTime(original + ttlMs + 1);
  let finishRefresh!: (value: ReturnType<typeof template>) => void;
  getTemplate.mockImplementationOnce(() => new Promise((resolve) => { finishRefresh = resolve; }));

  const stale = await Promise.all([readPublicConfig(), readPublicConfig()]);
  expect(getTemplate).toHaveBeenCalledTimes(2);
  for (const { body, headers } of stale) {
   expect(body[FLAG]).toBe('true');
   expect(headers.get(STAMP)).toBe(String(original));
   expect(resolveArticleLayoutPreviewExpiry(body[FLAG], headers, Date.now(), ttlMs)).toBeNull();
  }
  finishRefresh(template('false'));
  await vi.advanceTimersByTimeAsync(0);
  const refreshed = await readPublicConfig();
  expect(refreshed.body[FLAG]).toBe('false');
  expect(refreshed.headers.get(STAMP)).toBe(String(Date.now()));
  expect(resolveArticleLayoutPreviewExpiry(refreshed.body[FLAG], refreshed.headers, Date.now(), ttlMs)).toBeNull();
 });

 it('keeps the default when the flag is missing or the cold origin fails', async () => {
  const audit = vi.spyOn(console, 'error').mockImplementation(() => {});
  getTemplate.mockRejectedValueOnce(new Error('synthetic origin failure')).mockResolvedValueOnce(template());
  const failed = await readPublicConfig();
  expect(failed.body).toEqual({});
  expect(failed.status).toBe(200);
  expect(failed.headers.get(STAMP)).toBeNull();
  expect(failed.headers.get('Access-Control-Expose-Headers')).toBeNull();
  expect(failed.headers.get('Cache-Control')).toBe('no-store');
  expect(audit).toHaveBeenCalledTimes(1);

  const missing = await readPublicConfig();
  expect(missing.body).toEqual({ AUTHGATE_HEADLINE_VARIANT: 'published' });
  expect(missing.headers.get(STAMP)).toBe(String(Date.now()));
  expect(resolveArticleLayoutPreviewExpiry(missing.body[FLAG], missing.headers, Date.now(), ttlMs)).toBeNull();
 });

 it('does not mint a new timestamp if a too-old cache survives an origin timeout', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const original = Date.now();
  getTemplate.mockResolvedValueOnce(template('true'));
  await readPublicConfig();
  vi.setSystemTime(original + 60 * 60 * 1000 + 1);
  getTemplate.mockImplementationOnce(() => new Promise(() => {}));
  const response = readPublicConfig();
  await vi.advanceTimersByTimeAsync(8_000);
  const { body, headers, status } = await response;
  expect(status).toBe(200);
  expect(body[FLAG]).toBe('true');
  expect(headers.get(STAMP)).toBe(String(original));
  expect(resolveArticleLayoutPreviewExpiry(body[FLAG], headers, Date.now(), ttlMs)).toBeNull();
 });
});

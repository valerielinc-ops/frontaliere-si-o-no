import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import {
 ARTICLE_LAYOUT_CONFIG_FETCHED_AT_HEADER,
 ARTICLE_LAYOUT_PREVIEW_ATTRIBUTE,
 isArticleLayoutTreatment,
 renderArticleLayoutPreviewBootstrap,
 resolveArticleLayoutPreviewExpiry,
} from '../packages/articles/engine/shared/articleLayoutExperiment';

const script = renderArticleLayoutPreviewBootstrap().replace(/^<script[^>]+>|<\/script>$/g, '');
const now = 100_000;
const fresh = JSON.stringify({ enabled: true, fetchedAt: now - 1, expiresAt: now + 1 });

function fixture(cache: () => string | null, mobile = true) {
 const attributes = new Map<string, string>();
 const root = {
  hasAttribute: (name: string) => attributes.has(name),
  getAttribute: (name: string) => attributes.get(name) ?? null,
  setAttribute: (name: string, value: string) => attributes.set(name, value),
 };
 const execute = () => runInNewContext(script, {
  document: { documentElement: root },
  Date: { now: () => now },
  sessionStorage: { getItem: cache },
  matchMedia: () => ({ matches: mobile }),
 });
 return { root, execute };
}

describe('article layout prepaint candidate', () => {
 it.each([
  ['missing', null],
  ['invalid', '{'],
  ['disabled', JSON.stringify({ enabled: false, fetchedAt: now - 1, expiresAt: now + 1 })],
  ['expired at the boundary', JSON.stringify({ enabled: true, fetchedAt: now - 1, expiresAt: now })],
  ['future timestamp', JSON.stringify({ enabled: true, fetchedAt: now + 1, expiresAt: now + 2 })],
 ])('uses control for a %s cache', (_, cache) => {
  const { root, execute } = fixture(() => cache);
  execute();
  expect(root.getAttribute(ARTICLE_LAYOUT_PREVIEW_ATTRIBUTE)).toBe('control');
 });

 it('uses control when storage access fails or the visitor is on desktop', () => {
  const unavailable = fixture(() => { throw new Error('storage disabled'); });
  const desktop = fixture(() => fresh, false);
  for (const candidate of [unavailable, desktop]) {
   candidate.execute();
   expect(candidate.root.getAttribute(ARTICLE_LAYOUT_PREVIEW_ATTRIBUTE)).toBe('control');
  }
 });

 it('freezes the candidate for a document and applies a kill on the next one', () => {
  let cached = fresh;
  const first = fixture(() => cached);
  expect(first.root.getAttribute(ARTICLE_LAYOUT_PREVIEW_ATTRIBUTE)).toBeNull();
  first.execute();
  expect(first.root.getAttribute(ARTICLE_LAYOUT_PREVIEW_ATTRIBUTE)).toBe('eligible');
  cached = JSON.stringify({ enabled: false, fetchedAt: now, expiresAt: now + 1 });
  first.execute();
  expect(first.root.getAttribute(ARTICLE_LAYOUT_PREVIEW_ATTRIBUTE)).toBe('eligible');
  const next = fixture(() => cached);
  next.execute();
  expect(next.root.getAttribute(ARTICLE_LAYOUT_PREVIEW_ATTRIBUTE)).toBe('control');
 });

 it('accepts a layout only after the emitted renderer has marked it applied', () => {
  const { root } = fixture(() => fresh);
  root.setAttribute(ARTICLE_LAYOUT_PREVIEW_ATTRIBUTE, 'eligible');
  expect(isArticleLayoutTreatment(root)).toBe(false);
  const freshDocument = fixture(() => fresh);
  freshDocument.execute();
  expect(isArticleLayoutTreatment(freshDocument.root)).toBe(true);
 });

 it('injects the article bootstrap once after the head tags and before ads', () => {
  const plugin = readFileSync(new URL('../packages/articles/engine/ogPagesPlugin.ts', import.meta.url), 'utf8');
  const start = plugin.indexOf('<head>\n${headTags}');
  const bootstrap = plugin.indexOf('renderArticleLayoutPreviewBootstrap(layoutMode)', start);
  const ads = plugin.indexOf('${ADSENSE_SNIPPET}', start);
  expect(bootstrap).toBeGreaterThan(start);
  expect(ads).toBeGreaterThan(bootstrap);
  expect(plugin.match(/renderArticleLayoutPreviewBootstrap\(layoutMode\)/g)).toHaveLength(1);
 });
});

describe('article layout preview freshness', () => {
 const receivedAt = Date.parse('2026-12-01T00:10:00Z');
 const ttlMs = 300_000;
 const expiry = (flag: string, headers: Record<string, string>) =>
  resolveArticleLayoutPreviewExpiry(flag, new Headers(headers), receivedAt, ttlMs);
 const template = { [ARTICLE_LAYOUT_CONFIG_FETCHED_AT_HEADER]: String(receivedAt - 1_000) };

 it('honors the stricter of template age, Age and Date', () => {
  expect(expiry('true', { ...template, Age: '299' })).toBe(receivedAt + 1000);
  expect(expiry('true', { ...template, Age: '300' })).toBeNull();
  expect(expiry('true', { ...template, Date: new Date(receivedAt - 299_000).toUTCString() })).toBe(receivedAt + 1000);
  expect(expiry('true', {
   [ARTICLE_LAYOUT_CONFIG_FETCHED_AT_HEADER]: String(receivedAt - ttlMs), Age: '0',
  })).toBeNull();
 });

 it('fails closed for a missing or invalid origin stamp, invalid response age and disabled flag', () => {
  expect(expiry('true', { Date: new Date(receivedAt).toUTCString(), Age: '0' })).toBeNull();
  expect(expiry('true', { ...template, Date: 'invalid' })).toBeNull();
  expect(expiry('true', { ...template, Age: '-1' })).toBeNull();
  expect(expiry('false', template)).toBeNull();
  expect(expiry('true', {
   [ARTICLE_LAYOUT_CONFIG_FETCHED_AT_HEADER]: String(receivedAt + 1),
  })).toBeNull();
 });

 it('persists or clears only on the existing network refresh, including errors', () => {
  const firebase = readFileSync(new URL('../services/firebase.ts', import.meta.url), 'utf8');
  const start = firebase.indexOf('export async function refreshRemoteConfig()');
  const end = firebase.indexOf('export async function fetchAndActivate()', start);
  const refresh = firebase.slice(start, end);
  expect(refresh.indexOf('useFreshPublicConfigCache()')).toBeLessThan(refresh.indexOf('await fetchPublicConfigResponse'));
  expect(refresh).toMatch(/let previewExpiry: number \| null = null;[\s\S]+finally \{\s+try \{[^}]*if \(previewExpiry === null\) window.sessionStorage.removeItem/);
  const spa = readFileSync(new URL('../components/community/BlogArticles.tsx', import.meta.url), 'utf8');
  expect(spa).not.toContain('readArticleLayoutCandidate');
  expect(spa).not.toContain('fetchAndActivate');
 });
});

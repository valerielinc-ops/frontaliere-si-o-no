import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import {
 ARTICLE_LAYOUT_CONFIG_FETCHED_AT_HEADER,
 ARTICLE_LAYOUT_PREVIEW_ATTRIBUTE,
 ARTICLE_LAYOUT_ARM_KEY,
 assignArticleLayoutVariant,
 claimArticleLayoutExposure,
 isArticleLayoutTreatment,
 renderArticleLayoutPreviewBootstrap,
 resolveArticleLayoutExposure,
 resolveArticleLayoutPreviewExpiry,
} from '../packages/articles/engine/shared/articleLayoutExperiment';

const script = renderArticleLayoutPreviewBootstrap().replace(/^<script[^>]+>|<\/script>$/g, '');
const now = 100_000;
const cacheFor = (variant?: string) => JSON.stringify({ enabled: true, variant, fetchedAt: now - 1, expiresAt: now + 1 });
const fresh = cacheFor('treatment');

const granted = JSON.stringify({ analytics: true, advertising: false, timestamp: 1 });

function fixture(cache: () => string | null, mobile = true, consent: string | null = granted) {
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
  localStorage: { getItem: (key: string) => key === 'frontaliere_consent' ? consent : null },
  matchMedia: () => ({ matches: mobile }),
 });
 return { root, execute };
}

describe('article layout prepaint candidate', () => {
 it.each([
  ['missing', null],
  ['invalid', '{'],
  ['armless', cacheFor()],
  ['unknown arm', cacheFor('other')],
  ['disabled', JSON.stringify({ enabled: false, variant: 'treatment', fetchedAt: now - 1, expiresAt: now + 1 })],
  ['expired at the boundary', JSON.stringify({ enabled: true, variant: 'treatment', fetchedAt: now - 1, expiresAt: now })],
  ['future timestamp', JSON.stringify({ enabled: true, variant: 'treatment', fetchedAt: now + 1, expiresAt: now + 2 })],
 ])('uses control for a %s cache', (_, cache) => {
  const { root, execute } = fixture(() => cache);
  execute();
  expect(root.getAttribute(ARTICLE_LAYOUT_PREVIEW_ATTRIBUTE)).toBe('control');
  expect(resolveArticleLayoutExposure(root)).toBeNull();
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
  expect(resolveArticleLayoutExposure(freshDocument.root)).toBe('treatment');
 });

 it.each([
  ['missing', null],
  ['refused', JSON.stringify({ analytics: false, advertising: false, timestamp: 1 })],
  ['corrupt', '{'],
 ])('keeps both arms out of the layout and of the count when consent is %s', (_, consent) => {
  for (const arm of ['treatment', 'control']) {
   const { root, execute } = fixture(() => cacheFor(arm), true, consent);
   execute();
   expect(root.getAttribute(ARTICLE_LAYOUT_PREVIEW_ATTRIBUTE)).toBe('control');
   expect(isArticleLayoutTreatment(root)).toBe(false);
   expect(resolveArticleLayoutExposure(root)).toBeNull();
  }
 });

 it('does not count a treatment applied by HTML older than the split', () => {
  const { root } = fixture(() => null);
  root.setAttribute(ARTICLE_LAYOUT_PREVIEW_ATTRIBUTE, 'eligible');
  root.setAttribute('data-ft-article-layout-applied', 'article-detail-layout-v1');
  expect(isArticleLayoutTreatment(root)).toBe(true);
  expect(resolveArticleLayoutExposure(root)).toBeNull();
 });

 it('marks the assigned control as countable without changing its layout', () => {
  const { root, execute } = fixture(() => cacheFor('control'));
  execute();
  expect(root.getAttribute(ARTICLE_LAYOUT_PREVIEW_ATTRIBUTE)).toBe('control');
  expect(isArticleLayoutTreatment(root)).toBe(false);
  expect(resolveArticleLayoutExposure(root)).toBe('control');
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

describe('article layout 50/50 assignment', () => {
 const memory = () => {
  const values = new Map<string, string>();
  return {
   values,
   getItem: (key: string) => values.get(key) ?? null,
   setItem: (key: string, value: string) => { values.set(key, value); },
  };
 };

 it('draws once per browser and keeps the arm afterwards', () => {
  for (const [draw, arm] of [[0, 'treatment'], [0.4999, 'treatment'], [0.5, 'control'], [0.9999, 'control']] as const) {
   const storage = memory();
   expect(assignArticleLayoutVariant(() => storage, () => draw)).toBe(arm);
   expect(assignArticleLayoutVariant(() => storage, () => 1 - draw - 0.0001)).toBe(arm);
   expect([...storage.values]).toEqual([[ARTICLE_LAYOUT_ARM_KEY, arm]]);
  }
 });

 it('splits evenly over uniform draws', () => {
  const arms = Array.from({ length: 1000 }, (_, i) => assignArticleLayoutVariant(memory, () => i / 1000));
  expect(arms.filter((arm) => arm === 'treatment')).toHaveLength(500);
  expect(arms.filter((arm) => arm === 'control')).toHaveLength(500);
 });

 it('assigns no arm when storage is blocked or does not persist, and redraws a corrupt value', () => {
  expect(assignArticleLayoutVariant(() => { throw new Error('blocked'); })).toBeNull();
  expect(assignArticleLayoutVariant(() => ({ getItem: () => null, setItem: () => {} }))).toBeNull();
  const storage = memory();
  storage.values.set(ARTICLE_LAYOUT_ARM_KEY, 'corrupt');
  expect(assignArticleLayoutVariant(() => storage, () => 0.9)).toBe('control');
 });

 it('claims one exposure per arm and session, also across documents and without storage', () => {
  const storage = memory();
  const page = () => ({ dataset: {} as DOMStringMap });
  const first = page();
  expect(claimArticleLayoutExposure(first, 'control', () => storage)).toBe(true);
  expect(claimArticleLayoutExposure(first, 'control', () => storage)).toBe(false);
  expect(claimArticleLayoutExposure(page(), 'control', () => storage)).toBe(false);
  // A changed arm stays visible, so the mixed session can be discarded.
  expect(claimArticleLayoutExposure(page(), 'treatment', () => storage)).toBe(true);
  const blocked = page();
  const unavailable = () => { throw new Error('blocked'); };
  expect(claimArticleLayoutExposure(blocked, 'control', unavailable)).toBe(true);
  expect(claimArticleLayoutExposure(blocked, 'control', unavailable)).toBe(false);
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

 it('never reads or refreshes the decision from the article component', () => {
  const spa = readFileSync(new URL('../components/community/BlogArticles.tsx', import.meta.url), 'utf8');
  expect(spa).not.toContain('readArticleLayoutCandidate');
  expect(spa).not.toContain('fetchAndActivate');
 });
});

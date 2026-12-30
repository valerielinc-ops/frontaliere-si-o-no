import { describe, expect, it } from 'vitest';
import type { Page } from 'playwright/test';
import { authoritativeJobSitemapFiles } from '../scripts/ci/live-job-sitemap.mjs';
import { extractJobSitemapCandidates, resolveActiveJobDetailPath } from '../tests/e2e/lib/live-jobs';

const BASE = 'https://frontaliereticino.ch';
const candidates = (xml: string): string[] => {
  const { details, others } = extractJobSitemapCandidates(xml);
  return [...details, ...others];
};

const INDEX = `<sitemapindex>${['sitemap-pages', 'sitemap-jobs', 'sitemap-jobs-ticino-de', 'sitemap-jobs-expired-001', 'sitemap-jobs-legacy-002', 'sitemap-jobs-legacy-001']
  .map((name) => `<sitemap><loc>${BASE}/${name}.xml</loc></sitemap>`).join('')}</sitemapindex>`;
const ACTIVE_JOB_HTML = `<html><body><main><h1>Cuoco</h1></main><script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@type': 'JobPosting', title: 'Cuoco', datePosted: new Date(Date.now() - 86_400_000).toISOString().slice(0, 10) })}</script></body></html>`;
const job = (path: string) => `<url><loc>${BASE}${path}</loc><priority>0.6</priority><lastmod>2026-04-09</lastmod></url>`;
const hub = (n: number) => `<url><loc>${BASE}/cerca-lavoro-appenzello/settore-${n}/</loc><priority>0.6</priority></url>`;

function livePage(bodies: Record<string, string>, requested: string[]): Page {
  const get = async (url: string) => {
    const path = new URL(url).pathname;
    requested.push(path);
    const body = bodies[path];
    return { status: () => (body === undefined ? 404 : 200), ok: () => body !== undefined, text: async () => body ?? '', headers: () => ({}) };
  };
  return { request: { get } } as unknown as Page;
}

describe('live job sitemap discovery', () => {
  it('reads canonical candidates and leaves prefix-shaped slugs to HTML validation', () => {
    const xml = `<?xml version="1.0"?>
      <urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">
        <url>
          <loc>${BASE}/cerca-lavoro-ticino/tecnico-attivo</loc>
          <xhtml:link rel="alternate" hreflang="en" href="${BASE}/en/find-jobs-ticino/active-technician/" />
        </url>
        <url><loc>${BASE}/cerca-lavoro-ticino/azienda-acme/</loc></url>
        <url><loc>${BASE}/cerca-lavoro-zurigo/tecnico-zurigo/</loc></url>
        <url><loc>${BASE}/de/jobs-in-zurich/techniker-zurich/</loc></url>
        <url><loc>${BASE}/de/jobs-in-zurich/unternehmen-acme/</loc></url>
      </urlset>`;

    expect(candidates(xml)).toEqual([
      '/cerca-lavoro-ticino/azienda-acme/',
      '/cerca-lavoro-ticino/tecnico-attivo/',
      '/cerca-lavoro-zurigo/tecnico-zurigo/',
      '/de/jobs-in-zurich/techniker-zurich/',
      '/de/jobs-in-zurich/unternehmen-acme/',
    ]);
  });

  it('keeps a real job slug containing a reserved-looking prefix', () => {
    const xml = `<urlset><url><loc>${BASE}/cerca-lavoro-ticino/company-manager/</loc></url></urlset>`;
    expect(candidates(xml)).toEqual([
      '/cerca-lavoro-ticino/company-manager/',
    ]);
  });

  it('rejects foreign-host sitemap URLs instead of probing them', () => {
    const xml = `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
      <url><loc>${BASE}/cerca-lavoro-ticino/locale-job/</loc></url>
      <url><loc>https://example.test/cerca-lavoro-ticino/foreign-job/</loc></url>
    </urlset>`;

    expect(candidates(xml)).toEqual([
      '/cerca-lavoro-ticino/locale-job/',
    ]);
  });

  it('separates the entries marked as active jobs from the hubs that share their shape', () => {
    const xml = `<urlset>${hub(1)}${job('/cerca-lavoro-zurigo/tecnico-zurigo/')}
      <url><loc>${BASE}/cerca-lavoro-ticino/lugano/</loc><lastmod>2026-04-09</lastmod><priority>0.9</priority></url>
    </urlset>`;
    expect(extractJobSitemapCandidates(xml)).toEqual({
      details: ['/cerca-lavoro-zurigo/tecnico-zurigo/'],
      others: ['/cerca-lavoro-appenzello/settore-1/', '/cerca-lavoro-ticino/lugano/'],
    });
  });

  it('reads the primary file and the continuations named by the index, nothing else', () => {
    expect(authoritativeJobSitemapFiles(INDEX)).toEqual(['sitemap-jobs.xml', 'sitemap-jobs-legacy-001.xml', 'sitemap-jobs-legacy-002.xml']);
    expect(authoritativeJobSitemapFiles(null)).toEqual(['sitemap-jobs.xml']);
    expect(authoritativeJobSitemapFiles('<html>503</html>')).toEqual(['sitemap-jobs.xml']);
  });

  it('finds an active job when the primary file lists only hubs', async () => {
    const requested: string[] = [];
    const page = livePage({
      '/sitemap.xml': INDEX,
      '/sitemap-jobs.xml': `<urlset>${Array.from({ length: 60 }, (_, i) => hub(i)).join('')}</urlset>`,
      '/sitemap-jobs-legacy-001.xml': `<urlset>${job('/cerca-lavoro-vaud/cuoco-losanna/')}</urlset>`,
      '/cerca-lavoro-vaud/cuoco-losanna/': ACTIVE_JOB_HTML,
    }, requested);
    await expect(resolveActiveJobDetailPath(page)).resolves.toBe('/cerca-lavoro-vaud/cuoco-losanna/');
    expect(requested.filter((path) => path.includes('/settore-'))).toEqual([]);
  });

  it('leaves the continuations alone when the primary file marks enough jobs', async () => {
    const requested: string[] = [];
    const paths = Array.from({ length: 40 }, (_, i) => `/cerca-lavoro-ticino/impiego-${String(i).padStart(2, '0')}/`);
    const page = livePage({
      '/sitemap.xml': INDEX,
      '/sitemap-jobs.xml': `<urlset>${hub(1)}${paths.map(job).join('')}</urlset>`,
      ...Object.fromEntries(paths.map((path) => [path, ACTIVE_JOB_HTML])),
    }, requested);
    await expect(resolveActiveJobDetailPath(page)).resolves.toBe(paths[0]);
    expect(requested).toEqual(['/sitemap.xml', '/sitemap-jobs.xml', paths[0]]);
  });
});

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  EDGE_RETIRED_JOB_PATHS,
  filterRetiredJobPostings,
  isRetiredJobPosting,
  isRetiredJobRoutePath,
  RETIRED_JOB_POSTINGS,
  RETIRED_JOB_ROUTE_PATHS,
} from '../scripts/lib/retired-job-postings.mjs';
import {
  lookupRetired,
  retiredEdgeResponse,
} from '../infra/cloudflare-worker/locale-router.js';
import {
  dropRetiredSitemapUrlBlocks,
  isRetiredLoc,
  retiredLocsIn,
} from '../scripts/lib/sitemap-retired-urls.mjs';
import { workerRouteForUrl } from '../scripts/lib/cf-worker-routes.mjs';
import { expiredJobsSplitPlugin } from '../build-plugins/expiredJobsSplitPlugin';

const APEX = 'https://frontaliereticino.ch';
const [retirement] = RETIRED_JOB_POSTINGS;
const [SOURCE_DE, SOURCE_EN] = retirement.sourceUrls;

const NEGATIVE_ROUTES = [
  '/cerca-lavoro-vallese/trasporto-o-emergenza-tecnico-medico-100-air-zermatt-ag-raron/',
  '/cerca-lavoro-vallese/transport-o-rettungssanitater-in-100-air-zermatt-ag-raron/',
  '/de/jobs-im-wallis/transport-oder-rettungssanitater-in-100-raron-air-zermatt/',
  '/cerca-lavoro-vallese/assistente-di-volo-stagionale-100-air-zermatt-ag-raron/',
];

const SAME_TAIL_TRANSPORT_URLS = [
  'https://www.air-zermatt.ch/en/service/vacancies/transport-or-emergency-medical-technician-100--571',
  'https://www.air-zermatt.ch/de/service/offene-stellen/transport-oder-rettungssanitaeterin-100--571',
];
const ACTIVE_FLIGHT_HELPER_URL = 'https://www.air-zermatt.ch/de/service/offene-stellen/flughelferin-saisonnier-100--641';

describe('retired Air Zermatt job policy', () => {
  it('matches only the two exact source URLs, including their exact sourceIdentity form', () => {
    expect(isRetiredJobPosting({ url: SOURCE_DE })).toBe(true);
    expect(isRetiredJobPosting({ sourceIdentity: `url:${SOURCE_EN}` })).toBe(true);
    expect(isRetiredJobPosting({ sourceIdentityHistory: [`url:${SOURCE_DE}`] })).toBe(true);
    expect(isRetiredJobPosting({ sourceIdentityHistory: [{ sourceIdentity: `url:${SOURCE_DE}` }] })).toBe(true);
    expect(isRetiredJobPosting({
      sourceIdentity: 'url:https://www.air-zermatt.ch/en/service/vacancies/transport-or-emergency-medical-technician-100--571',
      sourceIdentityHistory: [{ sourceIdentity: `url:${SOURCE_DE}` }],
    })).toBe(false);
    expect(isRetiredJobPosting({
      sourceIdentity: 'url:https://www.air-zermatt.ch/en/service/vacancies/transport-or-emergency-medical-technician-100--571',
      url: SOURCE_DE,
    })).toBe(false);
    expect(isRetiredJobPosting({
      sourceIdentityHistory: [
        { sourceIdentity: `url:${SOURCE_DE}` },
        { sourceIdentity: 'url:https://www.air-zermatt.ch/de/service/offene-stellen/transport-oder-rettungssanitaeterin-mit-anteil-flugbetrieb-100--571' },
      ],
    })).toBe(false);

    // The legacy crawler id and a shared numeric URL tail do not identify this posting.
    expect(isRetiredJobPosting({
      id: '273',
      title: 'RETTUNGSSANITÄTER:IN MIT ANTEIL FLUGBETRIEB 100%',
      company: 'Air Zermatt AG',
      url: 'https://jobs.example.invalid/transport-or-emergency-medical-technician-571',
    })).toBe(false);
    expect(isRetiredJobPosting({ applyUrl: SOURCE_DE })).toBe(false);
  });

  it('keeps the same-tail transport roles and the active seasonal flight helper outside the policy', () => {
    const target = { id: '273', url: SOURCE_DE };
    const sameTailTransport = SAME_TAIL_TRANSPORT_URLS.map((url) => ({ sourceIdentity: `url:${url}` }));
    const flightHelper = { url: ACTIVE_FLIGHT_HELPER_URL, slug: 'assistente-di-volo-stagionale-100-air-zermatt-ag-raron' };

    expect(filterRetiredJobPostings([target, ...sameTailTransport, flightHelper]))
      .toEqual([...sameTailTransport, flightHelper]);
    for (const url of SAME_TAIL_TRANSPORT_URLS) expect(isRetiredJobPosting({ sourceIdentity: `url:${url}` })).toBe(false);
    expect(isRetiredJobPosting(flightHelper)).toBe(false);
    for (const path of NEGATIVE_ROUTES) expect(isRetiredJobRoutePath(path)).toBe(false);
  });

  it('keeps retired detail out of the public expired-job application payload', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'retired-air-zermatt-'));
    const expiredPath = path.join(root, 'data', 'expired-jobs.json');
    fs.mkdirSync(path.dirname(expiredPath), { recursive: true });
    fs.writeFileSync(expiredPath, JSON.stringify([
      { slug: 'target', sourceIdentity: `url:${SOURCE_DE}`, description: 'withdrawn posting' },
      { slug: 'transport', sourceIdentity: `url:${SAME_TAIL_TRANSPORT_URLS[0]}`, description: 'retained posting' },
    ]));

    try {
      const plugin = expiredJobsSplitPlugin(root) as any;
      plugin.closeBundle.call({});
      const detailDir = path.join(root, 'dist', 'data', 'expired-detail');
      const detailFiles = fs.readdirSync(detailDir);
      expect(detailFiles).toHaveLength(1);
      const detail = JSON.parse(fs.readFileSync(path.join(detailDir, detailFiles[0]), 'utf8'));
      expect(detail.sourceIdentity).toBe(`url:${SAME_TAIL_TRANSPORT_URLS[0]}`);
      expect(detail.description).toBe('retained posting');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('retires only the 24 validated detail paths, through the Worker and sitemap lookup', async () => {
    expect(RETIRED_JOB_ROUTE_PATHS).toHaveLength(24);
    expect(new Set(RETIRED_JOB_ROUTE_PATHS).size).toBe(RETIRED_JOB_ROUTE_PATHS.length);
    expect(RETIRED_JOB_ROUTE_PATHS.every((path) => path.endsWith('/'))).toBe(true);

    const urls = RETIRED_JOB_ROUTE_PATHS.map((path) => `${APEX}${path}`);
    for (const [index, path] of RETIRED_JOB_ROUTE_PATHS.entries()) {
      const url = new URL(urls[index]);
      const response = retiredEdgeResponse(url);
      expect(workerRouteForUrl(url), path).not.toBeNull();
      expect(EDGE_RETIRED_JOB_PATHS[path]).toBeNull();
      expect(lookupRetired(path)).toBeNull();
      expect(isRetiredJobRoutePath(path)).toBe(true);
      expect(isRetiredLoc(urls[index])).toBe(true);
      expect(response?.status).toBe(410);
      expect(response?.headers.get('location')).toBeNull();
      expect(response?.headers.get('x-robots-tag')).toBe('noindex');
      expect(response?.headers.get('content-type')).toBeNull();
      expect(await response?.text()).toBe('');
    }

    const sitemap = `<urlset>${urls.map((url) => `<url><loc>${url}</loc></url>`).join('')}</urlset>`;
    expect(retiredLocsIn(sitemap)).toEqual(urls);
    const pruned = dropRetiredSitemapUrlBlocks(sitemap);
    expect(pruned.dropped).toEqual(urls);
    expect(pruned.xml).not.toContain('<url>');
  });

  it('retires slash, index, and query variants while leaving negative controls untouched', () => {
    const route = RETIRED_JOB_ROUTE_PATHS[0];
    const noSlash = route.replace(/\/$/, '');
    expect(lookupRetired(noSlash)).toBeNull();
    expect(lookupRetired(`${noSlash}/index.html`)).toBeNull();
    expect(isRetiredJobRoutePath(`${APEX}${noSlash}/index.html?source=archive`)).toBe(true);

    for (const path of NEGATIVE_ROUTES) {
      expect(lookupRetired(path), path).toBeUndefined();
      expect(retiredEdgeResponse(new URL(`${APEX}${path}`)), path).toBeNull();
      expect(isRetiredLoc(`${APEX}${path}`), path).toBe(false);
    }
  });
});

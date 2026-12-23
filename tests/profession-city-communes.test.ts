// @vitest-environment node
/**
 * The family over the real municipality registry: which communes get a file,
 * and which existing pages link to them.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { emitProfessionCityPages, professionCityHubPath, type ProfessionCityEmitResult } from '@/build-plugins/professionCityLandings';
import { professionCityLinksPlugin } from '@/build-plugins/professionCityLinksPlugin';
import { getProfessionCityDef, isWrittenProfessionCityPath } from '@/build-plugins/professionCityData';
import { contractFrenchPlace, fitPlacePrepositions } from '@/build-plugins/professionCityNames';
import { buildProfessionCantonPath } from '@/build-plugins/professionCantonData';
import { _resetProfessionJobsAggregateCache } from '@/build-plugins/professionJobsAggregate';
import {
  resolveProfessionCantonsFlushed,
  resolveProfessionCitiesFlushed,
  resolveStaticPagesFlushed,
} from '@/build-plugins/shared/buildSignals';
import { SITE_MAP_PAGE_DIR } from '@/build-plugins/shared/siteMapPageDir';
import { _resetForTests as resetTrafficEvidence } from '@/build-plugins/shared/trafficEvidenceFilter';

let root = '';
let result: ProfessionCityEmitResult;

const dist = (): string => path.join(root, 'dist');
const fileOf = (urlPath: string): string => path.join(dist(), urlPath.replace(/^\/+/, ''), 'index.html');
const read = (urlPath: string): string => fs.readFileSync(fileOf(urlPath), 'utf8');
const hrefs = (html: string): string[] => [...html.matchAll(/href="?([^"\s>]+)/g)].map((m) => m[1]);
const zurichNurses = (): string => buildProfessionCantonPath('it', 'ZH', 'infermiere');

const jobs = (count: number, title: string, place: string, canton: string): object[] =>
  Array.from({ length: count }, (_, i) => ({
    id: `${title}-${place}-${i}`,
    slug: `${title}-${place}-${i}`.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
    title: `${title} ${i}`,
    company: `Ditta ${i}`,
    canton,
    addressLocality: place,
    location: place,
  }));

function page(urlPath: string, main = '<h1>pagina</h1>'): void {
  fs.mkdirSync(path.dirname(fileOf(urlPath)), { recursive: true });
  fs.writeFileSync(fileOf(urlPath), `<!doctype html><html><body><main>${main}</main></body></html>`);
}

beforeAll(async () => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'profession-city-communes-'));
  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  fs.mkdirSync(dist(), { recursive: true });
  fs.writeFileSync(path.join(root, 'data', 'url-first-seen.json'), JSON.stringify({ '/unrelated': '2026-01-01' }));
  fs.writeFileSync(path.join(root, 'data', 'jobs.json'), JSON.stringify([
    ...jobs(3, 'Infermiere diplomato', 'Dietikon', 'ZH'),
    ...jobs(2, 'Cuoco', 'Dietikon', 'ZH'),
    ...jobs(4, 'Infermiere diplomato', 'Schlieren', 'ZH'),
    ...jobs(3, 'Meccanico', 'Lugano', 'TI'),
    ...jobs(3, 'Saldatore', 'Region Zürich', 'ZH'),
    ...jobs(3, 'Cuoco', 'Le Locle', 'NE'),
  ]));
  result = await emitProfessionCityPages({ rootDir: root, distDir: dist() });
}, 120_000);

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true });
  resetTrafficEvidence();
  _resetProfessionJobsAggregateCache();
  vi.restoreAllMocks();
});

describe('pages over every municipality', () => {
  it('gives a commune a page from three listings, and no file under that', () => {
    for (const urlPath of ['/lavoro-dietikon-infermiere/', '/en/jobs-dietikon-nurse/', '/de/arbeit-dietikon-krankenpfleger/', '/fr/travail-dietikon-infirmier/']) {
      expect(result.emittedPaths, urlPath).toContain(urlPath);
      expect(isWrittenProfessionCityPath(urlPath), urlPath).toBe(true);
    }
    for (const urlPath of ['/lavoro-dietikon-cuoco/', '/lavoro-kloten-infermiere/']) {
      expect(fs.existsSync(fileOf(urlPath)), urlPath).toBe(false);
      expect(isWrittenProfessionCityPath(urlPath), urlPath).toBe(false);
    }
  });

  it('never turns a region into a city', () => {
    expect(result.emittedPaths.filter((p) => p.includes('saldatore'))).toEqual([]);
    // A first city keeps its bridge at the address it always had.
    expect(read('/lavoro-zurich-saldatore/')).toMatch(/noindex/);
  });

  it('covers the professions the canton family added, with their names', () => {
    const html = read('/lavoro-lugano-meccanico/');
    expect(html).toContain('Lavoro come meccanico a Lugano: 3 offerte');
    expect(result.emittedPaths).toContain('/de/arbeit-lugano-mechaniker/');
  });

  it('contracts the French preposition with the article of a commune', () => {
    const html = read('/fr/travail-le-locle-cuisinier/');
    expect(html).toContain('au Locle');
    expect(html).not.toMatch(/(?:à|de) Le Locle/);
    expect(contractFrenchPlace('offres à Les Bois, près de Les Bois', 'Les Bois')).toBe('offres aux Bois, près des Bois');
  });

  it('writes «ad» before an Italian town name in A, and only there', () => {
    expect(fitPlacePrepositions('it', 'Lavoro a Ascona, vicino a Locarno', 'Ascona')).toBe('Lavoro ad Ascona, vicino a Locarno');
    expect(fitPlacePrepositions('it', 'Lavoro a Lugano', 'Lugano')).toBe('Lavoro a Lugano');
    expect(fitPlacePrepositions('en', 'not a Ascona phrase', 'Ascona')).toBe('not a Ascona phrase');
  });

  it('links nearby communes with a page and the canton page of the profession', () => {
    const links = hrefs(read('/lavoro-dietikon-infermiere/'));
    expect(links).toContain('/lavoro-schlieren-infermiere/');
    expect(links).toContain(zurichNurses());
    expect(links).not.toContain('/lavoro-kloten-infermiere/');
  });
});

describe('links into the pages from existing ones', () => {
  it('patches the city hub, the canton page and the site map, once', async () => {
    const hub = professionCityHubPath('it', getProfessionCityDef('dietikon')!);
    page(hub);
    page(zurichNurses());
    const siteMap = `/${SITE_MAP_PAGE_DIR.it}/`.replace(/\/+/g, '/');
    for (const locale of ['it', 'en', 'de', 'fr'] as const) page(`/${SITE_MAP_PAGE_DIR[locale]}/`);

    resolveStaticPagesFlushed();
    resolveProfessionCantonsFlushed([zurichNurses()]);
    resolveProfessionCitiesFlushed(result.emittedPaths);
    const closeBundle = professionCityLinksPlugin(root).closeBundle;
    if (typeof closeBundle !== 'function') throw new Error('Expected a closeBundle hook');
    await closeBundle.call({} as never);
    await closeBundle.call({} as never);

    expect(read(hub)).toContain('<a href="/lavoro-dietikon-infermiere/">Infermiere (3)</a>');
    expect(read(hub).match(/data-profession-city-hub-links/g)).toHaveLength(1);
    // Most openings first.
    expect(read(zurichNurses())).toContain(
      '<a href="/lavoro-schlieren-infermiere/">Schlieren (4)</a>, <a href="/lavoro-dietikon-infermiere/">Dietikon (3)</a>',
    );
    const siteMapLinks = hrefs(read(siteMap));
    // Through its hub where the hub exists, directly where it does not.
    expect(siteMapLinks).toContain(hub);
    expect(siteMapLinks).not.toContain('/lavoro-dietikon-infermiere/');
    expect(siteMapLinks).toContain('/lavoro-schlieren-infermiere/');
  });
});

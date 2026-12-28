/**
 * SIG Genève's server-rendered SuccessFactors jobs2web pages.
 * Fixtures are intentionally reduced and invented; no tracked job slice is read or written.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isAuthoritativeEmptySnapshot } from '../scripts/lib/authoritative-empty-snapshot.mjs';
import {
  fetchAllSigGeneveJobs,
  isSigGeneveJob,
  isSigGeneveTrustedDomain,
  parseSigGeneveDetail,
  parseSigGeneveListing,
  SIG_GENEVE_USER_AGENT,
} from '../scripts/lib/sig-geneve-job-parser.mjs';

const BODY = [
  'Nous recherchons une personne motivée pour renforcer notre équipe technique et contribuer au bon fonctionnement des installations énergétiques dans le canton de Genève.',
  'La personne titulaire du poste assure la coordination des activités quotidiennes, prépare les interventions, suit les résultats et collabore avec les équipes métiers.',
  'Elle participe également à l’amélioration continue, veille au respect des consignes de sécurité et partage les informations utiles avec les partenaires internes.',
  'Une formation adaptée, une expérience pertinente et un sens développé du service sont attendus.',
  'Merci de déposer votre candidature en ligne avec le bouton prévu sur cette page.',
].join(' ');

function listingRow(id: number, title: string) {
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const link = `<a class="jobTitle-link" href="/job/${slug}/${id}/">${title}</a>`;
  return `<tr class="data-row"><td class="colTitle" headers="hdrTitle"><span class="jobTitle hidden-phone">${link}</span><div class="jobdetail-phone"><span class="jobTitle visible-phone">${link}</span></div></td><td class="colDepartment hidden-phone">Technique</td></tr>`;
}

function listingPage(start: number, end: number, total: number, rows: string) {
  return `<html lang="fr-FR"><body><span class="paginationLabel">Résultats <b>${start} – ${end}</b> sur <b>${total}</b></span><table id="searchresults"><tbody>${rows}</tbody></table></body></html>`;
}

function detailPage({
  title = 'Technicien-ne de réseau',
  location = 'Genève, GE, CH, 1201',
  datePosted = '2026-12-01T00:00:00+01:00',
  body = BODY,
}: { title?: string; location?: string; datePosted?: string; body?: string } = {}) {
  const date = datePosted ? `<meta itemprop="datePosted" content="${datePosted}">` : '';
  const workplace = location ? `<div data-careersite-propertyid="location">${location}</div>` : '';
  return `<html lang="fr-FR"><head>${date}</head><body>
    <div data-careersite-propertyid="title">${title}</div>
    ${workplace}
    <div data-careersite-propertyid="description"><p>${body}</p><p>Personne de contact : Exemple Fictif</p><p>Téléphone : +41 22 000 00 00</p><p>Courriel : sig.fictif@example.invalid</p></div>
    <a href="/talentcommunity/apply/12345/?locale=fr_FR">Postuler en ligne</a>
  </body></html>`;
}

function sourceResponse(body: string, status = 200) {
  return new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8' } });
}

function fakeSource({
  firstPage = listingPage(1, 2, 3, `${listingRow(12345, 'Technicien-ne de réseau')}${listingRow(12346, 'Chargé-e de projets')}`),
  secondPage = listingPage(3, 3, 3, listingRow(12347, 'Gestionnaire de maintenance')),
  details = new Map([
    ['12345', detailPage()],
    ['12346', detailPage({ title: 'Chargé-e de projets' })],
    ['12347', detailPage({ title: 'Gestionnaire de maintenance' })],
  ]),
} = {}) {
  const calls: Array<{ url: string; userAgent: string; at: number }> = [];
  const fetchImpl = async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const headers = new Headers(init?.headers);
    calls.push({ url: url.href, userAgent: headers.get('User-Agent') || '', at: Date.now() });
    if (url.pathname.includes('/go/')) {
      return url.pathname.endsWith('/2/') ? sourceResponse(secondPage) : sourceResponse(firstPage);
    }
    const detailId = /\/(\d+)\/$/.exec(url.pathname)?.[1];
    if (detailId) return details.has(detailId) ? sourceResponse(details.get(detailId)!) : sourceResponse('', 404);
    return sourceResponse('', 404);
  };
  return { calls, fetchImpl };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('SIG Genève jobs2web parser', () => {
  it('reads every row across reduced pages and keeps source-backed fields', async () => {
    const source = fakeSource();
    const jobs = await fetchAllSigGeneveJobs({ fetchImpl: source.fetchImpl, delayMs: 0, pageSize: 2 });

    expect(jobs).toHaveLength(3);
    expect(jobs.discoveredCount).toBe(3);
    expect(jobs.map((job) => job.title)).toEqual([
      'Technicien-ne de réseau',
      'Chargé-e de projets',
      'Gestionnaire de maintenance',
    ]);
    expect(jobs[0]).toMatchObject({
      companyKey: 'sig-geneve',
      sourceLang: 'fr',
      location: 'Genève',
      canton: 'GE',
      postalCode: '1201',
      datePosted: '2026-12-01',
      postingDateSource: 'reported',
    });
    expect(jobs[0].description).toContain('candidature en ligne');
    expect(jobs[0].description).not.toMatch(/Exemple Fictif|\+41|sig\.fictif@example\.invalid/i);
    expect(source.calls).toHaveLength(5);
    expect(source.calls.every((call) => call.userAgent === SIG_GENEVE_USER_AGENT)).toBe(true);
    expect(isSigGeneveJob(jobs[0])).toBe(true);
    expect(isSigGeneveTrustedDomain(jobs[0].url)).toBe(true);
  });

  it('uses the configured seat fallback only when the ad has no work location', () => {
    const vacancy = parseSigGeneveDetail(detailPage({
      location: '',
      body: BODY.replace('dans le canton de Genève', 'dans la région'),
    }), {
      id: '12345',
      title: 'Technicien-ne de réseau',
      url: 'https://jobs.sig-ge.ch/job/technicien-ne-de-reseau/12345/',
    });

    expect(vacancy.location).toBe('Le Lignon');
    expect(vacancy.postalCode).toBe('1219');
    expect(vacancy.streetAddress).toBe('Chemin du Château-Bloch 2');
  });

  it('does not invent a publication date when the source has none', () => {
    const vacancy = parseSigGeneveDetail(detailPage({ datePosted: '' }), {
      id: '12345',
      title: 'Technicien-ne de réseau',
      url: 'https://jobs.sig-ge.ch/job/technicien-ne-de-reseau/12345/',
    });

    expect(vacancy.datePosted).toBe('');
    expect(vacancy.postingDateSource).toBe('unknown');
  });

  it('fails closed when the declared listing total cannot be read in full', async () => {
    const source = fakeSource({
      firstPage: listingPage(1, 1, 3, listingRow(12345, 'Technicien-ne de réseau')),
      secondPage: listingPage(2, 2, 3, listingRow(12345, 'Technicien-ne de réseau')),
    });

    await expect(fetchAllSigGeneveJobs({ fetchImpl: source.fetchImpl, delayMs: 0, pageSize: 2 }))
      .rejects.toThrow(/1 of 3 declared vacancies read/);
    expect(source.calls).toHaveLength(2);
  });

  // The board replaces counter and table with this alert when nothing is open.
  const NO_VACANCY_PAGE = '<html lang="fr-FR"><body><div id="noresults" xml:lang="fr-FR" lang="fr-FR" class="alert alert-block alert-warning" role="alert"><div id="attention">Il n’y a actuellement aucun poste vacant correspondant à cette catégorie ou ce lieu.</div></div></body></html>';

  it.each([
    ['a counter of zero', listingPage(0, 0, 0, '')],
    ['the no-vacancy alert', NO_VACANCY_PAGE],
  ])('accepts an empty board stated by %s and retires the stored vacancies', async (_label, page) => {
    expect(parseSigGeneveListing(page)).toEqual({ entries: [], declaredTotal: 0 });

    const source = fakeSource({ firstPage: page });
    const jobs = await fetchAllSigGeneveJobs({ fetchImpl: source.fetchImpl, delayMs: 0 });
    expect(jobs).toHaveLength(0);
    expect(isAuthoritativeEmptySnapshot(jobs)).toBe(true);
    expect(source.calls).toHaveLength(1);
  });

  it('does not take a page without counter or alert, or rows under a zero, for an empty board', () => {
    expect(() => parseSigGeneveListing('<html><body><p>Maintenance</p></body></html>')).toThrow(/total is missing/);
    expect(() => parseSigGeneveListing(listingPage(0, 0, 0, listingRow(12345, 'Technicien-ne de réseau'))))
      .toThrow(/parsed 1 rows but the source declares 0/);
  });

  it.each([403, 429])('stops immediately on HTTP %s', async (status) => {
    let requests = 0;
    const fetchImpl = async () => {
      requests += 1;
      return sourceResponse('', status);
    };

    await expect(fetchAllSigGeneveJobs({ fetchImpl, delayMs: 0 }))
      .rejects.toMatchObject({ code: 'SIG_GENEVE_ACCESS_BLOCKED' });
    expect(requests).toBe(1);
  });

  it('stops on an anti-robot challenge without trying a proxy', async () => {
    let requests = 0;
    const fetchImpl = async () => {
      requests += 1;
      return sourceResponse('<html><title>Verify you are human</title><div id="cf-turnstile"></div></html>');
    };

    await expect(fetchAllSigGeneveJobs({ fetchImpl, delayMs: 0 }))
      .rejects.toMatchObject({ code: 'SIG_GENEVE_ACCESS_BLOCKED' });
    expect(requests).toBe(1);
  });

  it('spaces requests to the source host by at least one second', async () => {
    vi.useFakeTimers();
    const source = fakeSource({
      firstPage: listingPage(1, 1, 1, listingRow(12345, 'Technicien-ne de réseau')),
      secondPage: listingPage(1, 1, 1, listingRow(12345, 'Technicien-ne de réseau')),
      details: new Map([['12345', detailPage()]]),
    });
    const pending = fetchAllSigGeneveJobs({ fetchImpl: source.fetchImpl, delayMs: 1000 });
    await vi.runAllTimersAsync();
    await pending;

    expect(source.calls).toHaveLength(2);
    expect(source.calls[1].at - source.calls[0].at).toBeGreaterThanOrEqual(1000);
  });
});

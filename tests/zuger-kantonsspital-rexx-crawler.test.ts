import { afterEach, expect, it, vi } from 'vitest';
import { fetchAllZugerKantonsspitalJobs } from '../scripts/lib/zuger-kantonsspital-job-parser.mjs';
import { extractRexxDetail } from '../scripts/lib/rexx-systems-job-parser-common.mjs';

const LISTING_URL = 'https://jobs.zgks.ch/stellenangebote.html';
const richDescription = `Wir suchen eine engagierte Fachperson für unser interdisziplinäres Team. Sie übernehmen Verantwortung für die Betreuung unserer Patientinnen und Patienten, arbeiten eng mit verschiedenen Fachbereichen zusammen und bringen Ihre Erfahrung in die Weiterentwicklung unserer Abläufe ein. Wir bieten eine sorgfältige Einführung, fachliche Weiterbildung und ein modernes Arbeitsumfeld. Gute Deutschkenntnisse, Teamfähigkeit und eine abgeschlossene Ausbildung runden Ihr Profil ab.`;

function detailUrl(id: string) {
  return `https://jobs.zgks.ch/Position-de-${id}.html`;
}

function listingEntry(url: string, title: string) {
  return `<article class="joboffer_container" onclick="window.location.href='${url}'"><a href="${url}">${title}</a></article>`;
}

function detailPage(url: string, title: string, description: string, footer = '') {
  const posting = {
    '@context': 'https://schema.org',
    '@type': 'JobPosting',
    url,
    title,
    description,
  };
  return `<html><head><script type="application/ld+json">${JSON.stringify(posting)}</script></head>
    <body><main><h1>${title}</h1><h2>Ihre Aufgaben</h2><p>${description}</p>
    <h2>Unser Angebot</h2><p>Wir bieten eine sorgfältige Einführung und ein kollegiales Team.</p></main>${footer}</body></html>`;
}

async function fetchFixture(url: string, title: string, description: string, footer = '') {
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
    const target = String(input);
    if (target === LISTING_URL) return new Response(listingEntry(url, title), { status: 200 });
    if (target === url) return new Response(detailPage(url, title, description, footer), { status: 200 });
    return new Response('', { status: 404 });
  }));
  return fetchAllZugerKantonsspitalJobs();
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it.each([
  [
    'j928',
    'Leitende Ärztin / Leitender Arzt - Radiologie 100%',
    'Das Spital befindet sich an zentraler Lage in unmittelbarer Nähe des Bahnhofs und des Autobahnanschlusses Baar.',
  ],
  [
    'j929',
    'Oberärztin / Oberarzt mbF - Radiologie 100%',
    'Unser Spital befindet sich an zentraler Lage in unmittelbarer Nähe des Bahnhofs und des Autobahnanschlusses Baar.',
  ],
])('uses the direct workplace statement in offer %s as Baar evidence', async (id, title, workplaceStatement) => {
  const url = detailUrl(id);
  const description = `${richDescription} ${workplaceStatement}`;
  const detail = extractRexxDetail(detailPage(url, title, description), url);
  expect(detail.sourceAddresses).toEqual([]);
  expect(detail.description).toContain(workplaceStatement);

  const jobs = await fetchFixture(url, title, description);
  expect(jobs).toHaveLength(1);
  expect(jobs[0]).toMatchObject({ location: 'Baar', canton: 'ZG', postalCode: '' });
});

it('collects every same-tenant REXX listing page before fetching details', async () => {
  const firstUrl = detailUrl('j940');
  const secondUrl = detailUrl('j941');
  const firstTitle = 'Fachperson Pflege 80-100%';
  const secondTitle = 'Oberärztin Radiologie 80-100%';
  const workplaceStatement = 'Das Spital befindet sich an zentraler Lage in unmittelbarer Nähe des Bahnhofs und des Autobahnanschlusses Baar.';
  const firstListing = `${listingEntry(firstUrl, firstTitle)}<a href="/stellenangebote.html?start=10">weiter</a>`;
  const secondListing = listingEntry(secondUrl, secondTitle);
  const fetchMock = vi.fn(async (input: string | URL | Request) => {
    const target = String(input);
    if (target === LISTING_URL) return new Response(firstListing, { status: 200 });
    if (target === `${LISTING_URL}?start=10`) return new Response(secondListing, { status: 200 });
    if (target === firstUrl) return new Response(detailPage(firstUrl, firstTitle, `${richDescription} ${workplaceStatement}`), { status: 200 });
    if (target === secondUrl) return new Response(detailPage(secondUrl, secondTitle, `${richDescription} ${workplaceStatement}`), { status: 200 });
    return new Response('', { status: 404 });
  });
  vi.stubGlobal('fetch', fetchMock);

  const jobs = await fetchAllZugerKantonsspitalJobs();

  expect(jobs).toHaveLength(2);
  expect(jobs.map((job) => job.title)).toEqual([firstTitle, secondTitle]);
  expect(fetchMock.mock.calls.map(([url]) => String(url)).filter((url) => url.includes('/stellenangebote.html')))
    .toEqual([LISTING_URL, `${LISTING_URL}?start=10`]);
});

it.each([
  ['j914', 'Stv. Leitung Pflege - Anästhesie 80-100%'],
  ['j926', 'Stv. Leitung Spitalpharmazie 80-100 %'],
  ['j924', 'Oberarzt / Oberärztin mbF - Orthopädie Hüftchirurgie 80 - 100 %'],
])('keeps offer %s excluded when its body has no workplace locality', async (id, title) => {
  const url = detailUrl(id);
  const jobs = fetchFixture(url, title, richDescription);
  await expect(jobs).rejects.toThrow(/excluded=1\/1, valid=0/);
});

it('does not use a Baar address that appears only in the page footer', async () => {
  const id = 'j930';
  const title = 'Fachperson im Gesundheitswesen';
  const url = detailUrl(id);
  const footer = '<footer><p>6340 Baar</p></footer>';
  const detail = extractRexxDetail(detailPage(url, title, richDescription, footer), url);
  expect(detail.description).not.toContain('6340 Baar');
  expect(detail.sourceAddresses).toEqual([]);

  await expect(fetchFixture(url, title, richDescription, footer)).rejects.toThrow(/excluded=1\/1, valid=0/);
});

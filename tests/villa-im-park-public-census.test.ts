import { afterEach, describe, expect, it, vi } from 'vitest';

const source = vi.hoisted(() => ({
  htmlFor: null as null | ((url: string, options: unknown) => string),
  calls: [] as Array<{ url: string; options: unknown }>,
}));

vi.mock('../scripts/lib/crawler-template.mjs', async (importOriginal) => ({
  ...await importOriginal<typeof import('../scripts/lib/crawler-template.mjs')>(),
  fetchHtml: async (url: string, options: unknown) => {
    const requestUrl = String(url);
    source.calls.push({ url: requestUrl, options });
    const validateRedirectUrl = (options as { validateRedirectUrl?: (url: string) => unknown } | undefined)
      ?.validateRedirectUrl;
    if (typeof validateRedirectUrl === 'function') validateRedirectUrl(requestUrl);
    if (!source.htmlFor) throw new Error(`Unconfigured board URL: ${requestUrl}`);
    return source.htmlFor(requestUrl, options);
  },
}));

import {
  fetchAllVillaImParkJobs,
  isTrustedDomain,
  isVillaImParkJob,
  matchesVillaImParkPosting,
} from '../scripts/lib/villa-im-park-job-parser.mjs';
import { createSmnClinicParser } from '../scripts/lib/smn-clinic-job-parser.mjs';
import { fetchCompleteSwissMedicalNetworkBoardCensus, fetchSwissMedicalNetworkPublicDetails, normalizeSwissMedicalNetworkEmploymentType, parseSwissMedicalNetworkPublicPostingDetail } from '../scripts/lib/swiss-medical-network-public-board.mjs';
import { isDedicatedClinicOwnedPosting } from '../scripts/update-swiss-medical-network-jobs.mjs';
import * as localityDirectory from '../scripts/lib/swiss-locality-directory.mjs';
import { isAuthoritativeEmptySnapshot } from '../scripts/lib/authoritative-empty-snapshot.mjs';

const BOARD_ORIGIN = 'https://www.swissmedical.net';
const BOARD_PATH = '/de/karriere/stellenangebote';
const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
const boardPageUrl = (page: number) => page === 1
  ? `${BOARD_ORIGIN}${BOARD_PATH}`
  : `${BOARD_ORIGIN}${BOARD_PATH}/page${page}`;

afterEach(() => {
  source.htmlFor = null;
  source.calls.length = 0;
});

function card({
  id,
  hospital = 'Privatklinik Bethanien',
  title = 'Dipl. Pflegefachperson',
  location = 'Zürich',
  href = `https://jobs.smartrecruiters.com/SwissMedicalNetwork1/${id}-nurse`,
}: {
  id: string;
  hospital?: string;
  title?: string;
  location?: string;
  href?: string;
}) {
  return `<div class="el-job-teaser-item">
    <div class="box-header"><h3>${title}</h3></div>
    <div class="info"><div class="hospital"><i></i> ${hospital}</div><div class="location"><i></i> ${location}</div></div>
    <div class="footer"><div class="profile"><a target="_blank" href="${href}">Mehr erfahren</a></div></div>
  </div>`;
}

function page({
  current,
  last,
  total,
  cards,
  nextHref,
  noPager = last === 1,
  currentLabel = `Page ${current}, current page`,
  lastLabel = `Page ${last}, last page`,
  visiblePages = [...new Set([current, last])],
}: {
  current: number;
  last: number;
  total: number;
  cards: string[];
  nextHref?: string | null;
  noPager?: boolean;
  currentLabel?: string;
  lastLabel?: string;
  visiblePages?: number[];
}) {
  const actualNext = nextHref === undefined && current < last ? boardPageUrl(current + 1) : nextHref;
  const numericLinks = visiblePages.map((pageNumber) => {
    const isCurrent = pageNumber === current;
    const isLast = pageNumber === last;
    const label = isCurrent ? currentLabel : isLast ? lastLabel : `Page ${pageNumber}`;
    const classes = [isCurrent ? 'MarkupPagerNavOn' : '', isLast ? 'MarkupPagerNavLastNum' : ''].filter(Boolean).join(' ');
    return `<li aria-label="${label}" class="${classes}" ${isCurrent ? 'aria-current="true"' : ''}><a href="${boardPageUrl(pageNumber)}"><span>${pageNumber}</span></a></li>`;
  }).join('');
  const pager = noPager ? '' : `<div class="el-pager"><div class="pager-html"><ul class="MarkupPagerNav" role="navigation">
    ${numericLinks}
    ${actualNext ? `<li aria-label="Next page" class="MarkupPagerNavNext"><a href="${actualNext}"><span>Next</span></a></li>` : ''}
  </ul></div>${actualNext ? `<div class="el-button"><a href="${actualNext}">Mehr anzeigen</a></div>` : ''}</div>`;
  return `<html><body><h2>Alle Stellen (${total})</h2><div class="results">${cards.join('')}</div>${pager}</body></html>`;
}

function census(cards: string[], pageSize = 2) {
  const total = cards.length;
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const pages = new Map<string, string>();
  for (let current = 1; current <= pageCount; current += 1) {
    pages.set(
      new URL(boardPageUrl(current)).pathname,
      page({
        current,
        last: pageCount,
        total,
        cards: cards.slice((current - 1) * pageSize, current * pageSize),
      }),
    );
  }
  return pages;
}

const villaDetailUrl = 'https://jobs.smartrecruiters.com/SwissMedicalNetwork1/1001-nurse';
const VILLA_DESCRIPTION = [
  'The successful candidate supports patients and clinical teams at this private hospital.',
  'Responsibilities include safe preparation, careful documentation, communication with physicians, and coordination with nursing colleagues.',
  'The role contributes to high quality care, follows applicable clinical standards, and participates in ongoing professional development.',
  'Applicants should bring relevant training, sound judgement, reliability, and a collaborative approach to daily work.',
  'The employer offers a supportive workplace, modern facilities, and opportunities to expand professional skills.',
].join(' ');

function detailHtml({
  title = 'Dipl. Pflegefachperson',
  description = VILLA_DESCRIPTION,
  datePosted = daysAgo(1),
  includeStreet = true,
}: { title?: string; description?: string; datePosted?: string; includeStreet?: boolean } = {}) {
  return `<html><body><main itemscope itemtype="https://schema.org/JobPosting">
    <h1 itemprop="title">${title}</h1>
    <meta itemprop="datePosted" content="${datePosted}">
    <meta itemprop="employmentType" content="FULL_TIME">
    <div itemprop="hiringOrganization" itemscope itemtype="https://schema.org/Organization"><meta itemprop="name" content="Privatklinik Villa im Park"></div>
    <div itemprop="jobLocation" itemscope itemtype="https://schema.org/Place"><div itemprop="address" itemscope itemtype="https://schema.org/PostalAddress">
      ${includeStreet ? '<span itemprop="streetAddress">Spitalstrasse 1</span>' : ''}
      <span itemprop="postalCode">4852</span><span itemprop="addressLocality">Rothrist</span><meta itemprop="addressRegion" content="AG"><meta itemprop="addressCountry" content="CH">
    </div></div><div itemprop="description"><p>${description}</p></div>
  </main></body></html>`;
}

function installCensuses(first: Map<string, string>, second = first, details = new Map<string, string>()) {
  const callsByPath = new Map<string, number>();
  source.htmlFor = (url) => {
    const parsed = new URL(url);
    if (parsed.origin !== BOARD_ORIGIN) {
      const detail = details.get(parsed.pathname);
      if (detail === undefined) throw new Error(`Unexpected public posting detail: ${url}`);
      return detail;
    }
    const pathname = parsed.pathname;
    const calls = callsByPath.get(pathname) || 0;
    callsByPath.set(pathname, calls + 1);
    const html = (calls === 0 ? first : second).get(pathname);
    if (html === undefined) throw new Error(`Unexpected official board page: ${pathname}`);
    return html;
  };
}

describe('Villa im Park official board census', () => {
  it.each([16, 17])('preflights a rolling window of official pager URLs for a %i-page board', async (last) => {
    const makePages = () => {
      const pages = new Map<string, string>();
      for (let current = 1; current <= last; current += 1) {
        const visiblePages = current === 1
          ? [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, last]
          : current === 10
            ? [7, 8, 9, 10, 11, 12, 13, 14, 15, last]
            : [...new Set([current, last])];
        pages.set(new URL(boardPageUrl(current)).pathname, page({
          current,
          last,
          total: last,
          cards: [card({ id: `10${current}`, hospital: 'Privatklinik Bethanien' })],
          visiblePages,
        }));
      }
      return pages;
    };
    installCensuses(makePages());

    const jobs = await fetchAllVillaImParkJobs();

    expect(jobs).toEqual([]);
    const probes = last === 17 ? [1, 10, 15] : [1, 10];
    expect(source.calls.slice(0, probes.length).map(({ url }) => url)).toEqual(probes.map(boardPageUrl));
    expect(new Set(source.calls.map(({ url }) => new URL(url).pathname)).size).toBe(last);
    expect(source.calls).toHaveLength(last * 2);
  });

  it('stamps a zero only after two complete identical path-only censuses', async () => {
    const pages = census([
      card({ id: '1001', hospital: 'Privatklinik Villa im Park Service' }),
      card({ id: '1002', hospital: 'Villa im Park' }),
      card({ id: '1003', hospital: 'Privatklinik Bethanien' }),
    ]);
    installCensuses(pages);

    const jobs = await fetchAllVillaImParkJobs();

    expect(jobs).toEqual([]);
    expect(isAuthoritativeEmptySnapshot(jobs)).toBe(true);
    expect((jobs as unknown as { authoritativeEmptyEvidence?: string }).authoritativeEmptyEvidence)
      .toContain('two complete identical censuses');
    expect(source.calls.map(({ url }) => url)).toEqual([
      boardPageUrl(1), boardPageUrl(2), boardPageUrl(1), boardPageUrl(2),
    ]);
    for (const call of source.calls) {
      const parsed = new URL(call.url);
      expect(parsed.origin).toBe(BOARD_ORIGIN);
      expect(parsed.search).toBe('');
      expect(parsed.pathname).toMatch(/^\/de\/karriere\/stellenangebote(?:\/page\d+)?$/);
      const options = call.options as { validateRedirectUrl?: (url: string) => unknown };
      expect(options.validateRedirectUrl).toEqual(expect.any(Function));
    }

    const validateRedirectUrl = (source.calls[0].options as { validateRedirectUrl: (url: string) => unknown }).validateRedirectUrl;
    expect(() => validateRedirectUrl(`${BOARD_ORIGIN}${BOARD_PATH}?clinic=PKV`)).toThrow(/permitted page/);
    expect(() => validateRedirectUrl('https://api.smartrecruiters.com/v1/companies/SwissMedicalNetwork1/postings')).toThrow(/permitted page/);
  });

  it.each([
    ['exhausted repeated HTTP 429', Object.assign(new Error('HTTP 429 retry budget exhausted'), { retryable: true })],
    ['fetch failure without an HTTP status', new TypeError('fetch failed')],
  ])('does not accept a census on %s', async (_label, failure) => {
    source.htmlFor = () => { throw failure; };

    await expect(fetchCompleteSwissMedicalNetworkBoardCensus()).rejects.toThrow();
    expect(source.calls.map(({ url }) => url)).toEqual([boardPageUrl(1)]);
  });

  it('publishes an exact Villa card only from its complete linked public JobPosting detail', async () => {
    installCensuses(census([
      card({ id: '1001', hospital: 'Privatklinik Villa im Park', href: villaDetailUrl }),
      card({ id: '1002', hospital: 'Privatklinik Bethanien' }),
      card({ id: '1003', hospital: 'Réseau de l’Arc' }),
    ]), undefined, new Map([[new URL(villaDetailUrl).pathname, detailHtml()]]));

    const jobs = await fetchAllVillaImParkJobs();
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({
      title: 'Dipl. Pflegefachperson',
      company: 'Privatklinik Villa im Park',
      postalCode: '4852',
      streetAddress: 'Spitalstrasse 1',
      employmentType: 'FULL_TIME',
      postingDateSource: 'reported',
    });
    expect(source.calls.at(-1)?.url).toBe(villaDetailUrl);
    expect(source.calls.every(({ url }) => new URL(url).hostname !== 'api.smartrecruiters.com')).toBe(true);
  });

  it('decodes French full-time and repairs transposed address fields only with matching board evidence', () => {
    const html = detailHtml()
      .replace('FULL_TIME', 'Temps complet')
      .replace('itemprop="postalCode">4852', 'itemprop="postalCode">Rothrist')
      .replace('itemprop="addressLocality">Rothrist', 'itemprop="addressLocality">4852');
    const posting = { id: '1001', location: 'Rothrist', title: 'Dipl. Pflegefachperson' };
    expect(parseSwissMedicalNetworkPublicPostingDetail(html, posting)).toMatchObject({
      employmentType: 'FULL_TIME', addressLocality: 'Rothrist', postalCode: '4852',
    });
    expect(parseSwissMedicalNetworkPublicPostingDetail(html, { ...posting, location: '4852' }))
      .toMatchObject({ addressLocality: 'Rothrist', postalCode: '4852' });
    expect(() => parseSwissMedicalNetworkPublicPostingDetail(html, { ...posting, location: 'Zürich' }))
      .toThrow(/incomplete PostalAddress/);
    expect(() => parseSwissMedicalNetworkPublicPostingDetail(html.replace('addressRegion" content="AG', 'addressRegion" content="ZH'), posting))
      .toThrow(/incomplete PostalAddress/);
  });

  it('recognizes stated internships and contractor work without guessing a generic contract type', () => {
    expect(normalizeSwissMedicalNetworkEmploymentType('Stage')).toBe('INTERN');
    expect(normalizeSwissMedicalNetworkEmploymentType('Werkvertrag')).toBe('CONTRACTOR');
    expect(normalizeSwissMedicalNetworkEmploymentType('Contrat')).toBe('OTHER');
    expect(normalizeSwissMedicalNetworkEmploymentType('Full-time / Part-time')).toBe('OTHER');
  });

  it('keeps a posting whose employment type is missing or ambiguous', () => {
    const card = { id: '1001', location: 'Rothrist', title: 'Dipl. Pflegefachperson' };
    const html = detailHtml();
    const tag = '<meta itemprop="employmentType" content="FULL_TIME">';
    expect(parseSwissMedicalNetworkPublicPostingDetail(html.replace(tag, ''), card).employmentType).toBe('OTHER');
    expect(parseSwissMedicalNetworkPublicPostingDetail(html.replace(tag, tag.repeat(2)), card).employmentType).toBe('OTHER');
  });

  it('uses the exact locality and official postcode when the detail omits its CAP', () => {
    const html = detailHtml().replace('<span itemprop="postalCode">4852</span>', '');
    expect(parseSwissMedicalNetworkPublicPostingDetail(html, {
      id: '1001', location: 'Rothrist', title: 'Dipl. Pflegefachperson',
    })).toMatchObject({ addressLocality: 'Rothrist', resolvedCanton: 'AG', postalCode: '4852' });
  });

  it.each(['none', 'unknown locality', 'empty official CAP'])('counts only location exclusions (%s)', async (defect) => {
    const cards = Array.from({ length: 5 }, (_, index) => {
      const id = String(1001 + index);
      return {
        id, location: 'Rothrist', title: 'Dipl. Pflegefachperson',
        publicUrl: `https://jobs.smartrecruiters.com/SwissMedicalNetwork1/${id}-nurse`,
      };
    });
    const details = new Map(cards.map(({ publicUrl }, index) => {
      let html = detailHtml();
      if (index === 0) html = html.replace('FULL_TIME', 'Contrat');
      if (index === 1 && defect !== 'none') html = html.replace('<span itemprop="postalCode">4852</span>', '');
      if (index === 1 && defect === 'unknown locality') html = html.replace('>Rothrist<', '>Unknownville<');
      return [new URL(publicUrl).pathname, html];
    }));
    installCensuses(new Map(), undefined, details);
    const postalLookup = vi.spyOn(localityDirectory, 'officialLocalityPostalCode');
    if (defect === 'empty official CAP') postalLookup.mockReturnValueOnce('');
    try {
      const { values, locationExclusions, excludedVacancyUrls } = await fetchSwissMedicalNetworkPublicDetails(cards, 'synthetic-clinic');
      expect(values).toHaveLength(defect === 'none' ? 5 : 4);
      expect(values[0]).toMatchObject({ employmentType: 'OTHER' });
      expect(values.every(({ postalCode }) => postalCode === '4852')).toBe(true);
      expect(locationExclusions).toEqual(defect === 'none'
        ? { count: 0, reasons: {} }
        : { count: 1, reasons: { 'location-unverifiable': 1 } });
      if (defect === 'empty official CAP') {
        expect(postalLookup).toHaveBeenCalledWith('Rothrist', 'AG');
        expect(excludedVacancyUrls).toContain(cards[1].publicUrl);
      }
    } finally {
      postalLookup.mockRestore();
    }
  });

  it('normalizes embedded line breaks in official card and JobPosting titles before comparing them', async () => {
    const lineBrokenTitle = 'Dipl. Pflegefachperson\n  80-100 %';
    installCensuses(census([
      card({ id: '1001', hospital: 'Privatklinik Villa im Park', title: lineBrokenTitle, href: villaDetailUrl }),
    ]), undefined, new Map([[new URL(villaDetailUrl).pathname, detailHtml({ title: lineBrokenTitle })]]));

    const jobs = await fetchAllVillaImParkJobs();

    expect(jobs).toHaveLength(1);
    expect(jobs[0].title).toBe('Dipl. Pflegefachperson 80-100 %');
  });

  it('preserves failure when an exact clinic card links to malformed detail data', async () => {
    installCensuses(census([
      card({ id: '1001', hospital: 'Privatklinik Villa im Park', href: villaDetailUrl }),
    ]), undefined, new Map([[new URL(villaDetailUrl).pathname, detailHtml({ includeStreet: false })]]));

    await expect(fetchAllVillaImParkJobs()).rejects.toThrow(/omits required JobPosting field/);
    expect(source.calls).toHaveLength(3);
  });

  it('rejects a pagination gap before requesting an out-of-order page', async () => {
    const pages = new Map<string, string>([
      [new URL(boardPageUrl(1)).pathname, page({
        current: 1,
        last: 3,
        total: 3,
        cards: [card({ id: '1001' })],
        nextHref: boardPageUrl(3),
      })],
    ]);
    installCensuses(pages);

    await expect(fetchAllVillaImParkJobs()).rejects.toThrow(/does not link to the next page in order/);
    expect(source.calls).toHaveLength(1);
  });

  it('rejects a query-filtered next page without requesting it', async () => {
    const pages = new Map<string, string>([
      [new URL(boardPageUrl(1)).pathname, page({
        current: 1,
        last: 2,
        total: 2,
        cards: [card({ id: '1001' })],
        nextHref: `${BOARD_PATH}?clinic=PKV`,
      })],
    ]);
    installCensuses(pages);

    await expect(fetchAllVillaImParkJobs()).rejects.toThrow(/not a permitted same-origin path-only page/);
    expect(source.calls).toHaveLength(1);
  });

  it('rejects a total/card mismatch instead of stamping an incomplete zero', async () => {
    const pages = new Map<string, string>([[
      new URL(boardPageUrl(1)).pathname,
      page({ current: 1, last: 2, total: 3, cards: [card({ id: '1001' })] }),
    ], [
      new URL(boardPageUrl(2)).pathname,
      page({ current: 2, last: 2, total: 3, cards: [card({ id: '1002' })] }),
    ]]);
    installCensuses(pages);

    await expect(fetchAllVillaImParkJobs()).rejects.toThrow(/census is incomplete/);
    expect(source.calls).toHaveLength(2);
  });

  it('rejects a changed declared total before accepting the second page', async () => {
    const pages = new Map<string, string>([[
      new URL(boardPageUrl(1)).pathname,
      page({ current: 1, last: 2, total: 2, cards: [card({ id: '1001' })] }),
    ], [
      new URL(boardPageUrl(2)).pathname,
      page({ current: 2, last: 2, total: 3, cards: [card({ id: '1002' })] }),
    ]]);
    installCensuses(pages);

    await expect(fetchAllVillaImParkJobs()).rejects.toThrow(/declared total changed during pagination/);
  });

  it('rejects a safe page count larger than the declared number of jobs before looping', async () => {
    const pages = census([card({ id: '1001' })]);
    pages.set(new URL(boardPageUrl(1)).pathname, page({
      current: 1,
      last: 2,
      total: 1,
      cards: [card({ id: '1001' })],
    }));
    installCensuses(pages);

    await expect(fetchAllVillaImParkJobs()).rejects.toThrow(/page count exceeds its declared job total/);
    expect(source.calls).toHaveLength(1);
    expect(source.calls.every(({ url }) => new URL(url).origin === BOARD_ORIGIN)).toBe(true);
  });

  it.each([
    ['unsafe integer', 'Page 9007199254740992, last page'],
    ['zero', 'Page 0, last page'],
    ['negative', 'Page -1, last page'],
    ['decimal', 'Page 1.5, last page'],
  ])('rejects a %s pager number without requesting another page', async (_label, lastLabel) => {
    installCensuses(census([card({ id: '1001' }), card({ id: '1002' }), card({ id: '1003' })]));
    const original = source.htmlFor;
    source.htmlFor = (url, options) => {
      const html = original?.(url, options) || '';
      if (new URL(url).pathname !== new URL(boardPageUrl(1)).pathname) return html;
      return html.replace('Page 2, last page', lastLabel);
    };

    await expect(fetchAllVillaImParkJobs()).rejects.toThrow(/invalid positive integer page number/);
    expect(source.calls).toHaveLength(1);
    expect(source.calls.every(({ url }) => new URL(url).origin === BOARD_ORIGIN)).toBe(true);
  });

  it('rejects ambiguous declared totals before any page loop', async () => {
    const pages = census([card({ id: '1001' })]);
    const firstPath = new URL(boardPageUrl(1)).pathname;
    pages.set(firstPath, `${pages.get(firstPath)}<h2>Alle Stellen (1)</h2>`);
    installCensuses(pages);

    await expect(fetchAllVillaImParkJobs()).rejects.toThrow(/expected one declared total heading, found 2/);
    expect(source.calls).toHaveLength(1);
  });

  it('rejects a terminal page that advertises another page', async () => {
    const pages = new Map<string, string>([[
      new URL(boardPageUrl(1)).pathname,
      page({ current: 1, last: 1, total: 1, cards: [card({ id: '1001' })], nextHref: boardPageUrl(2), noPager: false }),
    ]]);
    installCensuses(pages);

    await expect(fetchAllVillaImParkJobs()).rejects.toThrow(/terminal page still exposes a next-page link/);
  });

  it('rejects a missing page instead of stamping a zero from the first page', async () => {
    const pages = new Map<string, string>([[
      new URL(boardPageUrl(1)).pathname,
      page({ current: 1, last: 2, total: 3, cards: [card({ id: '1001' }), card({ id: '1002' })], nextHref: boardPageUrl(2) }),
    ]]);
    installCensuses(pages);

    await expect(fetchAllVillaImParkJobs()).rejects.toThrow(/Unexpected official board page/);
    expect(source.calls).toHaveLength(2);
  });

  it('rejects huge safe total and terminal page values before any pagination request', async () => {
    const huge = Number.MAX_SAFE_INTEGER;
    const firstPage = page({
      current: 1,
      last: huge,
      total: huge,
      cards: [card({ id: '1001' })],
      visiblePages: [1, 2, huge],
    });
    installCensuses(new Map([[new URL(boardPageUrl(1)).pathname, firstPage]]));

    await expect(fetchAllVillaImParkJobs()).rejects.toThrow(/finite complete page URL census/);
    expect(source.calls.map(({ url }) => url)).toEqual([boardPageUrl(1)]);
    expect(source.calls.every(({ url }) => new URL(url).hostname === 'www.swissmedical.net')).toBe(true);
  });

  it('rejects missing card identity and duplicate source ids', async () => {
    const missingId = card({ id: '1001', href: 'https://jobs.smartrecruiters.com/SwissMedicalNetwork1/no-id' });
    installCensuses(census([missingId]));
    await expect(fetchAllVillaImParkJobs()).rejects.toThrow(/no stable SmartRecruiters posting id/);

    source.calls.length = 0;
    installCensuses(census([
      card({ id: '1001' }),
      card({ id: '1001', hospital: 'Privatklinik Bethanien' }),
    ]));
    await expect(fetchAllVillaImParkJobs()).rejects.toThrow(/duplicate posting ids/);
  });

  it('rejects a malformed card missing its source hospital label', async () => {
    const malformedCard = `<div class="el-job-teaser-item"><h3>Dipl. Pflegefachperson</h3><div class="location">Zürich</div><div class="profile"><a href="https://jobs.smartrecruiters.com/SwissMedicalNetwork1/1002-nurse">Apply</a></div></div>`;
    installCensuses(census([malformedCard]));

    await expect(fetchAllVillaImParkJobs()).rejects.toThrow(/card hospital label/);
  });

  it('rejects a changed second census even when the ordered posting ids remain the same', async () => {
    const first = census([
      card({ id: '1001', hospital: 'Privatklinik Bethanien' }),
      card({ id: '1002', hospital: 'Rosenklinik' }),
    ]);
    const second = census([
      card({ id: '1001', hospital: 'Privatklinik Villa im Park Service' }),
      card({ id: '1002', hospital: 'Rosenklinik' }),
    ]);
    installCensuses(first, second);

    await expect(fetchAllVillaImParkJobs()).rejects.toThrow(/changed between the two complete censuses/);
  });
});

describe('Villa im Park crawler ownership and source allowlist', () => {
  it('uses exact company identity and never the shared ATS tenant URL as ownership', () => {
    expect(isVillaImParkJob({ companyKey: 'villa-im-park', company: 'Privatklinik Villa im Park' })).toBe(true);
    expect(isVillaImParkJob({ company: 'Privatklinik Villa im Park' })).toBe(true);
    expect(isVillaImParkJob({ url: 'https://jobs.smartrecruiters.com/SwissMedicalNetwork1/1001-villa-im-park' })).toBe(false);
    expect(isVillaImParkJob({ url: 'https://swissmedical.net/de/karriere/stellenangebote?clinic=PKV' })).toBe(false);
    expect(isVillaImParkJob({ companyKey: 'villa-im-park', company: 'Privatklinik Bethanien' })).toBe(false);
  });

  it('uses only the exact source-owned hospital label for clinic ownership', () => {
    expect(matchesVillaImParkPosting({ hospital: 'Privatklinik Villa im Park' })).toBe(true);
    for (const hospital of [
      'Privatklinik Villa im Park Service',
      'Villa im Park',
      'Privatklinik Villa-im-Park',
      'Privatklinik Bethanien',
    ]) expect(matchesVillaImParkPosting({ hospital })).toBe(false);
    expect(matchesVillaImParkPosting({ title: 'Pflegefachperson Villa im Park', location: 'Rothrist' })).toBe(false);
  });

  it('allows only public employer/posting hosts and rejects the disallowed API host', () => {
    expect(isTrustedDomain('https://www.swissmedical.net/de/karriere/stellenangebote')).toBe(true);
    expect(isTrustedDomain('https://jobs.smartrecruiters.com/SwissMedicalNetwork1/1001-nurse')).toBe(true);
    expect(isTrustedDomain('https://api.smartrecruiters.com/v1/companies/SwissMedicalNetwork1/postings')).toBe(false);
    expect(isTrustedDomain('https://www.swissmedical.net:8443/de/karriere/stellenangebote')).toBe(false);
    expect(isTrustedDomain('https://swissmedical.net.attacker.example/jobs')).toBe(false);
  });
});

describe('shared SMN public-board ownership census', () => {
  it('accepts zero only after two complete identical empty board censuses', async () => {
    installCensuses(census([]));

    const result = await fetchCompleteSwissMedicalNetworkBoardCensus();

    expect(result).toEqual({ total: 0, pageCount: 1, cards: [] });
    expect(source.calls.map(({ url }) => url)).toEqual([boardPageUrl(1), boardPageUrl(1)]);
  });

  it('reuses the same verified unfiltered board for clinic and umbrella ownership decisions', async () => {
    const pages = census([
      card({ id: '1001', hospital: 'Privatklinik Villa im Park' }),
      card({ id: '1002', hospital: 'Privatklinik Bethanien' }),
      card({ id: '1003', hospital: 'Swiss Medical Network', title: 'Rothrist clinic director' }),
    ]);
    installCensuses(pages);

    const clinic = createSmnClinicParser({
      companyKey: 'privatklinik-obach',
      companyName: 'Privatklinik Obach',
      clinicCode: 'PKO',
      defaultCanton: 'SO',
      defaultCity: 'Solothurn',
    });
    const result = await clinic.fetchAllJobs();
    expect(result.jobs).toEqual([]);
    expect(isAuthoritativeEmptySnapshot(result.jobs)).toBe(true);
    expect(isDedicatedClinicOwnedPosting({ hospital: 'Privatklinik Villa im Park' })).toBe(true);
    expect(isDedicatedClinicOwnedPosting({ title: 'Villa im Park', location: 'Rothrist' })).toBe(false);
    expect(source.calls).toHaveLength(4);
    expect(source.calls.every(({ url }) => new URL(url).origin === BOARD_ORIGIN && !new URL(url).search)).toBe(true);
  });
});

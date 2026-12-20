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
} from '../scripts/lib/villa-im-park-job-parser.mjs';
import { isAuthoritativeEmptySnapshot } from '../scripts/lib/authoritative-empty-snapshot.mjs';

const BOARD_ORIGIN = 'https://www.swissmedical.net';
const BOARD_PATH = '/de/karriere/stellenangebote';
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
}: {
  current: number;
  last: number;
  total: number;
  cards: string[];
  nextHref?: string | null;
  noPager?: boolean;
}) {
  const actualNext = nextHref === undefined && current < last ? boardPageUrl(current + 1) : nextHref;
  const pager = noPager ? '' : `<div class="el-pager"><div class="pager-html"><ul class="MarkupPagerNav" role="navigation">
    <li aria-label="Page ${current}, current page" class="MarkupPagerNavOn" aria-current="true"><a href="${boardPageUrl(current)}"><span>${current}</span></a></li>
    <li aria-label="Page ${last}, last page" class="MarkupPagerNavLastNum"><a href="${boardPageUrl(last)}"><span>${last}</span></a></li>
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

function installCensuses(first: Map<string, string>, second = first) {
  const callsByPath = new Map<string, number>();
  source.htmlFor = (url) => {
    const pathname = new URL(url).pathname;
    const calls = callsByPath.get(pathname) || 0;
    callsByPath.set(pathname, calls + 1);
    const html = (calls === 0 ? first : second).get(pathname);
    if (html === undefined) throw new Error(`Unexpected official board page: ${pathname}`);
    return html;
  };
}

describe('Villa im Park official board census', () => {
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

  it('does not publish a card for the exact Villa im Park source label without a complete authorized detail source', async () => {
    installCensuses(census([
      card({ id: '1001', hospital: 'Privatklinik Villa im Park' }),
      card({ id: '1002', hospital: 'Privatklinik Bethanien' }),
      card({ id: '1003', hospital: 'Réseau de l’Arc' }),
    ]));

    await expect(fetchAllVillaImParkJobs()).rejects.toThrow(/no authorized complete detail source/);
    expect(source.calls.every(({ url }) => new URL(url).origin === BOARD_ORIGIN)).toBe(true);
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

  it('allows only public employer/posting hosts and rejects the disallowed API host', () => {
    expect(isTrustedDomain('https://www.swissmedical.net/de/karriere/stellenangebote')).toBe(true);
    expect(isTrustedDomain('https://jobs.smartrecruiters.com/SwissMedicalNetwork1/1001-nurse')).toBe(true);
    expect(isTrustedDomain('https://api.smartrecruiters.com/v1/companies/SwissMedicalNetwork1/postings')).toBe(false);
    expect(isTrustedDomain('https://www.swissmedical.net:8443/de/karriere/stellenangebote')).toBe(false);
    expect(isTrustedDomain('https://swissmedical.net.attacker.example/jobs')).toBe(false);
  });
});

/**
 * Profondita' della paginazione di brefis personal ag.
 *
 * Caso reale (ondata hu5qa, gruppo 23): la listing dichiarava piu' di 150
 * annunci su pagine da 15; con maxPages=10 la lettura si fermava alla pagina
 * 10 con un rel=next ancora presente, falliva chiusa ("listing troncata") e
 * il crawler restava in `broken` con 150 candidati e zero scritti. Il tetto
 * deve coprire l'intera bacheca, senza perdere la guardia di fail-closed.
 * Gli annunci e gli URL qui sotto sono inventati.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearPoliteFetchStateForTests } from '../scripts/lib/prospector/polite-fetch.mjs';
import {
  collectSpecListingRows,
  createSpecUrlPolicy,
} from '../scripts/lib/prospector/spec-crawler.mjs';
import { BREFISPERSONAL_PAGINATION } from '../scripts/lib/prospector/brefispersonal-contract.mjs';
import {
  BREFISPERSONAL_KEY,
  normalizeBrefispersonalRuntimeSpec,
} from '../scripts/lib/brefispersonal-job-parser.mjs';

const ORIGIN = 'https://brefis.ch';
const PER_PAGE = 2;
const publicLookup = async () => [{ address: '93.184.216.34', family: 4 }];

function pageUrl(n: number) {
  return n === 1
    ? `${ORIGIN}/Vacancyboard/`
    : `${ORIGIN}/Vacancyboard/${n}?occupationGroup=0&jobtitle=&place=0`;
}

function boardPages(totalPages: number): Record<string, string> {
  const total = totalPages * PER_PAGE;
  const pages: Record<string, string> = {};
  for (let n = 1; n <= totalPages; n += 1) {
    const cards = Array.from({ length: PER_PAGE }, (_, i) => {
      const id = 90000 + (n - 1) * PER_PAGE + i;
      return `<div class="job"><a href="${ORIGIN}/Vacancyboard/Detail/${id}">Sanitaerinstallateur ${id} in Aarau</a></div>`;
    }).join('\n');
    const next = n < totalPages
      ? `<a rel="next" href="${pageUrl(n + 1)}">Weiter</a>`
      : '';
    pages[pageUrl(n)] = `<html><body><h1>Offene Stellen ${total}</h1>${cards}${next}</body></html>`;
  }
  return pages;
}

async function walk(totalPages: number) {
  const pages = boardPages(totalPages);
  const fetched: string[] = [];
  const spec = normalizeBrefispersonalRuntimeSpec({
    companyKey: BREFISPERSONAL_KEY,
    companyName: 'brefis personal ag',
    companyHost: 'brefis.ch',
    platform: '',
    mode: 'template',
    seedUrls: [`${ORIGIN}/Vacancyboard/`],
    detailTemplate: '/Vacancyboard/Detail/#',
    sampleVacancyCount: 2,
    sampleTitles: [],
    sourceLang: 'de',
    learnedAt: '2026-09-20T10:08:11.984Z',
  });
  const policy = createSpecUrlPolicy(spec, { lookupImpl: publicLookup as any });
  try {
    const rows = await collectSpecListingRows(spec, {
      fetchImpl: async (url: string) => {
        fetched.push(url);
        if (url.endsWith('/robots.txt')) {
          return new Response('User-agent: *\nAllow: /\n', { status: 200, headers: { 'content-type': 'text/plain' } });
        }
        const body = pages[url];
        if (body == null) return new Response('not found', { status: 404, headers: { 'content-type': 'text/html' } });
        return new Response(body, { status: 200, headers: { 'content-type': 'text/html' } });
      },
      sleepImpl: async () => {},
      retries: 0,
      disableWafProxy: true,
    }, policy);
    return { rows, fetched };
  } finally {
    await (policy as any).dispatcher.close();
  }
}

describe('brefispersonal: profondita\' della paginazione', () => {
  beforeEach(() => clearPoliteFetchStateForTests());
  afterEach(() => {
    clearPoliteFetchStateForTests();
    vi.restoreAllMocks();
  });

  it('legge una bacheca di 12 pagine fino all\'ultima senza troncare', async () => {
    const { rows, fetched } = await walk(12);
    expect(rows).toHaveLength(12 * PER_PAGE);
    expect(fetched.filter((u) => !u.endsWith('/robots.txt'))).toHaveLength(12);
  });

  it('resta fail-closed quando la bacheca supera il tetto', async () => {
    await expect(walk(BREFISPERSONAL_PAGINATION.maxPages + 1)).rejects.toMatchObject({
      specListingFailure: true,
      message: expect.stringMatching(/listing troncata/),
    });
  });
});

import { describe, expect, it } from 'vitest';

/**
 * Listings read only in part (24-12-2026): the next page of a Umantis table
 * lives in a `data-` attribute, and seiro.ch shows 20 ads of the 80 its API
 * returns.
 */
import { findNextListingPageUrl, loadSpec, normalizeSpecPagination } from '../scripts/lib/prospector/spec-crawler.mjs';
import { extractSeiroDetailFields, extractSeiroListingCandidates } from '../scripts/lib/seiro-job-parser.mjs';

const PAGE = 'https://recruitingapp-1.umantis.com/Jobs/1?lang=ger';
const table = '<span data-pagination-next-href="?tc1=p2&amp;_search_token1=9#connectortable_1" data-pagination-to="10">';

describe('a next address kept in a data attribute', () => {
  it('is followed only where the spec declares it', () => {
    const declared = normalizeSpecPagination({ pagination: { nextHrefAttribute: 'data-pagination-next-href' } });
    expect(findNextListingPageUrl(table, PAGE, declared))
      .toBe('https://recruitingapp-1.umantis.com/Jobs/1?tc1=p2&_search_token1=9');
    expect(findNextListingPageUrl(table, PAGE)).toBeNull();
    expect(findNextListingPageUrl('<span data-pagination-to="4">', PAGE, declared)).toBeNull();
  });

  // The last page of a Umantis table points back to the first one.
  it('stops once the rows shown reach the declared total', () => {
    const apleona = normalizeSpecPagination(loadSpec('apleona-schweiz-ag'));
    const at = (to: number) => `${table.replace('to="10"', `to="${to}"`)}<i data-x="{&quot;TableTotalLines&quot;:&quot;35&quot;}">`;
    expect(findNextListingPageUrl(at(30), PAGE, apleona)).toContain('tc1=p2');
    expect(findNextListingPageUrl(at(35), PAGE, apleona)).toBeNull();
  });
});

describe('the seiro vacancy API', () => {
  const record = (n: number) => ({ title: `Oberarzt ${n}`, path: `/oberarzt-bern-${n}-a`, location: 'Bern' });

  it('gives every vacancy with the address of its page', () => {
    const body = JSON.stringify({ currentPage: 1, lastPage: 1, records: [record(1), record(2), { title: '', path: '/x' }] });
    expect(extractSeiroListingCandidates(body)).toEqual([1, 2].map((n) => ({
      title: `Oberarzt ${n}`, url: `https://seiro.ch/jobs/oberarzt-bern-${n}-a`, location: 'Bern', via: 'seiro-vacancy-api',
    })));
  });

  it('reads the text of a page without headings from its content block', () => {
    const sentence = 'Fuer eine Gruppenpraxis suchen wir eine engagierte Fachperson in einem Pensum von achtzig Prozent. ';
    const html = `<h1>Oberarzt 1</h1><div class="prose ph:hyphens-auto content" data-v-1><p>${sentence.repeat(8)}</p>`
      + '<ul><li>Eigenstaendige Betreuung der Patientinnen und Patienten</li></ul></div>';
    const { description } = extractSeiroDetailFields(html, 'https://seiro.ch/jobs/oberarzt-1-a', { recordTitle: 'Oberarzt 1' });
    expect(description).toContain('Gruppenpraxis');
    expect(description).toContain('Eigenstaendige Betreuung');
  });

  it('fails on a partial or unreadable answer', () => {
    expect(() => extractSeiroListingCandidates(JSON.stringify({ lastPage: 2, records: [record(1)] }))).toThrow(/whole listing/);
    expect(() => extractSeiroListingCandidates('<html></html>')).toThrow();
  });
});

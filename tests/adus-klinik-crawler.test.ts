import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isAuthoritativeEmptySnapshot } from '../scripts/lib/authoritative-empty-snapshot.mjs';
import { fetchAllAdusKlinikJobs, isProvenEmptyAdusBoard } from '../scripts/lib/adus-klinik-job-parser.mjs';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'adus-klinik');
const emptyFeed = fs.readFileSync(path.join(dir, 'jobs-empty.rss'), 'utf8');
const emptyPage = fs.readFileSync(path.join(dir, 'career-empty.html'), 'utf8');
const RSS_URL = 'https://karriere.adus-klinik.ch/jobs.rss';
const CAREER_URL = 'https://karriere.adus-klinik.ch/jobs';

function page(url: string, body: string, status = 200) {
  return Object.defineProperty(new Response(body, { status }), 'url', { value: url });
}

function stubSource({ feed = emptyFeed, career = () => page(CAREER_URL, emptyPage) } = {}) {
  const fetchMock = vi.fn(async (url: string) => {
    if (url === RSS_URL) return page(url, feed);
    if (url === CAREER_URL) return career();
    throw new Error(`Unexpected fixture URL: ${url}`);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

afterEach(() => vi.unstubAllGlobals());

describe('ADUS Klinik zero proof', () => {
  it('stamps the zero when the feed has no item and the career page shows the empty state', async () => {
    const fetchMock = stubSource();
    const jobs = await fetchAllAdusKlinikJobs({ proofDelayMs: 0 });
    expect(jobs).toHaveLength(0);
    expect(isAuthoritativeEmptySnapshot(jobs)).toBe(true);
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([RSS_URL, CAREER_URL]);
    expect(fetchMock.mock.calls[1][1]).toMatchObject({ redirect: 'error' });
  });

  it('does not read the career page when the feed lists a vacancy', async () => {
    const feed = emptyFeed.replace('</channel>', `<item><title>Pflegefachperson</title>
      <link>https://karriere.adus-klinik.ch/jobs/1-pflegefachperson</link><description>Text</description></item></channel>`);
    const fetchMock = stubSource({ feed });
    const jobs = await fetchAllAdusKlinikJobs({ proofDelayMs: 0 });
    expect(jobs).toHaveLength(1);
    expect(isAuthoritativeEmptySnapshot(jobs)).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['career page without the empty-state heading', emptyPage.replace('Gerade keine offenen Stellen\n      </h3>', 'Wir suchen\n      </h3>')],
    ['empty-state text only inside a script', emptyPage.replace('<h3 class="mb-8 text-xl font-semibold">', '<h4>').replace('</h3>', '</h4>')],
    ['empty-state next to a root-relative vacancy link', emptyPage.replace('</main>', '<a href="/jobs/42-pflegefachperson">Pflegefachperson</a></main>')],
    ['empty-state next to a relative vacancy link', emptyPage.replace('</main>', '<a href="jobs/123-vacancy">Vacancy</a></main>')],
    ['empty-state next to an absolute vacancy link', emptyPage.replace('</main>', '<a class="x" href="https://karriere.adus-klinik.ch/jobs/42-pflegefachperson">Pflegefachperson</a></main>')],
    ['empty-state next to a single-quoted vacancy link', emptyPage.replace('</main>', "<a href='/jobs/42-x'>X</a></main>")],
    ['empty-state next to an unquoted vacancy link', emptyPage.replace('</main>', '<a href=/jobs/42-x>X</a></main>')],
    ['empty-state next to an entity-encoded vacancy link', emptyPage.replace('</main>', '<a href="&#47;jobs&#47;42-x">X</a></main>')],
    ['another employer site', emptyPage.replace('ADUS Klinik', 'Andere Klinik')],
    ['truncated page', emptyPage.replace('</body>\n</html>\n', '')],
    ['listing heading missing', emptyPage.replace('Offene Stellen', 'Karriere')],
  ])('keeps the slice on %s', async (_label, html) => {
    stubSource({ career: () => page(CAREER_URL, html) });
    const jobs = await fetchAllAdusKlinikJobs({ proofDelayMs: 0 });
    expect(jobs).toHaveLength(0);
    expect(isAuthoritativeEmptySnapshot(jobs)).toBe(false);
  });

  it.each([
    ['feed of another channel', emptyFeed.replace('https://karriere.adus-klinik.ch/jobs</link>', 'https://example.org/jobs</link>')],
    ['truncated feed', emptyFeed.replace('</channel>\n</rss>\n', '')],
    ['feed that is not RSS', '<html><body>ok</body></html>'],
  ])('keeps the slice on %s', async (_label, feed) => {
    stubSource({ feed });
    const jobs = await fetchAllAdusKlinikJobs({ proofDelayMs: 0 });
    expect(isAuthoritativeEmptySnapshot(jobs)).toBe(false);
  });

  it('fails instead of calling zero when the career page cannot be read', async () => {
    stubSource({ career: () => page(CAREER_URL, 'busy', 503) });
    await expect(fetchAllAdusKlinikJobs({ proofDelayMs: 0 })).rejects.toThrow(/HTTP 503/);
  });

  it('rejects a career page answered from another URL', async () => {
    stubSource({ career: () => page('https://karriere.adus-klinik.ch/other', emptyPage) });
    await expect(fetchAllAdusKlinikJobs({ proofDelayMs: 0 })).rejects.toThrow(/Unexpected response URL/);
  });

  it('ignores links that are not vacancies of the tenant', () => {
    const others = emptyPage.replace('</main>', '<a href="jobs/internal/x">I</a><a href="https://example.org/jobs/42-x">E</a><a href="/jobs">All</a><a href="mailto:a@b.c">M</a></main>');
    expect(isProvenEmptyAdusBoard({ rssXml: emptyFeed, careerHtml: others })).toBe(true);
  });

  it('refuses the acceptance case: the exact empty headings plus a relative vacancy link', () => {
    const careerHtml = emptyPage.replace('</main>', '<a href="jobs/123-vacancy">Vacancy</a></main>');
    expect(isProvenEmptyAdusBoard({ rssXml: emptyFeed, careerHtml })).toBe(false);
  });

  it.each([
    ['a self-closing item', '<item/>'],
    ['a self-closing item with a space', '<item />'],
    ['an item with attributes', '<item guid="1"></item>'],
    ['an uppercase item', '<ITEM/>'],
  ])('refuses the zero when the feed carries %s', (_label, item) => {
    const rssXml = `<rss><channel><link>https://karriere.adus-klinik.ch/jobs</link>${item}</channel></rss>`;
    expect(isProvenEmptyAdusBoard({ rssXml, careerHtml: emptyPage })).toBe(false);
  });

  it('does not mistake other tags that start with item for an item', () => {
    const rssXml = `<rss><channel><link>https://karriere.adus-klinik.ch/jobs</link><itemization>x</itemization></channel></rss>`;
    expect(isProvenEmptyAdusBoard({ rssXml, careerHtml: emptyPage })).toBe(true);
  });

  it('needs both the feed and the page for the predicate', () => {
    expect(isProvenEmptyAdusBoard({ rssXml: emptyFeed, careerHtml: emptyPage })).toBe(true);
    expect(isProvenEmptyAdusBoard({ rssXml: emptyFeed })).toBe(false);
    expect(isProvenEmptyAdusBoard({ careerHtml: emptyPage })).toBe(false);
  });
});

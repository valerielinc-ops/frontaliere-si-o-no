/**
 * Employers whose parser drops the standing «Initiativbewerbung» / «Candidatura spontanea» entry with a filter of
 * its own: the entry stays out of the vacancies and reaches the spontaneous-application channel with its own URL.
 */
import { describe, expect, it } from 'vitest';
import { parseKsaListingPage } from '@/scripts/lib/ksa-job-parser.mjs';
import { parseSeeSpitalListingPage } from '@/scripts/lib/see-spital-job-parser.mjs';
import { parseGkbListingPage } from '@/scripts/lib/gkb-job-parser.mjs';
import { parseListing as parseHuberSuhnerListing } from '@/scripts/lib/huber-suhner-job-parser.mjs';
import { parseFondazioneDiamanteListing } from '@/scripts/lib/fondazione-diamante-job-parser.mjs';
import { parseFhgrListingPage } from '@/scripts/lib/fhgr-job-parser.mjs';
import { parseSpitalDavosListingPage } from '@/scripts/lib/spital-davos-job-parser.mjs';
import { parseSpitalMaennedorfListingPage } from '@/scripts/lib/spital-maennedorf-job-parser.mjs';
import { parseTschuggenListingPage } from '@/scripts/lib/tschuggen-job-parser.mjs';
import { parseApiListing, parseListing as parseDiaconisListing } from '@/scripts/lib/stiftung-diaconis-job-parser.mjs';
import { parseListing as parseThurklinikListing, thurklinikSpontaneousEntry } from '@/scripts/lib/thurklinik-job-parser.mjs';
import { parseListing as parseLhmListing } from '@/scripts/lib/lhm-luzerner-hohenklinik-montana-job-parser.mjs';
import { normalizeChannelUrl, normalizeSighting } from '@/scripts/lib/spontaneous-channels.mjs';

type Sighting = { title: string; url: string };
type Parse = (html: string, options?: { onSpontaneous?: (entry: Sighting) => void }) => Array<{ title: string }>;

const newer = (id: number, title: string, route = 'Description') => `<tr class="table-as-list__contentrow1"><td>
  <h3 class="tableaslist_element_1152488"><a href="/Vacancies/${id}/${route}/1">${title}</a></h3></td></tr>`;
const older = (id: number, title: string, place = 'Herisau, Schweiz') => `<tr class="tableaslist_contentrow1"><td>
  <a href="/Vacancies/${id}/Description/1">${title}</a><span class="tableaslist_element_1152495">&nbsp;|&nbsp;${place}</span></td></tr>`;

const FHGR_ROWS = [[9, 'Initiativbewerbung'], [10, 'Dozentin Informatik']].map(([id, title]) => `<tr class="tableaslist_contentrow1"><td>
  <span class="tableaslist_element_1152488"><a href="/Vacancies/${id}/Description/1">${title}</a></span></td></tr>`).join('');

const cases: Array<[string, Parse, string, string]> = [
  ['KSA', parseKsaListingPage as Parse,
    newer(9, 'Initiativbewerbung', 'Application/CheckLogin') + newer(10, 'Pflegefachperson HF', 'Application/CheckLogin'),
    '/Vacancies/9/Application/CheckLogin/1'],
  ['See-Spital', parseSeeSpitalListingPage as Parse,
    newer(9, 'Spontanbewerbung') + newer(10, 'Pflegefachperson HF'), '/Vacancies/9/Description/1'],
  ['GKB', parseGkbListingPage as Parse,
    older(9, 'Initiativbewerbung') + older(10, 'Kundenberatung'), '/Vacancies/9/Description/1'],
  ['Huber+Suhner', parseHuberSuhnerListing as Parse,
    older(9, 'Initiativbewerbung') + older(10, 'Polymechaniker'), '/Vacancies/9/Description/1'],
  ['FHGR', parseFhgrListingPage as Parse, FHGR_ROWS, '/Vacancies/9/Description/1'],
  ['Spital Davos', parseSpitalDavosListingPage as Parse,
    newer(9, 'Spontanbewerbung') + newer(10, 'Pflegefachperson HF'), '/Vacancies/9/Description/1'],
  // The tenant no longer serves the detail page (issue #1245): the form is the application page.
  ['Spital Männedorf', parseSpitalMaennedorfListingPage as Parse,
    newer(9, 'Spontanbewerbung') + newer(10, 'Pflegefachperson HF'), '/Vacancies/9/Application/CheckLogin/1'],
  ['Tschuggen', parseTschuggenListingPage as Parse,
    older(9, 'Initiativbewerbung') + older(10, 'Chef de partie'), '/Vacancies/9/Description/1'],
];

describe('spontaneous entries dropped by a parser of its own', () => {
  it.each(cases)('%s: one channel, no vacancy', (_name, parse, html, path) => {
    const seen: Sighting[] = [];
    const jobs = parse(html, { onSpontaneous: (entry) => seen.push(entry) });
    expect(jobs).toHaveLength(1);
    expect(seen).toHaveLength(1);
    expect(new URL(seen[0].url).pathname).toBe(path);
    expect(normalizeChannelUrl(seen[0].url)).toBe(seen[0].url);
    // Without a listener the result is the one of before.
    expect(parse(html)).toEqual(jobs);
  });

  it('Huber+Suhner: the entry of a site abroad is not a channel for Switzerland', () => {
    const seen: Sighting[] = [];
    parseHuberSuhnerListing(older(9, 'Initiativbewerbung', 'Changzhou, China'), { onSpontaneous: (entry: Sighting) => seen.push(entry) });
    expect(seen).toEqual([]);
  });

  it('Fondazione Diamante: the spontaneous form is a channel, the internship request is not', () => {
    const card = (slug: string, title: string) => `<a href="/jobs/detail/${slug}"><h3>${title}</h3></a>`;
    const seen: Sighting[] = [];
    const { entries } = parseFondazioneDiamanteListing(
      `<main><h1>Offerte di lavoro</h1><div id="jobs_grid">${card('candidatura-spontanea-1', 'Candidatura spontanea')}${card('richiesta-di-stage-2', 'Richiesta di stage')}${card('educatore-3', 'Educatore')}</div></main>`,
      undefined,
      { onSpontaneous: (entry: Sighting) => seen.push(entry) },
    );
    expect(entries.map((entry: { title: string }) => entry.title)).toEqual(['Educatore']);
    expect(seen).toEqual([{ title: 'Candidatura spontanea', url: 'https://candidature.f-diamante.ch/jobs/detail/candidatura-spontanea-1' }]);
  });

  it('Stiftung Diaconis: the spontaneous form is a channel, internship and volunteering forms are not', () => {
    const titles = ['Spontanbewerbung', 'Berufswahlpraktikum (Schnuppern)', 'Freiwillig Engagierte/r', 'Pflegefachperson HF'];
    const seen: Sighting[] = [];
    const onSpontaneous = (entry: Sighting) => seen.push(entry);
    const rows = parseApiListing(titles.map((JobTitle, i) => ({
      JobTitle, PublicationId: String(i + 1), PublicationUrlAbacusJobPortal: `https://karriere.diaconis.ch/job/${i + 1}`,
    })), { onSpontaneous });
    expect(rows.map((row: { title: string }) => row.title)).toEqual(['Pflegefachperson HF']);
    expect(seen).toEqual([{ title: 'Spontanbewerbung', url: 'https://karriere.diaconis.ch/job/1' }]);

    seen.length = 0;
    const legacy = parseDiaconisListing(titles.map((title, i) => `<a href="/de/job_1_${i + 1}/x">${title}</a>`).join(''), { onSpontaneous });
    expect(legacy.map((row: { title: string }) => row.title)).toEqual(['Pflegefachperson HF']);
    expect(seen).toEqual([{ title: 'Spontanbewerbung', url: 'https://diaconis.abacuscity.ch/de/job_1_1/x' }]);
  });

  it('Thurklinik: the spontaneous entry of the listing is a channel with the page or the document it links', () => {
    const rows = parseThurklinikListing(`
      <a href="/stellen/spontanbewerbung-pflegefachperson-hf/">Spontanbewerbung: Pflegefachperson HF</a>
      <a href="https://thurklinik.ch/wp-content/uploads/2025/09/Spontanbewerbung-op.pdf">Spontanbewerbung: Fachperson OP</a>
      <a href="/stellen/leitung-empfang/">Leitung Empfang</a>`);
    const entries = rows.filter((row: { isSpontaneous: boolean }) => row.isSpontaneous).map(thurklinikSpontaneousEntry);
    expect(rows).toHaveLength(3);
    expect(entries.map((entry: { url: string }) => new URL(entry.url).pathname)).toEqual([
      '/stellen/spontanbewerbung-pflegefachperson-hf/',
      '/wp-content/uploads/2025/09/Spontanbewerbung-op.pdf',
    ]);
    for (const entry of entries) {
      expect(normalizeSighting(entry)).toMatchObject({ company: 'Thurklinik', url: entry.url, titleLang: 'de', sourceCrawler: 'thurklinik' });
    }
  });

  it('Luzerner Höhenklinik Montana: the spontaneous page is a channel, the overview placeholder is not', () => {
    const base = 'https://www.lhm.ch/de/allgemein/jobs';
    const html = ['jobs-neu', 'spontanbewerbung', 'spontanbewerbung', 'koch'].map((slug) => `<a href="${base}/${slug}">x</a>`).join('');
    const seen: Sighting[] = [];
    const rows = parseLhmListing(html, { onSpontaneous: (entry: Sighting) => seen.push(entry) });
    expect(rows).toEqual([{ url: `${base}/koch`, slug: 'koch' }]);
    expect(seen).toEqual([{ title: 'Spontanbewerbung', url: `${base}/spontanbewerbung` }]);
  });
});

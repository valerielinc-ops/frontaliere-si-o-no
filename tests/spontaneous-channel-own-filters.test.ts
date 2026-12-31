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
import { normalizeChannelUrl } from '@/scripts/lib/spontaneous-channels.mjs';

type Sighting = { title: string; url: string };
type Parse = (html: string, options?: { onSpontaneous?: (entry: Sighting) => void }) => Array<{ title: string }>;

const newer = (id: number, title: string, route = 'Description') => `<tr class="table-as-list__contentrow1"><td>
  <h3 class="tableaslist_element_1152488"><a href="/Vacancies/${id}/${route}/1">${title}</a></h3></td></tr>`;
const older = (id: number, title: string, place = 'Herisau, Schweiz') => `<tr class="tableaslist_contentrow1"><td>
  <a href="/Vacancies/${id}/Description/1">${title}</a><span class="tableaslist_element_1152495">&nbsp;|&nbsp;${place}</span></td></tr>`;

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
});

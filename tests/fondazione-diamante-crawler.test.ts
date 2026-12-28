import { describe, expect, it } from 'vitest';
import { isAuthoritativeEmptySnapshot } from '../scripts/lib/authoritative-empty-snapshot.mjs';
import {
  fetchAllFondazioneDiamanteJobs,
  parseFondazioneDiamanteDetail,
  parseFondazioneDiamanteListing,
  FONDAZIONE_DIAMANTE_USER_AGENT,
} from '../scripts/lib/fondazione-diamante-job-parser.mjs';

const BODY = [
  'La Fondazione Diamante cerca una persona motivata per il servizio di ristorazione.',
  'La persona scelta prepara i pasti, accoglie gli ospiti, mantiene gli spazi di lavoro ordinati e collabora con il gruppo.',
  'Sono richieste affidabilità, attenzione alla qualità e disponibilità al lavoro in squadra.',
].join(' ');

function card(title: string, href: string, date = '21/12/2026') {
  return `<a href="${href}"><div class="card-body" data-publish="on"><h3><span>${title}</span></h3><h5>1 posizioni aperte</h5><div><span data-oe-expression="job.write_date">${date}</span></div></div></a>`;
}

function listing(cards: string) {
  return `<html><body><main><h2>Le nostre offerte di lavoro</h2><div class="oe_website_jobs"><div id="jobs_grid">${cards}</div></div></main></body></html>`;
}

function detail() {
  return `<html><body><main class="job_detail"><h1>CAMERIERA/E (100%)</h1><div class="oe_structure"><p>${BODY}</p><p>Le candidature si inviano tramite il pulsante presente in questa pagina.</p><p>Persona di contatto: Nome Inventato, +41 91 000 00 00, nome.fittizio@example.invalid</p></div></main></body></html>`;
}

describe('Fondazione Diamante job parser', () => {
  it('reads the published vacancy and excludes spontaneous and stage cards', async () => {
    const pages = new Map([
      ['https://candidature.f-diamante.ch/jobs', listing([
        card('CAMERIERA/E (100%)', '/jobs/detail/cameriera-e-100-23'),
        card('Candidatura spontanea', '/jobs/detail/candidatura-spontanea-1'),
        card('Richiesta di stage', '/jobs/detail/richiesta-di-stage-16'),
      ].join(''))],
      ['https://candidature.f-diamante.ch/jobs/detail/cameriera-e-100-23', detail()],
    ]);
    const jobs = await fetchAllFondazioneDiamanteJobs({
      read: async (url: string) => ({ body: pages.get(url) || '' }),
    } as never);

    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({
      companyKey: 'fondazione-diamante', sourceLang: 'it', datePosted: '2026-12-21', postingDateSource: 'reported',
      location: 'Manno', postalCode: '6928', streetAddress: 'Via Violino 1',
      applyUrl: 'https://candidature.f-diamante.ch/jobs/detail/cameriera-e-100-23',
    });
    expect(jobs[0].description).not.toMatch(/Nome Inventato|\+41 91|example\.invalid/i);
    expect(jobs[0].description).toContain('La persona scelta');
    expect(FONDAZIONE_DIAMANTE_USER_AGENT).toContain('FrontaliereTicino-JobCrawler/2.0');
  });

  it('recognizes empty and filtered-only pages but rejects an unrecognized page', () => {
    expect(parseFondazioneDiamanteListing(listing('')).entries).toEqual([]);
    expect(parseFondazioneDiamanteListing(listing(card('Candidatura spontanea', '/jobs/detail/candidatura-spontanea-1'))).entries)
      .toEqual([]);
    expect(() => parseFondazioneDiamanteListing('<main><h1>Benvenuti</h1></main>'))
      .toThrow(/recognized Odoo vacancies board is missing/);
  });

  const page = (body: string, place = 'Manno') => `<main><nav><ol><li>Lavori</li></ol></nav><a role="button" href="/jobs/apply/1">Candidati ora!</a><h1>CUOCA/O (80%)</h1><address><span itemprop="addressLocality">${place}</span>, Svizzera</address><div>${body}</div><section class="o_job_bottom_bar"><a role="button">Candidati ora!</a></section></main>`;
  const entry = { id: 'cuoca-o-1', title: 'CUOCA/O (80%)', url: 'https://candidature.f-diamante.ch/jobs/detail/cuoca-o-1', datePosted: '2099-01-02' };

  it('keeps the text of the ad only, one requirement per line, with the stated deadline', () => {
    const job = parseFondazioneDiamanteDetail(page(`<p>${BODY}</p><h2>Requisiti</h2><ul><li>Formazione completata</li><li>Buone capacità organizzative</li></ul><p>Le candidature devono essere trasmesse entro il 15.01.2099.</p>`), entry);
    expect(job.description).toContain('• Formazione completata\n• Buone capacità organizzative');
    expect(job.description).not.toMatch(/Candidati ora|Lavori|Svizzera/);
    expect(job).toMatchObject({ title: 'CUOCA/O (80%)', validThrough: '2099-01-15', location: 'Manno', streetAddress: 'Via Violino 1' });
  });

  it('uses the place of the page and leaves the seat address out when it is another town', () => {
    const job = parseFondazioneDiamanteDetail(page(`<p>${BODY}</p>`, 'Bellinzona'), entry);
    expect(job.location).toBe('Bellinzona');
    expect(job.streetAddress || '').not.toContain('Violino');
  });

  it('drops filled and expired vacancies and then proves the board empty', async () => {
    const filled = card('CUOCA/O (80%)', '/jobs/detail/cuoca-o-1').replace('1 posizioni aperte', '0 posizioni aperte');
    expect(parseFondazioneDiamanteListing(listing(filled)).entries).toEqual([]);
    const jobs = await fetchAllFondazioneDiamanteJobs({
      read: async (url: string) => ({
        body: url.endsWith('/jobs')
          ? listing(card('CUOCA/O (80%)', '/jobs/detail/cuoca-o-1', '02/01/2000'))
          : page(`<p>${BODY}</p><p>Le candidature devono pervenire entro il 31.01.2000.</p>`),
      }),
    } as never);
    expect(jobs).toHaveLength(0);
    expect(isAuthoritativeEmptySnapshot(jobs)).toBe(true);
  });

  it('does not read cards in another format as an empty board', () => {
    expect(() => parseFondazioneDiamanteListing(listing('<a href="/offerte/cuoca">CUOCA/O (80%)</a>'))).toThrow(/no readable job card/);
  });
});

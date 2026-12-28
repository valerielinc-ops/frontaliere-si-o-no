import { describe, expect, it } from 'vitest';
import {
  fetchAllFondazioneDiamanteJobs,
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
});

import { describe, expect, it } from 'vitest';
import { isAuthoritativeEmptySnapshot } from '../scripts/lib/authoritative-empty-snapshot.mjs';
import {
  AMB_BELLINZONA_LISTING_URL,
  fetchAllAmbBellinzonaJobs,
  isAmbBellinzonaTrustedDomain,
  parseAmbBellinzonaListing,
} from '../scripts/lib/amb-bellinzona-job-parser.mjs';

const NEXT_YEAR = new Date().getUTCFullYear() + 1;
const PATH = '/chi-siamo/lavora-con-noi/apprendisti/elettricista-di-prova/';
const post = (title: string, href = PATH) => `<h4>${title}<br><br></h4><p><a class="btn" href="${href}">Scopri di più</a></p>`;

const listing = (content: string) => `<html><body><header><a href="/chi-siamo/lavora-con-noi/">Menu</a></header><main>
  <section><h1>Posizioni vacanti</h1></section>
  <section><div>${content}</div></section>
  <section><header><h4>Documenti</h4><ul><li><h4><a href="/media/modulo.pdf">Questionario</a></h4></li></ul></header></section>
</main></body></html>`;

const intro = (year = NEXT_YEAR) => `<p>AMB forma giovani.</p><p>Per l'anno scolastico ${year}/${year + 1} è alla ricerca di un/una:</p>`;

const detail = `<html><body><main><section><h1>Apprendisti</h1></section><section><h4>Formazione apprendisti</h4><h2>Elettricista di prova</h2>
  <p>Chi impara questo mestiere costruisce e cura gli impianti per il trasporto e la distribuzione di energia, lavora in squadra, all’aperto,
  sotto la guida di un caposquadra, e frequenta la scuola professionale un giorno alla settimana per tre anni.</p>
  <h3>Formazione</h3><p>Durata: 3 anni</p><p><a class="btn" href="https://example.invalid/">Maggiori informazioni</a></p></section>
  <section><h3>Candidatura</h3><form><label>Nome e cognome</label></form></section></main></body></html>`;

const reader = (page: string) => async (url: string) => ({ body: url === AMB_BELLINZONA_LISTING_URL ? page : detail });

describe('AMB Bellinzona job parser', () => {
  it('reads a post with its own page and the school year of the listing', async () => {
    const jobs = await fetchAllAmbBellinzonaJobs({ read: reader(listing(intro() + post('Apprendista Elettricista di prova'))) } as never);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({
      companyKey: 'amb-bellinzona', title: 'Apprendista Elettricista di prova', url: `https://www.amb.ch${PATH}`,
      location: 'Bellinzona', postalCode: '6500', canton: 'TI', streetAddress: 'Piazza del Sole 5', sourceLang: 'it',
    });
    expect(isAmbBellinzonaTrustedDomain(jobs[0].url)).toBe(true);
    expect(jobs[0].description).toContain(`AMB, per l'anno scolastico ${NEXT_YEAR}/${NEXT_YEAR + 1} è alla ricerca di un/una: Apprendista Elettricista di prova.`);
    expect(jobs[0].description).toContain('Formazione\nDurata: 3 anni');
    expect(jobs[0].description).not.toMatch(/Maggiori informazioni|Candidatura|Nome e cognome/);
  });

  it('reads several posts and keeps the documents out', () => {
    const entries = parseAmbBellinzonaListing(listing(post('Montatore elettricista', `${PATH}a/`) + post('Contabile', `${PATH}b/`)));
    expect(entries.map((entry: { title: string }) => entry.title)).toEqual(['Montatore elettricista', 'Contabile']);
  });

  it('closes a training place once its school year has begun', async () => {
    const page = listing(intro(NEXT_YEAR - 2) + post('Apprendista Elettricista di prova'));
    const jobs = await fetchAllAmbBellinzonaJobs({ read: reader(page) } as never);
    expect(jobs).toHaveLength(0);
    expect(isAuthoritativeEmptySnapshot(jobs)).toBe(true);
  });

  it('needs the page to say that there is no vacancy', () => {
    expect(parseAmbBellinzonaListing(listing('<p>Al momento non ci sono posizioni vacanti.</p>'))).toEqual([]);
    expect(() => parseAmbBellinzonaListing(listing('<p>AMB forma giovani.</p>'))).toThrow(/does not say there is none/);
  });

  it('does not take an empty board from elsewhere on the page', () => {
    const none = 'Al momento non ci sono posizioni vacanti.';
    const elsewhere = (body: string) => listing(body).replace('</main>', `<section><p>${none}</p></section></main>`);
    expect(() => parseAmbBellinzonaListing(elsewhere('<p>AMB forma giovani.</p>'))).toThrow(/does not say there is none/);
    const card = `<div class="card"><a href="${PATH}">Montatore elettricista</a></div>`;
    expect(() => parseAmbBellinzonaListing(elsewhere(card))).toThrow(/does not say there is none/);
    expect(() => parseAmbBellinzonaListing(listing(`<p>${none}</p>${card}`))).toThrow(/format that was not read/);
  });

  it('fails on a page or a post in another format', () => {
    expect(() => parseAmbBellinzonaListing('<main><section><h1>Benvenuti</h1></section></main>')).toThrow(/heading is missing/);
    expect(() => parseAmbBellinzonaListing(listing('<h4>Montatore elettricista</h4><p>Scrivere a AMB.</p>'))).toThrow(/has no link/);
    expect(() => parseAmbBellinzonaListing(listing(post('Montatore elettricista', '/media/bando.pdf')))).toThrow(/outside the vacancies section/);
  });
});

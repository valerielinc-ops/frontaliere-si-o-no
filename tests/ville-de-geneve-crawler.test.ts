// @vitest-environment node
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  fetchAllVilleDeGeneveJobs, isTrustedDomain, parseVilleDeGeneveDetail, parseVilleDeGeneveListing,
  parseVilleDeGeneveWorkplaces, villeDeGeneveListingUrl,
} from '../scripts/lib/ville-de-geneve-job-parser.mjs';
import { pagesReader } from './helpers/publicEmployerPages';

const fixture = (name: string) => readFileSync(path.join(__dirname, 'fixtures/ville-de-geneve', name), 'utf8');
const LISTING = fixture('listing.html');
const DETAIL = fixture('detail.html');
const ad = (slug: string) => `https://www.geneve.ch/administration-municipale/offres-emploi/${slug}`;
const SECRETARY = ad('secretaire-50');
const GUARD = ad('agent-agente-securite-accueil-surveillance-100');
// The same ad without an address in its text.
const NO_ADDRESS = DETAIL.replace(', située au square Aimée-Rapin 16, 1202 Genève', '');

describe('Ville de Genève', () => {
  it('reads the table, the address the ad writes out and the deadline, and leaves out the contact box', async () => {
    const jobs = await fetchAllVilleDeGeneveJobs({
      read: pagesReader({ [villeDeGeneveListingUrl(0)]: LISTING, [SECRETARY]: DETAIL, [GUARD]: NO_ADDRESS }),
    });

    expect(jobs).toHaveLength(2);
    expect(jobs.discoveredCount).toBe(2);
    expect(jobs[0]).toMatchObject({
      company: 'Ville de Genève', title: 'Secrétaire à 50%', location: 'Genève', canton: 'GE', postalCode: '1202',
      streetAddress: 'square Aimée-Rapin 16', pensum: '50%', validThrough: '2026-12-24', sourceLang: 'fr', url: SECRETARY,
    });
    // The portal states no publication date: none is made up.
    expect(jobs[0].datePosted).toBe('');
    expect(jobs[0].description).toContain('Rémunération : Classe E');
    expect(jobs[0].description).toContain('zone de domiciliation autorisée');
    expect(jobs[0].description).not.toMatch(/000\.00\.00|recrutement\.exemple|Contact/);
    expect(jobs[1]).toMatchObject({ location: 'Genève', postalCode: '1204', pensum: '100%' });
    expect(jobs[1]).not.toHaveProperty('streetAddress');
    expect(jobs.locationSources).toEqual({ ad: 1, fallback: 1 });
    expect(isTrustedDomain(jobs[0].url)).toBe(true);
  });

  it('takes a place only from a street, number, postcode and town, never from the closing text', () => {
    expect(parseVilleDeGeneveWorkplaces('Au Jardin, chemin de l’Exemple 1, 1292 Chambésy, dès mars.'))
      .toEqual([{ streetAddress: 'chemin de l’Exemple 1', postalCode: '1292', locality: 'Chambésy' }]);
    expect(parseVilleDeGeneveWorkplaces('Le service gère 1250 Logements depuis 1204 Genève.')).toEqual([]);
    expect(parseVilleDeGeneveDetail(`${DETAIL.replace('</a>).</p>', '</a>).<br>Rue de l’Exemple 2, 1227 Carouge</p>')}`).places)
      .toHaveLength(1);
  });

  it('reads numbers with bis, other street words and a street of two words', () => {
    const read = (line: string) => parseVilleDeGeneveWorkplaces(line).map((place) => [place.streetAddress, place.locality]);
    expect(read('située rue des Exemples 4 bis, 1204 Genève.')).toEqual([['rue des Exemples 4 bis', 'Genève']]);
    expect(read('située rue des Exemples 4bis, 1204 Genève.')).toEqual([['rue des Exemples 4bis', 'Genève']]);
    expect(read('Impasse des Exemples 3, 1204 Genève')).toEqual([['Impasse des Exemples 3', 'Genève']]);
    expect(read('Allée des Exemples 7, 1208 Genève')).toEqual([['Allée des Exemples 7', 'Genève']]);
    expect(read('située Grand-Rue 5, 1204 Genève')).toEqual([['Grand-Rue 5', 'Genève']]);
    expect(read('à la Grand Rue 5, 1204 Genève')).toEqual([['Grand Rue 5', 'Genève']]);
    expect(read('à l’avenue des Exemples 5, 1206 Genève')).toEqual([['avenue des Exemples 5', 'Genève']]);
  });

  it('keeps the street of a labelled workplace written without a postcode', async () => {
    const jobs = await fetchAllVilleDeGeneveJobs({
      read: pagesReader({
        [villeDeGeneveListingUrl(0)]: LISTING,
        [SECRETARY]: NO_ADDRESS.replace('<h2>Votre profil</h2>', '<p>Lieu de travail : Rue du Rhône 100, Genève</p><h2>Votre profil</h2>'),
        [GUARD]: NO_ADDRESS.replace('<h2>Votre profil</h2>', '<p>Lieu de travail : Rue du Rhône 100, Bâtiment B</p><h2>Votre profil</h2>'),
      }),
    });
    expect(jobs[0]).toMatchObject({ location: 'Genève', streetAddress: 'Rue du Rhône 100' });
    // An unknown town neither drops the ad nor places it.
    expect(jobs[1]).toMatchObject({ location: 'Genève', postalCode: '1204' });
    expect(jobs[1]).not.toHaveProperty('streetAddress');
  });

  it('leaves out the person to ask and keeps the sentence around an address', () => {
    const body = (extra: string) => parseVilleDeGeneveDetail(DETAIL.replace('<p>Dossier de candidature', `${extra}<p>Dossier de candidature`)).description;
    for (const contact of [
      '<p>Responsable du dossier : Jane Doe<br>Tél. 022 000 00 00</p>',
      '<p>Responsable du recrutement :<br>Jane Doe<br>Tél. 022 000 00 00</p>',
      '<p>Renseignements : Jane Doe, cheffe de secteur</p>',
      '<p>Pour tout renseignement auprès de Jane Doe.</p>',
      '<p>Personne de contact : Mme Jane Doe</p>',
    ]) expect(body(contact), contact).not.toMatch(/Jane|Doe|000 00 00/);
    const duties = '<p>- Responsable de la plateforme : Microsoft Dynamics<br>Responsable de la gestion administrative du service.</p>';
    expect(body(duties)).toContain('Microsoft Dynamics');
    expect(body(duties)).toContain('gestion administrative du service');
    expect(body('<p>Envoyez le dossier à jane.doe@geneve.ch avant la fin du mois.</p>'))
      .toContain('Envoyez le dossier à l’adresse indiquée sur la page de l’annonce avant la fin du mois.');
    expect(body('<p>Écrivez à l’adresse suivante : recrutement.exemple@geneve.ch.</p>'))
      .toContain('Écrivez à l’adresse indiquée sur la page de l’annonce.');
  });

  it('reads the date of a deadline written with a time or words', () => {
    const deadline = (value: string) => parseVilleDeGeneveDetail(DETAIL.replace('<td>24.12.2026</td>', `<td>${value}</td>`)).deadline;
    for (const value of ['31.12.2026 à 12h00', '31.12.2026 (minuit)', 'le 31.12.2026 à minuit', '31 décembre 2026']) {
      expect(deadline(value), value).toBe('2026-12-31');
    }
    expect(deadline('dès que possible')).toBe('');
  });

  it('marks every ad French, whatever its words', async () => {
    const german = DETAIL.replace(/<div class="content">[\s\S]*?<h2>Conditions/, '<div class="content"><p>Wir suchen für unser Team eine Fachperson mit Erfahrung in der Verwaltung und der Betreuung der Kunden.</p><h2>Conditions')
      .replace(/<p>Dossier de candidature[\s\S]*?<\/p>/, '');
    const jobs = await fetchAllVilleDeGeneveJobs({
      read: pagesReader({ [villeDeGeneveListingUrl(0)]: LISTING, [SECRETARY]: german, [GUARD]: NO_ADDRESS }),
    });
    expect(jobs[0].sourceLang).toBe('fr');
    expect(Object.keys(jobs[0].descriptionByLocale)).toEqual(['fr']);
  });

  it('fails rather than cut a list longer than the page limit', async () => {
    const pages = Object.fromEntries(Array.from({ length: 50 }, (_, page) => [
      villeDeGeneveListingUrl(page), `${LISTING}<a href="?page=${page + 1}" rel="next">Suivant</a>`,
    ]));
    await expect(fetchAllVilleDeGeneveJobs({ read: pagesReader(pages) })).rejects.toThrow('longer than 50 pages');
  });

  it('gives no body to a page without the box of conditions', () => {
    expect(parseVilleDeGeneveDetail('<article class="job-offers full"><p>Texte</p></article>').description).toBe('');
  });

  it('fails on a page without the list or a row without a link, and follows a pager', async () => {
    expect(() => parseVilleDeGeneveListing('<main>Maintenance</main>')).toThrow('job list not found');
    expect(() => parseVilleDeGeneveListing(LISTING.replace('/administration-municipale/offres-emploi/secretaire-50', '/node/1')))
      .toThrow('incomplete');
    const run = (second: string | number) => fetchAllVilleDeGeneveJobs({
      read: pagesReader({
        [villeDeGeneveListingUrl(0)]: `${LISTING}<a href="?page=1" rel="next">Suivant</a>`,
        [villeDeGeneveListingUrl(1)]: second, [SECRETARY]: DETAIL, [GUARD]: NO_ADDRESS,
      }),
    });
    await expect(run(500)).rejects.toThrow('500');
    expect(await run(LISTING)).toHaveLength(2);
  });

  it('keeps the stored record of an ad it cannot read', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const jobs = await fetchAllVilleDeGeneveJobs({
      existingJobs: [{ url: GUARD, title: 'Agent comme hier' }],
      read: pagesReader({ [villeDeGeneveListingUrl(0)]: LISTING, [SECRETARY]: DETAIL, [GUARD]: 500 }),
    });
    expect(jobs.map((job) => job.title)).toContain('Agent comme hier');
    warn.mockRestore();
  });
});

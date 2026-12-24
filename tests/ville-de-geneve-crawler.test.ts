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

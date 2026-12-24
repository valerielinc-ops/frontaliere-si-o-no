// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import {
  ETAT_DE_GENEVE_FEED_URL, etatDeGeneveListingUrl, fetchAllEtatDeGeneveJobs, isTrustedDomain,
  parseEtatDeGeneveDetail, parseEtatDeGeneveWorkplace,
} from '../scripts/lib/etat-de-geneve-job-parser.mjs';
import { pagesReader } from './helpers/publicEmployerPages';

const FRENCH_BODY = 'Vous traitez des dossiers inventés pour un office qui n’existe pas, vous tenez à jour la base de données d’exemple et vous travaillez avec une petite équipe.';
const ad = (id: number) => `${etatDeGeneveListingUrl(0)}/${id}`;
const article = (id: number, title: string, workload: string, unit = 'Office des exemples') => `<article class="block">
  <a class="hover:underline" href="/offres-emploi-etat-geneve/liste-offres/${id}" rel="bookmark">${title}</a>
  <p>${unit}</p><span class="chips-outlined"> ${workload} </span></article>`;
const listing = (articles: string[], next = '') => `<main>${articles.join('')}${next ? `<a href="${next}" rel="next">Suivant</a>` : ''}</main>`;
const feed = (...ids: number[]) => `<rss><channel><link>https://www.ge.ch/rss/offres-emploi-etat-geneve</link>${
  ids.map((id) => `<item><link>${ad(id)}</link></item>`).join('')}</channel></rss>`;
const detail = (extra: string, workload = '60 à 80%') => `<html><script type="application/ld+json">${JSON.stringify({
  '@type': 'JobPosting', title: 'x', datePosted: '2026-12-02', validThrough: '2027-02-28', jobLocation: { '@type': 'Place', address: '' },
})}</script>
  <p><span class="text-label-large">Taux d'activité :</span> <span>${workload}</span></p>
  <p><span class="text-label-large">Type de contrat :</span>
    CDD </p>
  <p><span class="text-label-large">Délai d&#039;inscription :</span> 10.01.2027 </p>
  <div class="rich-content"><h2>Votre mission</h2><p>${FRENCH_BODY}</p>${extra}
  <div class="print:hidden"><a>Postuler</a></div></div><div>Type de publication</div></html>`;

const CONTACTS = `<p>Pour tout renseignement : Monsieur Jean MODÈLE, chef de secteur, est à disposition.</p>
  <p>Le numéro du secrétariat est : +41 (22) 000 00 00.</p><p>Envoyez le dossier au Cabinet Exemple, Mme Claire Modèle.</p>`;

describe('État de Genève', () => {
  it('follows the pager, reads workload, deadline and the closing address, and leaves out contacts and other employers', async () => {
    const jobs = await fetchAllEtatDeGeneveJobs({
      read: pagesReader({
        [ETAT_DE_GENEVE_FEED_URL]: feed(1, 2, 3),
        [etatDeGeneveListingUrl(0)]: listing([article(1, 'Juriste d’exemple', '80%')], '?page=1'),
        [etatDeGeneveListingUrl(1)]: listing([article(2, 'Commis d’exemple', '100%'), article(3, 'Poste d’un établissement', '100%', 'Autres')]),
        [ad(1)]: detail(`${CONTACTS}<h2>Lieu de travail</h2><p>Office des exemples<br>Rue de l'Exemple 26<br>1227 Carouge GE</p>`),
        [ad(2)]: detail('<h2>Lieu de travail</h2><p>Divers services</p>', '100%'),
      }),
    });

    expect(jobs).toHaveLength(2);
    expect(jobs.discoveredCount).toBe(2);
    expect(jobs[0]).toMatchObject({
      company: 'État de Genève', location: 'Carouge', canton: 'GE', postalCode: '1227', streetAddress: "Rue de l'Exemple 26",
      pensumMin: 60, pensumMax: 80, datePosted: '2026-12-02', validThrough: '2027-01-10', contract: 'temporary', sourceLang: 'fr',
      url: ad(1),
    });
    expect(jobs[0].description).not.toMatch(/MODÈLE|Modèle|000 00 00|Postuler/);
    expect(jobs[0].description).toContain('Cabinet Exemple');
    expect(jobs[1]).toMatchObject({ location: 'Genève', postalCode: '1204', pensum: '100%' });
    expect(jobs.locationSources).toEqual({ ad: 1, fallback: 1 });
    expect(isTrustedDomain(jobs[0].url)).toBe(true);
  });

  it('reads a town only from the workplace block', () => {
    expect(parseEtatDeGeneveWorkplace('Texte\n\nLieu de travail\nRoute des Exemples 1 - 1205 Genève.'))
      .toEqual({ locality: 'Genève', postalCode: '1205', streetAddress: 'Route des Exemples 1' });
    expect(parseEtatDeGeneveWorkplace('Lieu de travail\nRoute des Exemples 78-82')).toBeNull();
    expect(parseEtatDeGeneveWorkplace('Écrivez au 1204 Genève.')).toBeNull();
  });

  it('reads the workplace before the contact removal, by commune name and from an inline label', () => {
    const read = (extra: string) => parseEtatDeGeneveDetail(detail(extra));
    const block = (lines: string) => read(`<h2>Lieu de travail</h2><p>Office des exemples<br>${lines}</p>`);

    const withPhone = block("Rue de l'Exemple 2, 1227 Carouge - Tél. 022 000 00 00");
    expect(withPhone.workplace).toEqual({ locality: 'Carouge', postalCode: '1227', streetAddress: "Rue de l'Exemple 2" });
    expect(withPhone.description).toContain("Rue de l'Exemple 2, 1227 Carouge");
    expect(withPhone.description).not.toContain('000 00 00');

    expect(block("Rue de l'Exemple 2, Carouge").workplace).toEqual({ locality: 'Carouge', streetAddress: "Rue de l'Exemple 2" });
    expect(block('Vernier').workplace).toEqual({ locality: 'Vernier' });
    // A street named after a commune names no town.
    expect(block('Route de Meyrin 7').workplace).toBeNull();
    expect(read('<p>Lieu de travail : Carouge</p>').workplace).toEqual({ locality: 'Carouge' });
    expect(read("<p>Lieu de travail: Office des exemples, Rue de l'Exemple 2 - 1227 Carouge</p><p>Observations diverses.</p>").workplace)
      .toEqual({ locality: 'Carouge', postalCode: '1227', streetAddress: "Rue de l'Exemple 2" });
  });

  it('fails on an error or a list shorter than the feed, so the stored jobs stay', async () => {
    const run = (page: string | number, second: string | number = 500) => fetchAllEtatDeGeneveJobs({
      read: pagesReader({
        [ETAT_DE_GENEVE_FEED_URL]: feed(1, 2), [etatDeGeneveListingUrl(0)]: page, [etatDeGeneveListingUrl(1)]: second,
      }),
    });
    await expect(run(503)).rejects.toThrow('503');
    await expect(run(listing([]))).rejects.toThrow('incomplete');
    await expect(run(listing([article(1, 'A', '50%')]))).rejects.toThrow('incomplete');
    await expect(run(listing([article(1, 'A', '50%')], '?page=1'))).rejects.toThrow('500');
  });

  it('keeps the stored record of an ad it cannot read', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const jobs = await fetchAllEtatDeGeneveJobs({
      existingJobs: [{ url: ad(2), title: 'Commis comme hier' }],
      read: pagesReader({
        [ETAT_DE_GENEVE_FEED_URL]: feed(1, 2),
        [etatDeGeneveListingUrl(0)]: listing([article(1, 'A', '50%'), article(2, 'B', '50%')]),
        [ad(1)]: detail(''),
        [ad(2)]: 500,
      }),
    });
    expect(jobs.map((job) => job.title)).toContain('Commis comme hier');
    warn.mockRestore();
  });
});

// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  CANTON_DU_JURA_LISTING_URL, fetchAllCantonDuJuraJobs, isTrustedDomain,
} from '../scripts/lib/canton-du-jura-job-parser.mjs';
import { resolvePublicWorkplace } from '../scripts/lib/public-employer-source.mjs';
import { pagesReader } from './helpers/publicEmployerPages';

const FRENCH_BODY = 'Vous traitez des dossiers inventés pour un office qui n’existe pas, vous tenez à jour la base de données d’exemple et vous travaillez avec une petite équipe.';
const folder = CANTON_DU_JURA_LISTING_URL.replace(/[^/]+$/, '');
const ad = (id: number) => `${folder}Offre.html?ID=${id}`;
const block = (id: number, title: string) => `<div class="part htmltable" data-filter data-filter-departement="1"><table><tbody>
  <tr><td scope="row"><strong>Poste</strong></td>\n<td>${title}</td></tr></tbody></table>
  <a href="${new URL(folder).pathname}Offre.html" data-href-suffix="?ID=${id}">Détails</a></div>`;
const listing = (...blocks: string[]) => `<div class="jobList">${blocks.join('')}</div>`;
const section = (heading: string, text: string) => `<div class="jobLine"><h3 class="default-subtitle">${heading}</h3><div class="box"><p>${text}</p></div></div>`;
const detail = (place: string) => `<div class="content jobLine"><p>Le service met au concours un poste d’exemple.</p></div>
  <div class="part htmltable"><table><tr><td><strong>En ligne depuis</strong></td><td>07.12.2026</td></tr>
  <tr><td><strong>Délai de postulation</strong></td><td>4 janvier 2027. </td></tr></table></div>
  ${section('Mission', FRENCH_BODY)}${section('Lieu de travail', place)}
  <div class="part BlocText jobLine"><h3 class="default-title">Contact</h3><p>Mme Claire Modèle, tél. 032 000 00 00.</p></div>`;

describe('Canton du Jura', () => {
  it('reads one table per post with its place, publication date and deadline, without the contact block', async () => {
    const jobs = await fetchAllCantonDuJuraJobs({
      read: pagesReader({
        [CANTON_DU_JURA_LISTING_URL]: listing(block(1, 'Juriste (H/F) à 60%'), block(2, 'Aspirants (H/F)')),
        [ad(1)]: detail('Porrentruy.'),
        [ad(2)]: detail('CIFPol, écoles de Colombier et Granges-Paccot ainsi que le territoire cantonal.'),
      }),
    });

    expect(jobs[0]).toMatchObject({
      company: 'Canton du Jura', location: 'Porrentruy', canton: 'JU', pensum: '60%',
      datePosted: '2026-12-07', validThrough: '2027-01-04', url: ad(1), sourceLang: 'fr',
    });
    expect(jobs[0].description).toContain('Le service met au concours');
    expect(jobs[0].description).not.toMatch(/Modèle|000 00 00/);
    // A police school in other cantons does not move a post of the canton there.
    expect(jobs[1]).toMatchObject({ location: 'Delémont', canton: 'JU', postalCode: '2800' });
    expect(jobs.locationSources).toEqual({ ad: 1, fallback: 1 });
    expect(isTrustedDomain(ad(1))).toBe(true);
    expect(isTrustedDomain('https://www.jura.ch/fr/autre.html')).toBe(false);
  });

  it('reads canton-wide wording and a French street as no town, so the seat serves', async () => {
    for (const locality of ['Canton du Jura', 'Ensemble du canton', 'L’ensemble du canton du Jura', "Rue de l'Exemple 2"]) {
      expect(resolvePublicWorkplace({ locality }, { canton: 'JU' }), locality).toEqual({ kind: 'none' });
    }
    expect(resolvePublicWorkplace({ locality: "Rue de l'Exemple 2, Porrentruy" }, { canton: 'JU' }))
      .toMatchObject({ kind: 'ad', locality: 'Porrentruy', canton: 'JU' });
    expect(resolvePublicWorkplace({ locality: 'Rue' }, { canton: 'FR' })).toMatchObject({ kind: 'ad', canton: 'FR' });

    const jobs = await fetchAllCantonDuJuraJobs({
      read: pagesReader({
        [CANTON_DU_JURA_LISTING_URL]: listing(block(1, 'Juriste'), block(2, 'Commis')),
        [ad(1)]: detail('Canton du Jura.'),
        [ad(2)]: detail('Ensemble du canton.'),
      }),
    });
    expect(jobs.map((job) => job.location)).toEqual(['Delémont', 'Delémont']);
    expect(jobs.locationSources).toEqual({ ad: 0, fallback: 2 });
  });

  it('fails on an error, a changed page or a table without its link, so the stored jobs stay', async () => {
    const run = (page: string | number) => fetchAllCantonDuJuraJobs({ read: pagesReader({ [CANTON_DU_JURA_LISTING_URL]: page }) });
    await expect(run(500)).rejects.toThrow('500');
    await expect(run('<html></html>')).rejects.toThrow('without its job list');
    await expect(run(listing('<div class="part htmltable" data-filter><table></table></div>'))).rejects.toThrow('incomplete');
    const empty = await run(listing());
    expect(empty).toHaveLength(0);
    expect(empty.discoveredCount).toBe(0);
  });
});

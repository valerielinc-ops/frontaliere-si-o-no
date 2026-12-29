/** Banque Cantonale de Genève. All data is invented. */
import { describe, expect, it } from 'vitest';
import { BCGE_LISTING_URL, fetchAllBcgeJobs, isBcgeTrustedDomain, parseBcgeListing } from '../scripts/lib/bcge-job-parser.mjs';

const page = (pageProps: unknown) => `<html lang="fr"><script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ props: { pageProps } })}</script></html>`;
const uri = (id: number) => `https://jobs.bcge.ch/fr/nos-offres/${id}/poste-de-test`;
const offer = (id: number, over: Record<string, unknown> = {}) => ({
  id,
  uri: uri(id),
  title: 'Gestionnaire de fortune',
  dateFrom: '2026-12-01',
  content: '<p>Rejoignez l’équipe du département [Nom du département] au sein de la banque, pour suivre une clientèle privée.</p><ul><li>Suivre un portefeuille</li><li>Préparer les rendez-vous</li></ul>',
  information: [
    { id: 'lieu-travail', value: 'Genève' },
    { id: 'taux-occupation', value: '80 - 100%' },
    { id: 'type-contrat', value: 'Contrat à durée indéterminée' },
  ],
  ...over,
});
const run = (offers: ReturnType<typeof offer>[]) => fetchAllBcgeJobs({
  read: async (url: string) => ({
    body: url === BCGE_LISTING_URL ? page({ offers }) : page({ offer: offers.find((entry) => entry.uri === url) }),
  }),
} as never);

describe('BCGE job parser', () => {
  it('reads each offer from its own page', async () => {
    const jobs = await run([offer(301), offer(302, { title: 'Responsable compliance' })]);
    expect(jobs).toHaveLength(2);
    expect(jobs[0]).toMatchObject({
      companyKey: 'bcge', company: 'Banque Cantonale de Genève', location: 'Genève', canton: 'GE', sourceLang: 'fr',
      category: 'finance', title: 'Gestionnaire de fortune', url: uri(301),
    });
    expect(jobs[0].description).toContain('• Suivre un portefeuille\n• Préparer les rendez-vous');
    expect(jobs[0].description).not.toContain('[Nom du');
    expect(isBcgeTrustedDomain(jobs[0].url)).toBe(true);
  });

  it('fails when the page changes or an offer points elsewhere', async () => {
    expect(() => parseBcgeListing('<html></html>')).toThrow(/without data block/);
    expect(() => parseBcgeListing(page({}))).toThrow(/lists no offers/);
    expect(() => parseBcgeListing(page({ offers: [offer(301), offer(302, { uri: 'https://example.invalid/302' })] }))).toThrow(/1 of 2/);
  });
});

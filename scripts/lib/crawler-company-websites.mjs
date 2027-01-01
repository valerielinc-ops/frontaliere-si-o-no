// Siti verificati per datore. null indica che il registro omette il sito.
export const crawlerCompanyWebsites = new Map([
  ['asana-spital', { previousHost: 'asana-gruppe.ch', website: null }],
  ['badrutts-palace', { previousHost: 'badruttscareers.com', website: 'https://badruttspalace.com/' }],
  ['brack-alltron', { previousHost: 'brack.ch', website: 'https://www.brack.ch/' }],
  ['elettra-1938', { previousHost: 'elettra1938.ch', website: null }],
  ['gz-dielsdorf', { previousHost: 'gz-dielsdorf.ch', website: 'https://gzdielsdorf.ch/' }],
  ['institution-lavigny', { previousHost: 'ilavigny.ch', website: 'https://www.ilavigny.ch/' }],
  ['ksml', { previousHost: 'bkd.apps.be.ch', website: 'https://www.bkd.apps.be.ch/ksml/' }],
  ['tsmg', { previousHost: 'tsmg.co', website: null }],
]);

const websitesByPreviousHost = new Map(
  [...crawlerCompanyWebsites.values()].map(({ previousHost, website }) => [previousHost, website]),
);

// Gli annunci già pubblicati possono contenere ancora il dominio precedente.
export function correctedCrawlerCompanyWebsite(host) {
  const bare = host.toLowerCase().replace(/^www\./, '').replace(/\.$/, '');
  return websitesByPreviousHost.get(bare);
}

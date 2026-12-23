/**
 * Hosts of the application platforms (ATS) employers rent, and of the boards
 * several employers share: a posting on one of them names the platform, never
 * the employer's own domain.
 */
const ATS_DOMAINS = [
  'allibo.com',
  'myworkdayjobs.com',
  'myworkdaysite.com',
  'ncoreplat.com',
  'greenhouse.io',
  'lever.co',
  'smartrecruiters.com',
  'teamtailor.com',
  'umantis.com',
  'zohorecruit.com',
  'arca24.careers',
  'oraclecloud.com',
  'recruitee.com',
  'tal.net',
  'icims.com',
  'workable.com',
  'jobvite.com',
  'service-now.com',
  'talentics.ai',
  'ostendis.com',
  'jobalino.ch',
  'careers-page.com',
  'softgarden.io',
  'refline.ch',
  'reflinejobs.io',
  'prospective.ch',
  // Boards of one trade or public body: over 200 schools publish on the first.
  'bkd.apps.be.ch',
  'spitexjobs.ch',
  'yousty.ch',
  'hotelcareer.ch',
  'talent.com',
];
/** Platforms with one domain per country: `acme.jobs.personio.de`, `career5.successfactors.eu`. */
const ATS_LABELS = ['personio', 'successfactors'];

export function isAtsHost(host: string): boolean {
  if (!host) return false;
  // Whole labels only: `rental.net` is not `tal.net`, `clever.coop` is not `lever.co`.
  const dotted = `.${host.toLowerCase()}`;
  return ATS_DOMAINS.some((domain) => dotted.endsWith(`.${domain}`))
    || ATS_LABELS.some((label) => dotted.includes(`.${label}.`));
}

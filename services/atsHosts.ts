/**
 * Hosts of the application platforms (ATS) employers rent: a posting on one of
 * them names the platform, never the employer's own domain.
 */
const ATS_HOST_MARKERS = [
  'joblink.allibo.com',
  '.allibo.com',
  'myworkdayjobs.com',
  'myworkdaysite.com',
  'ncoreplat.com',
  'greenhouse.io',
  'lever.co',
  'smartrecruiters.com',
  'teamtailor.com',
  'personio.',
  'umantis.com',
  'zohorecruit.com',
  'arca24.careers',
  'oraclecloud.com',
  'recruitee.com',
  'successfactors.',
  'tal.net',
  'icims.com',
  'workable.com',
  'jobvite.com',
  'service-now.com',
  'talentics.ai',
];

export function isAtsHost(host: string): boolean {
  if (!host) return false;
  return ATS_HOST_MARKERS.some((marker) => host.includes(marker));
}

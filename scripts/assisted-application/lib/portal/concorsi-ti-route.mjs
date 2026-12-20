const CONCORSI_TI_ORIGIN = 'https://www.concorsi.ti.ch';
const CONCORSI_TI_POSTING_PATH = "/offerte-d'impieghi.html";
const CONCORSI_TI_APPLICATION_PATH = '/forma-di-lavoro.html';
const MAX_CONCORSI_TI_URL_LENGTH = 16_384;

/** Exact route identity for the Canton Ticino Rexx portal. */
export function concorsiTiAddress(value) {
  const address = String(value || '');
  if (!address || address.length > MAX_CONCORSI_TI_URL_LENGTH) return null;
  try {
    const url = new URL(address);
    if (url.protocol !== 'https:' || url.origin !== CONCORSI_TI_ORIGIN
      || url.username || url.password || url.hash) return null;
    let pathname;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch {
      return null;
    }
    const kind = pathname === '/' ? 'root'
      : pathname === CONCORSI_TI_POSTING_PATH ? 'posting'
        : pathname === CONCORSI_TI_APPLICATION_PATH ? 'application' : '';
    if (!kind) return null;
    const yidEntries = [...url.searchParams.entries()]
      .filter(([key]) => key.normalize('NFKC').toLowerCase() === 'yid');
    const validYid = yidEntries.length === 0
      ? kind === 'root'
      : yidEntries.length === 1 && yidEntries[0][0] === 'yid' && /^\d{1,12}$/.test(yidEntries[0][1]);
    return {
      kind,
      yid: validYid && yidEntries.length === 1 ? yidEntries[0][1] : '',
      validYid,
    };
  } catch {
    return null;
  }
}

/** The selected posting may be present in more than one input; contradictions stay unbound. */
export function concorsiTiSelectedYid(addresses = []) {
  const selectedRoutes = (Array.isArray(addresses) ? addresses : [addresses])
    .map(concorsiTiAddress)
    .filter((route) => route && ['posting', 'application'].includes(route.kind));
  if (!selectedRoutes.length || selectedRoutes.some((route) => !route.validYid || !route.yid)) return '';
  const ids = new Set(selectedRoutes.map((route) => route.yid));
  return ids.size === 1 ? selectedRoutes[0].yid : '';
}

export function concorsiTiSelectedPostingUrl(addresses = []) {
  const selected = Array.isArray(addresses) ? addresses : [addresses];
  const yid = concorsiTiSelectedYid(selected);
  if (!yid) return '';
  const address = selected.find((value) => {
    const route = concorsiTiAddress(value);
    return route?.kind === 'posting' && route.validYid && route.yid === yid;
  });
  return typeof address === 'string' ? address : '';
}

/** A TICH application URL belongs to the selected posting only when its exact yid agrees. */
export function concorsiTiApplicationRouteMatches(applicationUrl, ...selectedAddresses) {
  const application = concorsiTiAddress(applicationUrl);
  if (application?.kind !== 'application' || !application.validYid || !application.yid) return false;
  return concorsiTiSelectedYid(selectedAddresses) === application.yid;
}

export function concorsiTiRouteMatchesSelected(url, ...selectedAddresses) {
  const current = concorsiTiAddress(url);
  if (!current || !['posting', 'application'].includes(current.kind) || !current.validYid || !current.yid) return false;
  return concorsiTiSelectedYid(selectedAddresses) === current.yid;
}

/** The posting CTA itself must carry the same unique yid on the official origin. */
export function concorsiTiEntryCarriesPostingId(applicationUrl, postingUrl) {
  const application = concorsiTiAddress(applicationUrl);
  const posting = concorsiTiAddress(postingUrl);
  return Boolean(application?.kind === 'application' && application.validYid && application.yid
    && posting?.kind === 'posting' && posting.validYid && posting.yid
    && application.yid === posting.yid);
}

const FOGLIO_UFFICIALE_TI_KEY = 'foglio-ufficiale-ti';
const PDF_ORIGIN = 'https://www.amtsblattportal.ch';

/**
 * Explicit public-source evidence for the two active electronic notices.
 * The Minusio form is the destination for this exact role and deadline. The
 * Lugano URL is the municipality's general application portal, so it is kept
 * as a separate portal action and never projected as `applyUrl`.
 */
const APPLICATION_EVIDENCE_BY_ID = Object.freeze({
  'a79965aa-d316-40f9-8e72-d7d4f634c483': Object.freeze({
    externalId: 'a79965aa-d316-40f9-8e72-d7d4f634c483',
    noticePdfUrl: `${PDF_ORIGIN}/api/v1/publications/a79965aa-d316-40f9-8e72-d7d4f634c483/pdf`,
    deliveryMode: 'electronically',
    validThrough: '2027-01-22',
    expiresAt: '2027-01-22T23:59:59.999Z',
    kind: 'direct-posting',
    targetUrl: 'https://concorsi.minusio.ch/index.php?MasterId=g1_10615&id_item=10615&lng=1&node=617&rif=0c8a3fb56e',
    provenanceUrl: 'https://concorsi.minusio.ch/index.php?MasterId=g1_10615&id_item=10615&lng=1&node=617&rif=0c8a3fb56e',
  }),
  '62c70723-4780-4a22-b949-a178c7e714b9': Object.freeze({
    externalId: '62c70723-4780-4a22-b949-a178c7e714b9',
    noticePdfUrl: `${PDF_ORIGIN}/api/v1/publications/62c70723-4780-4a22-b949-a178c7e714b9/pdf`,
    deliveryMode: 'electronically',
    validThrough: '2027-01-04',
    expiresAt: '2027-01-04T23:59:59.999Z',
    kind: 'official-portal',
    targetUrl: 'https://egov.lugano.ch/it/services/3/candidatura-online',
    provenanceUrl: 'https://www.lugano.ch/la-mia-citta/amministrazione/albo-comunale/concorsi.html',
  }),
});

export function getFoglioOfficialApplicationEvidenceById(externalId) {
  const key = String(externalId || '').trim();
  return Object.prototype.hasOwnProperty.call(APPLICATION_EVIDENCE_BY_ID, key)
    ? APPLICATION_EVIDENCE_BY_ID[key]
    : null;
}

export function getFoglioOfficialApplicationEvidenceByTargetUrl(targetUrl) {
  const exactTarget = String(targetUrl || '').trim();
  if (!exactTarget) return null;
  return Object.values(APPLICATION_EVIDENCE_BY_ID)
    .find((evidence) => evidence.targetUrl === exactTarget) || null;
}

function asSourceDay(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    const date = new Date(`${raw}T00:00:00.000Z`);
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === raw ? raw : '';
  }
  const date = new Date(raw);
  return Number.isFinite(date.getTime()) ? date.toISOString().slice(0, 10) : '';
}

function isVerifiedHttpsUrl(rawUrl) {
  try {
    const url = new URL(String(rawUrl || '').trim());
    return url.protocol === 'https:' && !url.username && !url.password;
  } catch {
    return false;
  }
}

/**
 * Return only an exact, current match for the reviewed official evidence.
 * Identity, signed PDF, delivery mode and source deadline must all agree;
 * stale, changed or incomplete records fall back to the signed notice.
 */
export function resolveFoglioOfficialApplicationEvidence(job = {}, now = new Date()) {
  if (job.companyKey !== FOGLIO_UFFICIALE_TI_KEY) return null;

  const externalId = String(job.externalId || '').trim();
  const jobId = String(job.id || '').trim();
  const expectedJobId = `${FOGLIO_UFFICIALE_TI_KEY}-${externalId}`;
  if (!externalId || jobId !== expectedJobId) return null;

  const evidence = getFoglioOfficialApplicationEvidenceById(externalId);
  if (!evidence || String(job.url || '').trim() !== evidence.noticePdfUrl) return null;
  if (job.officialNoticeApplicationDelivery !== evidence.deliveryMode) return null;
  if (job.validThroughSource !== 'source') return null;

  const sourceValidThrough = asSourceDay(job.validThrough);
  const sourceDeadline = job.deadline ? asSourceDay(job.deadline) : sourceValidThrough;
  if (!sourceValidThrough || sourceValidThrough !== evidence.validThrough
    || sourceDeadline !== evidence.validThrough) return null;

  const currentTime = now instanceof Date ? now.getTime() : new Date(now).getTime();
  const expiresAt = Date.parse(evidence.expiresAt);
  if (!Number.isFinite(currentTime) || !Number.isFinite(expiresAt) || currentTime > expiresAt) return null;
  if (!isVerifiedHttpsUrl(evidence.targetUrl) || !isVerifiedHttpsUrl(evidence.provenanceUrl)) return null;

  return evidence;
}

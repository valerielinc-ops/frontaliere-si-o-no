export const SUPPORTING_DOCUMENT_ROLE = Object.freeze({
  HEALTH_QUESTIONNAIRE: 'health_questionnaire',
});

/** @typedef {typeof SUPPORTING_DOCUMENT_ROLE[keyof typeof SUPPORTING_DOCUMENT_ROLE]} SupportingDocumentRole */

const SUPPORTING_DOCUMENT_ROLES = Object.freeze([
  Object.freeze({
    role: SUPPORTING_DOCUMENT_ROLE.HEALTH_QUESTIONNAIRE,
    aliases: Object.freeze([
      'questionario sullo stato di salute',
      'questionario sanitario',
      'health questionnaire',
      'health status questionnaire',
      'medical questionnaire',
      'questionnaire de sante',
      'questionnaire sur l etat de sante',
      'fragebogen zum gesundheitszustand',
      'gesundheitsfragebogen',
    ]),
  }),
]);

function normalizedDocumentText(value) {
  return String(value || '')
    .normalize('NFKC')
    .replace(/\p{Cf}/gu, '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

/** @returns {SupportingDocumentRole | null} */
function exactRoleMatch(value) {
  const normalized = normalizedDocumentText(value);
  if (!normalized) return null;
  return SUPPORTING_DOCUMENT_ROLES.find((entry) => entry.aliases.includes(normalized))?.role || null;
}

/** @returns {SupportingDocumentRole | null} */
function filenameRoleMatch(value) {
  const normalized = normalizedDocumentText(value);
  if (!normalized) return null;

  const exact = exactRoleMatch(normalized);
  if (exact) return exact;

  // Employers often prefix a stable form identifier (for example MODRU01)
  // to the document title. Strip only that opaque identifier, then require
  // the remainder to be an exact known role; arbitrary words remain ambiguous.
  const withoutFormId = normalized.replace(/^[a-z]{2,}\d{1,4} /, '');
  return withoutFormId === normalized ? null : exactRoleMatch(withoutFormId);
}

function pdfFilename(href) {
  try {
    const filename = new URL(String(href || '')).pathname.split('/').pop() || '';
    return decodeURIComponent(filename.replace(/\.pdf$/i, ''));
  } catch {
    return '';
  }
}

/**
 * Classify a PDF as a known support document only when every available link
 * label and its filename independently identify the same role. Unknown,
 * incomplete or conflicting signals stay unclassified.
 * @returns {SupportingDocumentRole | null}
 */
export function supportingDocumentRole(link = {}, { pageUrl = '' } = {}) {
  let page;
  let document;
  try {
    page = new URL(String(pageUrl || ''));
    document = new URL(String(link.href || ''), page);
  } catch {
    return null;
  }
  if (page.protocol !== 'https:' || document.protocol !== 'https:'
    || page.username || page.password || document.username || document.password
    || page.origin !== document.origin || !/\.pdf$/i.test(document.pathname)) return null;

  const labels = [link.text, link.label, link.ariaLabel, link.title]
    .map((value) => String(value || '').trim())
    .filter(Boolean);
  if (!labels.length) return null;

  const labelRoles = labels.map(exactRoleMatch);
  if (labelRoles.some((role) => !role) || new Set(labelRoles).size !== 1) return null;

  const fileRole = filenameRoleMatch(pdfFilename(document.href));
  return fileRole && fileRole === labelRoles[0] ? fileRole : null;
}

/**
 * Requirement labels that identify a degree or graduation document without
 * relying on the model's separate kind classification. Ambiguous file text
 * still stays unknown in the browser classifier.
 */
const DEGREE_CERTIFICATE_LABELS = Object.freeze([
  'degree certificate', 'degree certificates', 'certificate of degree', 'certificates of degree',
  'degree diploma', 'degree diplomas', 'graduation certificate', 'graduation certificates',
  'academic degree', 'university degree', 'bachelor degree', 'bachelor degrees',
  'bachelors degree', 'bachelors degrees', 'bachelor s degree', 'bachelor s degrees',
  'master degree', 'master degrees', 'masters degree', 'masters degrees', 'master s degree', 'master s degrees',
  'laurea', 'lauree', 'laurea triennale', 'laurea magistrale', 'titolo universitario', 'titoli universitari',
  'diploma di laurea', 'diplomi di laurea', 'diploma universitario', 'diplomi universitari',
  'certificato di laurea', 'certificati di laurea', 'attestato di laurea', 'attestati di laurea',
  'attestazione di laurea', 'attestazioni di laurea', 'certificazione di laurea', 'certificazioni di laurea',
  'diplome universitaire', 'diplomes universitaires', 'diplome de licence', 'diplomes de licence',
  'diplome de master', 'diplomes de master',
  'attestation de diplome', 'attestations de diplome', 'certificat de diplome', 'certificats de diplome',
  'certificat de reussite', 'certificats de reussite',
  'hochschulabschluss', 'hochschulabschlusse', 'hochschulabschlusszeugnis', 'hochschulabschlusszeugnisse',
  'bachelorabschluss', 'masterabschluss', 'bachelorzeugnis', 'bachelorzeugnisse',
  'masterzeugnis', 'masterzeugnisse', 'abschlusszeugnis', 'abschlusszeugnisse',
  'diplomurkunde', 'diplomurkunden',
]);

function normalizeLabel(value) {
  return String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

export function isDegreeCertificateRequirement(label) {
  const normalized = normalizeLabel(label);
  if (normalized === 'degree' || normalized === 'degrees') return true;
  const padded = ` ${normalized} `;
  return DEGREE_CERTIFICATE_LABELS.some(phrase => padded.includes(` ${phrase} `));
}

const PHOTO_LABEL_TERM = '(?:photo|photograph|photographie|foto|fotografia)';
const IDENTITY_LABEL_TERM = '(?:id|identification|identity)';
const IDENTITY_DOCUMENT_PHOTO_LABEL = new RegExp([
  `\\b${PHOTO_LABEL_TERM} ${IDENTITY_LABEL_TERM}\\b`,
  `\\b${IDENTITY_LABEL_TERM} ${PHOTO_LABEL_TERM}\\b`,
  `\\b${PHOTO_LABEL_TERM}\\b(?:\\s+(?:of|for|the|a|an)){1,3}\\s+${IDENTITY_LABEL_TERM} (?:card|document)\\b`,
  `\\b${IDENTITY_LABEL_TERM} (?:card|document)\\b(?:\\s+\\w+){0,2}\\s+\\b${PHOTO_LABEL_TERM}\\b`,
].join('|'));

/** Labels for a candidate portrait, as opposed to a CV or another record. */
export function isPhotoRequirement(label, kind = null) {
  const normalized = normalizeLabel(label);
  if (normalized && IDENTITY_DOCUMENT_PHOTO_LABEL.test(normalized)) return false;
  if (kind === 'photo') return true;
  if (!normalized) return false;
  const padded = ` ${normalized} `;
  return [
    'foto', 'fotos', 'fotografia', 'fotografie', 'fototessera', 'fototessere',
    'fotografia tessera', 'fotografie tessera', 'foto tessera', 'foto tessere',
    'photo', 'photos', 'photograph', 'photographs', 'photographie', 'photographies',
    'portrait', 'portraits', 'headshot', 'headshots',
    'bewerbungsfoto', 'bewerbungsfotos', 'bewerbungsbild', 'bewerbungsbilder',
    'passfoto', 'passfotos', 'pasfoto', 'pasfotos', 'profilbild', 'profilbilder', 'profilfoto', 'profilfotos',
    'profielfoto', 'profielfotos', 'portretfoto', 'portretfotos', 'lichtbild', 'lichtbilder',
    'profile photo', 'profile photos', 'profile picture', 'profile pictures', 'passport photo', 'passport photos',
    'application photo', 'application photos',
    'photo identite', 'photo d identite', 'photographie identite', 'photographie d identite',
    'photos identite', 'photos d identite', 'photographies identite', 'photographies d identite',
    'photo de profil', 'photos de profil', 'photo profil', 'photos profil', 'photo de candidature',
    'foto de perfil', 'fotos de perfil', 'fotografia de perfil', 'foto carnet', 'foto de carnet',
  ].some(phrase => padded.includes(` ${phrase} `));
}

// Bare plurals of a posting's open list («attestati, certificati, ecc.»): they name no document in particular.
// A singular («il diploma») or any further word («certificati di lavoro», «diploma SUPSI») names one, and is not here.
const GENERIC_CERTIFICATE_WORDS = new Set([
  'attestati', 'attestazioni', 'certificati', 'certificazioni',
  'zertifikate', 'zertifikaten', 'bescheinigungen', 'nachweise', 'nachweisen', 'zeugnisse', 'zeugnissen',
  'attestations', 'certificats', 'certifications', 'certificates',
]);
const GENERIC_DIPLOMA_WORDS = new Set(['diplomi', 'diplome', 'diplomen', 'diplomes', 'diplomas']);
// Words around them that still name nothing.
const GENERIC_LABEL_FILLERS = new Set([
  'e', 'ed', 'o', 'i', 'gli', 'le', 'di', 'dei', 'degli', 'delle', 'tuoi', 'vostri', 'suoi', 'vari', 'eventuali', 'altri', 'altre', 'relativi', 'copia', 'copie', 'ecc',
  'und', 'oder', 'sowie', 'die', 'der', 'ihre', 'deine', 'weitere', 'sonstige', 'allfallige', 'entsprechende', 'kopie', 'kopien', 'von', 'usw',
  'et', 'ou', 'les', 'des', 'de', 'vos', 'tes', 'autres', 'divers', 'eventuels', 'copies',
  'and', 'or', 'the', 'of', 'your', 'any', 'other', 'relevant', 'copy', 'etc',
]);

/**
 * The family of a requested document its posting names only in general: 'certificate' (attestati, certificati,
 * Zertifikate, attestations…), 'diploma' (diplomi, Diplome, diplômes), or null for a document of its own.
 * The kind read with the label can only take it out of the family: «Zeugnisse» read as work references or school
 * reports are not certificates, and count as such only when they were read as certificates.
 */
export function genericDocumentFamily(label, kind = null) {
  const words = normalizeLabel(label).split(' ').filter(word => word && !GENERIC_LABEL_FILLERS.has(word));
  if (!words.length) return null;
  // «Diplôme» is the French singular, «Diplome» the German plural.
  if (words.includes('diplome') && /\u00f4/i.test(String(label).normalize('NFC'))) return null;
  if (words.every(word => GENERIC_DIPLOMA_WORDS.has(word))) {
    return ['diploma', 'certificate', 'other'].includes(kind) ? 'diploma' : null;
  }
  if (!words.every(word => GENERIC_CERTIFICATE_WORDS.has(word) || GENERIC_DIPLOMA_WORDS.has(word))) return null;
  if (kind === 'certificate') return 'certificate';
  return kind === 'other' && !words.some(word => word.startsWith('zeugnis')) ? 'certificate' : null;
}

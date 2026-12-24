const EMPLOYER_PLACEHOLDERS = new Set([
  'anonymous',
  'anonymous employer',
  'azienda',
  'azienda svizzera',
  'company',
  'confidential',
  'confidential company',
  'confidential employer',
  'confidential client',
  'company confidential',
  'company not specified',
  'datore di lavoro',
  'datore di lavoro svizzero',
  'employer',
  'employer not disclosed',
  'employer not specified',
  'n a',
  'no name',
  'no company',
  'no employer',
  'not available',
  'not disclosed',
  'not provided',
  'not specified',
  'not stated',
  'non disponibile',
  'non indicato',
  'non specificato',
  'nicht angegeben',
  'keine angabe',
  'unbekannt',
  'inconnu',
  'sconosciuto',
  'organization not specified',
  'private employer',
  'private company',
  'swiss employer',
  'tech company svizzera',
  'undisclosed',
  'undisclosed client',
  'undisclosed company',
  'undisclosed employer',
  'unknown',
  'unknown company',
  'unknown employer',
]);
const GENERIC_EMPLOYER_PLACEHOLDER_RE = /^(?:(?:anonymous|confidential|private|undisclosed|unknown|none|n a|no name|no (?:company|employer|client)(?: name)?|not (?:available|disclosed|known|provided|specified|stated))(?: (?:company|employer|client|organization|organisation|name))?|(?:company|employer|client|organization|organisation|name) (?:anonymous|confidential|private|undisclosed|unknown|not (?:available|disclosed|known|provided|specified|stated)))$/;

/**
 * True when the employer field names nobody: empty, or a placeholder like
 * «Confidential» or «Non specificato». Two such postings are not proof of the
 * same employer. No npm dependency: the crawler commit merge imports it.
 */
export function isUnknownEmployer(name) {
  const text = String(name ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ').trim();
  return !text || EMPLOYER_PLACEHOLDERS.has(text) || GENERIC_EMPLOYER_PLACEHOLDER_RE.test(text);
}

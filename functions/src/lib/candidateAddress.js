/**
 * The candidate's own address on the candidature domain (owner decision
 * 2026-12-17): `mario.rossi@…`, a homonym `mario.rossi2`, `mario.rossi3`…
 * Pure and without imports, so the format lives in one place and the Email
 * Worker (infra/cloudflare-email-worker/stop-reply-handler.js, which cannot
 * import it) mirrors the regex below; a test compares the two.
 */

/** Some portals accept 50 characters for the whole address: the local part stays short. */
export const CANDIDATE_LOCAL_PART_MAX = 17;
export const CANDIDATE_LOCAL_PART_RE = /^[a-z]+(?:-[a-z]+)*\.[a-z]+(?:-[a-z]+)*(?:[2-9]|[1-9][0-9]{1,2})?$/;
/** Highest homonym number tried before the random form takes over. */
export const CANDIDATE_MAX_HOMONYM = 99;

const GERMAN_LETTERS = { ä: 'ae', ö: 'oe', ü: 'ue', ß: 'ss' };
// A surname particle stays with the surname: "Maria De Luca" → maria.deluca.
const PARTICLES = new Set([
  'de', 'di', 'da', 'del', 'della', 'dello', 'dei', 'degli', 'delle', 'dal', 'dalla', 'dai', 'dalle',
  'van', 'von', 'der', 'den', 'ten', 'ter', 'te', 'zu', 'zur', 'zum', 'vom', 'am', 'im',
  'le', 'la', 'lo', 'les', 'du', 'des', 'el', 'al', 'bin', 'ben', 'dos', 'das', 'do', 'mac', 'mc',
]);

/** "Luigi D'Angelo-Müller" → ['luigi', 'dangelo-mueller']; letters and inner hyphens only. */
export function nameTokens(name) {
  return String(name || '')
    .toLowerCase()
    .replace(/[äöüß]/g, (letter) => GERMAN_LETTERS[letter])
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/['’`´]/g, '')
    .split(/[^a-z-]+/)
    .map((part) => part.replace(/-{2,}/g, '-').replace(/^-+|-+$/g, ''))
    .filter(Boolean);
}

/** First name and surname (its particles included), or null when the name does not read as two. */
function firstAndSurname(name) {
  const tokens = nameTokens(name);
  if (tokens.length < 2) return null;
  let start = tokens.length - 1;
  while (start > 1 && PARTICLES.has(tokens[start - 1])) start -= 1;
  return { first: tokens[0], surname: tokens.slice(start).join('') };
}

const trimEnd = (value) => value.replace(/-+$/, '');

/**
 * The local part for `name`, homonym number `n` (1 = none). Full name when it
 * fits, else initial + surname, else the surname cut to fit. '' when the name
 * does not give a first name and a surname: the caller keeps the random form.
 */
export function candidateLocalPart(name, n = 1) {
  const parts = firstAndSurname(name);
  if (!parts) return '';
  const suffix = n > 1 ? String(n) : '';
  const budget = CANDIDATE_LOCAL_PART_MAX - suffix.length;
  const initial = parts.first[0];
  let base = `${parts.first}.${parts.surname}`;
  if (base.length > budget) base = `${initial}.${parts.surname}`;
  if (base.length > budget) base = `${initial}.${trimEnd(parts.surname.slice(0, budget - 2))}`;
  const local = `${base}${suffix}`;
  return local.length <= CANDIDATE_LOCAL_PART_MAX && CANDIDATE_LOCAL_PART_RE.test(local) ? local : '';
}

export function isCandidateLocalPart(local) {
  const value = String(local || '');
  return value.length <= CANDIDATE_LOCAL_PART_MAX && CANDIDATE_LOCAL_PART_RE.test(value);
}

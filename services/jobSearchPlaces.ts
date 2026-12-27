/**
 * The canton named inside a job search typed in the board («elettromeccanico
 * Zurigo»). The names are the ones the static search pages recognise
 * (`clusterQueryTokens`): a canton is where the job has to be, never a word of
 * the job.
 */
import { classifyClusterToken, splitClusterTokens } from '../build-plugins/shared/clusterQueryTokens';
import { buildStemmedHaystack, normalizeSearchText, stemSearchToken } from './textUtils';

export interface QueryPlace {
  /** Canton codes the query names. */
  readonly cantons: readonly string[];
  /** Stemmed words of the query that are not the place. */
  readonly roleTokens: readonly string[];
  /** Stemmed words of the place. */
  readonly placeTokens: readonly string[];
  /** Whether the job is in the named place (or is from an employer carrying its name). */
  includes(job: { canton?: string | null; addressLocality?: string; location?: string; company?: string }): boolean;
}

// Words that only tie the place to the role, beyond the connectives of the shared list.
const TIES = new Set(['a', 'ad', 'at', 'zu', 'near', 'vicino', 'zona', 'region', 'regione']);

/** Null when the query names no canton, or nothing but the canton. */
export function parseQueryPlace(query: string): QueryPlace | null {
  const words = normalizeSearchText(query).split(' ').filter(Boolean);
  const { content, cantonCodes } = splitClusterTokens(words);
  if (cantonCodes.length === 0) return null;
  const roleTokens = content.filter((word) => !TIES.has(word)).map(stemSearchToken);
  if (roleTokens.length === 0) return null;
  const placeTokens = words
    .filter((word) => {
      if (content.includes(word) || TIES.has(word)) return false;
      const kind = classifyClusterToken(word)?.kind;
      // «san» of «san gallo» is classified on its own as nothing.
      return kind === 'canton' || (kind === undefined && word.length > 2);
    })
    .map(stemSearchToken);
  const cantons = new Set(cantonCodes);
  return {
    cantons: cantonCodes,
    roleTokens,
    placeTokens,
    includes(job) {
      if (cantons.has(String(job.canton || '').toUpperCase())) return true;
      const named = buildStemmedHaystack(`${job.addressLocality || ''} ${job.location || ''} ${job.company || ''}`);
      return placeTokens.length > 0 && placeTokens.every((token) => named.includes(` ${token} `));
    },
  };
}

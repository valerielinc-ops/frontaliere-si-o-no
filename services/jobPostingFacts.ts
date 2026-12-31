/**
 * Facts a posting states unambiguously: workload, required languages, years of
 * experience. Anything doubtful is left out.
 */
import type { Locale } from '@/services/i18n';

export interface JobPostingFacts {
  /** «80%» or «60-80%». */
  readonly workload: string | null;
  readonly languages: ReadonlyArray<{ readonly code: LanguageCode; readonly level: string }>;
  readonly experienceYears: number | null;
}

type LanguageCode = 'it' | 'de' | 'fr' | 'en';

const LANGUAGE_LABELS: Record<LanguageCode, Record<Locale, string>> = {
  it: { it: 'Italiano', en: 'Italian', de: 'Italienisch', fr: 'Italien' },
  de: { it: 'Tedesco', en: 'German', de: 'Deutsch', fr: 'Allemand' },
  fr: { it: 'Francese', en: 'French', de: 'Französisch', fr: 'Français' },
  en: { it: 'Inglese', en: 'English', de: 'Englisch', fr: 'Anglais' },
};

const LANGUAGE_NAMES: ReadonlyArray<readonly [LanguageCode, string]> = [
  ['it', 'italiano|italienisch(?:kenntnisse)?|italien|italian'],
  ['de', 'tedesco|deutsch(?:kenntnisse)?|allemand|german'],
  ['fr', 'francese|französisch(?:kenntnisse)?|français|french'],
  ['en', 'inglese|englisch(?:kenntnisse)?|anglais|english'],
];

const NICE_TO_HAVE = /vantaggio|preferenzial|gradit|apprezzat|plus|von vorteil|wünschenswert|idealerweise|atout|souhait|advantage|nice to have|preferred|desirable|beneficial/i;

const EXPERIENCE = [
  /(?:almeno|minimo)\s+(\d{1,2})\s+anni\s+di\s+esperienza/gi,
  /(?:mindestens|min\.)\s+(\d{1,2})\s+jahre\s+(?:\S+\s+){0,2}?\S*erfahrung/gi,
  /(?:at least|minimum(?: of)?)\s+(\d{1,2})\s+years['’]?\s+(?:of\s+)?(?:\S+\s+){0,2}?experience/gi,
  /(?:au moins|minimum)\s+(\d{1,2})\s+ans\s+d['’]expérience/gi,
];

function statedWorkload(title: string, min?: number, max?: number): string | null {
  const range = min && max ? [min, max] : null;
  const written = range ? null : title.match(/(?:^|[^\d.,])(\d{2,3})\s*%?\s*(?:[-–—]\s*(\d{2,3})\s*)?%/);
  const [low, high] = range ?? (written ? [Number(written[1]), Number(written[2] || written[1])] : [0, 0]);
  if (low < 10 || high > 100 || low > high) return null;
  return low === high ? `${low}%` : `${low}-${high}%`;
}

function statedLanguages(text: string): JobPostingFacts['languages'] {
  // One requirement per line or sentence, so a «plus» nearby is not borrowed.
  const clauses = text.split(/[\n;•·]|\.(?=\s)/).filter((clause) => !NICE_TO_HAVE.test(clause));
  const found: Array<{ code: LanguageCode; level: string }> = [];
  for (const [code, names] of LANGUAGE_NAMES) {
    // Name then level, with only a few connecting words between them.
    const pattern = new RegExp(`(?:^|[^\\p{L}])(?:${names})(?![\\p{L}])[\\s:(–-]{0,4}(?:(?:livello|niveau|level|mind\\.|mindestens|min\\.|almeno)\\s+){0,2}([ABC][12])(?![\\p{L}\\d])`, 'iu');
    const level = clauses.map((clause) => clause.match(pattern)?.[1]).find(Boolean);
    if (level) found.push({ code, level: level.toUpperCase() });
  }
  return found;
}

function statedExperience(text: string): number | null {
  const years = new Set(EXPERIENCE.flatMap((pattern) => [...text.matchAll(pattern)].map((match) => Number(match[1]))));
  if (years.size !== 1) return null;
  const [value] = [...years];
  return value >= 1 && value <= 20 ? value : null;
}

/** Language names as a posting writes them, adjectives included («lingua tedesca»). */
const ASKED_LANGUAGE_NAMES: ReadonlyArray<readonly [LanguageCode, string]> = [
  ['it', "italian[oae]|italienisch(?:kenntnisse)?|italienische[nrs]?(?=\\s+sprach)|italien(?:ne)?(?!\\p{L})|italian"],
  ['de', 'tedesc(?:o|a|he)|deutsch(?:kenntnisse)?|deutsche[nrs]?(?=\\s+sprach)|allemande?|german'],
  ['fr', 'frances[ei]|französisch(?:kenntnisse)?|französische[nrs]?(?=\\s+sprach)|française?|french'],
  ['en', 'ingles[ei]|englisch(?:kenntnisse)?|englische[nrs]?(?=\\s+sprach)|anglaise?|english'],
];
const ASKED_LANGUAGE_PATTERNS = ASKED_LANGUAGE_NAMES.map(([code, names]) => (
  [code, new RegExp(`(?:^|[^\\p{L}])(?:${names})(?!\\p{L})`, 'iu')] as const
));
const ANY_LANGUAGE = ASKED_LANGUAGE_NAMES.map(([, names]) => names).join('|');
/** What turns the name into a skill asked of the candidate. */
const LANGUAGE_SKILL = /conoscenz|padronanz|competenz|fluent|fluid|\bparl(?:i|are|ato|ata)\b|scritt[oa]|\blingu|madrelingua|comunic|esprim|kenntnis|beherrsch|flie(?:ss|ß)end|sprach|sprech|verhandlungssicher|stilsicher|wort und schrift|connaissance|ma[iî]trise|courant|langue|parlée?|écrite?|bilingu|knowledge|fluen|proficien|command of|spoken|written|language|speak|communicat|communiqu|\b[ABC][12]\b/i;
/** «German market», «cucina italiana»: the adjective of something else. */
const NOT_A_LANGUAGE = new RegExp(
  `(?:cucina|lavoro|mercat[oi]|diritto|legislazione|client[ei]|gruppo|svizzera|cuisine|marchés?|droit|clientèle|suisse)\\s+(?:${ANY_LANGUAGE})(?!\\p{L})`
  + `|(?:${ANY_LANGUAGE})(?:-speaking|\\s+(?:cuisine|markets?|law|customers?|clients?|company|team)(?!\\p{L}))`,
  'iu',
);
/** Not a requirement, or one that depends: with these the languages of the clause are left out. */
const OPTIONAL_LANGUAGE = new RegExp(`${NICE_TO_HAVE.source}|\\butil[ei]\\b|\\butiles?\\b|desiderabil|preferibil|idealmente|un bene\\b|costituisc|a seconda|je nach|selon|depending|idealement|idéalement|ideally|preferably|preferential|préférentiel|bevorzugt|assets?\\b|hilfreich`, 'i');
/** «…, idealmente anche francese»: speaks only for what follows it. */
const OPTIONAL_FROM_HERE = /^\s*(?:(?:e|und|et|and)\s+)?(?:idealmente|preferibilmente|idealerweise|idéalement|ideally|preferably)/i;
const LANGUAGE_ALTERNATIVE = new RegExp(`(?:${ANY_LANGUAGE})-?\\s*(?:\\([^)]*\\)\\s*)?(?:o|oppure|e/o|oder|und/oder|bzw\\.|ou|et/ou|or|and/or|/)\\s*(?:(?:in|di|del|dell['’]|du|de\\s+l['’]|le|l['’]|en)\\s*)?(?:${ANY_LANGUAGE})(?!\\p{L})`, 'iu');

/**
 * The languages the posting asks for, with the level only when it is written:
 * «Buona conoscenza del tedesco» counts, «tedesco o francese» and «l'inglese è
 * un vantaggio» do not.
 */
export function extractAskedLanguages(description: string): ReadonlyArray<{ readonly code: LanguageCode; readonly level: string | null }> {
  const asked = new Map<LanguageCode, string | null>();
  for (const clause of String(description || '').split(/[\n;•·*]|\.(?=\s|$)/)) {
    if (!LANGUAGE_SKILL.test(clause) || LANGUAGE_ALTERNATIVE.test(clause)) continue;
    const parts = clause.split(',').filter((part) => !OPTIONAL_FROM_HERE.test(part));
    // «Inglese, francese e tedesco di vantaggio»: the last part speaks for the list, unless it is a sentence of its own.
    if (parts.some((part) => OPTIONAL_LANGUAGE.test(part) && (!LANGUAGE_SKILL.test(part) || /:/.test(part)))) continue;
    const levels = new Map(statedLanguages(parts.join(',')).map(({ code, level }) => [code, level]));
    let listing = false;
    for (const part of parts) {
      if (OPTIONAL_LANGUAGE.test(part) || NOT_A_LANGUAGE.test(part)) { listing = false; continue; }
      const codes = ASKED_LANGUAGE_PATTERNS.filter(([, pattern]) => pattern.test(part)).map(([code]) => code);
      // A bare name goes with the skill named just before it: «lingue: tedesco, francese».
      listing = LANGUAGE_SKILL.test(part) || (listing && codes.length > 0);
      if (listing) codes.forEach((code) => asked.set(code, asked.get(code) ?? levels.get(code) ?? null));
    }
  }
  return LANGUAGE_NAMES.filter(([code]) => asked.has(code)).map(([code]) => ({ code, level: asked.get(code) ?? null }));
}

export function extractJobPostingFacts(job: {
  readonly title?: string;
  readonly description?: string;
  readonly pensumMin?: number;
  readonly pensumMax?: number;
}): JobPostingFacts {
  const description = String(job.description || '');
  return {
    workload: statedWorkload(String(job.title || ''), job.pensumMin, job.pensumMax),
    languages: statedLanguages(description),
    experienceYears: statedExperience(description),
  };
}

export function jobLanguageLabel(code: LanguageCode, locale: Locale): string {
  return LANGUAGE_LABELS[code][locale] ?? LANGUAGE_LABELS[code].it;
}

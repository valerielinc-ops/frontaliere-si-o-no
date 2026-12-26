/**
 * Facts a posting states unambiguously: workload, required languages with a
 * level, years of experience. Anything doubtful is left out.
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

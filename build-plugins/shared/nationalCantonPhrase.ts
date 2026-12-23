/**
 * "Canton of Switzerland" does not exist.
 *
 * The expired-job pages interpolate one place label into sentences written for
 * a canton ("In the Canton of ${label}, withholding tax…"). When the ad has no
 * resolvable canton the label is the national one (`AGGREGATE_KEY`), and the
 * reader saw "How do I get a G permit to work in the Canton of Switzerland?",
 * "Im Kanton Schweiz", "au Canton du Suisse". Every sentence of that body goes
 * through this one rewrite, so a new sentence cannot reintroduce the phrase.
 *
 * Pure string work; a body whose label is a real canton is returned untouched.
 */
type PhraseLocale = 'it' | 'en' | 'de' | 'fr';

const NATIONAL_LABEL: Record<PhraseLocale, string> = {
  it: 'Svizzera',
  en: 'Switzerland',
  de: 'Schweiz',
  fr: 'Suisse',
};

/** Ordered: the longer phrase (article + "Canton") before the bare one. */
const RULES: Record<PhraseLocale, ReadonlyArray<readonly [RegExp, string]>> = {
  it: [
    [/\bdel Cantone? Svizzera\b/g, 'della Svizzera'],
    [/\bal Cantone? Svizzera\b/g, 'alla Svizzera'],
    [/\bnel Cantone? Svizzera\b/g, 'in Svizzera'],
    [/\bNel Cantone? Svizzera\b/g, 'In Svizzera'],
    [/\bil Cantone? Svizzera\b/g, 'la Svizzera'],
    [/\bIl Cantone? Svizzera\b/g, 'La Svizzera'],
    [/\bCantone? Svizzera\b/g, 'Svizzera'],
  ],
  en: [[/\b(?:[Tt]he )?Canton of Switzerland\b/g, 'Switzerland']],
  de: [
    [/\bIm (?:Kanton )?Schweiz\b/g, 'In der Schweiz'],
    [/\bim (?:Kanton )?Schweiz\b/g, 'in der Schweiz'],
    [/\bDer Kanton Schweiz\b/g, 'Die Schweiz'],
    [/\b(?:der|den) Kanton Schweiz\b/g, 'die Schweiz'],
    [/\bdes Kantons Schweiz\b/g, 'der Schweiz'],
    [/\bKanton Schweiz\b/g, 'Schweiz'],
  ],
  fr: [
    [/\bDans le [Cc]anton (?:du|de) Suisse\b/g, 'En Suisse'],
    [/\bdans le [Cc]anton (?:du|de) Suisse\b/g, 'en Suisse'],
    [/\bau (?:[Cc]anton (?:du|de) )?Suisse\b/g, 'en Suisse'],
    [/\bLe [Cc]anton (?:du|de) Suisse\b/g, 'La Suisse'],
    [/\ble [Cc]anton (?:du|de) Suisse\b/g, 'la Suisse'],
    [/\b[Cc]anton (?:du|de) Suisse\b/g, 'Suisse'],
  ],
};

export function normalizeNationalCantonPhrases(
  html: string,
  locale: PhraseLocale,
  placeLabel: string,
): string {
  if (placeLabel !== NATIONAL_LABEL[locale]) return html;
  let out = html;
  for (const [pattern, replacement] of RULES[locale]) out = out.replace(pattern, replacement);
  return out;
}

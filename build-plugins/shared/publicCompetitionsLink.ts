/**
 * The one page that answers «concorsi pubblici Ticino»
 * (/concorsi-pubblici-lugano/ and its translations). The other pages matching
 * the same search link to it with this anchor.
 */
import { buildCareerLandingPath } from '../careerLandingsData';

type Locale = 'it' | 'en' | 'de' | 'fr';

const LABEL: Record<Locale, string> = {
  it: 'Concorsi pubblici Ticino',
  en: 'Public competitions in Ticino',
  de: 'Öffentliche Stellen im Tessin',
  fr: 'Concours publics au Tessin',
};

export function publicCompetitionsLink(locale: Locale): { href: string; label: string } {
  return { href: buildCareerLandingPath(locale, 'concorsi-pubblici-lugano'), label: LABEL[locale] };
}

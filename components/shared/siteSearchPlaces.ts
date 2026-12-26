/**
 * Pages the search offers that are not tabs of the app: the "today" page of each
 * border crossing and the static guides. Loaded only when the search opens.
 */
import { borderCrossings } from '@/data/borderCrossings';
import { slugifyCrossingName } from '@/services/borderCrossingSlug';
import { BORDER_WAIT_SECTION_BY_LOCALE, buildBorderWaitTodayPath } from '@/scripts/lib/borderWaitSections.mjs';
import type { Locale } from '@/services/i18n';

export interface SearchPlace {
  id: string;
  title: string;
  description: string;
  href: string;
  keywords: string[];
  kind: 'place' | 'guide';
}

const HUB_TITLE: Record<Locale, string> = {
  it: 'Valichi e dogane: attese di oggi',
  en: 'Border crossings: waiting times today',
  de: 'Grenzübergänge: Wartezeiten heute',
  fr: 'Postes frontière : temps d’attente du jour',
};

const CROSSING_COPY: Record<Locale, { label: string; description: string; keywords: string[] }> = {
  it: { label: 'Valico', description: 'Attesa al valico oggi, orari e webcam', keywords: ['valico', 'dogana', 'frontiera', 'attesa', 'coda', 'traffico'] },
  en: { label: 'Border crossing', description: 'Waiting time today, opening hours and webcam', keywords: ['border crossing', 'customs', 'waiting time', 'queue', 'traffic'] },
  de: { label: 'Grenzübergang', description: 'Wartezeit heute, Öffnungszeiten und Webcam', keywords: ['Grenzübergang', 'Zoll', 'Grenze', 'Wartezeit', 'Stau'] },
  fr: { label: 'Poste frontière', description: 'Temps d’attente aujourd’hui, horaires et webcam', keywords: ['poste frontière', 'douane', 'frontière', 'attente', 'trafic'] },
};

export function searchPlaces(locale: Locale): SearchPlace[] {
  const copy = CROSSING_COPY[locale];
  const places: SearchPlace[] = borderCrossings.map((crossing) => {
    const slug = slugifyCrossingName(crossing.name);
    return {
      id: `crossing-${slug}`,
      title: `${copy.label} ${crossing.name}`,
      description: copy.description,
      href: buildBorderWaitTodayPath(locale, slug),
      keywords: copy.keywords,
      kind: 'place',
    };
  });
  // The overview of all crossings, ahead of any single one.
  places.unshift({
    id: 'crossings-hub',
    title: HUB_TITLE[locale],
    description: copy.description,
    href: `${locale === 'it' ? '' : `/${locale}`}/${BORDER_WAIT_SECTION_BY_LOCALE[locale]}/`,
    keywords: copy.keywords,
    kind: 'guide',
  });
  // This guide is published in Italian only.
  if (locale === 'it') {
    places.push({
      id: 'guide-lamal-option',
      title: 'LAMal per frontalieri: il diritto d’opzione',
      description: 'Come scegliere tra cassa malati LAMal e Servizio sanitario italiano, e entro quando',
      href: '/guida-frontaliere/lamal-frontalieri/',
      keywords: ['diritto d’opzione', 'cassa malati', 'lamal', 'ssn', 'assicurazione sanitaria'],
      kind: 'guide',
    });
  }
  return places;
}

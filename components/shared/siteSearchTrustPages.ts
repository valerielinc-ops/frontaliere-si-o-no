/**
 * «Who is behind the site» pages for the header search. The footer links them
 * but the search index had none: «chi siamo» answered with the contact form.
 */
import type { Locale } from '@/services/i18n';
import type { RankableEntry } from './siteSearchRanking';

type TrustTab = 'chi-siamo' | 'metodologia' | 'correzioni';

const COPY: Record<TrustTab, Record<Locale, [title: string, description: string]>> = {
  'chi-siamo': {
    it: ['Chi siamo', 'Chi scrive e gestisce Frontaliere Ticino'],
    en: ['About us', 'Who writes and runs Frontaliere Ticino'],
    de: ['Über uns', 'Wer Frontaliere Ticino schreibt und betreibt'],
    fr: ['Qui sommes-nous', 'Qui rédige et gère Frontaliere Ticino'],
  },
  metodologia: {
    it: ['Metodologia', 'Fonti e criteri di calcoli e articoli'],
    en: ['Methodology', 'Sources and criteria behind calculations and articles'],
    de: ['Methodik', 'Quellen und Kriterien für Berechnungen und Artikel'],
    fr: ['Méthodologie', 'Sources et critères des calculs et des articles'],
  },
  correzioni: {
    it: ['Correzioni', 'Come segnaliamo e correggiamo gli errori'],
    en: ['Corrections', 'How errors are reported and corrected'],
    de: ['Korrekturen', 'Wie wir Fehler melden und berichtigen'],
    fr: ['Corrections', 'Comment les erreurs sont signalées et corrigées'],
  },
};

const KEYWORDS: Record<TrustTab, string[]> = {
  'chi-siamo': ['chi siamo', 'redazione', 'about us', 'editorial team', 'über uns', 'redaktion', 'qui sommes-nous', 'rédaction', 'à propos'],
  metodologia: ['metodologia', 'fonti', 'methodology', 'sources', 'methodik', 'quellen', 'méthodologie'],
  correzioni: ['correzioni', 'errori', 'corrections', 'errors', 'korrekturen', 'fehler', 'erreurs'],
};

export function trustPageSearchEntries(locale: Locale): Array<RankableEntry & { tab: TrustTab }> {
  return (Object.keys(COPY) as TrustTab[]).map((tab) => {
    const [title, description] = COPY[tab][locale];
    return { id: tab, tab, title, description, section: title, keywords: KEYWORDS[tab] };
  });
}

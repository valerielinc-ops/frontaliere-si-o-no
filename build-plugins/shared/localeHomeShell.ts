/**
 * Language of the /en/, /de/ and /fr/ home pages.
 *
 * Those three pages mirror the built Italian root, so they inherited its
 * loading shell (menu, calculator heading, link hub, prose) and the comparisons
 * call-out in Italian, with some thirty links to Italian pages. This module
 * rewrites both in the language of the page. A link whose page has no
 * equivalent in that language is removed, never left pointing at Italian.
 *
 * The equivalents below are the `hreflang` alternates the Italian pages declare;
 * tests/build-plugins/localeHomeShell.test.ts checks them against the route
 * tables that produce those alternates.
 */
import { buildCareerLandingPath, CAREER_LANDING_IDS, schoolCompetitionsLink, type CareerLandingId } from '../careerLandingsData';
import { buildComparisonsHubPath } from '../comparisonsHubData';
import { SECTION_LEGACY_TI_PATH } from './cantonSection';
import { headlineYear, withYear } from '../../services/seo/tariffYearTitle';

export type ShellLocale = 'en' | 'de' | 'fr';

type Localized = Record<ShellLocale, string>;
const HEADLINE_YEAR = headlineYear();

/** Italian path linked by the shell → the same page in each other language. */
export const SHELL_LINK_EQUIVALENTS: Readonly<Record<string, Localized>> = {
  '/calcola-stipendio/': { en: '/en/calculate-salary/', de: '/de/gehalt-berechnen/', fr: '/fr/calculer-salaire/' },
  '/calcola-stipendio/cosa-cambia-se/': { en: '/en/calculate-salary/what-if-scenarios/', de: '/de/gehalt-berechnen/was-waere-wenn/', fr: '/fr/calculer-salaire/scenarios-hypothetiques/' },
  '/calcola-stipendio/simula-busta-paga/': { en: '/en/calculate-salary/estimate-payslip/', de: '/de/gehalt-berechnen/lohnabrechnung-simulieren/', fr: '/fr/calculer-salaire/simuler-fiche-de-paie/' },
  '/calcola-stipendio/confronta-retribuzione-ral/': { en: '/en/calculate-salary/compare-gross-salary/', de: '/de/gehalt-berechnen/bruttogehalt-vergleichen/', fr: '/fr/calculer-salaire/comparer-salaire-brut/' },
  '/calcola-stipendio/simula-cambio-residenza/': { en: '/en/calculate-salary/simulate-residency-change/', de: '/de/gehalt-berechnen/wohnsitzwechsel-simulieren/', fr: '/fr/calculer-salaire/simuler-changement-residence/' },
  [SECTION_LEGACY_TI_PATH.it]: { en: SECTION_LEGACY_TI_PATH.en, de: SECTION_LEGACY_TI_PATH.de, fr: SECTION_LEGACY_TI_PATH.fr },
  '/compara-servizi/': { en: '/en/service-comparison/', de: '/de/service-vergleich/', fr: '/fr/comparaison-services/' },
  '/compara-servizi/cambio-franco-euro/': { en: '/en/service-comparison/chf-eur-exchange-rate/', de: '/de/service-vergleich/chf-eur-wechselkurs/', fr: '/fr/comparaison-services/taux-change-chf-eur/' },
  '/compara-servizi/confronta-banche/': { en: '/en/service-comparison/compare-banks/', de: '/de/service-vergleich/banken-vergleichen/', fr: '/fr/comparaison-services/comparer-banques/' },
  '/compara-servizi/confronta-casse-malati/': { en: '/en/service-comparison/compare-health-insurance/', de: '/de/service-vergleich/krankenkassen-vergleichen/', fr: '/fr/comparaison-services/comparer-caisses-maladie/' },
  '/compara-servizi/confronta-offerte-lavoro/': { en: '/en/service-comparison/compare-job-offers/', de: '/de/service-vergleich/stellenangebote-vergleichen/', fr: '/fr/comparaison-services/comparer-offres-emploi/' },
  '/compara-servizi/costo-della-vita/': { en: '/en/service-comparison/cost-of-living/', de: '/de/service-vergleich/lebenshaltungskosten/', fr: '/fr/comparaison-services/cout-de-la-vie/' },
  '/domande-frequenti-frontalieri/': { en: '/en/frequently-asked-questions/', de: '/de/haeufige-fragen/', fr: '/fr/questions-frequentes/' },
  '/eventi/': { en: '/en/events/', de: '/de/veranstaltungen/', fr: '/fr/evenements/' },
  '/eventi/ticino/': { en: '/en/events/ticino/', de: '/de/veranstaltungen/tessin/', fr: '/fr/evenements/tessin/' },
  '/frontaliere/': { en: '/en/cross-border-worker/', de: '/de/grenzgaenger/', fr: '/fr/frontalier/' },
  '/guida-frontaliere/': { en: '/en/cross-border-guide/', de: '/de/grenzgaenger-ratgeber/', fr: '/fr/guide-frontalier/' },
  '/guida-frontaliere/confronta-permesso-g-vs-b/': { en: '/en/cross-border-guide/compare-permit-g-vs-b/', de: '/de/grenzgaenger-ratgeber/bewilligung-g-vs-b/', fr: '/fr/guide-frontalier/comparer-permis-g-vs-b/' },
  '/guida-frontaliere/permessi-di-lavoro/': { en: '/en/cross-border-guide/work-permits-guide/', de: '/de/grenzgaenger-ratgeber/arbeitsbewilligungen/', fr: '/fr/guide-frontalier/permis-de-travail/' },
  '/guida-frontaliere/primo-giorno-lavoro/': { en: '/en/cross-border-guide/first-day-at-work/', de: '/de/grenzgaenger-ratgeber/erster-arbeitstag/', fr: '/fr/guide-frontalier/premier-jour-travail/' },
  '/statistiche/': { en: '/en/statistics/', de: '/de/statistiken/', fr: '/fr/statistiques/' },
  '/tasse-e-pensione/': { en: '/en/taxes-and-pension/', de: '/de/steuern-und-vorsorge/', fr: '/fr/impots-et-retraite/' },
  '/tasse-e-pensione/calcola-previdenza/': { en: '/en/taxes-and-pension/calculate-retirement/', de: '/de/steuern-und-vorsorge/rente-berechnen/', fr: '/fr/impots-et-retraite/calculer-pension/' },
  '/tasse-e-pensione/dichiarazione-redditi/': { en: '/en/taxes-and-pension/tax-return-guide/', de: '/de/steuern-und-vorsorge/steuererklaerung/', fr: '/fr/impots-et-retraite/declaration-revenus/' },
  '/tasse-e-pensione/ristorni-fiscali/': { en: '/en/taxes-and-pension/tax-refunds/', de: '/de/steuern-und-vorsorge/steuerrueckerstattung/', fr: '/fr/impots-et-retraite/ristornes-fiscaux/' },
  '/tasse-e-pensione/scadenze-fiscali/': { en: '/en/taxes-and-pension/tax-deadlines/', de: '/de/steuern-und-vorsorge/steuerfristen/', fr: '/fr/impots-et-retraite/echeances-fiscales/' },
  '/tasse-e-pensione/simula-terzo-pilastro/': { en: '/en/taxes-and-pension/simulate-third-pillar/', de: '/de/steuern-und-vorsorge/dritte-saeule-simulieren/', fr: '/fr/impots-et-retraite/simuler-troisieme-pilier/' },
  '/vivere-in-ticino/': { en: '/en/living-in-ticino/', de: '/de/leben-im-tessin/', fr: '/fr/vivre-au-tessin/' },
  '/vivere-in-ticino/comuni-di-frontiera/': { en: '/en/living-in-ticino/border-municipalities/', de: '/de/leben-im-tessin/grenzgemeinden/', fr: '/fr/vivre-au-tessin/communes-frontiere/' },
  '/vivere-in-ticino/trasporti-frontalieri/': { en: '/en/living-in-ticino/cross-border-transport/', de: '/de/leben-im-tessin/grenzpendler-verkehr/', fr: '/fr/vivre-au-tessin/transports-frontaliers/' },
};

/** Italian shell string (whitespace collapsed) → translation, as HTML text. */
export const SHELL_TEXT: Readonly<Record<string, Localized>> = {
  'Vai al contenuto principale': { en: 'Skip to main content', de: 'Zum Hauptinhalt springen', fr: 'Aller au contenu principal' },
  'Analisi Fiscale 2026': {
    en: withYear('Tax Analysis 2026', HEADLINE_YEAR),
    de: withYear('Steueranalyse 2026', HEADLINE_YEAR),
    fr: withYear('Analyse fiscale 2026', HEADLINE_YEAR),
  },
  // Menu: same words as the React header (`nav.*`).
  'Lavoro': { en: 'Jobs', de: 'Jobs', fr: 'Emploi' },
  'Calcolatore stipendio': { en: 'Calculator', de: 'Rechner', fr: 'Calculateur' },
  'Confronti servizi': { en: 'Comparisons', de: 'Vergleiche', fr: 'Comparaisons' },
  'Fisco e pensione': { en: 'Tax &amp; Pension', de: 'Steuer &amp; Vorsorge', fr: 'Fiscal &amp; Prévoyance' },
  'Guida frontaliere': { en: 'Practical Guide', de: 'Praxis-Leitfaden', fr: 'Guide Pratique' },
  'Statistiche': { en: 'Statistics', de: 'Statistiken', fr: 'Statistiques' },
  'Calcola': { en: 'Calc', de: 'Rechner', fr: 'Calcul' },
  'Confronti': { en: 'Compare', de: 'Vergleich', fr: 'Comparer' },
  'Fisco': { en: 'Tax', de: 'Steuer', fr: 'Fiscal' },
  'Guida': { en: 'Guide', de: 'Guide', fr: 'Guide' },
  'Vita': { en: 'Life', de: 'Alltag', fr: 'Vie' },
  // Calculator placeholder.
  'Calcola Stipendio Netto Frontaliere': { en: 'Cross-Border Net Salary Calculator', de: 'Nettolohn für Grenzgänger berechnen', fr: 'Calculer le salaire net frontalier' },
  'Svizzera–Italia (Ticino)': { en: 'Switzerland–Italy (Ticino)', de: 'Schweiz–Italien (Tessin)', fr: 'Suisse–Italie (Tessin)' },
  'Simulatore reddito netto, costo della vita e guida completa per frontalieri Italia-Svizzera': {
    en: 'Net income simulator, cost of living and a complete guide for Italy–Switzerland cross-border workers',
    de: 'Nettoeinkommen-Rechner, Lebenshaltungskosten und ein vollständiger Ratgeber für Grenzgänger zwischen Italien und der Schweiz',
    fr: 'Simulateur de revenu net, coût de la vie et guide complet pour les frontaliers Italie–Suisse',
  },
  // Link hub.
  'Strumenti per Frontalieri Svizzera-Italia': { en: 'Tools for Switzerland–Italy cross-border workers', de: 'Werkzeuge für Grenzgänger zwischen der Schweiz und Italien', fr: 'Outils pour les frontaliers Suisse–Italie' },
  'Calcolatori': { en: 'Calculators', de: 'Rechner', fr: 'Calculateurs' },
  'Calcola Stipendio Netto': { en: 'Calculate net salary', de: 'Nettolohn berechnen', fr: 'Calculer le salaire net' },
  'Simulatore What-If': { en: 'What-if simulator', de: 'Was-wäre-wenn-Rechner', fr: 'Simulateur de scénarios' },
  'Simula Busta Paga': { en: 'Estimate a payslip', de: 'Lohnabrechnung simulieren', fr: 'Simuler une fiche de paie' },
  'Confronta RAL': { en: 'Compare gross salaries', de: 'Bruttolöhne vergleichen', fr: 'Comparer les salaires bruts' },
  'Simulatore Residenza': { en: 'Residency change simulator', de: 'Wohnsitzwechsel simulieren', fr: 'Simuler un changement de résidence' },
  'Confronta Servizi': { en: 'Compare services', de: 'Dienste vergleichen', fr: 'Comparer les services' },
  'Cambio Franco-Euro': { en: 'Franc–euro exchange rate', de: 'Wechselkurs Franken–Euro', fr: 'Taux de change franc–euro' },
  'Confronta Banche': { en: 'Compare banks', de: 'Banken vergleichen', fr: 'Comparer les banques' },
  'Confronta Casse Malati': { en: 'Compare health insurers', de: 'Krankenkassen vergleichen', fr: 'Comparer les caisses maladie' },
  'Costo della Vita': { en: 'Cost of living', de: 'Lebenshaltungskosten', fr: 'Coût de la vie' },
  'Confronta Offerte Lavoro': { en: 'Compare job offers', de: 'Stellenangebote vergleichen', fr: 'Comparer des offres d’emploi' },
  'Fisco e Pensione': { en: 'Tax and pension', de: 'Steuern und Vorsorge', fr: 'Impôts et retraite' },
  'Dichiarazione dei Redditi': { en: 'Tax return', de: 'Steuererklärung', fr: 'Déclaration de revenus' },
  'Scadenze Fiscali': { en: 'Tax deadlines', de: 'Steuerfristen', fr: 'Échéances fiscales' },
  'Calcola Previdenza': { en: 'Calculate your pension', de: 'Rente berechnen', fr: 'Calculer la pension' },
  'Simulatore 3° Pilastro': { en: 'Third-pillar simulator', de: 'Rechner zur 3. Säule', fr: 'Simulateur du 3e pilier' },
  // The page is about what the cantons pay Italy, not a refund to the worker
  // (de: «finanzieller Ausgleich», https://www.newsd.admin.ch/newsd/message/attachments/81133.pdf).
  'Ristorni Fiscali': { en: 'Tax compensation paid to Italy', de: 'Ausgleichszahlungen an Italien', fr: 'Rétrocessions fiscales' },
  'Guide Pratiche': { en: 'Practical guides', de: 'Praktische Ratgeber', fr: 'Guides pratiques' },
  'Frontaliere in Svizzera: la guida completa': { en: 'Cross-border worker in Switzerland: the complete guide', de: 'Grenzgänger in der Schweiz: der komplette Ratgeber', fr: 'Frontalier en Suisse : le guide complet' },
  'Guida Frontaliere': { en: 'Cross-border guide', de: 'Grenzgänger-Ratgeber', fr: 'Guide frontalier' },
  'Primo Giorno di Lavoro': { en: 'First day at work', de: 'Erster Arbeitstag', fr: 'Premier jour de travail' },
  'Permessi di Lavoro': { en: 'Work permits', de: 'Arbeitsbewilligungen', fr: 'Permis de travail' },
  'Guida permesso G vs B': { en: 'G permit vs B permit', de: 'Bewilligung G oder B', fr: 'Permis G ou B' },
  'FAQ Frontalieri': { en: 'Cross-border FAQ', de: 'Grenzgänger-FAQ', fr: 'FAQ frontaliers' },
  'Vivere in Ticino': { en: 'Living in Ticino', de: 'Leben im Tessin', fr: 'Vivre au Tessin' },
  'Eventi in Svizzera': { en: 'Events in Switzerland', de: 'Veranstaltungen in der Schweiz', fr: 'Événements en Suisse' },
  'Eventi in Ticino': { en: 'Events in Ticino', de: 'Veranstaltungen im Tessin', fr: 'Événements au Tessin' },
  'Mappa comuni di frontiera': { en: 'Map of border municipalities', de: 'Karte der Grenzgemeinden', fr: 'Carte des communes frontalières' },
  'Trasporti Frontalieri': { en: 'Cross-border transport', de: 'Grenzpendlerverkehr', fr: 'Transports frontaliers' },
  // Prose.
  'Panoramica frontalieri': { en: 'Cross-border overview', de: 'Überblick für Grenzgänger', fr: 'Aperçu pour les frontaliers' },
  'Frontaliere Ticino: calcolo netto, tasse e lavoro': { en: 'Frontaliere Ticino: net salary, taxes and jobs', de: 'Frontaliere Ticino: Nettolohn, Steuern und Stellen', fr: 'Frontaliere Ticino : salaire net, impôts et emploi' },
  'Frontaliere Ticino raccoglie strumenti pratici per lavoratori transfrontalieri: simulazione stipendio netto in CHF ed EUR, confronto tra permesso G e B, verifica contributi AVS/LPP e impatto IRPEF in Italia con aggiornamenti 2026.': {
    en: withYear('Frontaliere Ticino brings together practical tools for cross-border workers: net salary simulation in CHF and EUR, G versus B permit comparison, a check of AHV/LPP contributions and the effect of Italian income tax (IRPEF), updated for 2026.', HEADLINE_YEAR),
    de: withYear('Frontaliere Ticino bündelt praktische Werkzeuge für Grenzgänger: Nettolohn-Berechnung in CHF und EUR, Vergleich der Bewilligungen G und B, Prüfung der AHV-/BVG-Beiträge und der Wirkung der italienischen Einkommenssteuer (IRPEF), Stand 2026.', HEADLINE_YEAR),
    fr: withYear('Frontaliere Ticino réunit des outils pratiques pour les travailleurs frontaliers : simulation du salaire net en CHF et en EUR, comparaison des permis G et B, vérification des cotisations AVS/LPP et de l’effet de l’impôt italien sur le revenu (IRPEF), à jour pour 2026.', HEADLINE_YEAR),
  },
  'La piattaforma include anche comparatori su cambio CHF-EUR, banche, assicurazioni malattia, costo della vita e trasporti pendolari, oltre a guide operative su dogana, documenti, scadenze fiscali e previdenza.': {
    en: 'The site also compares CHF–EUR exchange, banks, health insurance, cost of living and commuting, with practical guides on customs, documents, tax deadlines and pensions.',
    de: 'Hinzu kommen Vergleiche zu CHF-EUR-Wechsel, Banken, Krankenversicherung, Lebenshaltungskosten und Arbeitsweg sowie Anleitungen zu Zoll, Dokumenten, Steuerfristen und Vorsorge.',
    fr: 'Le site compare aussi le change CHF-EUR, les banques, l’assurance maladie, le coût de la vie et les trajets, avec des guides pratiques sur la douane, les documents, les échéances fiscales et la prévoyance.',
  },
  "Per chi cerca opportunità, la sezione lavoro Ticino aggrega annunci aziendali con dettagli strutturati; la sezione articoli offre approfondimenti tematici e collegamenti interni ai simulatori per passare rapidamente dalla lettura all'azione.": {
    en: 'For job seekers, the Ticino jobs section gathers company listings with structured details; the articles section offers focused explanations with links to the simulators.',
    de: 'Für Stellensuchende sammelt der Bereich Jobs im Tessin Inserate von Unternehmen mit strukturierten Angaben; die Artikel erklären einzelne Themen und verlinken auf die Rechner.',
    fr: 'Pour la recherche d’emploi, la rubrique Tessin rassemble les annonces des entreprises avec des informations structurées ; les articles approfondissent des thèmes précis et renvoient aux simulateurs.',
  },
  'Ogni area è progettata per ridurre errori decisionali frequenti dei frontalieri: scegliere il regime fiscale senza simulazione, sottostimare il costo reale del pendolarismo, ignorare impatti previdenziali e trascurare differenze tra comuni di frontiera.': {
    en: 'Each area addresses a common mistake: choosing a tax regime without a simulation, underestimating the real cost of commuting, ignoring pension effects and overlooking differences between border municipalities.',
    de: 'Jeder Bereich hilft, häufige Fehler zu vermeiden: eine Besteuerung ohne Berechnung wählen, die Kosten des Pendelns unterschätzen, Folgen für die Vorsorge übersehen und Unterschiede zwischen Grenzgemeinden ausser Acht lassen.',
    fr: 'Chaque rubrique aide à éviter une erreur fréquente : choisir un régime fiscal sans simulation, sous-estimer le coût réel des trajets, négliger les effets sur la retraite et les différences entre communes frontalières.',
  },
  'Le pagine includono dati aggiornati, percorsi di confronto e contenuti editoriali operativi che aiutano a preparare documenti, verificare scadenze e confrontare scenari stipendiali prima di inviare pratiche fiscali o candidature lavorative.': {
    en: 'The pages help you prepare documents, check deadlines and compare salary scenarios before filing taxes or applying for a job.',
    de: 'Die Seiten helfen, Unterlagen vorzubereiten, Fristen zu prüfen und Lohnszenarien zu vergleichen, bevor Sie eine Steuererklärung oder eine Bewerbung einreichen.',
    fr: 'Ces pages aident à préparer les documents, vérifier les échéances et comparer des scénarios de salaire avant une déclaration fiscale ou une candidature.',
  },
};

const COMPARISONS_CALLOUT: Record<ShellLocale, { intro: string; label: string }> = {
  en: { intro: 'Weighing up work across the border? Five dense tables with 2026 data on salaries, taxes, health insurance, contributions and cost of living.', label: 'Open the Switzerland vs Italy comparisons for cross-border workers' },
  de: { intro: 'Überlegen Sie, jenseits der Grenze zu arbeiten? Fünf kompakte Tabellen mit Daten 2026 zu Löhnen, Steuern, KVG, Beiträgen und Lebenshaltungskosten.', label: 'Zu den Vergleichen Schweiz–Italien für Grenzgänger' },
  fr: { intro: 'Vous envisagez de travailler de l’autre côté de la frontière ? Cinq tableaux détaillés avec les données 2026 sur les salaires, les impôts, la LAMal, les cotisations et le coût de la vie.', label: 'Voir les comparaisons Suisse–Italie pour les frontaliers' },
};

const SHARE_IMAGE_ALT: Localized = {
  en: 'Tax simulator for cross-border workers in Canton Ticino',
  de: 'Steuersimulator für Grenzgänger im Kanton Tessin',
  fr: 'Simulateur fiscal pour les frontaliers au Tessin',
};

/** Head metadata the root keeps in Italian: share image alt and citation title. */
function localizeShellMeta(html: string, locale: ShellLocale): string {
  const title = html.match(/<title\b[^>]*>([^<]*)<\/title>/i)?.[1]?.trim().replace(/"/g, '&quot;');
  const out = html.replace(
    /(<meta\b[^>]*\b(?:property="og:image:alt"|name="twitter:image:alt")[^>]*\bcontent=")[^"]*(")/g,
    (_match, open: string, close: string) => `${open}${SHARE_IMAGE_ALT[locale]}${close}`,
  );
  if (!title) return out;
  return out.replace(/(<meta\b[^>]*\bname="citation_title"[^>]*\bcontent=")[^"]*(")/g,
    (_match, open: string, close: string) => `${open}${title}${close}`);
}

const CAREER_LINK_LABELS: Record<'it' | ShellLocale, Record<CareerLandingId, string>> = {
  it: { 'agenzie-lavoro-lugano': 'Agenzie del lavoro a Lugano', 'concorsi-pubblici-lugano': 'Concorsi pubblici a Lugano', 'stage-lugano': 'Stage a Lugano', 'contratti-lavoro-frontalieri': 'Contratti di lavoro per frontalieri' },
  en: { 'agenzie-lavoro-lugano': 'Staffing agencies in Lugano', 'concorsi-pubblici-lugano': 'Public sector jobs in Lugano', 'stage-lugano': 'Internships in Lugano', 'contratti-lavoro-frontalieri': 'Cross-border work contracts' },
  de: { 'agenzie-lavoro-lugano': 'Personalvermittlung in Lugano', 'concorsi-pubblici-lugano': 'Öffentliche Stellen in Lugano', 'stage-lugano': 'Praktika in Lugano', 'contratti-lavoro-frontalieri': 'Arbeitsverträge für Grenzgänger' },
  fr: { 'agenzie-lavoro-lugano': 'Agences d’intérim à Lugano', 'concorsi-pubblici-lugano': 'Concours publics à Lugano', 'stage-lugano': 'Stages à Lugano', 'contratti-lavoro-frontalieri': 'Contrats de travail des frontaliers' },
};

/** The career landings of one language, with names a reader understands. */
export function careerDiscoveryLinks(locale: 'it' | ShellLocale): Array<{ href: string; label: string }> {
  return [...CAREER_LANDING_IDS.map((id) => ({ href: buildCareerLandingPath(locale, id), label: CAREER_LINK_LABELS[locale][id] })), schoolCompetitionsLink(locale)];
}

function translate(value: string, locale: ShellLocale): string | undefined {
  const key = value.replace(/\s+/g, ' ').trim();
  return Object.hasOwn(SHELL_TEXT, key) ? SHELL_TEXT[key][locale] : undefined;
}

function localizeShellMarkup(markup: string, locale: ShellLocale): string {
  return markup
    .replace(/<a\b[^>]*\bhref="(\/[^"]*)"[^>]*>/g, (tag, href: string) => {
      const equivalent = SHELL_LINK_EQUIVALENTS[href]?.[locale];
      return equivalent ? tag.replace(`href="${href}"`, `href="${equivalent}"`) : tag;
    })
    // No equivalent in this language: no link at all.
    .replace(
      new RegExp(`(?:<li\\b[^>]*>\\s*)?<a\\b[^>]*\\bhref="/(?!${locale}/)[^"]*"[^>]*>(?:(?!</a>)[\\s\\S])*</a>(?:\\s*</li>)?`, 'g'),
      '',
    )
    .replace(/>([^<>]+)</g, (match, text: string) => {
      const translated = translate(text, locale);
      return translated === undefined ? match : `>${text.replace(text.trim(), () => translated)}<`;
    })
    .replace(/\b(aria-label)="([^"]*)"/g, (match, attribute: string, text: string) => {
      const translated = translate(text, locale);
      return translated === undefined ? match : `${attribute}="${translated}"`;
    });
}

/**
 * Rewrite the loading shell (skip link included), the comparisons call-out and
 * the Italian head metadata of a locale home. Idempotent: an already localized page is left as it is.
 */
export function localizeHomeShell(html: string, locale: ShellLocale): string {
  const start = html.search(/<body\b/i);
  const end = html.search(/<div\b[^>]*\bid="root"/i);
  const shell = html.indexOf('id="loading-shell"');
  let out = html;
  if (start >= 0 && shell > start && end > shell) {
    out = out.slice(0, start) + localizeShellMarkup(out.slice(start, end), locale) + out.slice(end);
  }
  const { intro, label } = COMPARISONS_CALLOUT[locale];
  return localizeShellMeta(out, locale).replace(
    /<aside\b[^>]*\bdata-ae7-link\b[^>]*>[\s\S]*?<\/aside>/g,
    `<aside class="s-S4XJXX" data-ae7-link><p class="s-ckSIMG">${intro} <a class="s-t_pXue" href="${buildComparisonsHubPath(locale)}">${label}</a>.</p></aside>`,
  );
}

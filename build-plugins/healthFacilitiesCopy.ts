/**
 * healthFacilitiesCopy.ts — hand-written, per-locale copy for the
 * health-facilities hub (epic #4455 / sub #4457 + #4458).
 *
 * Pure content module (no fs, no logic beyond string composition). The build
 * plugin passes the facility record + live snapshot; these builders return the
 * localized strings for the page, the below-floor bridge and the "facilities
 * hiring near you" cross-link block injected on the nursing landings.
 */

import { frenchCantonNoun } from '../services/cantonList';
import type { HealthFacilityLocale } from './healthFacilitiesData';
import type { HealthFacilityCategory } from './healthFacilitiesMatch';
import type { HealthcareRole } from './healthFacilitiesMatch';
import {
  GROSSREGION_IN,
  GROSSREGION_LABEL,
  HEALTH_SECTOR_WAGE_SOURCE,
  type HealthSectorWageBenchmark,
} from './shared/healthSectorWageBenchmark';

// ── Category + role labels ──────────────────────────────────────────────────

export const CATEGORY_LABEL: Record<HealthFacilityLocale, Record<HealthFacilityCategory, string>> = {
  it: { acute: 'Ospedale acuto', rehab: 'Clinica di riabilitazione', psychiatry: 'Clinica psichiatrica', birth: 'Casa maternità', other: 'Struttura sanitaria' },
  en: { acute: 'Acute-care hospital', rehab: 'Rehabilitation clinic', psychiatry: 'Psychiatric clinic', birth: 'Birth centre', other: 'Healthcare facility' },
  de: { acute: 'Akutspital', rehab: 'Rehabilitationsklinik', psychiatry: 'Psychiatrische Klinik', birth: 'Geburtshaus', other: 'Gesundheitseinrichtung' },
  fr: { acute: 'Hôpital de soins aigus', rehab: 'Clinique de réadaptation', psychiatry: 'Clinique psychiatrique', birth: 'Maison de naissance', other: 'Établissement de santé' },
};

export const ROLE_LABEL: Record<HealthFacilityLocale, Record<HealthcareRole, string>> = {
  it: { infermiere: 'Infermieri', oss: 'OSS / operatori socio-sanitari', medico: 'Medici', terapista: 'Terapisti', ostetrica: 'Ostetriche', tecnico: 'Tecnici sanitari', altro: 'Altri ruoli sanitari' },
  en: { infermiere: 'Nurses', oss: 'Care assistants', medico: 'Doctors', terapista: 'Therapists', ostetrica: 'Midwives', tecnico: 'Medical technicians', altro: 'Other clinical roles' },
  de: { infermiere: 'Pflegefachpersonen', oss: 'Betreuungsassistenz', medico: 'Ärztinnen und Ärzte', terapista: 'Therapeutinnen', ostetrica: 'Hebammen', tecnico: 'Medizintechnik', altro: 'Weitere Gesundheitsberufe' },
  fr: { infermiere: 'Infirmiers', oss: 'Assistants en soins', medico: 'Médecins', terapista: 'Thérapeutes', ostetrica: 'Sages-femmes', tecnico: 'Techniciens médicaux', altro: 'Autres métiers de la santé' },
};

// ── Locale plumbing ─────────────────────────────────────────────────────────

export const BREADCRUMB_HOME: Record<HealthFacilityLocale, string> = {
  it: 'Home', en: 'Home', de: 'Startseite', fr: 'Accueil',
};

export const SECTION_LABEL: Record<HealthFacilityLocale, string> = {
  it: 'Strutture sanitarie',
  en: 'Healthcare facilities',
  de: 'Gesundheitseinrichtungen',
  fr: 'Établissements de santé',
};

export interface FacilityCopyInput {
  readonly name: string;
  readonly category: HealthFacilityCategory;
  readonly canton: string;
  readonly cantonName: string;
  readonly city: string;
  readonly liveCount: number;
  readonly healthcareCount: number;
  readonly fresh30Count: number;
  readonly medianSalaryChf: number | null;
  /** BFS LSE healthcare-sector reference, used when the reported sample is too thin. */
  readonly sectorBenchmark: HealthSectorWageBenchmark;
  readonly siteCount: number;
  readonly topRoles: readonly { role: HealthcareRole; count: number }[];
  readonly commuterLabel: string; // pre-formatted, e.g. "Como e Varese" (may be '')
}

function fmtChf(n: number, locale: HealthFacilityLocale): string {
  const loc = locale === 'it' ? 'it-CH' : locale === 'de' ? 'de-CH' : locale === 'fr' ? 'fr-CH' : 'en-CH';
  return new Intl.NumberFormat(loc, { maximumFractionDigits: 0 }).format(n);
}

export interface FacilityComposedCopy {
  readonly eyebrow: string;
  readonly h1: string;
  readonly lede: string;
  readonly metaTitle: string;
  readonly metaDesc: string;
  readonly tileOpenings: string;
  readonly tileMedian: string;
  readonly tileMedianValue: string;
  readonly tileFresh: string;
  /** Provenance of the BFS fallback; '' when the reported median is shown. */
  readonly benchmarkNote: string;
  readonly ctaJobsLabel: string;
  readonly featuredTitle: string;
  readonly featuredEmpty: string;
  readonly rolesTitle: string;
  readonly infoTitle: string;
  readonly infoCategory: string;
  readonly infoCanton: string;
  readonly infoCity: string;
  readonly infoSites: string;
  readonly funnelTitle: string;
  readonly relatedTitle: string;
  readonly prose: readonly { title: string; paragraphs: readonly string[] }[];
  readonly faqTitle: string;
  readonly faqs: readonly { question: string; answer: string }[];
  readonly commuterSentence: string;
}

export function buildFacilityCopy(
  locale: HealthFacilityLocale,
  f: FacilityCopyInput,
): FacilityComposedCopy {
  const cat = CATEGORY_LABEL[locale][f.category];
  const median = f.medianSalaryChf ? `CHF ${fmtChf(f.medianSalaryChf, locale)}` : '';
  // Below the reported-sample floor the tile carries the BFS sector median
  // for the facility's Grossregion instead of an empty "insufficient sample".
  const b = f.sectorBenchmark;
  const region = GROSSREGION_LABEL[locale][b.region];
  const regionIn = GROSSREGION_IN[locale][b.region];
  const year = b.waveYear;
  const bench = `CHF ${fmtChf(b.annualMedianChf, locale)}`;
  const benchMonthly = `CHF ${fmtChf(b.monthly.median, locale)}`;
  const benchP25 = `CHF ${fmtChf(b.annualP25Chf, locale)}`;
  const benchP75 = `CHF ${fmtChf(b.annualP75Chf, locale)}`;
  const cube = HEALTH_SECTOR_WAGE_SOURCE.cube;
  const rolesText = f.topRoles.map((r) => ROLE_LABEL[locale][r.role].toLowerCase()).slice(0, 3).join(', ');

  switch (locale) {
    case 'en':
      return {
        eyebrow: `${cat} · ${f.cantonName}`,
        h1: `Jobs at ${f.name}`,
        lede: `${f.liveCount} live openings at ${f.name}, ${f.cantonName} — nursing, care and clinical roles for Italian cross-border workers.`,
        metaTitle: `${f.name} jobs — open positions & salaries`,
        metaDesc: `${f.liveCount} open jobs at ${f.name} (${cat}, ${f.cantonName}). Nursing and healthcare roles${median ? `, median reported range ${median}` : ''}. Apply as a cross-border worker.`,
        tileOpenings: 'Open positions',
        tileMedian: median ? 'Median of reported ranges' : `Healthcare sector median (BFS ${year})`,
        tileMedianValue: median || bench,
        tileFresh: 'New in 30 days',
        benchmarkNote: median ? '' : `Sector benchmark: BFS Swiss Earnings Structure Survey ${year} (STAT-TAB ${cube}), healthcare division NOGA 86, ${region}, all positions. Standardised full-time gross wage (40 h × 4⅓ weeks) including 1/12 of the 13th salary, private and public sector; annual figure = monthly × 12. Shown because fewer than 5 listings at ${f.name} report a salary range. It is not this facility's pay scale.`,
        ctaJobsLabel: `See all ${f.name} jobs`,
        featuredTitle: 'All active openings',
        featuredEmpty: 'No live openings right now — check back soon or browse the job board.',
        rolesTitle: 'Healthcare roles hiring now',
        infoTitle: 'About this facility',
        infoCategory: 'Type', infoCanton: 'Canton', infoCity: 'Main location', infoSites: 'Sites',
        funnelTitle: 'Healthcare career resources',
        relatedTitle: 'Related searches',
        prose: [
          { title: `Working at ${f.name}`, paragraphs: [
            `${f.name} is ${enArticle(cat)} in ${f.city || f.cantonName}${f.siteCount > 1 ? `, operating ${f.siteCount} sites` : ''}. It regularly hires nurses, care assistants and clinical staff${rolesText ? ` — currently ${rolesText}` : ''}, and is a realistic employer for Italian cross-border workers commuting into ${f.cantonName}.`,
            `This page tracks the ${f.liveCount} openings currently indexed for ${f.name} and refreshes as new positions are crawled. ${median ? `The median of reported ranges in its healthcare sample is around ${median} per year.` : `Its listings rarely publish a salary range, too few for a facility median. The official reference is the BFS Swiss Earnings Structure Survey ${year}: in the healthcare sector ${regionIn} the median standardised gross wage is ${bench} a year (${benchMonthly} a month, 13th salary included), and half of positions fall between ${benchP25} and ${benchP75}. Check the pay class in each original listing.`}`,
          ] },
          { title: 'How to apply as a cross-border worker', paragraphs: [
            `Swiss healthcare employers hire cross-border workers with a G permit. You will typically need recognition of your qualification (SRK/MEBEKO for regulated roles) and, for patient-facing jobs, a working command of the local language. Use the salary calculator to estimate your net cross-border pay before applying.`,
          ] },
        ],
        faqTitle: 'Frequently asked questions',
        faqs: [
          { question: `How many jobs are open at ${f.name}?`, answer: `${f.liveCount} positions are currently indexed, ${f.fresh30Count} of them posted in the last 30 days.` },
          { question: `Does ${f.name} hire cross-border workers?`, answer: `Yes — like most ${f.cantonName} healthcare employers it hires G-permit cross-border workers for nursing, care and clinical roles subject to qualification recognition.` },
        ],
        commuterSentence: f.commuterLabel ? `Convenient for cross-border workers commuting from ${f.commuterLabel}.` : '',
      };
    case 'de':
      return {
        eyebrow: `${cat} · ${f.cantonName}`,
        h1: `Stellen bei ${f.name}`,
        lede: `${f.liveCount} offene Stellen bei ${f.name}, ${f.cantonName} — Pflege-, Betreuungs- und klinische Berufe für italienische Grenzgänger.`,
        metaTitle: `${f.name} Jobs — offene Stellen & Löhne`,
        metaDesc: `${f.liveCount} offene Stellen bei ${f.name} (${cat}, ${f.cantonName}). Pflege- und Gesundheitsberufe${median ? `, Median gemeldeter Lohnspannen ${median}` : ''}. Bewerbung als Grenzgänger.`,
        tileOpenings: 'Offene Stellen',
        tileMedian: median ? 'Median gemeldeter Lohnspannen' : `Median Gesundheitswesen (BFS ${year})`,
        tileMedianValue: median || bench,
        tileFresh: 'Neu in 30 Tagen',
        benchmarkNote: median ? '' : `Branchenreferenz: BFS Schweizerische Lohnstrukturerhebung ${year} (STAT-TAB ${cube}), Wirtschaftsabteilung NOGA 86 Gesundheitswesen, ${region}, alle Stellungen. Standardisierter Vollzeit-Bruttolohn (40 Std. × 4⅓ Wochen) inkl. 1/12 des 13. Monatslohns, privater und öffentlicher Sektor; Jahreswert = Monatswert × 12. Angezeigt, weil weniger als 5 Anzeigen von ${f.name} eine Lohnspanne nennen. Keine Lohnskala dieser Einrichtung.`,
        ctaJobsLabel: `Alle Stellen bei ${f.name}`,
        featuredTitle: 'Alle offenen Stellen',
        featuredEmpty: 'Aktuell keine offenen Stellen — bald wieder vorbeischauen oder die Jobbörse durchsuchen.',
        rolesTitle: 'Gesundheitsberufe mit offenen Stellen',
        infoTitle: 'Über diese Einrichtung',
        infoCategory: 'Typ', infoCanton: 'Kanton', infoCity: 'Hauptstandort', infoSites: 'Standorte',
        funnelTitle: 'Ressourcen für Gesundheitsberufe',
        relatedTitle: 'Verwandte Suchen',
        prose: [
          { title: `Arbeiten bei ${f.name}`, paragraphs: [
            `${f.name} ist ${deArticle(cat)} in ${f.city || f.cantonName}${f.siteCount > 1 ? ` mit ${f.siteCount} Standorten` : ''}. Die Einrichtung stellt regelmässig Pflegefachpersonen, Betreuungs- und klinisches Personal ein${rolesText ? ` — aktuell ${rolesText}` : ''} und ist ein realistischer Arbeitgeber für italienische Grenzgänger im Kanton ${f.cantonName}.`,
            `Diese Seite verfolgt die ${f.liveCount} aktuell indexierten Stellen bei ${f.name} und wird laufend aktualisiert. ${median ? `Der Median gemeldeter Lohnspannen in der Gesundheitsberufe-Stichprobe liegt bei rund ${median} pro Jahr.` : `Die Anzeigen nennen selten eine Lohnspanne, zu wenige für einen eigenen Median. Die amtliche Referenz ist die BFS-Lohnstrukturerhebung ${year}: Im Gesundheitswesen ${regionIn} liegt der standardisierte Median-Bruttolohn bei ${bench} pro Jahr (${benchMonthly} pro Monat, inkl. 13. Monatslohn); die Hälfte der Stellen liegt zwischen ${benchP25} und ${benchP75}. Die Lohnklasse in der Originalanzeige prüfen.`}`,
          ] },
          { title: 'Bewerbung als Grenzgänger', paragraphs: [
            `Schweizer Gesundheitsarbeitgeber stellen Grenzgänger mit G-Bewilligung ein. In der Regel benötigen Sie die Anerkennung Ihres Abschlusses (SRK/MEBEKO für regulierte Berufe) und für patientennahe Stellen ausreichende Sprachkenntnisse. Nutzen Sie den Lohnrechner, um Ihren Netto-Grenzgängerlohn abzuschätzen.`,
          ] },
        ],
        faqTitle: 'Häufige Fragen',
        faqs: [
          { question: `Wie viele Stellen sind bei ${f.name} offen?`, answer: `${f.liveCount} Stellen sind aktuell indexiert, davon ${f.fresh30Count} in den letzten 30 Tagen ausgeschrieben.` },
          { question: `Stellt ${f.name} Grenzgänger ein?`, answer: `Ja — wie die meisten Gesundheitsarbeitgeber im Kanton ${f.cantonName} stellt die Einrichtung G-Grenzgänger für Pflege-, Betreuungs- und klinische Berufe ein, vorbehältlich der Diplomanerkennung.` },
        ],
        commuterSentence: f.commuterLabel ? `Gut erreichbar für Grenzgänger aus ${f.commuterLabel}.` : '',
      };
    case 'fr':
      return {
        eyebrow: `${cat} · ${f.cantonName}`,
        h1: `Emplois chez ${f.name}`,
        lede: `${f.liveCount} postes ouverts chez ${f.name}, ${f.cantonName} — soins infirmiers, assistance et métiers cliniques pour les frontaliers italiens.`,
        metaTitle: `${f.name} emplois — postes ouverts & salaires`,
        metaDesc: `${f.liveCount} postes ouverts chez ${f.name} (${cat}, ${f.cantonName}). Métiers infirmiers et de la santé${median ? `, médiane des fourchettes déclarées ${median}` : ''}. Candidature comme frontalier.`,
        tileOpenings: 'Postes ouverts',
        tileMedian: median ? 'Médiane des fourchettes déclarées' : `Médiane secteur santé (OFS ${year})`,
        tileMedianValue: median || bench,
        tileFresh: 'Nouveaux en 30 jours',
        benchmarkNote: median ? '' : `Référence sectorielle : OFS, Enquête suisse sur la structure des salaires ${year} (STAT-TAB ${cube}), division NOGA 86 santé, ${region}, toutes positions. Salaire brut standardisé à plein temps (40 h × 4⅓ semaines), 1/12 du 13e salaire compris, secteurs privé et public ; montant annuel = mensuel × 12. Affichée car moins de 5 annonces de ${f.name} indiquent une fourchette. Ce n’est pas la grille salariale de l’établissement.`,
        ctaJobsLabel: `Voir tous les emplois chez ${f.name}`,
        featuredTitle: 'Tous les postes ouverts',
        featuredEmpty: 'Aucun poste ouvert pour le moment — revenez bientôt ou parcourez les offres.',
        rolesTitle: 'Métiers de la santé qui recrutent',
        infoTitle: 'À propos de cet établissement',
        infoCategory: 'Type', infoCanton: 'Canton', infoCity: 'Site principal', infoSites: 'Sites',
        funnelTitle: 'Ressources carrière santé',
        relatedTitle: 'Recherches associées',
        prose: [
          { title: `Travailler chez ${f.name}`, paragraphs: [
            `${f.name} est ${frArticle(cat)} à ${f.city || f.cantonName}${f.siteCount > 1 ? `, avec ${f.siteCount} sites` : ''}. L'établissement recrute régulièrement des infirmiers, des assistants en soins et du personnel clinique${rolesText ? ` — actuellement ${rolesText}` : ''}, et constitue un employeur réaliste pour les frontaliers italiens au ${frenchCantonNoun(f.cantonName)}.`,
            `Cette page suit les ${f.liveCount} postes actuellement indexés chez ${f.name} et se met à jour au fil des annonces. ${median ? `La médiane des fourchettes déclarées de l’échantillon sanitaire y est d'environ ${median} par an.` : `Ses annonces indiquent rarement une fourchette, trop peu pour une médiane propre. La référence officielle est l’enquête OFS sur la structure des salaires ${year} : ${regionIn}, le salaire brut médian standardisé du secteur de la santé est de ${bench} par an (${benchMonthly} par mois, 13e salaire compris), et la moitié des postes se situe entre ${benchP25} et ${benchP75}. Vérifiez la classe salariale dans chaque annonce originale.`}`,
          ] },
          { title: 'Comment postuler en tant que frontalier', paragraphs: [
            `Les employeurs de santé suisses recrutent des frontaliers avec un permis G. Il faut généralement la reconnaissance de votre diplôme (CRS/MEBEKO pour les métiers réglementés) et, pour les postes au contact des patients, une bonne maîtrise de la langue. Utilisez le calculateur pour estimer votre salaire net de frontalier.`,
          ] },
        ],
        faqTitle: 'Questions fréquentes',
        faqs: [
          { question: `Combien de postes sont ouverts chez ${f.name} ?`, answer: `${f.liveCount} postes sont actuellement indexés, dont ${f.fresh30Count} publiés au cours des 30 derniers jours.` },
          { question: `${f.name} recrute-t-il des frontaliers ?`, answer: `Oui — comme la plupart des employeurs de santé du ${frenchCantonNoun(f.cantonName)}, il recrute des frontaliers avec permis G pour les métiers infirmiers, d'assistance et cliniques, sous réserve de la reconnaissance du diplôme.` },
        ],
        commuterSentence: f.commuterLabel ? `Pratique pour les frontaliers de ${f.commuterLabel}.` : '',
      };
    case 'it':
    default:
      return {
        eyebrow: `${cat} · ${f.cantonName}`,
        h1: `Offerte di lavoro ${f.name}`,
        lede: `${f.liveCount} posizioni aperte presso ${f.name}, ${f.cantonName} — ruoli infermieristici, socio-sanitari e clinici per frontalieri italiani.`,
        metaTitle: `${f.name}: offerte di lavoro e stipendi`,
        metaDesc: `${f.liveCount} offerte di lavoro presso ${f.name} (${cat}, ${f.cantonName}). Ruoli sanitari e infermieristici${median ? `, mediana delle fasce dichiarate ${median}` : ''}. Candidati come frontaliere.`,
        tileOpenings: 'Posizioni aperte',
        tileMedian: median ? 'Mediana delle fasce dichiarate' : `Mediana settore sanitario (UST ${year})`,
        tileMedianValue: median || bench,
        tileFresh: 'Nuove in 30 giorni',
        benchmarkNote: median ? '' : `Riferimento di settore: UST, Rilevazione svizzera della struttura dei salari ${year} (STAT-TAB ${cube}), divisione NOGA 86 sanità, ${region}, tutte le posizioni. Salario lordo standardizzato a tempo pieno (40 ore × 4⅓ settimane), compreso 1/12 della tredicesima, settore privato e pubblico; valore annuo = mensile × 12. Mostrato perché meno di 5 annunci di ${f.name} dichiarano una fascia salariale. Non è la scala salariale della struttura.`,
        ctaJobsLabel: `Vedi tutte le offerte di ${f.name}`,
        featuredTitle: 'Tutte le offerte attive',
        featuredEmpty: 'Nessuna posizione aperta al momento — riprova presto o sfoglia la bacheca offerte.',
        rolesTitle: 'Ruoli sanitari che assumono ora',
        infoTitle: 'Informazioni sulla struttura',
        infoCategory: 'Tipo', infoCanton: 'Cantone', infoCity: 'Sede principale', infoSites: 'Sedi',
        funnelTitle: 'Risorse per la carriera sanitaria',
        relatedTitle: 'Ricerche correlate',
        prose: [
          { title: `Lavorare presso ${f.name}`, paragraphs: [
            `${f.name} è ${itArticle(cat)} a ${f.city || f.cantonName}${f.siteCount > 1 ? `, con ${f.siteCount} sedi` : ''}. La struttura assume regolarmente infermieri, operatori socio-sanitari e personale clinico${rolesText ? ` — attualmente ${rolesText}` : ''}, ed è un datore di lavoro concreto per i frontalieri italiani che lavorano nel Cantone ${f.cantonName}.`,
            `Questa pagina segue le ${f.liveCount} offerte attualmente indicizzate per ${f.name} e si aggiorna man mano che vengono pubblicate nuove posizioni. ${median ? `La mediana delle fasce dichiarate nel campione sanitario è di circa ${median} all'anno.` : `I suoi annunci dichiarano raramente una fascia salariale, troppo pochi per una mediana propria. Il riferimento ufficiale è la Rilevazione della struttura dei salari UST ${year}: ${regionIn} il salario lordo mediano standardizzato del settore sanitario è di ${bench} all'anno (${benchMonthly} al mese, tredicesima compresa) e metà delle posizioni si colloca tra ${benchP25} e ${benchP75}. Verifica la classe salariale in ogni annuncio originale.`}`,
          ] },
          { title: 'Come candidarsi da frontaliere', paragraphs: [
            `I datori di lavoro sanitari svizzeri assumono frontalieri con permesso G. In genere serve il riconoscimento del titolo (SRK/MEBEKO per le professioni regolamentate) e, per i ruoli a contatto con i pazienti, una buona padronanza della lingua. Usa il calcolatore per stimare lo stipendio netto da frontaliere prima di candidarti.`,
          ] },
        ],
        faqTitle: 'Domande frequenti',
        faqs: [
          { question: `Quante offerte di lavoro ci sono presso ${f.name}?`, answer: `${f.liveCount} posizioni sono attualmente indicizzate, di cui ${f.fresh30Count} pubblicate negli ultimi 30 giorni.` },
          { question: `${f.name} assume frontalieri?`, answer: `Sì — come la maggior parte dei datori di lavoro sanitari del Cantone ${f.cantonName}, assume frontalieri con permesso G per ruoli infermieristici, socio-sanitari e clinici, previo riconoscimento del titolo.` },
        ],
        commuterSentence: f.commuterLabel ? `Comoda per i frontalieri di ${f.commuterLabel}.` : '',
      };
  }
}

function itArticle(cat: string): string { return `un/a ${cat.toLowerCase()}`; }
function enArticle(cat: string): string { return `a ${cat.toLowerCase()}`; }
function deArticle(cat: string): string { return `eine ${cat}`; }
function frArticle(cat: string): string { return `un ${cat.toLowerCase()}`; }

// ── Facility directory hub ──────────────────────────────────────────────────

export interface FacilityHubCopy {
  readonly eyebrow: string;
  readonly h1: string;
  /** Short above-the-fold line; keep it suitable for the landing header. */
  readonly lede: string;
  readonly metaTitle: string;
  readonly metaDesc: string;
  readonly tileFacilities: string;
  readonly tileActiveFacilities: string;
  readonly tileOpenings: string;
  readonly directoryTitle: string;
  readonly directoryIntro: string;
  readonly noOpenings: string;
  readonly openingWord: string;
  readonly methodologyTitle: string;
  readonly methodology: string;
  readonly faqTitle: string;
  readonly faqs: readonly { question: string; answer: string }[];
}

/** Localised copy for the emitted section root, not for a facility detail. */
export const FACILITY_HUB_COPY: Record<HealthFacilityLocale, FacilityHubCopy> = {
  it: {
    eyebrow: 'Lavoro sanitario in Svizzera',
    h1: 'Strutture sanitarie in Svizzera',
    lede: 'Ospedali e cliniche svizzeri con offerte di lavoro per professionisti sanitari e frontalieri italiani.',
    metaTitle: 'Strutture sanitarie in Svizzera: offerte di lavoro',
    metaDesc: 'Consulta ospedali e cliniche svizzeri, offerte sanitarie attive e pagine aggiornate per chi cerca lavoro da frontaliere.',
    tileFacilities: 'Strutture monitorate',
    tileActiveFacilities: 'Strutture con offerte',
    tileOpenings: 'Offerte attive',
    directoryTitle: 'Ospedali e cliniche',
    directoryIntro: 'Apri la pagina di una struttura per vedere le offerte sanitarie attualmente indicizzate, i ruoli più richiesti e le informazioni utili per candidarti da frontaliere.',
    noOpenings: 'Nessuna offerta attiva',
    openingWord: 'offerte attive',
    methodologyTitle: 'Come leggere questo indice',
    methodology: 'L’indice riunisce ospedali, cliniche e altre strutture sanitarie svizzere individuate nella nostra rete di fonti. Le offerte vengono associate alla struttura e aggiornate quando i crawler rilevano nuove posizioni o chiusure. Le pagine con almeno tre offerte attive mostrano l’inventario, i ruoli sanitari e le fasce salariali disponibili; quando il campione scende sotto la soglia, la pagina resta raggiungibile ma segnala che non ci sono abbastanza offerte live. Per una candidatura transfrontaliera controlla sempre il testo originale dell’annuncio, il riconoscimento del titolo e i requisiti linguistici del ruolo.',
    faqTitle: 'Domande frequenti',
    faqs: [
      { question: 'Quali strutture sanitarie svizzere assumono?', answer: 'L’indice mostra le strutture per cui la nostra rete ha rilevato offerte sanitarie attive. Apri una pagina per verificare il numero corrente di posizioni e il dettaglio degli annunci.' },
      { question: 'Le offerte sono adatte ai frontalieri italiani?', answer: 'Molti datori di lavoro sanitari svizzeri valutano candidati frontalieri, ma permesso, riconoscimento del titolo e lingua dipendono dal ruolo e dal Cantone. Verifica sempre i requisiti nell’annuncio originale.' },
    ],
  },
  en: {
    eyebrow: 'Healthcare jobs in Switzerland',
    h1: 'Healthcare facilities in Switzerland',
    lede: 'Swiss hospitals and clinics with healthcare jobs for professionals and Italian cross-border workers.',
    metaTitle: 'Healthcare facilities in Switzerland: jobs',
    metaDesc: 'Browse Swiss hospitals and clinics, active healthcare openings and updated pages for Italian cross-border job seekers.',
    tileFacilities: 'Facilities monitored',
    tileActiveFacilities: 'Facilities with jobs',
    tileOpenings: 'Active openings',
    directoryTitle: 'Hospitals and clinics',
    directoryIntro: 'Open a facility page to see currently indexed healthcare openings, in-demand roles and practical information for cross-border applicants.',
    noOpenings: 'No active openings',
    openingWord: 'active openings',
    methodologyTitle: 'How to read this directory',
    methodology: 'This directory brings together Swiss hospitals, clinics and other healthcare facilities identified across our source network. Openings are matched to a facility and refreshed when crawlers detect new or closed positions. Pages with at least three active openings show the live inventory, healthcare roles and available salary ranges; when the sample falls below the threshold, the page remains reachable while reporting that there are not enough live openings. Cross-border applicants should always check the original listing, qualification-recognition requirements and the language expected for the role.',
    faqTitle: 'Frequently asked questions',
    faqs: [
      { question: 'Which Swiss healthcare facilities are hiring?', answer: 'The directory lists facilities for which our source network has found active healthcare openings. Open a page to check its current position count and the underlying listings.' },
      { question: 'Are these jobs suitable for Italian cross-border workers?', answer: 'Many Swiss healthcare employers consider cross-border applicants, but permits, qualification recognition and language requirements depend on the role and canton. Always verify the original listing.' },
    ],
  },
  de: {
    eyebrow: 'Gesundheitsjobs in der Schweiz',
    h1: 'Gesundheitseinrichtungen in der Schweiz',
    lede: 'Schweizer Spitäler und Kliniken mit Gesundheitsstellen für Fachkräfte und italienische Grenzgänger.',
    metaTitle: 'Gesundheitseinrichtungen Schweiz: offene Stellen',
    metaDesc: 'Schweizer Spitäler und Kliniken, offene Gesundheitsstellen und aktualisierte Seiten für italienische Grenzgänger durchsuchen.',
    tileFacilities: 'Überwachte Einrichtungen',
    tileActiveFacilities: 'Einrichtungen mit Stellen',
    tileOpenings: 'Offene Stellen',
    directoryTitle: 'Spitäler und Kliniken',
    directoryIntro: 'Öffnen Sie eine Einrichtungsseite für aktuell indexierte Gesundheitsstellen, gefragte Berufe und praktische Hinweise für Grenzgänger.',
    noOpenings: 'Keine offenen Stellen',
    openingWord: 'offene Stellen',
    methodologyTitle: 'So lesen Sie dieses Verzeichnis',
    methodology: 'Dieses Verzeichnis bündelt Schweizer Spitäler, Kliniken und weitere Gesundheitseinrichtungen aus unserem Quellen-Netzwerk. Stellen werden einer Einrichtung zugeordnet und aktualisiert, wenn die Crawler neue oder geschlossene Positionen erkennen. Seiten mit mindestens drei offenen Stellen zeigen den aktuellen Bestand, Gesundheitsberufe und verfügbare Lohnspannen; fällt die Stichprobe darunter, bleibt die Seite erreichbar und weist darauf hin, dass nicht genügend Live-Stellen vorhanden sind. Grenzgänger sollten immer die ursprüngliche Anzeige, die Anerkennung des Abschlusses und die Sprachanforderungen der Stelle prüfen.',
    faqTitle: 'Häufige Fragen',
    faqs: [
      { question: 'Welche Schweizer Gesundheitseinrichtungen stellen ein?', answer: 'Das Verzeichnis zeigt Einrichtungen, für die unser Quellen-Netzwerk offene Gesundheitsstellen gefunden hat. Öffnen Sie eine Seite, um die aktuelle Zahl und die zugrunde liegenden Anzeigen zu prüfen.' },
      { question: 'Sind die Stellen für italienische Grenzgänger geeignet?', answer: 'Viele Schweizer Gesundheitsarbeitgeber berücksichtigen Grenzgänger, doch Bewilligung, Diplomanerkennung und Sprache hängen von Stelle und Kanton ab. Prüfen Sie immer die Originalanzeige.' },
    ],
  },
  fr: {
    eyebrow: 'Emplois de santé en Suisse',
    h1: 'Établissements de santé en Suisse',
    lede: 'Hôpitaux et cliniques suisses avec des emplois de santé pour professionnels et frontaliers italiens.',
    metaTitle: 'Établissements de santé en Suisse : emplois',
    metaDesc: 'Parcourez les hôpitaux et cliniques suisses, les postes de santé actifs et les pages à jour pour les frontaliers italiens.',
    tileFacilities: 'Établissements suivis',
    tileActiveFacilities: 'Établissements avec postes',
    tileOpenings: 'Postes ouverts',
    directoryTitle: 'Hôpitaux et cliniques',
    directoryIntro: 'Ouvrez une page d’établissement pour voir les postes de santé indexés, les métiers recherchés et les informations utiles aux candidats frontaliers.',
    noOpenings: 'Aucun poste ouvert',
    openingWord: 'postes ouverts',
    methodologyTitle: 'Comment lire cet index',
    methodology: 'Cet index réunit les hôpitaux, cliniques et autres établissements de santé suisses repérés dans notre réseau de sources. Les postes sont associés à un établissement et actualisés lorsque les crawlers détectent de nouvelles offres ou des fermetures. Les pages comptant au moins trois postes actifs montrent l’inventaire, les métiers de la santé et les fourchettes salariales disponibles ; lorsque l’échantillon passe sous le seuil, la page reste accessible tout en indiquant qu’il n’y a pas assez de postes en ligne. Les frontaliers doivent toujours vérifier l’annonce originale, la reconnaissance du diplôme et la langue demandée pour le poste.',
    faqTitle: 'Questions fréquentes',
    faqs: [
      { question: 'Quels établissements de santé suisses recrutent ?', answer: 'L’index liste les établissements pour lesquels notre réseau de sources a trouvé des postes de santé actifs. Ouvrez une page pour vérifier le nombre actuel et les annonces correspondantes.' },
      { question: 'Les postes conviennent-ils aux frontaliers italiens ?', answer: 'De nombreux employeurs de santé suisses étudient les candidatures de frontaliers, mais permis, reconnaissance du diplôme et langue dépendent du poste et du canton. Vérifiez toujours l’annonce originale.' },
    ],
  },
};

// ── Below-floor bridge copy ─────────────────────────────────────────────────

export interface BridgeCopy {
  readonly metaTitle: string;
  readonly metaDesc: string;
  readonly h1: string;
  readonly body: string;
  readonly ctaLabel: string;
}

export function buildBridgeCopy(
  locale: HealthFacilityLocale,
  name: string,
  cantonName: string,
): BridgeCopy {
  switch (locale) {
    case 'en':
      return {
        metaTitle: `${name} jobs`,
        metaDesc: `${name} has no live openings tracked right now. Browse healthcare and nursing jobs in ${cantonName} and across Switzerland.`,
        h1: `Jobs at ${name}`,
        body: `${name} currently has no live openings indexed on our platform. New positions are crawled continuously, so this page will fill again as ${name} posts new roles. In the meantime, browse healthcare and nursing openings across Switzerland and set up your cross-border application — thousands of care positions at Swiss employers are indexed every day.`,
        ctaLabel: `Browse nursing and healthcare jobs`,
      };
    case 'de':
      return {
        metaTitle: `${name} Jobs`,
        metaDesc: `${name} hat aktuell keine offenen Stellen. Durchsuchen Sie Gesundheits- und Pflegestellen im Kanton ${cantonName} und in der ganzen Schweiz.`,
        h1: `Stellen bei ${name}`,
        body: `${name} hat derzeit keine auf unserer Plattform indexierten offenen Stellen. Neue Positionen werden laufend erfasst, sodass sich diese Seite wieder füllt, sobald ${name} neue Stellen ausschreibt. Durchsuchen Sie in der Zwischenzeit Gesundheits- und Pflegestellen in der ganzen Schweiz — täglich werden tausende Pflegepositionen bei Schweizer Arbeitgebern indexiert.`,
        ctaLabel: `Pflege- und Gesundheitsstellen durchsuchen`,
      };
    case 'fr':
      return {
        metaTitle: `${name} emplois`,
        metaDesc: `${name} n'a aucun poste ouvert pour le moment. Parcourez les emplois de santé et de soins au ${frenchCantonNoun(cantonName)} et dans toute la Suisse.`,
        h1: `Emplois chez ${name}`,
        body: `${name} n'a actuellement aucun poste ouvert indexé sur notre plateforme. De nouvelles positions sont collectées en continu, cette page se remplira donc à nouveau dès que ${name} publiera de nouveaux postes. En attendant, parcourez les emplois de santé et de soins dans toute la Suisse — des milliers de postes de soins auprès d'employeurs suisses sont indexés chaque jour.`,
        ctaLabel: `Parcourir les emplois infirmiers et de santé`,
      };
    case 'it':
    default:
      return {
        metaTitle: `${name}: offerte di lavoro`,
        metaDesc: `${name} non ha offerte attive al momento. Sfoglia le offerte sanitarie e infermieristiche nel Cantone ${cantonName} e in tutta la Svizzera.`,
        h1: `Offerte di lavoro ${name}`,
        body: `${name} al momento non ha offerte di lavoro indicizzate sulla nostra piattaforma. Le nuove posizioni vengono raccolte di continuo, quindi questa pagina tornerà a popolarsi non appena ${name} pubblicherà nuovi ruoli. Nel frattempo, sfoglia le offerte sanitarie e infermieristiche in tutta la Svizzera e prepara la tua candidatura da frontaliere: ogni giorno indicizziamo migliaia di posizioni sanitarie presso datori di lavoro svizzeri.`,
        ctaLabel: `Sfoglia le offerte per infermieri e sanitari`,
      };
  }
}

// ── "Facilities hiring near you" injected block (#4458) ─────────────────────

export const NEAR_YOU_BLOCK: Record<HealthFacilityLocale, { title: string; intro: string }> = {
  it: {
    title: 'Strutture sanitarie che assumono',
    intro: 'Ospedali e cliniche svizzeri con offerte attive per infermieri, OSS e ruoli sanitari, con informazioni sulla provenienza dei salari.',
  },
  en: {
    title: 'Healthcare facilities hiring now',
    intro: 'Swiss hospitals and clinics with live openings for nurses, care assistants and clinical roles, with salary provenance information.',
  },
  de: {
    title: 'Gesundheitseinrichtungen mit offenen Stellen',
    intro: 'Schweizer Spitäler und Kliniken mit offenen Stellen für Pflege, Betreuung und klinische Berufe, mit Angaben zur Herkunft der Lohndaten.',
  },
  fr: {
    title: 'Établissements de santé qui recrutent',
    intro: 'Hôpitaux et cliniques suisses avec des postes ouverts pour infirmiers, assistants en soins et métiers cliniques, avec des informations sur la provenance des salaires.',
  },
};

// ── Complete facility index on the HTML sitemap page (#5434) ────────────────
// NEAR_YOU_BLOCK above is a CURATED, capped shortlist on three nursing
// landings. This one is the opposite by design: the whole emitted family, on
// the one page per locale that is main-nav reachable. See the header of
// healthFacilitiesLinksPlugin.ts for the measurement that made it necessary.

export const FACILITY_INDEX_BLOCK: Record<HealthFacilityLocale, { title: string; intro: string }> = {
  it: {
    title: 'Tutte le strutture sanitarie',
    intro: 'Indice completo delle strutture sanitarie svizzere con offerte di lavoro indicizzate.',
  },
  en: {
    title: 'All healthcare facilities',
    intro: 'Complete index of the Swiss healthcare facilities with indexed job openings.',
  },
  de: {
    title: 'Alle Gesundheitseinrichtungen',
    intro: 'Vollständiges Verzeichnis der Schweizer Gesundheitseinrichtungen mit indexierten Stellenangeboten.',
  },
  fr: {
    title: 'Tous les établissements de santé',
    intro: 'Index complet des établissements de santé suisses avec des offres d’emploi indexées.',
  },
};

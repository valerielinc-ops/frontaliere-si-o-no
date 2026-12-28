import { attestedWaitMinutes, borderWaitSample, borderWaitStatus } from '../functions/src/borderWaitQuality.js';
/**
 * Border Wait Live Map — Vite build plugin (Workstream E.1c).
 *
 * Emits a single localized "live valichi" hub page at:
 *   IT: /guida-frontaliere/mappa-live-valichi/
 *   EN: /en/cross-border-guide/live-border-crossings-map/
 *   DE: /de/grenzgaenger-ratgeber/live-grenzuebergaenge-karte/
 *   FR: /fr/guide-frontalier/carte-live-passages-frontaliers/
 *
 * Each page reuses the border-wait dataset (26 crossings, 3 regions) from
 * build-plugins/borderWaitData.ts — no new data source needed.
 *
 * Designed as a LINKBAIT asset (Workstream E.1c):
 *   - Iframe embed snippet (ready to paste for bloggers/media)
 *   - "Link back" callout with plain-text citation format
 *   - BreadcrumbList + Map + Place[] structured data
 *   - Hand-written editorial per locale (≥600 words)
 *   - Table of all 26 crossings with per-crossing link to /traffico-dogane/...
 *
 * Anti-doorway: the editorial body is locale-specific (no templated duplication
 * across locales). Static HTML is self-contained and degrades gracefully.
 *
 * Gate: SKIP_BORDER_WAIT_MAP=1 to skip in fast local builds.
 */

import path from 'node:path';
import fs from 'node:fs';
import type { Plugin } from 'vite';
import { WriteCollector } from './batchWrite';
import {
  BASE_URL,
  countHtmlBodyWords,
  MIN_INDEXABLE_WORDS,
} from './constants';
import { buildSeoPageHtml } from './shared/seoPageShell';
import { endOfContentMultiplexHtml } from './lib/adSlotHtml';
import { inlineScriptJson } from './shared/inlineJsonScript';
import {
  LINK_ACCENT_STYLE,
  renderStatGrid,
} from './shared/seoContentTokens';
import {
  prepareGuideDossierContent,
  renderGuideDossierHero,
  resolveStaticGuideVisual,
  type GuideDossierLocale,
} from './shared/guideDossier';
import {
  BORDER_WAIT_HYDRATION_ASSET_PATH,
  BORDER_WAIT_HYDRATION_JS,
  BORDER_WAIT_HYDRATION_SCRIPT_TAG,
} from './borderWaitHydrationScript';
import {
  BORDER_WAIT_CROSSINGS,
  BORDER_CROSSING_DISPLAY,
  CROSSING_TO_REGION,
  isTicinoRegion,
  BORDER_REGION_DISPLAY,
  BORDER_WAIT_LOCALES,
  BORDER_WAIT_LOCALE_PREFIX,
  BORDER_WAIT_MAP_SECTION,
  BORDER_WAIT_SECTION,
  BORDER_WAIT_TODAY_SLUG,
  type BorderWaitLocale,
  type BorderCrossingSlug,
  type BorderCrossingRegion,
} from './borderWaitData';
import { BORDER_WAIT_CADENCE, WEEKDAY_COLLECTIONS, WEEKEND_COLLECTIONS } from '../scripts/lib/border-wait-cadence.mjs';
import { borderReadingState, formatSourceDate, sourceDateIso } from '../services/dataFreshness';
import { borderCrossings } from '../data/borderCrossings';
import {
  VERIFIED_NON_TICINO_BORDER_PAGE_LABELS,
  VERIFIED_TICINO_BORDER_MAP_FACTS,
} from '../data/borderCrossingMapFacts';
import { slugifyCrossingName } from '../services/borderCrossingSlug';

// ── URL slugs for the map hub page ────────────────────────────────

export const MAP_PATH: Record<BorderWaitLocale, string> = {
  ...BORDER_WAIT_MAP_SECTION,
};

const OG_LOCALE: Record<BorderWaitLocale, string> = {
  it: 'it_CH',
  en: 'en_US',
  de: 'de_CH',
  fr: 'fr_CH',
};

function esc(s: unknown): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// ── Localized copy ────────────────────────────────────────────────

interface Copy {
  title: string;
  description: string;
  h1: string;
  quickLede: string;
  ledeP1: string;
  ledeP2: string;
  crossingsH2: string;
  crossingsP: string;
  comoRegionLabel: string;
  vareseRegionLabel: string;
  verbanoRegionLabel: string;
  bestTimesH2: string;
  bestTimesP: string;
  bestTime1: string;
  bestTime2: string;
  bestTime3: string;
  bestTime4: string;
  embedH2: string;
  embedP: string;
  embedSnippetLabel: string;
  embedCodeLabel: string;
  linkBackH3: string;
  linkBackP: string;
  historyH2: string;
  historyP: string;
  faqH2: string;
  faqQ1: string;
  faqA1: string;
  faqQ2: string;
  faqA2: string;
  faqQ3: string;
  faqA3: string;
  updatedLabel: string;
  generatedLabel: string;
  missingDateLabel: string;
  staleLabel: string;
  crossingColumn: string;
  regionColumn: string;
  liveColumn: string;
  liveLink: string;
  breadcrumbHome: string;
  breadcrumbGuide: string;
  ctaAll: string;
  ctaCalculator: string;
  mapCta: string;
  editorialH2: string;
  waitLabel: string;
  statusLabel: string;
  sourceLabel: string;
  unavailableLabel: string;
  customsOfficeLabel: string;
  customsOfficeListed: string;
  customsOfficeSource: string;
  otherCrossingsHeading: string;
  snapshotLabel: string;
  // ── Playful UI copy (Workstream UX: "più giocosa e fun") ──────────
  /** Stat-tile labels (values are locale-neutral numerals/units). */
  statCrossingsLabel: string;
  statRegionsLabel: string;
  statRefreshLabel: string;
  statCoverageLabel: string;
  /** Traffic-light legend. */
  legendIntro: string;
  legendFlowing: string;
  legendSlowing: string;
  legendQueue: string;
  /** Short headline shown on each best-time card (the full sentence stays). */
  bestTimeCard1: string;
  bestTimeCard2: string;
  bestTimeCard3: string;
  bestTimeCard4: string;
  /** What the third and fourth cards apply to; the first two show hours. */
  bestTimeWhen3: string;
  bestTimeWhen4: string;
}

const COPY: Record<BorderWaitLocale, Copy> = {
  it: {
    title: 'Valichi Italia-Svizzera in Ticino: mappa ed elenco',
    description: 'Mappa ed elenco dei valichi Italia-Svizzera in Ticino con ultima misura disponibile, fonte e ora; segnaliamo i dati assenti o scaduti.',
    h1: 'Valichi di frontiera Italia-Svizzera in Ticino: mappa ed elenco',
    quickLede: 'Consulta l’ultima misura disponibile per 26 valichi e apri la scheda del passaggio che ti interessa.',
    ledeP1: `Questa pagina raccoglie mappa ed elenco dei 26 valichi tra il Ticino e l’Italia. ${BORDER_WAIT_CADENCE.it} I dati arrivano dai servizi di navigazione: TomTom e, quando serve, altri fornitori. Accanto a ogni valore trovi la fonte e l’ora della misura. Se per un valico manca una lettura recente lo scriviamo, invece di mettere una stima al suo posto.`,
    ledeP2: 'I valichi sono divisi nei tre bacini del lavoro frontaliero ticinese: l’asse Como-Ticino (12 valichi, dall’autostrada di Chiasso-Brogeda ai passaggi minori del Mendrisiotto e della Val d’Intelvi), l’asse Varese-Ticino (12 valichi, da Gaggiolo e Ponte Tresa fino a Zenna-Dirinella sul Lago Maggiore) e l’asse Verbano-Ticino (2 valichi: Camedo nelle Centovalli e Piaggio Valmara sul lago). Ogni valico ha una pagina con l’andamento di oggi e degli ultimi 30 giorni, utile per capire quando il tuo passaggio è di solito più carico.',
    crossingsH2: 'I 26 valichi coperti',
    crossingsP: 'Qui sotto trovi i valichi monitorati, divisi per zona. Apri quello che ti interessa per vedere l’ultima misura, l’andamento di oggi e la webcam, dove disponibile. Un ufficio doganale è indicato solo con il relativo link BAZG.',
    comoRegionLabel: 'Area Como (Mendrisiotto)',
    vareseRegionLabel: 'Area Varese (Malcantone, Luganese)',
    verbanoRegionLabel: 'Area Verbano (Centovalli, Lago Maggiore)',
    bestTimesH2: 'Quando passare: come trovare l’ora con meno coda',
    bestTimesP: 'Non esiste un orario buono per tutti: ogni valico ha il suo andamento. Nella pagina di ciascun valico trovi le misure degli ultimi 30 giorni. Quando sono troppo poche, al posto del numero c’è scritto «n.d.».',
    bestTime1: 'Cerca «Attesa tipica al mattino»: è calcolata sulle misure prese tra le 6 e le 9, ora svizzera, in tutti i giorni della settimana, negli ultimi 30 giorni.',
    bestTime2: 'Cerca «Attesa tipica la sera»: stessa regola, con le misure tra le 16 e le 19.',
    bestTime3: 'Sotto il grafico degli ultimi 30 giorni leggi l’ora più scorrevole e quella più carica: se puoi scegliere quando partire, comincia da lì.',
    bestTime4: 'Se il tuo valico è carico, guarda gli altri della stessa zona e aggiungi la strada in più per raggiungerli.',
    embedH2: 'Embed: integra la mappa nel tuo sito',
    embedP: "Vuoi offrire ai tuoi lettori le misure di attesa disponibili ai valichi di frontiera? Usa lo snippet iframe qui sotto. È responsive, non serve API key e non richiede installazioni. La pagina embeddata mantiene tutti i link interni verso i singoli valichi. Chiediamo solo un link di ritorno in fondo alla tua pagina (oppure una menzione del tipo “Dati: Frontaliere Ticino”).",
    embedSnippetLabel: 'Copia questo snippet iframe',
    embedCodeLabel: 'Esempio di link di ritorno (consigliato):',
    linkBackH3: 'Link wanted back: cosa chiediamo',
    linkBackP: "I nostri dati sono gratuiti. L'unica cosa che chiediamo è un link di ritorno a questa pagina, in modo che anche i tuoi lettori possano approfondire e che i nostri crawler possano continuare ad alimentarsi. Qualsiasi formato va bene: citazione nel testo, caption del widget, fonte in fondo all'articolo. Nessun attribuzione rigida, nessun logo obbligatorio — solo un rel=\"nofollow noopener\" se stai riembeddando da un sito a bassa authority per non diluire il pagerank.",
    historyH2: 'Lo storico di ogni valico',
    historyP: 'La pagina di ogni valico mostra le ore misurate oggi, la media per giorno e per ora degli ultimi 30 giorni e gli archivi mensili, quando esistono. Servono a riconoscere le abitudini del traffico: descrivono il passato, non sono previsioni.',
    faqH2: 'Domande frequenti',
    faqQ1: "Come vengono calcolati i tempi di attesa?",
    faqA1: `Confrontiamo il tempo di percorrenza del momento con quello a strada libera, su due tratti: l’avvicinamento al valico e il passaggio fino al lato svizzero. La differenza è l’attesa. ${BORDER_WAIT_CADENCE.it} Tra una misura e l’altra la pagina mostra l’ultimo valore con la sua ora.`,
    faqQ2: "Posso fidarmi del dato per decidere se partire adesso?",
    faqA2: 'Guarda prima l’ora della misura: il numero descrive il traffico di quel momento. Tra una lettura e la successiva possono passare alcune ore, e di notte non misuriamo. Meteo, incidenti e controlli possono cambiare la situazione in poco tempo. Se il valico ha una webcam ufficiale, usala per confermare la coda prima di partire.',
    faqQ3: "Perché alcuni valichi mostrano “dati non disponibili”?",
    faqA3: 'Il numero di misure mensili è limitato. Le usiamo prima per i valichi più frequentati e poi, a rotazione, per gli altri: verso fine mese un valico può restare senza lettura recente. In quel caso scriviamo che il dato manca. Un dato mancante non vuol dire assenza di coda.',
    updatedLabel: 'Ultima osservazione',
    generatedLabel: 'Pagina generata',
    missingDateLabel: 'Data osservazione non disponibile',
    staleLabel: 'Dato scaduto: non descrive il traffico attuale',
    crossingColumn: 'Valico',
    regionColumn: 'Area',
    liveColumn: 'Misura',
    liveLink: 'Apri scheda →',
    breadcrumbHome: 'Home',
    breadcrumbGuide: 'Guida frontaliere',
    ctaAll: 'Tutti i valichi (hub)',
    ctaCalculator: 'Calcola il netto',
    mapCta: 'Apri l’elenco completo',
    editorialH2: 'Come leggere i dati',
    waitLabel: 'Tempo stimato',
    statusLabel: 'Stato',
    sourceLabel: 'Fonte',
    unavailableLabel: 'Non disponibile',
    customsOfficeLabel: 'Ufficio doganale',
    customsOfficeListed: 'elencato dal BAZG',
    customsOfficeSource: 'Fonte BAZG',
    otherCrossingsHeading: 'Altri valichi con ufficio BAZG in Grigioni',
    snapshotLabel: 'Snapshot',
    statCrossingsLabel: 'Valichi monitorati',
    statRegionsLabel: 'Aree di confine',
    statRefreshLabel: 'Misure al giorno (lun–ven)',
    statCoverageLabel: 'Misure al giorno (sab–dom)',
    legendIntro: 'Come leggere i tempi',
    legendFlowing: 'Scorre',
    legendSlowing: 'Rallenta',
    legendQueue: 'Coda',
    bestTimeCard1: 'Al mattino',
    bestTimeCard2: 'La sera',
    bestTimeCard3: 'Ora più scorrevole',
    bestTimeCard4: 'Un altro valico',
    bestTimeWhen3: 'lun–ven',
    bestTimeWhen4: 'stessa zona',
  },
  en: {
    title: 'Ticino border crossings: Italy–Switzerland map and list',
    description: 'Map and list of 26 Italy–Switzerland crossings in Ticino, with the latest available wait reading, source and time.',
    h1: 'Italy–Switzerland border crossings in Ticino: map and list',
    quickLede: 'See the latest available reading for 26 crossings and open the page for the crossing you need.',
    ledeP1: `This page maps and lists the 26 border crossings between Ticino and Italy. ${BORDER_WAIT_CADENCE.en} The data comes from navigation services: TomTom and, when needed, other providers. Next to every value you find its source and the time of the reading. If a crossing has no recent reading we say so, instead of putting an estimate in its place.`,
    ledeP2: 'The crossings fall into the three areas of cross-border work in Ticino: the Como–Ticino axis (12 crossings, from the Chiasso-Brogeda motorway to the minor ones of the Mendrisiotto and Val d’Intelvi), the Varese–Ticino axis (12 crossings, from Gaggiolo and Ponte Tresa to Zenna-Dirinella on Lake Maggiore) and the Verbano–Ticino axis (2 crossings: Camedo in the Centovalli and Piaggio Valmara on the lake). Each crossing has a page with today’s trend and the last 30 days, handy for seeing when yours is usually busiest.',
    crossingsH2: 'The 26 monitored crossings',
    crossingsP: 'Below are the monitored crossings, grouped by area. Open the one you need to see the latest reading, today’s trend and the webcam, where available. Customs offices are shown only with a link to the BAZG source.',
    comoRegionLabel: 'Como area (Mendrisiotto)',
    vareseRegionLabel: 'Varese area (Malcantone, Luganese)',
    verbanoRegionLabel: 'Verbano area (Centovalli, Lago Maggiore)',
    bestTimesH2: 'When to cross: how to find the quietest hour',
    bestTimesP: 'No single time suits everyone: every crossing has its own pattern. The page of each crossing shows the readings of the last 30 days. When there are too few, you see “n/a” instead of a number.',
    bestTime1: 'Look for “Typical morning wait”: it is based on the readings taken between 06:00 and 09:00, Swiss time, on every day of the week over the last 30 days.',
    bestTime2: 'Look for “Typical evening wait”: same rule, with the readings between 16:00 and 19:00.',
    bestTime3: 'Below the 30-day chart you can read the quietest and the busiest hour: if you can choose when to leave, start there.',
    bestTime4: 'If your crossing is busy, look at the others in the same area and add the extra drive to reach them.',
    embedH2: 'Embed: drop the map on your site',
    embedP: "Want to offer your readers the available wait readings at the border crossings? Use the iframe snippet below. It's responsive, no API key needed, no install. The embedded page keeps all its internal links to the individual crossings. We only ask for a back-link at the bottom of your page (or a mention like “Data: Frontaliere Ticino”).",
    embedSnippetLabel: 'Copy this iframe snippet',
    embedCodeLabel: 'Example back-link (recommended):',
    linkBackH3: 'Link wanted back: what we ask',
    linkBackP: "Our data are free. The only thing we ask is a back-link to this page, so that your readers can dig deeper and our crawlers can keep funding the dataset. Any format works: in-text citation, widget caption, source at article end. No rigid attribution, no mandatory logo — just rel=\"nofollow noopener\" if you are re-embedding from a low-authority site to avoid page-rank dilution.",
    historyH2: 'The history of each crossing',
    historyP: 'The page of each crossing shows the hours measured today, the average by day and hour over the last 30 days and the monthly archives, when they exist. They help you recognise traffic habits: they describe the past, they are not forecasts.',
    faqH2: 'Frequently asked questions',
    faqQ1: 'How are the wait times calculated?',
    faqA1: `We compare the current travel time with the time on a clear road, over two stretches: the approach to the crossing and the crossing itself up to the Swiss side. The difference is the wait. ${BORDER_WAIT_CADENCE.en} Between one reading and the next, the page shows the latest value with its time.`,
    faqQ2: 'Can I trust the data to decide whether to leave now?',
    faqA2: 'Check the time of the reading first: the number describes the traffic at that moment. A few hours can pass between one reading and the next, and we do not measure at night. Weather, accidents and checks can change things quickly. If the crossing has an official webcam, use it to confirm the queue before you leave.',
    faqQ3: 'Why do some crossings show “data unavailable”?',
    faqA3: 'The number of readings per month is limited. We use them first for the busiest crossings and then, in rotation, for the others: towards the end of the month a crossing may have no recent reading. In that case we say the data is missing. Missing data does not mean there is no queue.',
    updatedLabel: 'Last observation',
    generatedLabel: 'Page generated',
    missingDateLabel: 'Observation date unavailable',
    staleLabel: 'Outdated reading: not current traffic',
    crossingColumn: 'Crossing',
    regionColumn: 'Area',
    liveColumn: 'Reading',
    liveLink: 'Open details →',
    breadcrumbHome: 'Home',
    breadcrumbGuide: 'Cross-border guide',
    ctaAll: 'All crossings (hub)',
    ctaCalculator: 'Calculate net',
    mapCta: 'Open the full crossings list',
    editorialH2: 'How to read the data',
    waitLabel: 'Estimated time',
    statusLabel: 'Status',
    sourceLabel: 'Source',
    unavailableLabel: 'Unavailable',
    customsOfficeLabel: 'Customs office',
    customsOfficeListed: 'listed by BAZG',
    customsOfficeSource: 'BAZG source',
    otherCrossingsHeading: 'Other crossings with a BAZG office in Graubünden',
    snapshotLabel: 'Snapshot',
    statCrossingsLabel: 'Monitored crossings',
    statRegionsLabel: 'Border areas',
    statRefreshLabel: 'Readings per day (Mon–Fri)',
    statCoverageLabel: 'Readings per day (Sat–Sun)',
    legendIntro: 'How to read the waits',
    legendFlowing: 'Flowing',
    legendSlowing: 'Slowing',
    legendQueue: 'Queue',
    bestTimeCard1: 'In the morning',
    bestTimeCard2: 'In the evening',
    bestTimeCard3: 'Quietest hour',
    bestTimeCard4: 'Another crossing',
    bestTimeWhen3: 'Mon–Fri',
    bestTimeWhen4: 'same area',
  },
  de: {
    title: 'Grenzübergänge Tessin–Italien: Karte und Liste',
    description: 'Karte und Liste der 26 Grenzübergänge zwischen Tessin und Italien mit letzter verfügbarer Messung, Quelle und Uhrzeit.',
    h1: 'Grenzübergänge Schweiz-Italien im Tessin: Karte und Liste',
    quickLede: 'Sehen Sie die letzte verfügbare Messung für 26 Übergänge und öffnen Sie die gewünschte Seite.',
    ledeP1: `Diese Seite zeigt Karte und Liste der 26 Grenzübergänge zwischen Tessin und Italien. ${BORDER_WAIT_CADENCE.de} Die Daten stammen von Navigationsdiensten: TomTom und bei Bedarf weitere Anbieter. Neben jedem Wert stehen die Quelle und die Uhrzeit der Messung. Fehlt für einen Übergang ein aktueller Wert, schreiben wir das hin, statt eine Schätzung einzusetzen.`,
    ledeP2: 'Die Übergänge verteilen sich auf die drei Einzugsgebiete der Tessiner Grenzgänger: die Achse Como–Tessin (12 Übergänge, von der Autobahn bei Chiasso-Brogeda bis zu den kleineren im Mendrisiotto und im Val d’Intelvi), die Achse Varese–Tessin (12 Übergänge, von Gaggiolo und Ponte Tresa bis Zenna-Dirinella am Lago Maggiore) und die Achse Verbano–Tessin (2 Übergänge: Camedo im Centovalli und Piaggio Valmara am See). Jeder Übergang hat eine eigene Seite mit dem heutigen Verlauf und den letzten 30 Tagen. So sehen Sie, wann an Ihrem Übergang meist am meisten los ist.',
    crossingsH2: 'Die 26 überwachten Übergänge',
    crossingsP: 'Unten finden Sie die überwachten Übergänge nach Zone. Öffnen Sie den gewünschten Übergang für die letzte Messung, den heutigen Verlauf und die Webcam, sofern verfügbar. Zollstellen werden nur mit einem Link zur BAZG-Quelle angezeigt.',
    comoRegionLabel: 'Raum Como (Mendrisiotto)',
    vareseRegionLabel: 'Raum Varese (Malcantone, Luganese)',
    verbanoRegionLabel: 'Raum Verbano (Centovalli, Lago Maggiore)',
    bestTimesH2: 'Wann fahren: so finden Sie die ruhigste Stunde',
    bestTimesP: 'Eine gute Uhrzeit für alle gibt es nicht: Jeder Übergang hat seinen eigenen Verlauf. Auf der Seite jedes Übergangs stehen die Messungen der letzten 30 Tage. Sind es zu wenige, steht dort «k. A.» statt einer Zahl.',
    bestTime1: 'Suchen Sie nach «Übliche Wartezeit am Morgen»: Sie beruht auf den Messungen zwischen 6 und 9 Uhr Schweizer Zeit an allen Wochentagen der letzten 30 Tage.',
    bestTime2: 'Suchen Sie nach «Übliche Wartezeit am Abend»: gleiche Regel, mit den Messungen zwischen 16 und 19 Uhr.',
    bestTime3: 'Unter der Grafik der letzten 30 Tage stehen die ruhigste und die stärkste Stunde: Wenn Sie die Abfahrt wählen können, beginnen Sie dort.',
    bestTime4: 'Ist Ihr Übergang stark belastet, sehen Sie sich die anderen in derselben Zone an und rechnen Sie die zusätzliche Fahrt dorthin dazu.',
    embedH2: 'Einbetten: Karte auf Ihre Seite',
    embedP: "Möchten Sie Ihren Lesern verfügbare Wartezeitmessungen an den Grenzübergängen anbieten? Verwenden Sie den iframe-Snippet unten. Er ist responsive, benötigt keinen API-Key und keine Installation. Die eingebettete Seite behält alle internen Links zu den einzelnen Übergängen. Wir bitten nur um einen Backlink am Ende Ihrer Seite (oder eine Erwähnung wie „Daten: Frontaliere Ticino“).",
    embedSnippetLabel: 'Diesen iframe-Snippet kopieren',
    embedCodeLabel: 'Empfohlener Backlink:',
    linkBackH3: 'Link wanted back: was wir bitten',
    linkBackP: "Unsere Daten sind kostenlos. Wir bitten nur um einen Backlink auf diese Seite, damit auch Ihre Leser tiefer eintauchen können und unsere Crawler weiter finanziert werden. Jedes Format ist ok: Inline-Zitat, Widget-Caption, Quelle am Artikelende. Keine starre Zuordnung, kein Pflicht-Logo — nur rel=\"nofollow noopener\", wenn Sie von einer Low-Authority-Seite einbetten, um Pagerank-Verdünnung zu vermeiden.",
    historyH2: 'Der Verlauf jedes Übergangs',
    historyP: 'Die Seite jedes Übergangs zeigt die heute gemessenen Stunden, den Mittelwert nach Tag und Stunde der letzten 30 Tage und die Monatsarchive, sofern vorhanden. So erkennen Sie die Gewohnheiten des Verkehrs: Die Werte beschreiben die Vergangenheit, sie sind keine Prognose.',
    faqH2: 'Häufig gestellte Fragen',
    faqQ1: 'Wie werden die Wartezeiten berechnet?',
    faqA1: `Wir vergleichen die aktuelle Fahrzeit mit der Fahrzeit bei freier Strasse auf zwei Abschnitten: der Zufahrt zum Übergang und dem Übergang selbst bis zur Schweizer Seite. Die Differenz ist die Wartezeit. ${BORDER_WAIT_CADENCE.de} Zwischen zwei Messungen zeigt die Seite den letzten Wert mit seiner Uhrzeit.`,
    faqQ2: 'Kann ich mich auf die Daten verlassen?',
    faqA2: 'Achten Sie zuerst auf die Uhrzeit der Messung: Die Zahl beschreibt den Verkehr in diesem Moment. Zwischen zwei Messungen können einige Stunden liegen, und nachts messen wir nicht. Wetter, Unfälle und Kontrollen können die Lage rasch ändern. Hat der Übergang eine offizielle Webcam, prüfen Sie damit den Stau vor der Abfahrt.',
    faqQ3: 'Warum zeigen einige Übergänge „Daten nicht verfügbar“?',
    faqA3: 'Die Zahl der Messungen pro Monat ist begrenzt. Wir nutzen sie zuerst für die meistbefahrenen Übergänge und dann abwechselnd für die übrigen: Gegen Monatsende kann ein Übergang ohne aktuellen Wert bleiben. Dann schreiben wir, dass der Wert fehlt. Ein fehlender Wert bedeutet nicht, dass es keinen Stau gibt.',
    updatedLabel: 'Letzte Beobachtung',
    generatedLabel: 'Seite erstellt',
    missingDateLabel: 'Beobachtungsdatum nicht verfügbar',
    staleLabel: 'Veraltete Messung: kein aktueller Verkehr',
    crossingColumn: 'Übergang',
    regionColumn: 'Raum',
    liveColumn: 'Messung',
    liveLink: 'Details öffnen →',
    breadcrumbHome: 'Startseite',
    breadcrumbGuide: 'Grenzgänger-Leitfaden',
    ctaAll: 'Alle Übergänge (Hub)',
    ctaCalculator: 'Netto berechnen',
    mapCta: 'Vollständige Liste öffnen',
    editorialH2: 'So lesen Sie die Daten',
    waitLabel: 'Geschätzte Zeit',
    statusLabel: 'Status',
    sourceLabel: 'Quelle',
    unavailableLabel: 'Nicht verfügbar',
    customsOfficeLabel: 'Zollstelle',
    customsOfficeListed: 'im BAZG-Verzeichnis aufgeführt',
    customsOfficeSource: 'BAZG-Quelle',
    otherCrossingsHeading: 'Weitere Übergänge mit BAZG-Dienststelle in Graubünden',
    snapshotLabel: 'Snapshot',
    statCrossingsLabel: 'Überwachte Übergänge',
    statRegionsLabel: 'Grenzregionen',
    statRefreshLabel: 'Messungen pro Tag (Mo–Fr)',
    statCoverageLabel: 'Messungen pro Tag (Sa–So)',
    legendIntro: 'So lesen Sie die Wartezeiten',
    legendFlowing: 'Fliesst',
    legendSlowing: 'Zäh',
    legendQueue: 'Stau',
    bestTimeCard1: 'Am Morgen',
    bestTimeCard2: 'Am Abend',
    bestTimeCard3: 'Ruhigste Stunde',
    bestTimeCard4: 'Ein anderer Übergang',
    bestTimeWhen3: 'Mo–Fr',
    bestTimeWhen4: 'gleiche Zone',
  },
  fr: {
    title: 'Passages Italie-Suisse au Tessin : carte et liste',
    description: 'Carte et liste des 26 passages Italie-Suisse au Tessin, avec la dernière mesure disponible, sa source et son heure.',
    h1: 'Passages frontaliers Italie-Suisse au Tessin : carte et liste',
    quickLede: 'Consultez la dernière mesure disponible pour 26 passages et ouvrez la fiche qui vous intéresse.',
    ledeP1: `Cette page rassemble la carte et la liste des 26 passages frontaliers entre le Tessin et l’Italie. ${BORDER_WAIT_CADENCE.fr} Les données proviennent de services de navigation : TomTom et, si nécessaire, d’autres fournisseurs. À côté de chaque valeur figurent la source et l’heure de la mesure. Si un passage n’a pas de mesure récente, nous l’écrivons, au lieu de mettre une estimation à la place.`,
    ledeP2: 'Les passages se répartissent entre les trois bassins du travail frontalier tessinois : l’axe Côme–Tessin (12 passages, de l’autoroute de Chiasso-Brogeda aux petits postes du Mendrisiotto et du Val d’Intelvi), l’axe Varèse–Tessin (12 passages, de Gaggiolo et Ponte Tresa jusqu’à Zenna-Dirinella sur le lac Majeur) et l’axe Verbano–Tessin (2 passages : Camedo dans les Centovalli et Piaggio Valmara au bord du lac). Chaque passage a sa page avec la tendance du jour et celle des 30 derniers jours, utile pour voir quand le vôtre est d’habitude le plus chargé.',
    crossingsH2: 'Les 26 passages surveillés',
    crossingsP: 'Voici les passages surveillés, classés par secteur. Ouvrez celui qui vous intéresse pour voir la dernière mesure, la tendance du jour et la webcam, lorsqu’elle est disponible. Les bureaux de douane sont indiqués avec un lien vers la source OFDF.',
    comoRegionLabel: 'Zone Côme (Mendrisiotto)',
    vareseRegionLabel: 'Zone Varèse (Malcantone, Luganese)',
    verbanoRegionLabel: 'Zone Verbano (Centovalli, Lac Majeur)',
    bestTimesH2: 'Quand passer : trouver l’heure la plus calme',
    bestTimesP: 'Il n’existe pas d’horaire valable pour tous : chaque passage a son propre rythme. La page de chaque passage montre les mesures des 30 derniers jours. Quand elles sont trop peu nombreuses, vous lisez « n.d. » à la place du chiffre.',
    bestTime1: 'Cherchez « Attente habituelle le matin » : elle est calculée sur les mesures prises entre 6 h et 9 h, heure suisse, tous les jours de la semaine, sur les 30 derniers jours.',
    bestTime2: 'Cherchez « Attente habituelle le soir » : même règle, avec les mesures prises entre 16 h et 19 h.',
    bestTime3: 'Sous le graphique des 30 derniers jours figurent l’heure la plus calme et la plus chargée : si vous pouvez choisir votre départ, commencez par là.',
    bestTime4: 'Si votre passage est chargé, regardez les autres du même secteur et ajoutez la route en plus pour les rejoindre.',
    embedH2: 'Embed : intégrez la carte sur votre site',
    embedP: "Vous voulez offrir à vos lecteurs les mesures d'attente disponibles aux passages frontaliers ? Utilisez le snippet iframe ci-dessous. Responsive, sans clé API, sans installation. La page intégrée conserve tous ses liens internes vers les passages individuels. On demande seulement un lien retour au bas de la page (ou une mention type « Données : Frontaliere Ticino »).",
    embedSnippetLabel: 'Copier ce snippet iframe',
    embedCodeLabel: 'Lien retour recommandé :',
    linkBackH3: 'Link wanted back : ce qu\'on demande',
    linkBackP: "Nos données sont gratuites. On demande juste un lien retour vers cette page, afin que vos lecteurs puissent creuser et que nos crawlers puissent continuer à alimenter le jeu de données. N'importe quel format : citation dans le texte, caption du widget, source en bas d'article. Pas d'attribution rigide, pas de logo obligatoire — juste rel=\"nofollow noopener\" si vous réintégrez depuis un site à faible autorité pour éviter la dilution du pagerank.",
    historyH2: 'L’historique de chaque passage',
    historyP: 'La page de chaque passage montre les heures mesurées aujourd’hui, la moyenne par jour et par heure des 30 derniers jours et les archives mensuelles, quand elles existent. Elles aident à reconnaître les habitudes du trafic : elles décrivent le passé, ce ne sont pas des prévisions.',
    faqH2: 'Questions fréquentes',
    faqQ1: "Comment les temps d'attente sont-ils calculés ?",
    faqA1: `Nous comparons le temps de parcours du moment avec celui d’une route dégagée, sur deux tronçons : l’approche du passage et le passage lui-même jusqu’au côté suisse. La différence est l’attente. ${BORDER_WAIT_CADENCE.fr} Entre deux mesures, la page affiche la dernière valeur avec son heure.`,
    faqQ2: 'Puis-je me fier aux données pour décider de partir ?',
    faqA2: 'Regardez d’abord l’heure de la mesure : le chiffre décrit le trafic à ce moment-là. Quelques heures peuvent séparer deux mesures, et nous ne mesurons pas la nuit. La météo, un accident ou un contrôle peuvent vite changer la situation. Si le passage a une webcam officielle, servez-vous-en pour confirmer la file avant de partir.',
    faqQ3: 'Pourquoi certains passages affichent « données indisponibles » ?',
    faqA3: 'Le nombre de mesures par mois est limité. Nous les utilisons d’abord pour les passages les plus fréquentés, puis à tour de rôle pour les autres : vers la fin du mois, un passage peut rester sans mesure récente. Dans ce cas, nous écrivons que la donnée manque. Une donnée manquante ne signifie pas l’absence de file.',
    updatedLabel: 'Dernière observation',
    generatedLabel: 'Page générée',
    missingDateLabel: 'Date d’observation indisponible',
    staleLabel: 'Mesure périmée : trafic actuel inconnu',
    crossingColumn: 'Passage',
    regionColumn: 'Zone',
    liveColumn: 'Mesure',
    liveLink: 'Ouvrir la fiche →',
    breadcrumbHome: 'Accueil',
    breadcrumbGuide: 'Guide frontaliers',
    ctaAll: 'Tous les passages (hub)',
    ctaCalculator: 'Calculer le net',
    mapCta: 'Ouvrir la liste complète',
    editorialH2: 'Comment lire les données',
    waitLabel: 'Temps estimé',
    statusLabel: 'État',
    sourceLabel: 'Source',
    unavailableLabel: 'Indisponible',
    customsOfficeLabel: 'Bureau de douane',
    customsOfficeListed: 'répertorié par l’OFDF',
    customsOfficeSource: 'Source OFDF',
    otherCrossingsHeading: 'Autres passages avec un bureau OFDF dans les Grisons',
    snapshotLabel: 'Instantané',
    statCrossingsLabel: 'Passages surveillés',
    statRegionsLabel: 'Zones frontalières',
    statRefreshLabel: 'Mesures par jour (lun–ven)',
    statCoverageLabel: 'Mesures par jour (sam–dim)',
    legendIntro: 'Comment lire les temps',
    legendFlowing: 'Fluide',
    legendSlowing: 'Ralenti',
    legendQueue: 'File',
    bestTimeCard1: 'Le matin',
    bestTimeCard2: 'Le soir',
    bestTimeCard3: 'Heure la plus calme',
    bestTimeCard4: 'Un autre passage',
    bestTimeWhen3: 'lun–ven',
    bestTimeWhen4: 'même secteur',
  },
};

// ── Helpers ───────────────────────────────────────────────────────

function buildCrossingLiveUrl(slug: BorderCrossingSlug, locale: BorderWaitLocale): string {
  const prefix = BORDER_WAIT_LOCALE_PREFIX[locale];
  const section = BORDER_WAIT_SECTION[locale];
  const today = BORDER_WAIT_TODAY_SLUG[locale];
  return `${BASE_URL}${prefix}/${section}/${slug}/${today}/`.replace(/([^:])\/+/g, '$1/');
}

// This page's entire identity (H1, meta description, hand-written editorial
// prose in all 4 locales, "26 valichi" copy) is scoped to the original
// TICINO–Italy crossings. Every extension of BORDER_WAIT_CROSSINGS since —
// the Germania corridor (#4889) and the Grigioni/Vallese–Italy alpine one
// (#4545) — must stay out of this page's table and structured data, or the
// page would list crossings its own prose does not describe.
//
// Derived from the shared `isTicinoRegion` predicate rather than a second
// hardcoded copy of the three region slugs (AGENTS.md #6: a constant
// duplicated literally in ≥2 files goes into ONE shared module). The old
// local list was also misnamed `ITALY_REGIONS`, which stopped being true
// the moment an Italy-facing non-Ticino region existed. A future agent
// adding a Germany- or alpine-specific linkbait map page should NOT extend
// this one; it should follow the same pattern with its own copy.
export const TICINO_MAP_CROSSINGS: readonly BorderCrossingSlug[] = BORDER_WAIT_CROSSINGS.filter((slug) =>
  isTicinoRegion(CROSSING_TO_REGION[slug]),
);

const TICINO_MAP_REGION_COUNT = new Set(
  TICINO_MAP_CROSSINGS.map((slug) => CROSSING_TO_REGION[slug]),
).size;

interface MapSnapshotRow {
  waitTimeMinutes?: number;
  waitQuality?: string;
  crossingProvider?: string;
  approachProvider?: string;
  approachMinutes?: number;
  totalCrossingMinutes?: number;
  status?: 'green' | 'yellow' | 'red';
  source?: string;
  lastUpdate?: string;
}

export interface BorderWaitMapSnapshot {
  updatedAt: string | null;
  perCrossing: Partial<Record<BorderCrossingSlug, MapSnapshotRow>>;
}

const EMPTY_MAP_SNAPSHOT: BorderWaitMapSnapshot = {
  updatedAt: null,
  perCrossing: {},
};

const STATUS_LABELS: Record<BorderWaitLocale, Record<'green' | 'yellow' | 'red', string>> = {
  it: { green: 'Scorrevole', yellow: 'Moderata', red: 'Lunga' },
  en: { green: 'Free-flowing', yellow: 'Moderate', red: 'Long' },
  de: { green: 'Fliessend', yellow: 'Moderat', red: 'Lang' },
  fr: { green: 'Fluide', yellow: 'Modérée', red: 'Longue' },
};

const SOURCE_LABELS: Record<BorderWaitLocale, Record<string, string>> = {
  it: {
    bazg: 'UDSC',
    here: 'HERE',
    tomtom: 'TomTom',
    google: 'Google',
    'google-maps': 'Google',
    'google-routes': 'Google Routes',
    mapbox: 'Mapbox',
    geoapify: 'Geoapify',
    openrouteservice: 'OpenRouteService',
    graphhopper: 'GraphHopper',
    stadia: 'Stadia Maps',
    'traffic-mesh': 'Traffic mesh',
    official: 'Fonte ufficiale',
    'official+webcam': 'Fonte ufficiale + webcam',
    webcam: 'Webcam',
    static: 'Dato storico',
  },
  en: {
    bazg: 'FOCBS',
    here: 'HERE',
    tomtom: 'TomTom',
    google: 'Google',
    'google-maps': 'Google',
    'google-routes': 'Google Routes',
    mapbox: 'Mapbox',
    geoapify: 'Geoapify',
    openrouteservice: 'OpenRouteService',
    graphhopper: 'GraphHopper',
    stadia: 'Stadia Maps',
    'traffic-mesh': 'Traffic mesh',
    official: 'Official source',
    'official+webcam': 'Official source + webcam',
    webcam: 'Webcam',
    static: 'Historical data',
  },
  de: {
    bazg: 'BAZG',
    here: 'HERE',
    tomtom: 'TomTom',
    google: 'Google',
    'google-maps': 'Google',
    'google-routes': 'Google Routes',
    mapbox: 'Mapbox',
    geoapify: 'Geoapify',
    openrouteservice: 'OpenRouteService',
    graphhopper: 'GraphHopper',
    stadia: 'Stadia Maps',
    'traffic-mesh': 'Traffic mesh',
    official: 'Offizielle Quelle',
    'official+webcam': 'Offizielle Quelle + Webcam',
    webcam: 'Webcam',
    static: 'Historische Daten',
  },
  fr: {
    bazg: 'OFDF',
    here: 'HERE',
    tomtom: 'TomTom',
    google: 'Google',
    'google-maps': 'Google',
    'google-routes': 'Google Routes',
    mapbox: 'Mapbox',
    geoapify: 'Geoapify',
    openrouteservice: 'OpenRouteService',
    graphhopper: 'GraphHopper',
    stadia: 'Stadia Maps',
    'traffic-mesh': 'Traffic mesh',
    official: 'Source officielle',
    'official+webcam': 'Source officielle + webcam',
    webcam: 'Webcam',
    static: 'Donnée historique',
  },
};

function readCurrentSnapshot(rootDir: string): BorderWaitMapSnapshot {
  try {
    const raw: unknown = JSON.parse(
      fs.readFileSync(path.resolve(rootDir, 'data', 'border-wait-current.json'), 'utf-8'),
    );
    if (!raw || typeof raw !== 'object') return EMPTY_MAP_SNAPSHOT;
    const record = raw as Record<string, unknown>;
    const perCrossing = record.perCrossing;
    return {
      updatedAt: typeof record.updatedAt === 'string' ? record.updatedAt : null,
      perCrossing:
        perCrossing && typeof perCrossing === 'object'
          ? (perCrossing as BorderWaitMapSnapshot['perCrossing'])
          : {},
    };
  } catch {
    return EMPTY_MAP_SNAPSHOT;
  }
}

function buildHubUrl(locale: BorderWaitLocale): string {
  const prefix = BORDER_WAIT_LOCALE_PREFIX[locale];
  const section = BORDER_WAIT_SECTION[locale];
  return `${BASE_URL}${prefix}/${section}/`.replace(/([^:])\/+/g, '$1/');
}

function renderCrossingsList(
  locale: BorderWaitLocale,
  copy: Copy,
  current: BorderWaitMapSnapshot,
  today: Date,
): string {
  const crossings = TICINO_MAP_CROSSINGS.slice();
  const regionLabelByRegion: Partial<Record<BorderCrossingRegion, string>> = {
    'ticino-como': copy.comoRegionLabel,
    'ticino-varese': copy.vareseRegionLabel,
    'ticino-verbano': copy.verbanoRegionLabel,
  };
  const chipClassByRegion: Partial<Record<BorderCrossingRegion, string>> = {
    'ticino-como': 'bw-chip bw-chip-co',
    'ticino-varese': 'bw-chip bw-chip-va',
    'ticino-verbano': 'bw-chip bw-chip-ve',
  };
  const sourceLabels = SOURCE_LABELS[locale];
  const rows = crossings.map((slug) => {
    const name = BORDER_CROSSING_DISPLAY[slug];
    const region = CROSSING_TO_REGION[slug];
    const regionLabel = regionLabelByRegion[region] ?? BORDER_REGION_DISPLAY[region];
    const chipClass = chipClassByRegion[region] ?? 'bw-chip';
    const liveUrl = buildCrossingLiveUrl(slug, locale);
    const snapshot = current.perCrossing[slug];
    const observedAt = sourceDateIso(snapshot?.lastUpdate, today);
    const minutes = attestedWaitMinutes(snapshot, today.getTime());
    const status = borderWaitStatus(minutes);
    const source = snapshot?.source ? sourceLabels[snapshot.source] ?? snapshot.source : '—';
    const updated = formatSourceDate(snapshot?.lastUpdate, locale, today) ?? copy.missingDateLabel;
    const state = borderWaitSample(snapshot) ? borderReadingState(snapshot?.lastUpdate, today) : 'unavailable';
    const customsOffice = VERIFIED_TICINO_BORDER_MAP_FACTS[slug]?.customsOfficeListed;
    const customsMeta = customsOffice?.value === true
      ? `<span>${esc(copy.customsOfficeLabel)}: ${esc(copy.customsOfficeListed)} <a href="${esc(customsOffice.source.url)}" title="${esc(customsOffice.source.label)}" rel="noopener">${esc(copy.customsOfficeSource)}</a></span>`
      : '';
    return `<li class="bw-crossing" data-bw-crossing="${esc(slug)}" data-bw-data-state="${state}" data-bw-observed-at="${observedAt ? Date.parse(observedAt) : ''}">
      <div class="bw-crossing-main">
        <div class="bw-crossing-title">
          <a class="bw-crossing-link" href="${esc(liveUrl)}" style="${LINK_ACCENT_STYLE}">${esc(name)}</a>
          <span class="${chipClass}">${esc(regionLabel)}</span>
        </div>
        <div class="bw-crossing-readout">
          <span class="bw-readout-label">${esc(copy.waitLabel)}</span>
          <strong class="bw-wait-value" data-bw-field="totalCrossingMinutes">${esc(minutes === null ? copy.unavailableLabel : `${minutes} min`)}</strong>
          <span class="bw-status" data-bw-field="status" aria-label="${esc(copy.statusLabel)}">${esc(state === 'stale' ? copy.staleLabel : status ? STATUS_LABELS[locale][status] : copy.unavailableLabel)}</span>
        </div>
      </div>
      <div class="bw-crossing-meta">
        <span>${esc(copy.updatedLabel)} <time data-bw-field="lastUpdate"${observedAt ? ` datetime="${observedAt}"` : ''}>${esc(updated)}${state === 'stale' ? ` · ${esc(copy.staleLabel)}` : ''}</time></span>
        <span>${esc(copy.sourceLabel)} <span data-bw-field="source">${esc(source)}</span></span>
        ${customsMeta}
      </div>
      <a class="bw-crossing-cta" href="${esc(liveUrl)}" style="${LINK_ACCENT_STYLE}">${esc(copy.liveLink)}</a>
    </li>`;
  }).join('');

  return `<ul class="bw-crossings" data-bw-source-labels="${esc(JSON.stringify(sourceLabels))}" aria-label="${esc(copy.crossingsH2)}">${rows}</ul>`;
}

function renderOtherOfficialCrossings(locale: BorderWaitLocale, copy: Copy): string {
  const links = Object.entries(VERIFIED_NON_TICINO_BORDER_PAGE_LABELS).flatMap(([rawSlug, fact]) => {
    const record = borderCrossings.find((crossing) => slugifyCrossingName(crossing.name) === rawSlug);
    if (
      !record
      || record.country !== 'IT'
      || record.canton !== 'GR'
      || record.province !== 'SO'
      || !record.sources?.some((source) => source.url === fact.source.url)
      || !Object.prototype.hasOwnProperty.call(BORDER_CROSSING_DISPLAY, rawSlug)
    ) {
      return [];
    }

    const slug = rawSlug as BorderCrossingSlug;
    return [{ slug, label: fact.label, source: fact.source }];
  });
  if (links.length === 0) return '';

  const items = links.map(({ slug, label, source }) => `<li>
    <a href="${esc(buildCrossingLiveUrl(slug, locale))}" style="${LINK_ACCENT_STYLE}">${esc(label)}</a>
    <a href="${esc(source.url)}" title="${esc(source.label)}" rel="noopener">${esc(copy.customsOfficeSource)}</a>
  </li>`).join('');

  return `<section class="bw-other-crossings" aria-labelledby="bw-other-crossings-heading">
    <h3 id="bw-other-crossings-heading">${esc(copy.otherCrossingsHeading)}</h3>
    <ul>${items}</ul>
  </section>`;
}

// ── Render ────────────────────────────────────────────────────────

interface RenderedPage {
  urlPath: string;
  html: string;
  wordCount: number;
}

export function renderPage(opts: {
  locale: BorderWaitLocale;
  dateStamp: string;
  today?: Date;
  distDir?: string;
  current?: BorderWaitMapSnapshot;
}): RenderedPage {
  const { locale, distDir, current = EMPTY_MAP_SNAPSHOT, today = new Date() } = opts;
  const copy = COPY[locale];
  const urlPath = `${BORDER_WAIT_LOCALE_PREFIX[locale]}/${MAP_PATH[locale]}/`.replace(/\/+/g, '/');
  const canonicalUrl = `${BASE_URL}${urlPath}`;
  const guideVisual = resolveStaticGuideVisual(urlPath);
  if (!guideVisual) throw new Error(`[border-wait-map] Missing dossier visual for ${urlPath}`);
  const guideHero = renderGuideDossierHero({
    title: copy.h1,
    description: copy.quickLede,
    visual: guideVisual,
    locale: locale as GuideDossierLocale,
  });

  // Build the 4-locale hreflang cluster plus x-default → IT target
  // (audit-hreflang requires ≥5 entries on every page with hreflang).
  const borderWaitAltPairs = BORDER_WAIT_LOCALES.map((alt) => {
    const altPath = `${BORDER_WAIT_LOCALE_PREFIX[alt]}/${MAP_PATH[alt]}/`.replace(/\/+/g, '/');
    return { lang: alt, href: `${BASE_URL}${altPath}` };
  });
  const borderWaitXDefault = borderWaitAltPairs.find((p) => p.lang === 'it')?.href
    ?? borderWaitAltPairs[0]?.href
    ?? '';
  const alternates = [
    ...borderWaitAltPairs.map((p) => `    <link rel="alternate" hreflang="${p.lang}" href="${p.href}">`),
    ...(borderWaitXDefault ? [`    <link rel="alternate" hreflang="x-default" href="${borderWaitXDefault}">`] : []),
  ].join('\n');

  const hubUrl = buildHubUrl(locale);
  const homeUrl = locale === 'it' ? `${BASE_URL}/` : `${BASE_URL}/${locale}/`;
  const guideUrl = locale === 'it'
    ? `${BASE_URL}/guida-frontaliere/`
    : `${BASE_URL}/${locale}/${locale === 'en' ? 'cross-border-guide' : locale === 'de' ? 'grenzgaenger-ratgeber' : 'guide-frontalier'}/`;

  const crossingsList = renderCrossingsList(locale, copy, current, today);
  const otherOfficialCrossings = renderOtherOfficialCrossings(locale, copy);
  const crossingHeading = copy.crossingsH2.replace(/\b26\b/g, String(TICINO_MAP_CROSSINGS.length));
  const snapshotAt = sourceDateIso(current.updatedAt, today);
  const snapshotStamp = formatSourceDate(current.updatedAt, locale, today) ?? copy.missingDateLabel;
  const snapshotState = borderReadingState(current.updatedAt, today);

  // Embed iframe snippet — points to the hub (not the map hub itself) so the
  // widget stays generic and can be placed on any third-party site.
  const iframeSnippet = `&lt;iframe src="${hubUrl}" width="100%" height="680" style="border:0;border-radius:12px;box-shadow:0 2px 8px rgba(15,23,42,0.08)" loading="lazy" referrerpolicy="no-referrer-when-downgrade" title="${esc(copy.h1)}"&gt;&lt;/iframe&gt;
&lt;p style="font-size:12px;color:var(--color-subtle);margin-top:4px"&gt;Source: &lt;a href="${canonicalUrl}" rel="nofollow noopener"&gt;Frontaliere Ticino&lt;/a&gt;&lt;/p&gt;`;

  // Embed JSON-LD
  const breadcrumbLd = inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: copy.breadcrumbHome, item: homeUrl },
      { '@type': 'ListItem', position: 2, name: copy.breadcrumbGuide, item: guideUrl },
      { '@type': 'ListItem', position: 3, name: copy.h1, item: canonicalUrl },
    ],
  });

  // Build a Place[] list of the crossings for the Map structured data
  const places = TICINO_MAP_CROSSINGS.map((slug) => ({
    '@type': 'Place',
    // The same physical crossing is listed on four localized map pages.
    // Anchor its identity to the Italian canonical route so locale URLs do
    // not create four anonymous Place entities per crossing.
    '@id': `${buildCrossingLiveUrl(slug, 'it')}#place`,
    name: BORDER_CROSSING_DISPLAY[slug],
    url: buildCrossingLiveUrl(slug, locale),
    address: {
      '@type': 'PostalAddress',
      addressRegion: BORDER_REGION_DISPLAY[CROSSING_TO_REGION[slug]],
      addressCountry: 'CH',
    },
  }));

  const mapLd = inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'Map',
    name: copy.h1,
    description: copy.description,
    url: canonicalUrl,
    image: `${BASE_URL}${guideVisual.src}`,
    inLanguage: locale,
    mapType: 'https://schema.org/TransitMap',
    ...(snapshotAt ? { dateModified: snapshotAt } : {}),
    hasPart: places,
    publisher: {
      '@type': 'Organization',
      '@id': `${BASE_URL}/#organization`,
      name: 'Frontaliere Ticino',
      url: `${BASE_URL}/`,
    },
  });

  const faqLd = inlineScriptJson({
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    inLanguage: locale,
    mainEntity: [
      { '@type': 'Question', name: copy.faqQ1, acceptedAnswer: { '@type': 'Answer', text: copy.faqA1 } },
      { '@type': 'Question', name: copy.faqQ2, acceptedAnswer: { '@type': 'Answer', text: copy.faqA2 } },
      { '@type': 'Question', name: copy.faqQ3, acceptedAnswer: { '@type': 'Answer', text: copy.faqA3 } },
    ],
  });

  // ── Playful UI (Workstream UX) ────────────────────────────────────
  // The .bw-* rules now live in public/assets/seo-static.css (already linked
  // on this page) instead of a per-page inline <style> block — all semantic
  // --color-* tokens, no hex. The mobile horizontal-overflow fix lives in that
  // same sheet (.s-EDtWsL gains min-width:0 + max-width:min(1100px,100%)):
  // .s-EDtWsL is a grid item of the display:grid .seo-static-content wrapper;
  // min-width:auto let wide tables stretch the track past the viewport
  // (≈1116px on a 382px screen). It fixes THIS page (inner content wrapper
  // carries ONLY .s-EDtWsL) but is a NO-OP on comparisonsHubPlugin, whose
  // inner wrapper carried `seo-static-content s-EDtWsL` (specificity 0,1,1 >
  // 0,1,0, nested grid keeps min-width:auto at two levels) — tracked in #961,
  // fixed structurally in #962.

  const statGrid = renderStatGrid([
    { label: copy.statCrossingsLabel, value: String(TICINO_MAP_CROSSINGS.length), tone: 'accent' },
    { label: copy.statRegionsLabel, value: String(TICINO_MAP_REGION_COUNT), tone: 'neutral' },
    { label: copy.statRefreshLabel, value: `max ${WEEKDAY_COLLECTIONS}`, tone: 'success' },
    { label: copy.statCoverageLabel, value: `max ${WEEKEND_COLLECTIONS}`, tone: 'warning' },
  ]);

  const legend = `<div class="bw-legend" aria-label="${esc(copy.legendIntro)}">
      <span class="bw-legend-lbl">${esc(copy.legendIntro)}</span>
      <span class="bw-leg"><span class="bw-leg-dot" style="background:var(--color-success-strong)"></span>${esc(copy.legendFlowing)}</span>
      <span class="bw-leg"><span class="bw-leg-dot" style="background:var(--color-warning-strong)"></span>${esc(copy.legendSlowing)}</span>
      <span class="bw-leg"><span class="bw-leg-dot" style="background:var(--color-danger-strong)"></span>${esc(copy.legendQueue)}</span>
    </div>`;

  // Where the measured answer is on each crossing page. No hour is recommended
  // here: this page covers 26 crossings and none of them share a pattern.
  const bestTimeWindows = ['6–9', '16–19', copy.bestTimeWhen3, copy.bestTimeWhen4];
  const bestTimeNames = [copy.bestTimeCard1, copy.bestTimeCard2, copy.bestTimeCard3, copy.bestTimeCard4];
  const bestTimeBodies = [copy.bestTime1, copy.bestTime2, copy.bestTime3, copy.bestTime4];
  const bestTimeCards = `<div class="bw-times">${[0, 1, 2, 3].map((i) => `<div class="bw-time">
        <div class="bw-time-h">
          <span class="bw-time-name">${esc(bestTimeNames[i])}</span>
          <span class="bw-time-win">${esc(bestTimeWindows[i])}</span>
        </div>
        <p class="bw-time-p">${esc(bestTimeBodies[i])}</p>
      </div>`).join('')}</div>`;

  const breadcrumbHtml = `
    <nav class="s-Vigh-K">
      <a href="${esc(homeUrl)}" style="${LINK_ACCENT_STYLE}">${esc(copy.breadcrumbHome)}</a>
      <span> / </span>
      <a href="${esc(guideUrl)}" style="${LINK_ACCENT_STYLE}">${esc(copy.breadcrumbGuide)}</a>
      <span> / </span>
      <span>${esc(copy.h1)}</span>
    </nav>
  `;
  const snapshotMetaHtml = `
      <div class="bw-head-row">
        <p class="s-GMBtq0" style="margin:0">${esc(copy.generatedLabel)} · <time datetime="${today.toISOString()}">${esc(formatSourceDate(today.toISOString(), locale, today))}</time></p>
        <span class="bw-live"><span class="bw-live-dot" aria-hidden="true"></span><span data-bw-live-badge data-bw-live="false" data-bw-observed-at="${snapshotAt ? Date.parse(snapshotAt) : ''}">${esc(`${copy.snapshotLabel} · ${snapshotStamp}${snapshotState === 'stale' ? ` · ${copy.staleLabel}` : ''}`)}</span></span>
      </div>
  `;
  const body = `
    ${statGrid}
    <section class="bw-data-area" aria-labelledby="bw-data-heading">
      <div class="bw-data-head">
        <div>
          <h2 id="bw-data-heading" class="s-ZQhDLv">${esc(crossingHeading)}</h2>
          <p class="s-AMzWJZ">${esc(copy.crossingsP)}</p>
        </div>
        <a class="s-cta bw-map-cta" href="${esc(hubUrl)}">${esc(copy.mapCta)}</a>
      </div>
      ${legend}
      ${crossingsList}
      ${otherOfficialCrossings}
    </section>
    <section class="s-KZc0LQ">
      <h2 class="s-ZQhDLv">${esc(copy.bestTimesH2)}</h2>
      <p class="s-AMzWJZ">${esc(copy.bestTimesP)}</p>
      ${bestTimeCards}
    </section>
    <section class="s-KZc0LQ">
      <h2 class="s-ZQhDLv">${esc(copy.historyH2)}</h2>
      <p class="s-5DjKKm">${esc(copy.historyP)}</p>
    </section>
    <section class="s-AV5A4S">
      <h2 class="s-UYLzwC">${esc(copy.embedH2)}</h2>
      <p class="s-x-Uh3I">${esc(copy.embedP)}</p>
      <p class="s-d2yCXP">${esc(copy.embedSnippetLabel)}</p>
      <pre class="s-7jSP06"><code>${iframeSnippet}</code></pre>
      <h3 class="s-8qAk8z">${esc(copy.linkBackH3)}</h3>
      <p class="s-pz9soM">${esc(copy.linkBackP)}</p>
    </section>
    <section class="s-KZc0LQ">
      <h2 class="s-UYLzwC">${esc(copy.faqH2)}</h2>
      <details class="s-bOXb_q">
        <summary class="s-evnceI">${esc(copy.faqQ1)}</summary>
        <p class="s-dbDev_">${esc(copy.faqA1)}</p>
      </details>
      <details class="s-bOXb_q">
        <summary class="s-evnceI">${esc(copy.faqQ2)}</summary>
        <p class="s-dbDev_">${esc(copy.faqA2)}</p>
      </details>
      <details class="s-bOXb_q">
        <summary class="s-evnceI">${esc(copy.faqQ3)}</summary>
        <p class="s-dbDev_">${esc(copy.faqA3)}</p>
      </details>
    </section>
    <section class="s-KZc0LQ bw-editorial">
      <h2 class="s-ZQhDLv">${esc(copy.editorialH2)}</h2>
      <p class="s-5DjKKm">${esc(copy.ledeP1)}</p>
      <p class="s-5DjKKm">${esc(copy.ledeP2)}</p>
    </section>
    <section class="s-p1QaOi">
      <a href="${esc(hubUrl)}" class="s-cta bw-map-cta">${esc(copy.ctaAll)}</a>
      <a class="s-uuWBdZ" href="${esc(homeUrl)}">${esc(copy.ctaCalculator)}</a>
    </section>
  `;

  const preparedBody = prepareGuideDossierContent(body, locale as GuideDossierLocale);
  const articleHtml = `<article class="guide-dossier-copy guide-dossier-live-map">${preparedBody.html}</article>`;
  const visibleContentHtml = `${breadcrumbHtml}${snapshotMetaHtml}${guideHero}${preparedBody.tocHtml}${articleHtml}`;
  const wordCount = countHtmlBodyWords(visibleContentHtml);
  // buildSeoPageHtml already provides the crawler-facing <main> landmark.
  // Keep this class on a neutral wrapper so the page has one main landmark.
  const bodyHtml = `<div class="s-EDtWsL guide-dossier-page guide-dossier-live-map">${visibleContentHtml}${endOfContentMultiplexHtml({ indexable: wordCount >= MIN_INDEXABLE_WORDS, contentHtml: visibleContentHtml })}${BORDER_WAIT_HYDRATION_SCRIPT_TAG}</div>`;

  const html = buildSeoPageHtml({
    locale,
    title: copy.title,
    description: copy.description,
    canonicalUrl,
    robots: wordCount >= MIN_INDEXABLE_WORDS ? 'index,follow' : 'noindex,follow',
    ogType: 'website',
    ogLocale: OG_LOCALE[locale],
    ogImage: `${BASE_URL}${guideVisual.src}`,
    ogImageWidth: guideVisual.width,
    ogImageHeight: guideVisual.height,
    ogImageType: 'image/jpeg',
    ogImageAlt: guideVisual.alt[locale],
    extraHeadHtml: `<link rel="preload" as="image" href="${esc(`${BASE_URL}${guideVisual.src}`)}" type="image/jpeg" fetchpriority="high">`,
    hreflangHtml: alternates,
    jsonLdScripts: [breadcrumbLd, mapLd, faqLd],
    bodyHtml,
    distDir,
    hubChrome: { hubKey: 'guida', activeSubTab: 'border' },
  });

  return { urlPath, html, wordCount };
}

// ── Plugin ────────────────────────────────────────────────────────

export function borderWaitMapPlugin(rootDir: string): Plugin {
  return {
    name: 'border-wait-map-landing',
    apply: 'build',
    async closeBundle() {
      if (process.env.SKIP_BORDER_WAIT_MAP === '1') {
        console.log('\x1b[36m[border-wait-map]\x1b[0m skipped (SKIP_BORDER_WAIT_MAP=1)');
        return;
      }
      const distDir = path.resolve(rootDir, 'dist');
      const collector = new WriteCollector({ distDir, pluginName: 'borderWaitMapPlugin' });
      const today = new Date();
      const dateStamp = today.toISOString().slice(0, 10);
      const current = readCurrentSnapshot(rootDir);
      const sitemapEntries: string[] = [];

      // The full border-wait plugin normally emits this shared asset. The
      // fast build intentionally skips that plugin, but still renders this
      // map, so keep the map's hydration contract self-contained there.
      if (process.env.SKIP_BORDER_WAIT === '1') {
        try {
          const assetPath = path.join(distDir, BORDER_WAIT_HYDRATION_ASSET_PATH.replace(/^\//, ''));
          fs.mkdirSync(path.dirname(assetPath), { recursive: true });
          fs.writeFileSync(assetPath, BORDER_WAIT_HYDRATION_JS, 'utf-8');
        } catch (err) {
          console.warn(`[border-wait-map] failed to write ${BORDER_WAIT_HYDRATION_ASSET_PATH}`, err);
        }
      }

      for (const locale of BORDER_WAIT_LOCALES) {
        const render = renderPage({ locale, dateStamp, today, distDir, current });

        if (render.wordCount < MIN_INDEXABLE_WORDS) {
          console.warn(`\x1b[33m[border-wait-map]\x1b[0m ${locale} below MIN_INDEXABLE_WORDS (${render.wordCount}) — will be noindex`);
        }

        const indexPath = path.join(distDir, render.urlPath, 'index.html');
        const flatPath = path.join(distDir, render.urlPath.replace(/\/+$/, '') + '.html');
        collector.add(indexPath, render.html);
        collector.add(flatPath, render.html);

        sitemapEntries.push(
          `  <url>\n    <loc>${BASE_URL}${render.urlPath}</loc>\n    <changefreq>weekly</changefreq>\n    <priority>0.6</priority>\n  </url>`,
        );
      }

      if (sitemapEntries.length > 0) {
        const sitemapXml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${sitemapEntries.join('\n')}\n</urlset>\n`;
        try {
          fs.mkdirSync(distDir, { recursive: true });
          fs.writeFileSync(path.join(distDir, 'sitemap-border-wait-map.xml'), sitemapXml, 'utf-8');

          const masterSitemap = path.join(distDir, 'sitemap.xml');
          if (fs.existsSync(masterSitemap)) {
            let idx = fs.readFileSync(masterSitemap, 'utf-8');
            if (!idx.includes('sitemap-border-wait-map.xml')) {
              idx = idx.replace(
                '</sitemapindex>',
                `  <sitemap>\n    <loc>${BASE_URL}/sitemap-border-wait-map.xml</loc>\n    <lastmod>${dateStamp}</lastmod>\n  </sitemap>\n</sitemapindex>`,
              );
            } else {
              idx = idx.replace(
                /(<loc>https:\/\/frontaliereticino\.ch\/sitemap-border-wait-map\.xml<\/loc>\s*<lastmod>)\d{4}-\d{2}-\d{2}(<\/lastmod>)/,
                `$1${dateStamp}$2`,
              );
            }
            fs.writeFileSync(masterSitemap, idx, 'utf-8');
          }
        } catch (err) {
          console.warn('\x1b[33m[border-wait-map]\x1b[0m sitemap write failed:', err);
        }
      }

      const t0 = Date.now();
      const written = await collector.flush();
      console.log(`\x1b[36m[border-wait-map]\x1b[0m Generated ${BORDER_WAIT_LOCALES.length} locale map-hub pages — flushed ${written} files in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    },
  };
}

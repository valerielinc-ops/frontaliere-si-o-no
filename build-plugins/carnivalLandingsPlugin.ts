/** Static, four-locale pages for the official 2027 Rabadan and Ticino carnival guide. */

import fs from 'node:fs';
import path from 'node:path';
import {
  CARNIVAL_LOCALES,
  CARNIVAL_PAGE_IDS,
  buildCarnivalLandingPath,
  type CarnivalLocale,
  type CarnivalPageId,
} from './carnivalLandingsData';
import { BASE_URL, MIN_INDEXABLE_WORDS, countHtmlBodyWords } from './constants';
import { buildLocaleAlternateBlock } from './shared/localeAlternateBlock';
import { formatPageGenerationDate } from './shared/pageGenerationDate';
import { COMPLETE_WORK_GUIDE_HREF } from './shared/pillarGuideHrefs';
import { buildSeoPageHtml } from './shared/seoPageShell';
import {
  BODY_STYLE,
  H1_STYLE,
  H3_STYLE,
  H2_STYLE,
  HERO_EYEBROW_STYLE,
  LEDE_STYLE,
  LINK_ACCENT_STYLE,
  renderStatGrid,
} from './shared/seoContentTokens';
import { WriteCollector } from './batchWrite';

const RABADAN_RELEASE_URL =
  'https://rabadan.ch/wp-content/uploads/2026/12/20261209Comunicato-stampa-prevendita.pdf';
const RABADAN_PRESS_URL = 'https://rabadan.ch/area-stampa/';
const NEBIOPOLI_PROGRAM_URL = 'https://www.nebiopoli.ch/programma';
const NEBIOPOLI_EVENT_PATH: Record<CarnivalLocale, string> = {
  it: '/eventi/ticino/chiasso/carnevale-nebiopoli-2027-01-20/',
  en: '/en/events/ticino/chiasso/carnevale-nebiopoli-2027-01-20/',
  de: '/de/veranstaltungen/tessin/chiasso/carnevale-nebiopoli-2027-01-20/',
  fr: '/fr/evenements/tessin/chiasso/carnevale-nebiopoli-2027-01-20/',
};
const ROW_SOURCES: Record<CarnivalPageId, readonly ('rabadan' | 'nebiopoli')[]> = {
  rabadan: ['rabadan', 'rabadan', 'rabadan', 'rabadan', 'rabadan', 'rabadan'],
  guide: ['nebiopoli', 'rabadan'],
};

interface CarnivalRow {
  readonly date: string;
  readonly title: string;
  readonly detail: string;
}

interface CarnivalPageCopy {
  readonly title: string;
  readonly description: string;
  readonly eyebrow: string;
  readonly h1: string;
  readonly lede: string;
  readonly stats: ReadonlyArray<{ label: string; value: string; tone: 'accent' | 'success' | 'warning' }>;
  readonly intro: string;
  readonly sectionTitle: string;
  readonly sourceNote: string;
  readonly rows: readonly CarnivalRow[];
  readonly detailTitle: string;
  readonly detail: string;
  readonly sourceTitle: string;
  readonly rabadanSourceLabel: string;
  readonly rabadanPressLabel: string;
  readonly nebiopoliSourceLabel: string;
  readonly relatedTitle: string;
  readonly relatedRabadanLabel: string;
  readonly relatedGuideLabel: string;
  readonly relatedNebiopoliEventLabel: string;
  readonly relatedNebiopoliLabel: string;
}

const COPY: Record<CarnivalLocale, Record<CarnivalPageId, CarnivalPageCopy>> = {
  it: {
    rabadan: {
      title: 'Rabadan 2027 a Bellinzona: date e programma annunciato',
      description:
        'Il Rabadan torna a Bellinzona dal 4 al 9 febbraio 2027. Date e appuntamenti annunciati nel comunicato ufficiale della 164ª edizione.',
      eyebrow: 'Carnevale di Bellinzona · 164ª edizione',
      h1: 'Rabadan 2027 a Bellinzona: programma e date',
      lede: 'Sei giorni di carnevale, da giovedì 4 a martedì 9 febbraio 2027, con gli appuntamenti annunciati dagli organizzatori.',
      stats: [
        { label: 'Edizione', value: '164ª', tone: 'accent' },
        { label: 'Date', value: '4–9 febbraio', tone: 'success' },
        { label: 'Città', value: 'Bellinzona', tone: 'warning' },
      ],
      intro:
        'Il comunicato della Società Carnevale Rabadan del 9 dicembre 2026 presenta la 164ª edizione, in programma a Bellinzona da giovedì 4 a martedì 9 febbraio 2027. Il programma completo e ulteriori informazioni sulla manifestazione sono annunciati prossimamente sul sito Rabadan. Questa pagina raccoglie gli appuntamenti già resi noti, senza aggiungere orari o dettagli che l’organizzazione non ha ancora pubblicato.',
      sectionTitle: 'Appuntamenti annunciati, giorno per giorno',
      sourceNote: 'Le date e gli appuntamenti qui sotto seguono il comunicato ufficiale del 9 dicembre 2026:',
      rows: [
        { date: 'Giovedì 4 febbraio', title: 'Apertura del Regno', detail: 'Sono annunciati il Pranzo del Cuore, la consegna delle chiavi del Regno a Re Rabadan in Piazza Collegiata e l’Opening Party Show con JAM Live Shock Band e ATN – About That Night.' },
        { date: 'Venerdì 5 febbraio', title: 'Corteo dei Bambini', detail: 'Dopo il tradizionale Pranzo degli Anziani è previsto il Corteo dei Bambini. In serata il Capannone Eventi ospita gli Eiffel 65.' },
        { date: 'Sabato 6 febbraio', title: 'Guggen e musica', detail: 'Il programma annuncia la visita della Corte al mercato cittadino, il Corteo delle Guggen e il loro concerto in Piazza Collegiata. In serata sono previsti Cristina D’Avena & Gem Boy.' },
        { date: 'Domenica 7 febbraio', title: 'Grande Corteo Mascherato', detail: 'Dopo l’esibizione delle Guggen ospiti si svolge il Grande Corteo Mascherato. La serata prosegue con Gianmarco Bagutti e la sua Orchestra Italiana e con il DJ set di DJ KOMMY.' },
        { date: 'Lunedì 8 febbraio', title: 'Città dei Bambini', detail: 'Torna la Città dei Bambini con giochi, merenda e Baby Dance. Per la sera sono annunciati il Radio Ticino Party Show e gli Sgaffy.' },
        { date: 'Martedì 9 febbraio · Martedì Grasso', title: 'Pranzo popolare e chiusura', detail: 'Il Pranzo popolare propone risotto e luganighe con i Cuochi di Re Rabadan e Doppia Linea. In serata sono annunciati Simon & Mac, la riconsegna delle chiavi, Prezioso e Dino Brown.' },
      ],
      detailTitle: 'Biglietti e trasporti pubblici',
      detail:
        'Il comunicato annuncia un’offerta di trasporto pubblico potenziata e precisa che i titoli d’accesso valgono anche come titolo di trasporto secondo condizioni e fasce orarie. Il comunicato non riporta tutte le fasce: prima di partire, controlla sul sito ufficiale i dettagli aggiornati di accesso, biglietti e mobilità.',
      sourceTitle: 'Fonti ufficiali',
      rabadanSourceLabel: 'Comunicato Rabadan del 9 dicembre 2026 (PDF)',
      rabadanPressLabel: 'Area stampa Rabadan',
      nebiopoliSourceLabel: 'Programma ufficiale Nebiopoli',
      relatedTitle: 'Approfondisci',
      relatedRabadanLabel: 'Aggiornamenti dell’organizzazione Rabadan',
      relatedGuideLabel: 'Guida ai carnevali ticinesi 2027',
      relatedNebiopoliEventLabel: 'Scheda Nebiopoli nel calendario eventi',
      relatedNebiopoliLabel: 'Programma Nebiopoli a Chiasso',
    },
    guide: {
      title: 'Carnevali in Ticino 2027: Nebiopoli e Rabadan',
      description:
        'Date e fonti ufficiali per due appuntamenti del carnevale ticinese 2027: Nebiopoli a Chiasso e Rabadan a Bellinzona.',
      eyebrow: 'Calendario eventi · Ticino 2027',
      h1: 'Carnevali in Ticino 2027: Nebiopoli e Rabadan',
      lede: 'Due programmi ufficiali, in due città e in settimane diverse: Chiasso a gennaio e Bellinzona a febbraio.',
      stats: [
        { label: 'Manifestazioni', value: '2', tone: 'accent' },
        { label: 'Periodo', value: 'Gennaio–febbraio', tone: 'success' },
        { label: 'Località', value: 'Chiasso · Bellinzona', tone: 'warning' },
      ],
      intro:
        'Questa guida confronta due manifestazioni per cui gli organizzatori hanno pubblicato informazioni ufficiali per il 2027. Il Nebiopoli si svolge a Chiasso dal 20 al 24 gennaio per la 67ª edizione; il Rabadan porta il carnevale a Bellinzona dal 4 al 9 febbraio per la 164ª edizione. Le date non si sovrappongono e i programmi restano distinti: per orari, biglietti e aggiornamenti fa fede la pagina ufficiale di ciascun organizzatore.',
      sectionTitle: 'Date e caratteristiche',
      sourceNote: 'Il riepilogo usa le date riportate nei programmi e comunicati degli organizzatori:',
      rows: [
        { date: '20–24 gennaio 2027', title: 'Nebiopoli · Chiasso', detail: 'Il programma ufficiale presenta la 67ª edizione. Indica il Corteo dei Bambini e il Corteo notturno delle Guggen venerdì 22 gennaio, e il Corteo Mascherato a circuito chiuso sabato 23 gennaio. La pagina dell’organizzazione contiene il programma, le condizioni dei biglietti e le informazioni sul trasporto pubblico.', },
        { date: '4–9 febbraio 2027', title: 'Rabadan · Bellinzona', detail: 'Il comunicato del 9 dicembre presenta la 164ª edizione e sei giorni di appuntamenti. Tra quelli annunciati figurano il Corteo dei Bambini il 5 febbraio, il Corteo delle Guggen il 6 e il Grande Corteo Mascherato il 7. La pagina dedicata raccoglie il programma reso noto e i collegamenti agli aggiornamenti ufficiali.', },
      ],
      detailTitle: 'Come usare questo riepilogo',
      detail:
        'Nebiopoli e Rabadan sono organizzati da comitati diversi e hanno biglietterie e regole di accesso proprie. Il programma Nebiopoli specifica che il trasporto incluso nei biglietti segue il normale orario dei mezzi e che non sono previste corse supplementari. Per Rabadan, il comunicato annuncia trasporti potenziati ma rimanda alle condizioni e alle fasce previste. Verifica le informazioni pratiche sulla fonte ufficiale prima di organizzare il viaggio.',
      sourceTitle: 'Programmi e fonti primarie',
      rabadanSourceLabel: 'Comunicato Rabadan del 9 dicembre 2026 (PDF)',
      rabadanPressLabel: 'Area stampa Rabadan',
      nebiopoliSourceLabel: 'Programma ufficiale Nebiopoli',
      relatedTitle: 'Pagine collegate',
      relatedRabadanLabel: 'Programma Rabadan 2027',
      relatedGuideLabel: 'Riepilogo dei carnevali ticinesi',
      relatedNebiopoliLabel: 'Programma Nebiopoli a Chiasso',
    },
  },
  en: {
    rabadan: {
      title: 'Rabadan 2027 in Bellinzona: dates and announced programme',
      description:
        'Rabadan returns to Bellinzona from 4 to 9 February 2027. Dates and events announced for the 164th edition by the official press release.',
      eyebrow: 'Bellinzona Carnival · 164th edition',
      h1: 'Rabadan 2027 in Bellinzona: dates and programme',
      lede: 'Six days of carnival, from Thursday 4 to Tuesday 9 February 2027, with events announced by the organisers.',
      stats: [
        { label: 'Edition', value: '164th', tone: 'accent' },
        { label: 'Dates', value: '4–9 February', tone: 'success' },
        { label: 'Town', value: 'Bellinzona', tone: 'warning' },
      ],
      intro:
        'The Società Carnevale Rabadan press release of 9 December 2026 presents the 164th edition, scheduled in Bellinzona from Thursday 4 to Tuesday 9 February 2027. The full programme and further event information are due to be published on the Rabadan website. This page lists the events announced so far and does not add times or details that the organisers have not published.',
      sectionTitle: 'Announced events, day by day',
      sourceNote: 'The dates and events below follow Rabadan’s official press release of 9 December 2026:',
      rows: [
        { date: 'Thursday 4 February', title: 'Opening of the Kingdom', detail: 'The announced events are the Pranzo del Cuore, the handover of the Kingdom’s keys to King Rabadan in Piazza Collegiata, and the Opening Party Show with JAM Live Shock Band and ATN – About That Night.' },
        { date: 'Friday 5 February', title: 'Children’s parade', detail: 'The traditional lunch for older residents is followed by the children’s parade. Eiffel 65 are scheduled to perform in the Events Pavilion in the evening.' },
        { date: 'Saturday 6 February', title: 'Guggen parade and music', detail: 'The programme lists a visit by the Court to the town market, the Guggen parade and their concert in Piazza Collegiata. Cristina D’Avena & Gem Boy are announced for the evening.' },
        { date: 'Sunday 7 February', title: 'Great Masked Parade', detail: 'The Great Masked Parade follows a performance by guest Guggen groups. The evening programme names Gianmarco Bagutti and his Italian Orchestra, followed by a DJ set with DJ KOMMY.' },
        { date: 'Monday 8 February', title: 'Children’s City', detail: 'Children’s City returns with games, a snack and Baby Dance. The evening programme lists the Radio Ticino Party Show and Sgaffy.' },
        { date: 'Tuesday 9 February · Shrove Tuesday', title: 'Community lunch and closing', detail: 'The community lunch features risotto and luganighe prepared by King Rabadan’s cooks, accompanied by Doppia Linea. Simon & Mac, the return of the keys, Prezioso and Dino Brown are announced for the evening.' },
      ],
      detailTitle: 'Tickets and public transport',
      detail:
        'The release announces enhanced public transport and says admission tickets also serve as transport tickets under the stated conditions and time windows. It does not list every time window: check the official website for current admission, ticket and travel details before setting off.',
      sourceTitle: 'Official sources',
      rabadanSourceLabel: 'Rabadan press release, 9 December 2026 (PDF)',
      rabadanPressLabel: 'Rabadan press area',
      nebiopoliSourceLabel: 'Official Nebiopoli programme',
      relatedTitle: 'Related pages',
      relatedRabadanLabel: 'Rabadan organiser updates',
      relatedGuideLabel: 'Ticino carnival guide 2027',
      relatedNebiopoliEventLabel: 'Nebiopoli event listing',
      relatedNebiopoliLabel: 'Nebiopoli programme in Chiasso',
    },
    guide: {
      title: 'Carnivals in Ticino 2027: Nebiopoli and Rabadan',
      description:
        'Dates and official sources for two Ticino carnival events in 2027: Nebiopoli in Chiasso and Rabadan in Bellinzona.',
      eyebrow: 'Event calendar · Ticino 2027',
      h1: 'Carnivals in Ticino 2027: Nebiopoli and Rabadan',
      lede: 'Two official programmes, in two towns and different weeks: Chiasso in January and Bellinzona in February.',
      stats: [
        { label: 'Events', value: '2', tone: 'accent' },
        { label: 'Period', value: 'January–February', tone: 'success' },
        { label: 'Towns', value: 'Chiasso · Bellinzona', tone: 'warning' },
      ],
      intro:
        'This guide compares two events for which the organisers have published official information for 2027. Nebiopoli takes place in Chiasso from 20 to 24 January for its 67th edition; Rabadan brings carnival to Bellinzona from 4 to 9 February for its 164th edition. The dates do not overlap and the programmes are separate. Each organiser’s official page is the reference for times, tickets and updates.',
      sectionTitle: 'Dates and highlights',
      sourceNote: 'This overview uses the dates published in the organisers’ programmes and press release:',
      rows: [
        { date: '20–24 January 2027', title: 'Nebiopoli · Chiasso', detail: 'The official programme presents the 67th edition. It lists the Children’s Parade and the night Guggen parade on Friday 22 January, followed by the closed-circuit Masked Parade on Saturday 23 January. The organiser’s page has the programme, ticket conditions and public-transport information.' },
        { date: '4–9 February 2027', title: 'Rabadan · Bellinzona', detail: 'The 9 December release presents the 164th edition and six days of events. Announced highlights include the Children’s Parade on 5 February, the Guggen parade on 6 February and the Great Masked Parade on 7 February. The dedicated page brings together the announced programme and links to official updates.' },
      ],
      detailTitle: 'Using this overview',
      detail:
        'Nebiopoli and Rabadan are run by different committees, with separate ticket offices and entry rules. Nebiopoli says that public transport included with tickets follows the regular timetable and that no extra services are planned. Rabadan’s release announces enhanced transport but refers readers to the applicable conditions and time windows. Check practical details with the official organiser before planning your journey.',
      sourceTitle: 'Programmes and primary sources',
      rabadanSourceLabel: 'Rabadan press release, 9 December 2026 (PDF)',
      rabadanPressLabel: 'Rabadan press area',
      nebiopoliSourceLabel: 'Official Nebiopoli programme',
      relatedTitle: 'Related pages',
      relatedRabadanLabel: 'Rabadan 2027 programme',
      relatedGuideLabel: 'Ticino carnival overview',
      relatedNebiopoliLabel: 'Nebiopoli programme in Chiasso',
    },
  },
  de: {
    rabadan: {
      title: 'Rabadan 2027 in Bellinzona: Termine und angekündigtes Programm',
      description:
        'Der Rabadan findet vom 4. bis 9. Februar 2027 in Bellinzona statt. Termine und Anlässe der 164. Ausgabe laut offizieller Mitteilung.',
      eyebrow: 'Fasnacht Bellinzona · 164. Ausgabe',
      h1: 'Rabadan 2027 in Bellinzona: Termine und Programm',
      lede: 'Sechs Fasnachtstage von Donnerstag, 4. bis Dienstag, 9. Februar 2027, mit den von den Organisatoren angekündigten Anlässen.',
      stats: [
        { label: 'Ausgabe', value: '164.', tone: 'accent' },
        { label: 'Termine', value: '4.–9. Februar', tone: 'success' },
        { label: 'Ort', value: 'Bellinzona', tone: 'warning' },
      ],
      intro:
        'Die Mitteilung der Società Carnevale Rabadan vom 9. Dezember 2026 stellt die 164. Ausgabe vor, die von Donnerstag, 4. bis Dienstag, 9. Februar 2027 in Bellinzona stattfindet. Das vollständige Programm und weitere Informationen sollen später auf der Rabadan-Website erscheinen. Diese Seite fasst die bereits angekündigten Anlässe zusammen und ergänzt keine Uhrzeiten oder Einzelheiten, die der Veranstalter noch nicht veröffentlicht hat.',
      sectionTitle: 'Angekündigte Anlässe nach Tagen',
      sourceNote: 'Die folgenden Termine und Anlässe stammen aus der offiziellen Rabadan-Mitteilung vom 9. Dezember 2026:',
      rows: [
        { date: 'Donnerstag, 4. Februar', title: 'Eröffnung des Königreichs', detail: 'Angekündigt sind das Pranzo del Cuore, die Übergabe der Schlüssel des Königreichs an König Rabadan auf der Piazza Collegiata und die Opening Party Show mit JAM Live Shock Band und ATN – About That Night.' },
        { date: 'Freitag, 5. Februar', title: 'Kinderumzug', detail: 'Auf das traditionelle Mittagessen für ältere Menschen folgt der Kinderumzug. Am Abend treten die Eiffel 65 im Festzelt auf.' },
        { date: 'Samstag, 6. Februar', title: 'Guggenumzug und Musik', detail: 'Das Programm nennt einen Besuch der Corte auf dem Stadtmarkt, den Guggenumzug und ihr Konzert auf der Piazza Collegiata. Für den Abend sind Cristina D’Avena & Gem Boy angekündigt.' },
        { date: 'Sonntag, 7. Februar', title: 'Grosser Maskenumzug', detail: 'Nach einem Auftritt der Gast-Guggen folgt der Grosse Maskenumzug. Für den Abend nennt das Programm Gianmarco Bagutti und sein Orchestra Italiana sowie ein DJ-Set mit DJ KOMMY.' },
        { date: 'Montag, 8. Februar', title: 'Kinderstadt', detail: 'Die Kinderstadt kehrt mit Spielen, Zvieri und Baby Dance zurück. Am Abend sind die Radio Ticino Party Show und Sgaffy vorgesehen.' },
        { date: 'Dienstag, 9. Februar · Schmutziger Dienstag', title: 'Gemeinsames Mittagessen und Abschluss', detail: 'Beim öffentlichen Mittagessen gibt es Risotto und Luganighe, zubereitet von den Köchen von König Rabadan und begleitet von Doppia Linea. Für den Abend sind Simon & Mac, die Rückgabe der Schlüssel, Prezioso und Dino Brown angekündigt.' },
      ],
      detailTitle: 'Eintritt und öffentlicher Verkehr',
      detail:
        'Die Mitteilung kündigt ein erweitertes Angebot im öffentlichen Verkehr an. Eintrittstickets gelten unter den genannten Bedingungen und Zeitfenstern zugleich als Fahrausweis. Die Mitteilung führt nicht alle Zeitfenster auf: Prüfe vor der Anreise die aktuellen Angaben zu Eintritt, Tickets und Verkehr auf der offiziellen Website.',
      sourceTitle: 'Offizielle Quellen',
      rabadanSourceLabel: 'Rabadan-Mitteilung vom 9. Dezember 2026 (PDF)',
      rabadanPressLabel: 'Pressebereich Rabadan',
      nebiopoliSourceLabel: 'Offizielles Programm Nebiopoli',
      relatedTitle: 'Weiterführende Seiten',
      relatedRabadanLabel: 'Aktuelle Meldungen des Rabadan',
      relatedGuideLabel: 'Fasnacht im Tessin 2027',
      relatedNebiopoliEventLabel: 'Nebiopoli im Veranstaltungskalender',
      relatedNebiopoliLabel: 'Programm Nebiopoli in Chiasso',
    },
    guide: {
      title: 'Fasnacht im Tessin 2027: Nebiopoli und Rabadan',
      description:
        'Termine und offizielle Quellen für zwei Tessiner Fasnachtsanlässe 2027: Nebiopoli in Chiasso und Rabadan in Bellinzona.',
      eyebrow: 'Veranstaltungskalender · Tessin 2027',
      h1: 'Fasnacht im Tessin 2027: Nebiopoli und Rabadan',
      lede: 'Zwei offizielle Programme in zwei Orten und verschiedenen Wochen: Chiasso im Januar und Bellinzona im Februar.',
      stats: [
        { label: 'Anlässe', value: '2', tone: 'accent' },
        { label: 'Zeitraum', value: 'Januar–Februar', tone: 'success' },
        { label: 'Orte', value: 'Chiasso · Bellinzona', tone: 'warning' },
      ],
      intro:
        'Dieser Überblick vergleicht zwei Anlässe, für die die Veranstalter offizielle Informationen für 2027 veröffentlicht haben. Nebiopoli findet vom 20. bis 24. Januar in Chiasso statt und feiert seine 67. Ausgabe; der Rabadan bringt vom 4. bis 9. Februar die Fasnacht nach Bellinzona und erreicht seine 164. Ausgabe. Die Termine überschneiden sich nicht und die Programme sind getrennt. Für Uhrzeiten, Tickets und Änderungen ist jeweils die Seite des Veranstalters massgebend.',
      sectionTitle: 'Termine und Höhepunkte',
      sourceNote: 'Diese Übersicht übernimmt die Termine aus den Programmen und Mitteilungen der Veranstalter:',
      rows: [
        { date: '20.–24. Januar 2027', title: 'Nebiopoli · Chiasso', detail: 'Das offizielle Programm stellt die 67. Ausgabe vor. Es nennt den Kinderumzug und den nächtlichen Guggenumzug am Freitag, 22. Januar, sowie den geschlossenen Maskenumzug am Samstag, 23. Januar. Auf der Veranstalterseite stehen das Programm, die Ticketbedingungen und die Angaben zum öffentlichen Verkehr.' },
        { date: '4.–9. Februar 2027', title: 'Rabadan · Bellinzona', detail: 'Die Mitteilung vom 9. Dezember stellt die 164. Ausgabe mit sechs Tagen Programm vor. Angekündigt sind unter anderem der Kinderumzug am 5. Februar, der Guggenumzug am 6. Februar und der Grosse Maskenumzug am 7. Februar. Die eigene Rabadan-Seite bündelt das angekündigte Programm und Links zu offiziellen Aktualisierungen.' },
      ],
      detailTitle: 'So nutzen Sie den Überblick',
      detail:
        'Nebiopoli und Rabadan werden von verschiedenen Komitees organisiert und haben eigene Ticketstellen und Zutrittsregeln. Nebiopoli weist darauf hin, dass der in Tickets enthaltene öffentliche Verkehr nach dem normalen Fahrplan fährt und keine zusätzlichen Verbindungen geplant sind. Rabadan kündigt ein erweitertes Verkehrsangebot an und verweist auf die geltenden Bedingungen und Zeitfenster. Prüfe die praktischen Angaben vor der Reise direkt beim Veranstalter.',
      sourceTitle: 'Programme und Primärquellen',
      rabadanSourceLabel: 'Rabadan-Mitteilung vom 9. Dezember 2026 (PDF)',
      rabadanPressLabel: 'Pressebereich Rabadan',
      nebiopoliSourceLabel: 'Offizielles Programm Nebiopoli',
      relatedTitle: 'Verwandte Seiten',
      relatedRabadanLabel: 'Rabadan-Programm 2027',
      relatedGuideLabel: 'Überblick Tessiner Fasnacht',
      relatedNebiopoliLabel: 'Programm Nebiopoli in Chiasso',
    },
  },
  fr: {
    rabadan: {
      title: 'Rabadan 2027 à Bellinzone : dates et programme annoncé',
      description:
        'Le Rabadan revient à Bellinzone du 4 au 9 février 2027. Dates et rendez-vous annoncés dans le communiqué officiel de la 164e édition.',
      eyebrow: 'Carnaval de Bellinzone · 164e édition',
      h1: 'Rabadan 2027 à Bellinzone : dates et programme',
      lede: 'Six jours de carnaval, du jeudi 4 au mardi 9 février 2027, avec les rendez-vous annoncés par les organisateurs.',
      stats: [
        { label: 'Édition', value: '164e', tone: 'accent' },
        { label: 'Dates', value: '4–9 février', tone: 'success' },
        { label: 'Ville', value: 'Bellinzone', tone: 'warning' },
      ],
      intro:
        'Le communiqué de la Società Carnevale Rabadan du 9 décembre 2026 présente la 164e édition, prévue à Bellinzone du jeudi 4 au mardi 9 février 2027. Le programme complet et les informations complémentaires doivent être publiés prochainement sur le site du Rabadan. Cette page reprend les rendez-vous déjà annoncés, sans ajouter d’horaires ni de détails que l’organisation n’a pas encore publiés.',
      sectionTitle: 'Rendez-vous annoncés, jour par jour',
      sourceNote: 'Les dates et rendez-vous ci-dessous suivent le communiqué officiel du Rabadan du 9 décembre 2026 :',
      rows: [
        { date: 'Jeudi 4 février', title: 'Ouverture du Royaume', detail: 'Sont annoncés le Pranzo del Cuore, la remise des clés du Royaume au Roi Rabadan sur la Piazza Collegiata et l’Opening Party Show avec JAM Live Shock Band et ATN – About That Night.' },
        { date: 'Vendredi 5 février', title: 'Cortège des enfants', detail: 'Après le traditionnel déjeuner des aînés, le cortège des enfants est prévu. Le soir, le Capannone Eventi accueillera Eiffel 65.' },
        { date: 'Samedi 6 février', title: 'Guggen et musique', detail: 'Le programme annonce la visite de la Corte au marché, le cortège des Guggen et leur concert sur la Piazza Collegiata. Cristina D’Avena & Gem Boy sont prévus le soir.' },
        { date: 'Dimanche 7 février', title: 'Grand cortège masqué', detail: 'Après la prestation de Guggen invités, le Grand cortège masqué est au programme. La soirée se poursuit avec Gianmarco Bagutti et son Orchestra Italiana, puis un DJ set de DJ KOMMY.' },
        { date: 'Lundi 8 février', title: 'Ville des enfants', detail: 'La Ville des enfants revient avec des jeux, un goûter et Baby Dance. Le Radio Ticino Party Show et Sgaffy sont annoncés pour la soirée.' },
        { date: 'Mardi 9 février · Mardi gras', title: 'Repas populaire et clôture', detail: 'Le repas populaire propose risotto et luganighe préparés par les cuisiniers du Roi Rabadan, avec Doppia Linea. Simon & Mac, la restitution des clés, Prezioso et Dino Brown sont annoncés le soir.' },
      ],
      detailTitle: 'Billets et transports publics',
      detail:
        'Le communiqué annonce une offre de transports publics renforcée et précise que les titres d’entrée servent aussi de titre de transport selon les conditions et plages horaires prévues. Il ne détaille pas toutes les plages : consultez le site officiel pour vérifier les informations à jour sur l’accès, les billets et les déplacements avant de partir.',
      sourceTitle: 'Sources officielles',
      rabadanSourceLabel: 'Communiqué Rabadan du 9 décembre 2026 (PDF)',
      rabadanPressLabel: 'Espace presse Rabadan',
      nebiopoliSourceLabel: 'Programme officiel de Nebiopoli',
      relatedTitle: 'Pages liées',
      relatedRabadanLabel: 'Actualités de l’organisation Rabadan',
      relatedGuideLabel: 'Guide des carnavals tessinois 2027',
      relatedNebiopoliEventLabel: 'Fiche Nebiopoli dans le calendrier des événements',
      relatedNebiopoliLabel: 'Programme de Nebiopoli à Chiasso',
    },
    guide: {
      title: 'Carnavals au Tessin en 2027 : Nebiopoli et Rabadan',
      description:
        'Dates et sources officielles de deux carnavals tessinois en 2027 : Nebiopoli à Chiasso et Rabadan à Bellinzone.',
      eyebrow: 'Calendrier des événements · Tessin 2027',
      h1: 'Carnavals au Tessin en 2027 : Nebiopoli et Rabadan',
      lede: 'Deux programmes officiels, dans deux villes et à des semaines différentes : Chiasso en janvier et Bellinzone en février.',
      stats: [
        { label: 'Manifestations', value: '2', tone: 'accent' },
        { label: 'Période', value: 'Janvier–février', tone: 'success' },
        { label: 'Villes', value: 'Chiasso · Bellinzone', tone: 'warning' },
      ],
      intro:
        'Ce guide compare deux manifestations pour lesquelles les organisateurs ont publié des informations officielles pour 2027. Nebiopoli se tient à Chiasso du 20 au 24 janvier pour sa 67e édition ; le Rabadan anime Bellinzone du 4 au 9 février pour sa 164e édition. Les dates ne se chevauchent pas et les programmes sont distincts. Pour les horaires, les billets et les changements, la page officielle de chaque organisateur fait référence.',
      sectionTitle: 'Dates et temps forts',
      sourceNote: 'Ce résumé reprend les dates publiées dans les programmes et le communiqué des organisateurs :',
      rows: [
        { date: '20–24 janvier 2027', title: 'Nebiopoli · Chiasso', detail: 'Le programme officiel présente la 67e édition. Il indique le cortège des enfants et le cortège nocturne des Guggen le vendredi 22 janvier, puis le cortège masqué à circuit fermé le samedi 23 janvier. La page de l’organisation contient le programme, les conditions des billets et les informations sur les transports publics.' },
        { date: '4–9 février 2027', title: 'Rabadan · Bellinzone', detail: 'Le communiqué du 9 décembre présente la 164e édition et six jours de fête. Parmi les rendez-vous annoncés figurent le cortège des enfants le 5 février, le cortège des Guggen le 6 et le Grand cortège masqué le 7. La page dédiée rassemble le programme annoncé et les liens vers les actualités officielles.' },
      ],
      detailTitle: 'Utiliser ce résumé',
      detail:
        'Nebiopoli et le Rabadan sont organisés par des comités différents et ont leurs propres billetteries et règles d’accès. Nebiopoli précise que les transports publics inclus dans les billets suivent l’horaire normal et qu’aucune course supplémentaire n’est prévue. Le communiqué du Rabadan annonce des transports renforcés et renvoie aux conditions et plages horaires applicables. Vérifiez les détails pratiques auprès de l’organisateur avant de préparer le trajet.',
      sourceTitle: 'Programmes et sources primaires',
      rabadanSourceLabel: 'Communiqué Rabadan du 9 décembre 2026 (PDF)',
      rabadanPressLabel: 'Espace presse Rabadan',
      nebiopoliSourceLabel: 'Programme officiel de Nebiopoli',
      relatedTitle: 'Pages liées',
      relatedRabadanLabel: 'Programme Rabadan 2027',
      relatedGuideLabel: 'Résumé des carnavals tessinois',
      relatedNebiopoliLabel: 'Programme de Nebiopoli à Chiasso',
    },
  },
};

const OG_LOCALE: Record<CarnivalLocale, string> = {
  it: 'it_CH',
  en: 'en_US',
  de: 'de_CH',
  fr: 'fr_CH',
};

function esc(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

interface RenderCarnivalOpts {
  readonly locale: CarnivalLocale;
  readonly page: CarnivalPageId;
  readonly dateStamp: string;
  readonly distDir?: string;
  readonly eligibleLocales?: ReadonlySet<string>;
}

function renderCarnivalPage(opts: RenderCarnivalOpts): {
  readonly urlPath: string;
  readonly html: string;
  readonly wordCount: number;
} {
  const { locale, page, dateStamp, distDir, eligibleLocales = new Set<string>() } = opts;
  const copy = COPY[locale][page];
  const urlPath = buildCarnivalLandingPath(locale, page);
  const canonicalUrl = `${BASE_URL}${urlPath}`;
  const homeUrl = locale === 'it' ? `${BASE_URL}/` : `${BASE_URL}/${locale}/`;
  const hubUrl = `${BASE_URL}${COMPLETE_WORK_GUIDE_HREF[locale]}`;
  const guideUrl = `${BASE_URL}${buildCarnivalLandingPath(locale, 'guide')}`;
  const rabadanUrl = `${BASE_URL}${buildCarnivalLandingPath(locale, 'rabadan')}`;
  const alternates = buildLocaleAlternateBlock({
    eligibleLocales,
    hrefFor: (alternate) => `${BASE_URL}${buildCarnivalLandingPath(alternate as CarnivalLocale, page)}`,
    indent: '    ',
  });
  const breadcrumbLd = {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: locale === 'it' ? 'Home' : locale === 'de' ? 'Startseite' : locale === 'fr' ? 'Accueil' : 'Home', item: homeUrl },
      { '@type': 'ListItem', position: 2, name: locale === 'it' ? 'Guida frontaliere' : locale === 'de' ? 'Grenzgänger-Ratgeber' : locale === 'fr' ? 'Guide pour frontaliers' : 'Cross-border guide', item: hubUrl },
      { '@type': 'ListItem', position: 3, name: copy.h1, item: canonicalUrl },
    ],
  };
  const pageLd = {
    '@context': 'https://schema.org',
    '@type': 'WebPage',
    headline: copy.h1,
    description: copy.description,
    inLanguage: locale,
    url: canonicalUrl,
    mainEntityOfPage: { '@type': 'WebPage', '@id': canonicalUrl },
    author: { '@type': 'Organization', '@id': `${BASE_URL}/#organization`, name: 'Frontaliere Ticino', url: `${BASE_URL}/` },
    publisher: { '@type': 'Organization', '@id': `${BASE_URL}/#organization`, name: 'Frontaliere Ticino', url: `${BASE_URL}/` },
  };
  const stats = renderStatGrid(copy.stats);
  const rows = copy.rows
    .map((row, index) => {
      const source = ROW_SOURCES[page][index];
      const sourceUrl = source === 'rabadan' ? RABADAN_RELEASE_URL : NEBIOPOLI_PROGRAM_URL;
      const sourceLabel = source === 'rabadan' ? copy.rabadanSourceLabel : copy.nebiopoliSourceLabel;
      return `<article class="s-card" style="margin:14px 0;padding:16px 18px"><p class="text-sm font-semibold text-accent">${esc(row.date)}</p><h3 style="${H3_STYLE}">${esc(row.title)}</h3><p style="${BODY_STYLE};max-width:820px">${esc(row.detail)}</p><p class="text-sm"><a href="${esc(sourceUrl)}" rel="noopener noreferrer" target="_blank" style="${LINK_ACCENT_STYLE}">${esc(sourceLabel)}</a></p></article>`;
    })
    .join('');
  const sourceLinks = (page === 'rabadan'
    ? [
        { href: RABADAN_RELEASE_URL, label: copy.rabadanSourceLabel },
        { href: RABADAN_PRESS_URL, label: copy.rabadanPressLabel },
      ]
    : [
        { href: RABADAN_RELEASE_URL, label: copy.rabadanSourceLabel },
        { href: RABADAN_PRESS_URL, label: copy.rabadanPressLabel },
        { href: NEBIOPOLI_PROGRAM_URL, label: copy.nebiopoliSourceLabel },
      ])
    .map(
      (source) => `<li style="margin:6px 0"><a href="${esc(source.href)}" rel="noopener noreferrer" target="_blank" style="${LINK_ACCENT_STYLE}">${esc(source.label)}</a></li>`,
    )
    .join('');
  const related = page === 'rabadan'
    ? [
        { href: guideUrl, label: copy.relatedGuideLabel },
        { href: RABADAN_PRESS_URL, label: copy.relatedRabadanLabel },
        { href: NEBIOPOLI_PROGRAM_URL, label: copy.relatedNebiopoliLabel },
      ]
    : [
        { href: rabadanUrl, label: copy.relatedRabadanLabel },
        { href: `${BASE_URL}${NEBIOPOLI_EVENT_PATH[locale]}`, label: copy.relatedNebiopoliEventLabel },
        { href: NEBIOPOLI_PROGRAM_URL, label: copy.relatedNebiopoliLabel },
      ];
  const relatedLinks = related
    .map(
      (link) => `<li style="margin:6px 0"><a href="${esc(link.href)}" style="${LINK_ACCENT_STYLE}">${esc(link.label)}</a></li>`,
    )
    .join('');

  const body = `
    <nav class="s-bcr"><a href="${esc(homeUrl)}" class="s-bcl">${locale === 'it' ? 'Home' : locale === 'de' ? 'Startseite' : locale === 'fr' ? 'Accueil' : 'Home'}</a><span> / </span><span>${esc(copy.h1)}</span></nav>
    <header><p style="${HERO_EYEBROW_STYLE}">${esc(copy.eyebrow)}</p><h1 style="${H1_STYLE}">${esc(copy.h1)}</h1><p style="${LEDE_STYLE}">${esc(copy.lede)}</p></header>
    ${stats}
    <section class="s-KZc0LQ"><p style="${BODY_STYLE};max-width:820px">${esc(copy.intro)}</p></section>
    <section class="s-KZc0LQ"><h2 style="${H2_STYLE}">${esc(copy.sectionTitle)}</h2><p style="${BODY_STYLE};max-width:820px">${esc(copy.sourceNote)} <a href="${esc(page === 'rabadan' ? RABADAN_RELEASE_URL : NEBIOPOLI_PROGRAM_URL)}" rel="noopener noreferrer" target="_blank" style="${LINK_ACCENT_STYLE}">${esc(page === 'rabadan' ? copy.rabadanSourceLabel : copy.nebiopoliSourceLabel)}</a></p>${rows}</section>
    <section class="s-KZc0LQ"><h2 style="${H2_STYLE}">${esc(copy.detailTitle)}</h2><p style="${BODY_STYLE};max-width:820px">${esc(copy.detail)}</p></section>
    <p class="text-sm font-medium text-accent mt-1">${esc(formatPageGenerationDate(dateStamp, locale))}</p>
    <section class="s-KZc0LQ"><h2 style="${H2_STYLE}">${esc(copy.sourceTitle)}</h2><ul style="margin:8px 0 0;padding-left:20px;line-height:1.7">${sourceLinks}</ul></section>
    <section class="s-KZc0LQ"><h2 style="${H2_STYLE}">${esc(copy.relatedTitle)}</h2><ul style="margin:8px 0 0;padding-left:20px;line-height:1.7">${relatedLinks}</ul></section>`;
  const wordCount = countHtmlBodyWords(body);
  // No event photo or generated hero is embedded; the shell keeps its shared
  // site-level Open Graph image when no page image is supplied.
  const html = buildSeoPageHtml({
    locale,
    title: copy.title,
    description: copy.description,
    canonicalUrl,
    robots: wordCount >= MIN_INDEXABLE_WORDS ? 'index,follow' : 'noindex,follow',
    ogType: 'article',
    ogLocale: OG_LOCALE[locale],
    hreflangHtml: alternates,
    jsonLdScripts: [JSON.stringify(breadcrumbLd), JSON.stringify(pageLd)],
    bodyHtml: `<div class="s-xzWvwM">${body}</div>`,
    distDir,
    hubChrome: { hubKey: 'guida', activeSubTab: 'first-day' },
  });
  return { urlPath, html, wordCount };
}

/** Called by holidaysLandingsPlugin so the pages keep that plugin's sparse build path. */
export async function emitCarnivalLandings(
  rootDir: string,
  dateStamp: string,
): Promise<Array<{ canonical: string; alternates: readonly string[] }>> {
  const distDir = path.resolve(rootDir, 'dist');
  if (!fs.existsSync(distDir)) return [];
  const collector = new WriteCollector({ distDir, pluginName: 'carnivalLandingsPlugin' });
  const sitemapEntries: Array<{ canonical: string; alternates: readonly string[] }> = [];

  for (const page of CARNIVAL_PAGE_IDS) {
    const eligibleLocales = new Set<string>(CARNIVAL_LOCALES.filter((locale) =>
      renderCarnivalPage({ locale, page, dateStamp, distDir }).wordCount >= MIN_INDEXABLE_WORDS,
    ));
    const alternates = CARNIVAL_LOCALES.filter((locale) => eligibleLocales.has(locale)).map(
      (locale) => `${locale}|${BASE_URL}${buildCarnivalLandingPath(locale, page)}`,
    );
    if (eligibleLocales.has('it')) {
      alternates.push(`x-default|${BASE_URL}${buildCarnivalLandingPath('it', page)}`);
    }

    for (const locale of CARNIVAL_LOCALES) {
      const rendered = renderCarnivalPage({ locale, page, dateStamp, distDir, eligibleLocales });
      if (rendered.wordCount < MIN_INDEXABLE_WORDS) {
        throw new Error(`[carnivals] ${locale}/${page} has only ${rendered.wordCount} words`);
      }
      collector.add(path.join(distDir, rendered.urlPath, 'index.html'), rendered.html);
      collector.add(path.join(distDir, `${rendered.urlPath.replace(/\/+$/, '')}.html`), rendered.html);
      sitemapEntries.push({ canonical: rendered.urlPath, alternates });
    }
  }

  await collector.flush();
  return sitemapEntries;
}

export const __renderCarnivalPageForTest = renderCarnivalPage;

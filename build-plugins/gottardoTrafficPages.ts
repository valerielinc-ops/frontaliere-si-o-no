import { BASE_URL } from './constants';
import { localeHomeUrl } from './shared/breadcrumbHome';
import { inlineScriptJson } from './shared/inlineJsonScript';
import { buildSeoPageHtml } from './shared/seoPageShell';
import { renderHreflangTags } from './shared/hreflang';
import { H1_STYLE, H2_STYLE, HERO_EYEBROW_STYLE, LEDE_STYLE, LINK_ACCENT_STYLE } from './shared/seoContentTokens';
import { GOTTARDO_TRAFFIC_PATHS, type GottardoTrafficLocale } from '../services/gottardoTrafficPaths';

const ASTRA_MAIN_TRAVEL_DAYS_URL = 'https://www.astra.admin.ch/de/einschraenkungen-fuer-ausnahmefahrten-an-hauptreisetagen';
const ASTRA_TRAFFIC_SIGNS_URL = 'https://www.astra.admin.ch/de/wechselanzeigen';
const ASTRA_GOTTHARD_TUNNEL_URL = 'https://www.gotthard-strassentunnel.ch/';
const FEDRO_TDP_URL = 'https://opentransportdata.swiss/en/road-traffic/';

const COPY: Record<GottardoTrafficLocale, {
  title: string;
  description: string;
  eyebrow: string;
  heading: string;
  lede: string;
  currentHeading: string;
  unknownHeading: string;
  unknownText: string;
  noUpdate: string;
  feedSource: string;
  calendarHeading: string;
  calendarIntro: string;
  calendarSource: string;
  calendarLimits: string;
  maintenance: string;
  dates: string[];
  sanBernardinoHeading: string;
  sanBernardinoText: string;
  officialTraffic: string;
  officialTunnel: string;
  footer: string;
}> = {
  it: {
    title: 'Traffico Gottardo e San Bernardino: avvisi USTRA',
    description: 'Avvisi USTRA per A2 Gottardo e A13 San Bernardino, direzione e aggiornamento verificabili. Limitazioni 2027 per trasporti eccezionali; chiusure ordinarie non confermate.',
    eyebrow: 'Traffico stradale · Svizzera',
    heading: 'Traffico al Gottardo e San Bernardino',
    lede: 'Consulta gli avvisi pubblici dell’USTRA sugli assi A2 e A13. Qui direzione, situazione segnalata, ora di aggiornamento e fonte restano visibili insieme. Un feed assente, incerto o scaduto non permette di concludere che una strada o un tunnel siano aperti.',
    currentHeading: 'Avvisi e stato del feed',
    unknownHeading: 'Stato non verificabile',
    unknownText: 'Direzione e situazione del traffico non sono verificabili senza dati USTRA recenti e leggibili. L’assenza di avvisi non dimostra che il tunnel o la tratta siano aperti.',
    noUpdate: 'Ora dell’aggiornamento del feed: non disponibile.',
    feedSource: 'Fonte del feed: Ufficio federale delle strade (USTRA), piattaforma dati sul traffico FEDRO.',
    calendarHeading: 'Date USTRA 2027: limitazioni per trasporti eccezionali',
    calendarIntro: 'Per il 2027 l’USTRA pubblica giorni principali di viaggio con limitazioni su alcuni tratti delle strade nazionali per trasporti e veicoli eccezionali. Le date qui sotto descrivono quelle limitazioni specifiche.',
    calendarSource: 'Elenco ufficiale USTRA delle limitazioni 2027 per trasporti eccezionali',
    calendarLimits: 'Non sono chiusure del tunnel per il traffico ordinario e non sono una previsione di code per tutte le persone in viaggio.',
    maintenance: 'La pagina USTRA collegata elenca limitazioni per trasporti eccezionali, non le chiusure ordinarie del tunnel. Per le date di manutenzione consulta il portale ufficiale del traforo: qui non indichiamo un calendario 2027 di chiusure ordinarie finché le date non sono confermate dall’autorità.',
    dates: [
      '25–29 marzo 2027 · Pasqua', '6 maggio 2027 · Ascensione', '16–17 maggio 2027 · Pentecoste',
      '26–27 giugno 2027', '3–4 luglio 2027', '10–11 luglio 2027', '17–18 luglio 2027',
      '24–25 luglio 2027', '31 luglio–1 agosto 2027', '7–8 agosto 2027', '14–15 agosto 2027',
      '25–26 settembre 2027', '2–3 ottobre 2027', '9–10 ottobre 2027', '16–17 ottobre 2027', '23–24 ottobre 2027',
    ],
    sanBernardinoHeading: 'A13 San Bernardino: alternativa da verificare',
    sanBernardinoText: 'L’USTRA indica la direttrice Coira–San Bernardino come possibile itinerario alternativo tra Svizzera tedesca e Ticino in caso di chiusura dell’A2. Questo non certifica che l’A13 sia aperta, scorrevole o più rapida in un dato momento. Prima di cambiare percorso controlla gli avvisi aggiornati e segui la segnaletica ufficiale.',
    officialTraffic: 'Informazioni e segnaletica USTRA',
    officialTunnel: 'Pagina ufficiale del tunnel del Gottardo',
    footer: 'Gli avvisi descrivono ciò che è pubblicato dalla fonte; per decisioni di viaggio fanno fede gli aggiornamenti e la segnaletica delle autorità.',
  },
  en: {
    title: 'Gotthard and San Bernardino traffic: FEDRO notices',
    description: 'FEDRO notices for the Gotthard A2 and San Bernardino A13, with direction and update time. 2027 restrictions for exceptional transport; ordinary closures unconfirmed.',
    eyebrow: 'Road traffic · Switzerland',
    heading: 'Traffic at the Gotthard and San Bernardino',
    lede: 'Read public FEDRO notices for the A2 and A13 corridors. Direction, reported conditions, update time and source appear together. A missing, uncertain or stale feed cannot confirm that a road or tunnel is open.',
    currentHeading: 'Notices and feed status',
    unknownHeading: 'Status cannot be verified',
    unknownText: 'Direction and traffic conditions cannot be verified without recent, readable FEDRO data. The absence of a notice does not show that the tunnel or route is open.',
    noUpdate: 'Feed update time: unavailable.',
    feedSource: 'Feed source: Federal Roads Office (FEDRO), Traffic Data Platform.',
    calendarHeading: 'Official 2027 dates: restrictions for exceptional transport',
    calendarIntro: 'For 2027, FEDRO lists principal travel days with restrictions for exceptional transports and vehicles on selected national-road sections. The dates below describe those specific restrictions.',
    calendarSource: 'Official FEDRO list of 2027 restrictions for exceptional transport',
    calendarLimits: 'They are not Gotthard Tunnel closure dates for ordinary traffic and do not forecast queues for every traveller.',
    maintenance: 'The linked FEDRO page lists restrictions for exceptional transport, not ordinary Gotthard Tunnel closures. Check the official tunnel portal for maintenance dates; this page does not list a 2027 ordinary-traffic closure schedule until the authority confirms the dates.',
    dates: [
      '25–29 March 2027 · Easter', '6 May 2027 · Ascension Day', '16–17 May 2027 · Pentecost',
      '26–27 June 2027', '3–4 July 2027', '10–11 July 2027', '17–18 July 2027',
      '24–25 July 2027', '31 July–1 August 2027', '7–8 August 2027', '14–15 August 2027',
      '25–26 September 2027', '2–3 October 2027', '9–10 October 2027', '16–17 October 2027', '23–24 October 2027',
    ],
    sanBernardinoHeading: 'A13 San Bernardino: check the alternative route',
    sanBernardinoText: 'FEDRO identifies the Chur–San Bernardino corridor as a possible alternative between German-speaking Switzerland and Ticino when the A2 is closed. This does not confirm that the A13 is open, flowing freely or faster at a particular time. Check current notices and follow official signs before changing routes.',
    officialTraffic: 'FEDRO traffic information and signs',
    officialTunnel: 'Official Gotthard Tunnel information',
    footer: 'Notices describe what the source has published. Current updates and official road signs govern travel decisions.',
  },
  de: {
    title: 'Verkehr am Gotthard und San Bernardino: ASTRA-Meldungen',
    description: 'ASTRA-Meldungen zur A2 am Gotthard und A13 am San Bernardino mit Richtung und Aktualisierungszeit. Einschränkungen 2027 für Ausnahmefahrten; gewöhnliche Sperrungen unbestätigt.',
    eyebrow: 'Strassenverkehr · Schweiz',
    heading: 'Verkehr am Gotthard und San Bernardino',
    lede: 'Hier finden Sie öffentliche ASTRA-Meldungen zu den Achsen A2 und A13. Richtung, gemeldete Lage, Aktualisierungszeit und Quelle stehen zusammen. Ein fehlender, unklarer oder veralteter Feed bestätigt nicht, dass eine Strasse oder ein Tunnel offen ist.',
    currentHeading: 'Meldungen und Feed-Status',
    unknownHeading: 'Status nicht überprüfbar',
    unknownText: 'Richtung und Verkehrslage lassen sich ohne aktuelle, lesbare ASTRA-Daten nicht überprüfen. Aus dem Fehlen einer Meldung lässt sich nicht ableiten, dass Tunnel oder Strecke offen sind.',
    noUpdate: 'Zeitpunkt der Feed-Aktualisierung: nicht verfügbar.',
    feedSource: 'Feed-Quelle: Bundesamt für Strassen (ASTRA), Traffic Data Platform.',
    calendarHeading: 'ASTRA-Daten 2027: Einschränkungen für Ausnahmefahrten',
    calendarIntro: 'Für 2027 nennt das ASTRA Hauptreisetage mit Einschränkungen für Ausnahmetransporte und Ausnahmefahrzeuge auf ausgewählten Abschnitten der Nationalstrassen. Die folgenden Daten beziehen sich auf diese besonderen Einschränkungen.',
    calendarSource: 'Offizielle ASTRA-Liste der Einschränkungen 2027 für Ausnahmefahrten',
    calendarLimits: 'Es sind keine Sperrdaten des Gotthard-Strassentunnels für den normalen Verkehr und keine Stauprognose für alle Reisenden.',
    maintenance: 'Die verlinkte ASTRA-Seite nennt Einschränkungen für Ausnahmefahrten, nicht die gewöhnlichen Sperrungen des Tunnels. Prüfen Sie die Unterhaltsdaten auf dem offiziellen Tunnelportal; diese Seite führt keinen Sperrplan 2027 für den normalen Verkehr auf, solange die Behörde keine Termine bestätigt.',
    dates: [
      '25.–29. März 2027 · Ostern', '6. Mai 2027 · Auffahrt', '16.–17. Mai 2027 · Pfingsten',
      '26.–27. Juni 2027', '3.–4. Juli 2027', '10.–11. Juli 2027', '17.–18. Juli 2027',
      '24.–25. Juli 2027', '31. Juli–1. August 2027', '7.–8. August 2027', '14.–15. August 2027',
      '25.–26. September 2027', '2.–3. Oktober 2027', '9.–10. Oktober 2027', '16.–17. Oktober 2027', '23.–24. Oktober 2027',
    ],
    sanBernardinoHeading: 'A13 San Bernardino: mögliche Alternative prüfen',
    sanBernardinoText: 'Das ASTRA nennt die Verbindung Chur–San Bernardino als mögliche Alternativroute zwischen der Deutschschweiz und dem Tessin bei einer A2-Sperrung. Daraus folgt nicht, dass die A13 zu einem bestimmten Zeitpunkt offen, staufrei oder schneller ist. Prüfen Sie aktuelle Meldungen und beachten Sie die offizielle Signalisation, bevor Sie die Route wechseln.',
    officialTraffic: 'ASTRA-Verkehrsinformation und Wechselanzeigen',
    officialTunnel: 'Offizielle Informationen zum Gotthard-Strassentunnel',
    footer: 'Die Meldungen geben wieder, was die Quelle veröffentlicht hat. Für die Fahrt gelten die aktuellen Informationen und die amtliche Signalisation.',
  },
  fr: {
    title: 'Trafic au Gothard et au San Bernardino : avis OFROU',
    description: 'Avis OFROU pour l’A2 du Gothard et l’A13 du San Bernardino, avec direction et heure de mise à jour. Restrictions 2027 pour transports exceptionnels ; fermetures ordinaires non confirmées.',
    eyebrow: 'Trafic routier · Suisse',
    heading: 'Trafic au Gothard et au San Bernardino',
    lede: 'Cette page reprend les avis publics de l’OFROU sur les axes A2 et A13. La direction, la situation signalée, l’heure de mise à jour et la source sont présentées ensemble. Un flux absent, incertain ou périmé ne confirme pas qu’une route ou un tunnel est ouvert.',
    currentHeading: 'Avis et état du flux',
    unknownHeading: 'État non vérifiable',
    unknownText: 'La direction et la situation ne sont pas vérifiables sans données OFROU récentes et lisibles. L’absence d’avis ne prouve pas que le tunnel ou la route est ouvert.',
    noUpdate: 'Heure de mise à jour du flux : indisponible.',
    feedSource: 'Source du flux : Office fédéral des routes (OFROU), Traffic Data Platform.',
    calendarHeading: 'Dates OFROU 2027 : restrictions pour transports exceptionnels',
    calendarIntro: 'Pour 2027, l’OFROU publie des jours de grands départs assortis de restrictions pour les transports et véhicules exceptionnels sur certains tronçons des routes nationales. Les dates ci-dessous concernent ces restrictions précises.',
    calendarSource: 'Liste officielle OFROU des restrictions 2027 pour transports exceptionnels',
    calendarLimits: 'Elles ne correspondent pas à des fermetures du tunnel du Gothard pour la circulation ordinaire et ne prévoient pas les bouchons de chaque voyageur.',
    maintenance: 'La page OFROU liée concerne les transports exceptionnels, pas les fermetures ordinaires du tunnel. Consultez le portail officiel du tunnel pour les dates d’entretien ; cette page ne donne pas de calendrier 2027 de fermetures pour la circulation ordinaire tant que l’autorité ne confirme pas les dates.',
    dates: [
      '25–29 mars 2027 · Pâques', '6 mai 2027 · Ascension', '16–17 mai 2027 · Pentecôte',
      '26–27 juin 2027', '3–4 juillet 2027', '10–11 juillet 2027', '17–18 juillet 2027',
      '24–25 juillet 2027', '31 juillet–1er août 2027', '7–8 août 2027', '14–15 août 2027',
      '25–26 septembre 2027', '2–3 octobre 2027', '9–10 octobre 2027', '16–17 octobre 2027', '23–24 octobre 2027',
    ],
    sanBernardinoHeading: 'A13 San Bernardino : vérifier l’itinéraire alternatif',
    sanBernardinoText: 'L’OFROU indique l’axe Coire–San Bernardino comme itinéraire alternatif possible entre la Suisse alémanique et le Tessin lorsque l’A2 est fermée. Cela ne confirme pas que l’A13 est ouverte, fluide ou plus rapide à un moment donné. Vérifiez les avis actuels et suivez la signalisation officielle avant de changer d’itinéraire.',
    officialTraffic: 'Informations trafic et panneaux de l’OFROU',
    officialTunnel: 'Informations officielles sur le tunnel du Gothard',
    footer: 'Les avis reprennent les informations publiées par la source. Pour le trajet, les mises à jour et la signalisation officielles prévalent.',
  },
};

const HOME_LABEL: Record<GottardoTrafficLocale, string> = { it: 'Home', en: 'Home', de: 'Startseite', fr: 'Accueil' };

function escapeHtml(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

export function generateGottardoTrafficPages(opts: { distDir?: string } = {}): Record<string, string> {
  const pages: Record<string, string> = {};
  for (const locale of ['it', 'en', 'de', 'fr'] as const) {
    const copy = COPY[locale];
    const path = GOTTARDO_TRAFFIC_PATHS[locale];
    const dates = copy.dates.map((date) => `<li>${escapeHtml(date)}</li>`).join('');
    const bodyHtml = `<main class="seo-static-content" aria-labelledby="gottardoTrafficTitle">
      <header class="s-oYqElV">
        <p style="${HERO_EYEBROW_STYLE}">${escapeHtml(copy.eyebrow)}</p>
        <h1 id="gottardoTrafficTitle" style="${H1_STYLE}">${escapeHtml(copy.heading)}</h1>
        <p style="${LEDE_STYLE}">${escapeHtml(copy.lede)}</p>
      </header>
      <section class="s-ziawP1" aria-labelledby="gottardoCurrentHeading">
        <h2 id="gottardoCurrentHeading" style="${H2_STYLE}">${escapeHtml(copy.currentHeading)}</h2>
        <div data-gottardo-road-events-panel data-road-events-locale="${locale}" aria-live="polite">
          <div data-gottardo-road-events-content>
            <p><strong>${escapeHtml(copy.unknownHeading)}.</strong> ${escapeHtml(copy.unknownText)}</p>
            <p>${escapeHtml(copy.noUpdate)}</p>
          </div>
        </div>
        <p class="mt-3 text-sm text-body"><a href="${FEDRO_TDP_URL}" target="_blank" rel="noopener noreferrer" style="${LINK_ACCENT_STYLE}">${escapeHtml(copy.feedSource)}</a></p>
      </section>
      <section class="s-ziawP1" aria-labelledby="gottardoCalendarHeading">
        <h2 id="gottardoCalendarHeading" style="${H2_STYLE}">${escapeHtml(copy.calendarHeading)}</h2>
        <p>${escapeHtml(copy.calendarIntro)}</p>
        <ul class="mt-3 list-disc pl-6">${dates}</ul>
        <p class="mt-3"><a href="${ASTRA_MAIN_TRAVEL_DAYS_URL}" target="_blank" rel="noopener noreferrer" style="${LINK_ACCENT_STYLE}">${escapeHtml(copy.calendarSource)}</a></p>
        <p class="mt-3"><strong>${escapeHtml(copy.calendarLimits)}</strong></p>
        <p class="mt-3">${escapeHtml(copy.maintenance)}</p>
        <p class="mt-3"><a href="${ASTRA_GOTTHARD_TUNNEL_URL}" target="_blank" rel="noopener noreferrer" style="${LINK_ACCENT_STYLE}">${escapeHtml(copy.officialTunnel)}</a></p>
      </section>
      <section class="s-ziawP1" aria-labelledby="sanBernardinoHeading">
        <h2 id="sanBernardinoHeading" style="${H2_STYLE}">${escapeHtml(copy.sanBernardinoHeading)}</h2>
        <p>${escapeHtml(copy.sanBernardinoText)}</p>
        <p class="mt-3"><a href="${ASTRA_TRAFFIC_SIGNS_URL}" target="_blank" rel="noopener noreferrer" style="${LINK_ACCENT_STYLE}">${escapeHtml(copy.officialTraffic)}</a></p>
      </section>
      <p class="mt-4 text-sm text-body">${escapeHtml(copy.footer)}</p>
    </main>`;
    pages[path] = buildSeoPageHtml({
      locale,
      title: copy.title,
      description: copy.description,
      canonicalUrl: `${BASE_URL}${path}`,
      hreflangHtml: renderHreflangTags(GOTTARDO_TRAFFIC_PATHS),
      bodyHtml,
      jsonLdScripts: [inlineScriptJson({
        '@context': 'https://schema.org',
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: HOME_LABEL[locale], item: localeHomeUrl(locale, BASE_URL) },
          { '@type': 'ListItem', position: 2, name: copy.heading, item: `${BASE_URL}${path}` },
        ],
      })],
      distDir: opts.distDir,
      seoContentOutsideRoot: true,
      skipMainWrap: true,
      hubChrome: { hubKey: 'guida', activeSubTab: 'border' },
    });
  }
  return pages;
}

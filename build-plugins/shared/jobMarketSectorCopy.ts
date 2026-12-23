/** Words of the per-sector pages of the Ticino job-market report, in four languages. */
import type { JobMarketSnapshotLocale } from '../jobMarketSnapshotData';

export interface SectorCopy {
  readonly h1: (sectorLabel: string) => string;
  readonly metaDesc: (sectorLabel: string, count: number) => string;
  readonly kicker: string;
  /** "1 offerta attiva", "12 offerte attive" */
  readonly openings: (count: number) => string;
  /** One sentence with today's count; also the lede of the page. */
  readonly today: (sectorLabel: string, count: number) => string;
  readonly intro: string;
  readonly employers: (names: string) => string;
  readonly median: string;
  readonly statActiveJobs: string;
  readonly statWeeklyDelta: string;
  readonly statMonthlyDelta: string;
  readonly notMeasured: string;
  readonly topEmployersHeading: string;
  readonly trendHeading: string;
  readonly trendCaption: string;
  readonly trendEmpty: string;
  readonly sectorHubCta: (sectorLabel: string) => string;
  readonly snapshotRootCta: string;
  readonly methodologyHeading: string;
  readonly methodologyBody: (sectorLabel: string) => string;
  readonly breadcrumbHome: string;
  readonly freshnessLabel: (isoDate: string) => string;
  readonly frontalierHeading: (sectorLabel: string) => string;
  readonly diploma: { readonly before: string; readonly link: string; readonly href: string; readonly after: string };
  readonly faqTitle: string;
  readonly faq: (sectorLabel: string, count: number) => ReadonlyArray<{ readonly q: string; readonly a: string }>;
}

const openings: Record<JobMarketSnapshotLocale, (count: number) => string> = {
  it: (n) => (n === 1 ? '1 offerta attiva' : `${n} offerte attive`),
  en: (n) => (n === 1 ? '1 active opening' : `${n} active openings`),
  de: (n) => (n === 1 ? '1 aktive Stelle' : `${n} aktive Stellen`),
  fr: (n) => (n <= 1 ? `${n} offre active` : `${n} offres actives`),
};

export const SECTOR_COPY: Record<JobMarketSnapshotLocale, SectorCopy> = {
  it: {
    h1: (label) => `Mercato lavoro ${label} Ticino — offerte attive oggi`,
    metaDesc: (label, count) => (count > 0
      ? `${openings.it(count)} per ${label} in Ticino: chi pubblica più annunci, stipendio mediano stimato e andamento delle ultime 12 rilevazioni.`
      : `In Ticino oggi non troviamo offerte attive per ${label}. Qui trovi l'andamento del settore nelle ultime 12 rilevazioni settimanali.`),
    kicker: 'Report di settore · Ticino',
    openings: openings.it,
    today: (label, count) => (count > 0
      ? `Oggi in Ticino troviamo ${openings.it(count)} per ${label}.`
      : `Oggi in Ticino non troviamo offerte attive per ${label}.`),
    intro: 'In questa pagina vedi chi pubblica più annunci, lo stipendio mediano stimato e come si è mosso il settore nelle ultime 12 rilevazioni settimanali.',
    employers: (names) =>
      `Chi pubblica più annunci oggi: ${names}. Non è per forza chi assume di più, perché c'è chi scrive un annuncio per ogni posto e chi ne scrive uno solo per più assunzioni.`,
    median:
      "Lo stipendio mediano è una stima: usa la fascia scritta nell'annuncio quando c'è e la nostra stima quando manca. La paga dipende da mansioni, esperienza e contratto collettivo, quindi prendilo come ordine di grandezza e non come una proposta.",
    statActiveJobs: 'Offerte attive',
    statWeeklyDelta: 'Variazione in una settimana',
    statMonthlyDelta: 'Variazione in un mese',
    notMeasured: 'dato non misurato',
    topEmployersHeading: 'Datori di lavoro con più annunci',
    trendHeading: 'Andamento nelle ultime 12 rilevazioni',
    trendCaption:
      "Annunci attivi in Ticino con un titolo del settore, a ogni rilevazione settimanale. Il totale in cima alla pagina può essere più alto, perché guarda anche il testo dell'annuncio. Le due variazioni usano la stessa serie del grafico.",
    trendEmpty: 'Per questo settore non abbiamo ancora due rilevazioni da confrontare.',
    sectorHubCta: (label) => `Vedi tutte le offerte ${label} in Ticino`,
    snapshotRootCta: 'Report mercato del lavoro Ticino',
    methodologyHeading: 'Metodologia',
    methodologyBody: (label) =>
      `Un annuncio entra nel settore ${label} quando il titolo, il testo, la categoria o il nome dell'azienda contengono parole del mestiere. La selezione è automatica: può includere un annuncio di un settore vicino o perderne uno scritto in modo insolito. Gli annunci scaduti non sono contati.`,
    breadcrumbHome: 'Home',
    freshnessLabel: (isoDate) => `Aggiornato al ${isoDate}`,
    frontalierHeading: (label) => `${label}: cosa conta per un frontaliere`,
    diploma: {
      before: 'Se la professione è regolamentata, prima di lavorare serve il riconoscimento del diploma estero. Vale per esempio per medici, fisioterapisti, avvocati e architetti; l\'autorità competente cambia con la professione. ',
      link: 'Come funziona il riconoscimento, su orientamento.ch',
      href: 'https://www.orientamento.ch/it/fare-riconoscere-il-proprio-diploma-estero-in-svizzera',
      after: '.',
    },
    faqTitle: 'Domande frequenti',
    faq: (label, count) => [
      {
        q: `Quanti posti di lavoro per ${label} ci sono in Ticino?`,
        a: count > 0
          ? `Oggi troviamo ${openings.it(count)} per ${label} in Ticino. Contiamo gli annunci, non i posti: un annuncio può riguardare più assunzioni.`
          : `Oggi non troviamo offerte attive per ${label} in Ticino. L'elenco si aggiorna ogni giorno.`,
      },
      {
        q: 'Posso candidarmi come frontaliere?',
        a: 'Sì. Chi ha la cittadinanza di uno Stato UE o AELS può lavorare in Svizzera con il permesso G, mantenendo la residenza principale all\'estero e rientrando almeno una volta alla settimana.',
      },
      {
        q: 'Come viene calcolato lo stipendio mediano?',
        a: 'È il valore centrale delle fasce di stipendio degli annunci attivi del settore. Quando un annuncio non indica lo stipendio usiamo la nostra stima.',
      },
    ],
  },
  en: {
    h1: (label) => `${label} job market in Ticino — openings today`,
    metaDesc: (label, count) => (count > 0
      ? `${openings.en(count)} for ${label} in Ticino: employers with the most ads, estimated median salary and the trend over the last 12 counts.`
      : `Today we find no active openings for ${label} in Ticino. Here is how the sector moved over the last 12 weekly counts.`),
    kicker: 'Sector report · Ticino',
    openings: openings.en,
    today: (label, count) => (count > 0
      ? `Today we find ${openings.en(count)} for ${label} in Ticino.`
      : `Today we find no active openings for ${label} in Ticino.`),
    intro: 'This page shows who publishes the most ads, the estimated median salary and how the sector moved over the last 12 weekly counts.',
    employers: (names) =>
      `Employers with the most ads today: ${names}. They are not necessarily the ones hiring the most people, because some write one ad per position and others a single ad for several hires.`,
    median:
      'The median salary is an estimate: it uses the range stated in the ad when there is one, and our own estimate when there is not. Pay depends on duties, experience and the collective agreement, so take it as an order of magnitude, not as an offer.',
    statActiveJobs: 'Active openings',
    statWeeklyDelta: 'Change in one week',
    statMonthlyDelta: 'Change in one month',
    notMeasured: 'not measured',
    topEmployersHeading: 'Employers with the most ads',
    trendHeading: 'Trend over the last 12 counts',
    trendCaption:
      'Ads online in Ticino with a job title from this sector, at each weekly count. The total at the top of the page can be higher, because it also looks at the text of the ad. The two changes use the same series as the chart.',
    trendEmpty: 'For this sector we do not have two counts to compare yet.',
    sectorHubCta: (label) => `See all ${label} openings in Ticino`,
    snapshotRootCta: 'Ticino job market report',
    methodologyHeading: 'Methodology',
    methodologyBody: (label) =>
      `An ad belongs to the ${label} sector when its title, text, category or employer name contains words of the trade. The selection is automatic: it can include an ad from a neighbouring sector or miss one that is worded unusually. Expired ads are not counted.`,
    breadcrumbHome: 'Home',
    freshnessLabel: (isoDate) => `Updated on ${isoDate}`,
    frontalierHeading: (label) => `${label}: what matters to a cross-border worker`,
    diploma: {
      before: 'If the profession is regulated, a foreign qualification must be recognised before you start work. This applies for example to doctors, physiotherapists, lawyers and architects; the competent authority depends on the profession. ',
      link: 'How recognition works, on orientamento.ch (in Italian)',
      href: 'https://www.orientamento.ch/it/fare-riconoscere-il-proprio-diploma-estero-in-svizzera',
      after: '.',
    },
    faqTitle: 'Frequently asked questions',
    faq: (label, count) => [
      {
        q: `How many ${label} jobs are there in Ticino?`,
        a: count > 0
          ? `Today we find ${openings.en(count)} for ${label} in Ticino. We count ads, not positions: one ad can cover several hires.`
          : `Today we find no active openings for ${label} in Ticino. The list is updated every day.`,
      },
      {
        q: 'Can I apply as a cross-border worker?',
        a: 'Yes. Citizens of an EU or EFTA country can work in Switzerland with a G permit while keeping their main residence abroad and returning there at least once a week.',
      },
      {
        q: 'How is the median salary computed?',
        a: 'It is the middle value of the salary ranges of the active ads in the sector. When an ad does not state a salary we use our own estimate.',
      },
    ],
  },
  de: {
    h1: (label) => `Arbeitsmarkt ${label} Tessin — aktive Stellen heute`,
    metaDesc: (label, count) => (count > 0
      ? `${openings.de(count)} für ${label} im Tessin: Arbeitgeber mit den meisten Inseraten, geschätzter Medianlohn und Verlauf der letzten 12 Zählungen.`
      : `Heute finden wir im Tessin keine aktiven Stellen für ${label}. Hier sehen Sie die Entwicklung der Branche in den letzten 12 wöchentlichen Zählungen.`),
    kicker: 'Branchenbericht · Tessin',
    openings: openings.de,
    today: (label, count) => (count > 0
      ? `Heute finden wir im Tessin ${openings.de(count)} für ${label}.`
      : `Heute finden wir im Tessin keine aktiven Stellen für ${label}.`),
    intro: 'Diese Seite zeigt, wer am meisten Inserate veröffentlicht, den geschätzten Medianlohn und wie sich die Branche in den letzten 12 wöchentlichen Zählungen entwickelt hat.',
    employers: (names) =>
      `Am meisten Inserate veröffentlichen heute: ${names}. Das sind nicht unbedingt die Arbeitgeber, die am meisten Leute einstellen: Manche schreiben ein Inserat pro Stelle, andere ein einziges für mehrere Anstellungen.`,
    median:
      'Der Medianlohn ist eine Schätzung: Er stützt sich auf die im Inserat genannte Spanne und, wenn sie fehlt, auf unsere eigene Schätzung. Der Lohn hängt von Aufgaben, Erfahrung und Gesamtarbeitsvertrag ab. Verstehen Sie ihn als Grössenordnung, nicht als Angebot.',
    statActiveJobs: 'Aktive Stellen',
    statWeeklyDelta: 'Veränderung in einer Woche',
    statMonthlyDelta: 'Veränderung in einem Monat',
    notMeasured: 'nicht gemessen',
    topEmployersHeading: 'Arbeitgeber mit den meisten Inseraten',
    trendHeading: 'Verlauf der letzten 12 Zählungen',
    trendCaption:
      'Aktive Inserate im Tessin mit einem Stellentitel dieser Branche, bei jeder wöchentlichen Zählung. Die Gesamtzahl oben auf der Seite kann höher sein, weil sie auch den Text des Inserats berücksichtigt. Die beiden Veränderungen beruhen auf derselben Reihe wie die Grafik.',
    trendEmpty: 'Für diese Branche haben wir noch keine zwei Zählungen zum Vergleichen.',
    sectorHubCta: (label) => `Alle ${label}-Stellen im Tessin ansehen`,
    snapshotRootCta: 'Tessiner Arbeitsmarkt-Bericht',
    methodologyHeading: 'Methodik',
    methodologyBody: (label) =>
      `Ein Inserat zählt zur Branche ${label}, wenn Titel, Text, Kategorie oder Name des Arbeitgebers Wörter des Berufs enthalten. Die Auswahl erfolgt automatisch: Sie kann ein Inserat aus einer verwandten Branche aufnehmen oder ein ungewöhnlich formuliertes übersehen. Abgelaufene Inserate werden nicht gezählt.`,
    breadcrumbHome: 'Startseite',
    freshnessLabel: (isoDate) => `Aktualisiert am ${isoDate}`,
    frontalierHeading: (label) => `${label}: was für Grenzgänger zählt`,
    diploma: {
      before: 'Ist der Beruf reglementiert, muss das ausländische Diplom vor Arbeitsbeginn anerkannt werden. Das gilt zum Beispiel für Ärztinnen und Ärzte, Physiotherapie, Anwaltschaft und Architektur; die zuständige Behörde hängt vom Beruf ab. ',
      link: 'So funktioniert die Anerkennung, auf berufsberatung.ch',
      href: 'https://www.berufsberatung.ch/de/auslaendisches-diplom-in-der-schweiz-anerkennen-lassen',
      after: '.',
    },
    faqTitle: 'Häufige Fragen',
    faq: (label, count) => [
      {
        q: `Wie viele Stellen für ${label} gibt es im Tessin?`,
        a: count > 0
          ? `Heute finden wir im Tessin ${openings.de(count)} für ${label}. Wir zählen Inserate, nicht Arbeitsplätze: Ein Inserat kann mehrere Anstellungen betreffen.`
          : `Heute finden wir im Tessin keine aktiven Stellen für ${label}. Die Liste wird täglich aktualisiert.`,
      },
      {
        q: 'Kann ich mich als Grenzgänger bewerben?',
        a: 'Ja. Staatsangehörige eines EU- oder EFTA-Landes können mit einer G-Bewilligung in der Schweiz arbeiten, wenn sie ihren Hauptwohnsitz im Ausland behalten und mindestens einmal pro Woche dorthin zurückkehren.',
      },
      {
        q: 'Wie wird der Medianlohn berechnet?',
        a: 'Er ist der mittlere Wert der Lohnspannen der aktiven Inserate dieser Branche. Nennt ein Inserat keinen Lohn, verwenden wir unsere eigene Schätzung.',
      },
    ],
  },
  fr: {
    h1: (label) => `Marché du travail ${label} Tessin — offres actives aujourd'hui`,
    metaDesc: (label, count) => (count > 0
      ? `${openings.fr(count)} pour ${label} au Tessin : employeurs qui publient le plus, salaire médian estimé et tendance récente.`
      : `Aujourd'hui, nous ne trouvons au Tessin aucune offre active pour ${label}. Voici l'évolution du secteur sur les 12 derniers relevés hebdomadaires.`),
    kicker: 'Rapport sectoriel · Tessin',
    openings: openings.fr,
    today: (label, count) => (count > 0
      ? `Aujourd'hui, nous trouvons au Tessin ${openings.fr(count)} pour ${label}.`
      : `Aujourd'hui, nous ne trouvons au Tessin aucune offre active pour ${label}.`),
    intro: "Cette page montre qui publie le plus d'offres, le salaire médian estimé et l'évolution du secteur sur les 12 derniers relevés hebdomadaires.",
    employers: (names) =>
      `Les employeurs qui publient le plus d'offres aujourd'hui : ${names}. Ce ne sont pas forcément ceux qui recrutent le plus, car certains rédigent une annonce par poste et d'autres une seule pour plusieurs embauches.`,
    median:
      "Le salaire médian est une estimation : il utilise la fourchette indiquée dans l'annonce quand elle existe, et notre propre estimation quand elle manque. La rémunération dépend des tâches, de l'expérience et de la convention collective : prenez-le comme un ordre de grandeur, pas comme une proposition.",
    statActiveJobs: 'Offres actives',
    statWeeklyDelta: 'Variation en une semaine',
    statMonthlyDelta: 'Variation en un mois',
    notMeasured: 'non mesuré',
    topEmployersHeading: "Employeurs avec le plus d'offres",
    trendHeading: 'Évolution des 12 derniers relevés',
    trendCaption:
      "Offres en ligne au Tessin dont le titre relève du secteur, à chaque relevé hebdomadaire. Le total en haut de la page peut être plus élevé, car il tient aussi compte du texte de l'annonce. Les deux variations reposent sur la même série que le graphique.",
    trendEmpty: "Pour ce secteur, nous n'avons pas encore deux relevés à comparer.",
    sectorHubCta: (label) => `Voir toutes les offres ${label} au Tessin`,
    snapshotRootCta: 'Rapport marché du travail Tessin',
    methodologyHeading: 'Méthodologie',
    methodologyBody: (label) =>
      `Une offre entre dans le secteur ${label} quand son titre, son texte, sa catégorie ou le nom de l'employeur contiennent des mots du métier. La sélection est automatique : elle peut inclure une offre d'un secteur voisin ou en manquer une rédigée de façon inhabituelle. Les offres expirées ne sont pas comptées.`,
    breadcrumbHome: 'Accueil',
    freshnessLabel: (isoDate) => `Mis à jour le ${isoDate}`,
    frontalierHeading: (label) => `${label} : ce qui compte pour un frontalier`,
    diploma: {
      before: "Si la profession est réglementée, le diplôme étranger doit être reconnu avant de commencer à travailler. C'est le cas par exemple des médecins, physiothérapeutes, avocats et architectes ; l'autorité compétente dépend de la profession. ",
      link: 'Comment fonctionne la reconnaissance, sur orientation.ch',
      href: 'https://www.orientation.ch/fr/faire-reconnaitre-son-diplome-etranger-en-suisse',
      after: '.',
    },
    faqTitle: 'Questions fréquentes',
    faq: (label, count) => [
      {
        q: `Combien d'offres pour ${label} au Tessin ?`,
        a: count > 0
          ? `Aujourd'hui, nous trouvons ${openings.fr(count)} pour ${label} au Tessin. Nous comptons les annonces, pas les postes : une annonce peut concerner plusieurs embauches.`
          : `Aujourd'hui, nous ne trouvons aucune offre active pour ${label} au Tessin. La liste est mise à jour chaque jour.`,
      },
      {
        q: 'Puis-je postuler comme frontalier ?',
        a: "Oui. Les ressortissants d'un pays de l'UE ou de l'AELE peuvent travailler en Suisse avec un permis G en gardant leur résidence principale à l'étranger et en y rentrant au moins une fois par semaine.",
      },
      {
        q: 'Comment est calculé le salaire médian ?',
        a: "C'est la valeur centrale des fourchettes de salaire des offres actives du secteur. Quand une annonce n'indique pas de salaire, nous utilisons notre propre estimation.",
      },
    ],
  },
};

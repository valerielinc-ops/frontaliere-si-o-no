/**
 * Localized title and H1 of the tool, comparison and service pages in English,
 * German and French.
 *
 * These pages have an Italian SEO entry only. Without an explicit map the
 * static page took its title from the translated slug («What If Scenarios») and
 * the same generic description as dozens of others, while the SPA used the menu
 * label («First Day»). Same pattern as fiscoLocaleSeo.ts: a leaf module shared
 * by the static pages and the SPA head, so the two cannot drift.
 *
 * `description` is set only where the section has no usable meta description of
 * its own in the locale files (SEO_SECTION_DESCRIPTION_KEY_MAP).
 */

export type ToolSeoLocale = 'en' | 'de' | 'fr';

export interface ToolLocaleSeo {
  /** Title without the brand suffix; callers apply buildTitleWithBrand. */
  title: string;
  /** Heading of the page. It differs from the title. */
  h1: string;
  description?: string;
}

const TOOL_LOCALE_SEO: Record<string, Record<ToolSeoLocale, ToolLocaleSeo>> = {
  ral: {
    en: { title: 'Net Salary Comparison: Switzerland vs Italy', h1: 'Compare gross and net pay in 2026 between Switzerland and Italy' },
    de: { title: 'Nettolohn-Vergleich: Schweiz und Italien', h1: 'Brutto und netto 2026 in der Schweiz und in Italien vergleichen' },
    fr: { title: 'Salaire net : comparaison Suisse et Italie', h1: "Comparer le brut et le net 2026 entre la Suisse et l'Italie" },
  },
  'parental-leave': {
    en: { title: 'Maternity and Paternity Leave for Cross-Border Workers', h1: 'Maternity and paternity leave: Swiss allowance and INPS' },
    de: { title: 'Mutterschafts- und Vaterschaftsurlaub für Grenzgänger', h1: 'Mutterschaft und Vaterschaft: Schweizer Entschädigung und INPS' },
    fr: { title: 'Congé maternité et paternité des frontaliers', h1: 'Congé maternité et paternité : allocation suisse et INPS' },
  },
  payslip: {
    en: {
      title: 'Swiss Payslip Simulator for Cross-Border Workers',
      h1: 'Swiss payslip 2026: from gross to net',
    },
    de: {
      title: 'Lohnabrechnung Schweiz: Simulator für Grenzgänger',
      h1: 'Schweizer Lohnabrechnung 2026: vom Brutto zum Netto',
      description: 'Monatlichen Nettolohn in der Schweiz berechnen, mit allen Abzügen im Detail: AHV/IV/EO, ALV, NBU, KTG, BVG und Quellensteuer.',
    },
    fr: {
      title: 'Fiche de paie suisse : simulateur pour frontaliers',
      h1: 'Fiche de paie suisse 2026 : du brut au net',
    },
  },
  salaryQuiz: {
    en: { title: 'Salary Quiz: What You Would Earn in Switzerland', h1: 'Quiz: your pay in Switzerland in 2026' },
    de: { title: 'Lohnquiz: dein Verdienst in der Schweiz', h1: 'Quiz: dein Lohn 2026 in der Schweiz' },
    fr: { title: 'Quiz salaire : combien gagner en Suisse', h1: 'Quiz : votre salaire 2026 en Suisse' },
  },
  bonus: {
    en: { title: 'Bonus and 13th Salary Tax for Cross-Border Workers', h1: 'How bonuses and the 13th salary are taxed' },
    de: { title: 'Bonus und 13. Monatslohn: Steuern für Grenzgänger', h1: 'So werden Bonus und 13. Monatslohn besteuert' },
    fr: { title: 'Bonus et 13e salaire : impôts des frontaliers', h1: 'Comment sont imposés le bonus et le 13e salaire' },
  },
  residency: {
    en: {
      title: 'Moving to Switzerland: Cost Simulator vs Italy',
      h1: 'Moving to Switzerland in 2026: costs compared with Italy',
      description: 'Simulate a move from Italy to Switzerland: rent, groceries, insurance, tax, one-off costs and the break-even point for cross-border workers.',
    },
    de: {
      title: 'Umzug in die Schweiz: Kostenvergleich mit Italien',
      h1: 'Umzug in die Schweiz 2026: Kosten, Steuern und Break-even',
      description: 'Umzug von Italien in die Schweiz simulieren: Miete, Einkauf, Versicherung, Steuern, einmalige Kosten und Break-even für Grenzgänger.',
    },
    fr: {
      title: "S'installer en Suisse : simulateur de coûts",
      h1: "S'installer en Suisse en 2026 : coûts comparés à l'Italie",
      description: "Simulez un déménagement d'Italie en Suisse : loyer, courses, assurance, impôts, frais uniques et seuil de rentabilité pour les frontaliers.",
    },
  },
  whatif: {
    en: { title: 'What-If Simulator: Tax and Net Pay Scenarios', h1: 'What changes with a new salary, a child or a move' },
    de: { title: 'Was-wäre-wenn-Simulator: Steuern und Nettolohn', h1: 'Was sich mit neuem Lohn, Kind oder Wohnort ändert' },
    fr: { title: 'Simulateur de scénarios : impôts et salaire net', h1: 'Ce qui change avec un autre salaire, un enfant ou un déménagement' },
  },
  contact: {
    en: {
      title: 'Contact Us: Questions, Reports and Suggestions',
      h1: 'Contact us',
      description: 'Write to Frontaliere Ticino: questions about cross-border work, reports, suggestions, partnerships and help with the simulator.',
    },
    de: {
      title: 'Kontakt: Fragen, Hinweise und Vorschläge',
      h1: 'Kontakt',
      description: 'Schreiben Sie Frontaliere Ticino: Fragen zur Grenzgängerarbeit, Hinweise, Vorschläge, Zusammenarbeit und Hilfe zum Simulator.',
    },
    fr: {
      title: 'Nous contacter : questions et suggestions',
      h1: 'Contactez-nous',
      description: 'Écrivez à Frontaliere Ticino : questions sur le travail frontalier, signalements, suggestions, collaborations et aide sur le simulateur.',
    },
  },
  morning: {
    en: { title: 'Good Morning: Weather, Border Traffic and CHF-EUR Rate', h1: 'Good morning: weather, traffic and exchange rate' },
    de: { title: 'Guten Morgen: Wetter, Grenzverkehr und CHF-EUR-Kurs', h1: 'Guten Morgen: Wetter, Verkehr und Wechselkurs' },
    fr: { title: 'Bonjour : météo, trafic aux douanes et cours CHF-EUR', h1: 'Bonjour : météo, trafic et taux de change' },
  },
  livingCH: {
    en: { title: 'Living in Ticino: Housing, Transport and Costs', h1: 'Living in Ticino in 2026 as a cross-border worker' },
    de: { title: 'Leben im Tessin: Wohnen, Verkehr und Kosten', h1: 'Leben im Tessin 2026 als Grenzgänger' },
    fr: { title: 'Vivre au Tessin : logement, transports et coûts', h1: 'Vivre au Tessin en 2026 comme frontalier' },
  },
  livingIT: {
    en: { title: 'Living in Italy, Working in Switzerland: Pros and Cons', h1: 'Living in Italy as a cross-border worker' },
    de: { title: 'In Italien wohnen, in der Schweiz arbeiten', h1: 'Als Grenzgänger in Italien wohnen: Vor- und Nachteile' },
    fr: { title: 'Vivre en Italie et travailler en Suisse', h1: 'Vivre en Italie comme frontalier : avantages et inconvénients' },
  },
  places: {
    en: { title: 'What to See in Ticino: Lakes, Mountains and Castles', h1: 'Places to visit in 2026 in Ticino and Italian-speaking Switzerland' },
    de: { title: 'Tessin: Sehenswürdigkeiten, Seen, Berge und Burgen', h1: 'Sehenswürdigkeiten 2026 im Tessin und in der italienischen Schweiz' },
    fr: { title: 'Que voir au Tessin : lacs, montagnes et châteaux', h1: 'Lieux à visiter en 2026 au Tessin et en Suisse italienne' },
  },
  nursery: {
    en: { title: 'Nurseries in Ticino: Fees, Hours and Waiting Lists', h1: 'Compare nurseries in Ticino' },
    de: { title: 'Kitas im Tessin: Tarife, Zeiten und Wartelisten', h1: 'Kitas im Tessin vergleichen' },
    fr: { title: "Crèches au Tessin : tarifs, horaires et listes d'attente", h1: 'Comparer les crèches au Tessin' },
  },
  transport: {
    en: { title: 'Como–Lugano by Train or Car: Commuting Costs', h1: 'Cross-border commuting: train, car and passes' },
    de: { title: 'Como–Lugano mit Zug oder Auto: Pendelkosten', h1: 'Pendeln ins Tessin: Zug, Auto und Abos' },
    fr: { title: 'Côme–Lugano en train ou en voiture : les coûts', h1: 'Transports des frontaliers : train, voiture et abonnements' },
  },
  schools: {
    en: { title: 'Schools in Ticino: Levels, Costs and Hours', h1: 'Schools in Ticino, from nursery to high school' },
    de: { title: 'Schulen im Tessin: Stufen, Kosten und Zeiten', h1: 'Schulen im Tessin, von der Kita bis zum Gymnasium' },
    fr: { title: 'Écoles au Tessin : niveaux, coûts et horaires', h1: 'Écoles au Tessin, de la crèche au lycée' },
  },
  'permit-quiz': {
    en: { title: 'B or G Permit? Quiz for Cross-Border Workers', h1: 'B or G permit: which one suits you?' },
    de: { title: 'Bewilligung B oder G? Das Quiz für Grenzgänger', h1: 'Bewilligung B oder G: Was passt zu dir?' },
    fr: { title: 'Permis B ou G ? Le quiz pour frontaliers', h1: 'Permis B ou G : lequel vous convient ?' },
  },
  'frontaliere-wizard': {
    en: {
      title: 'Ready to Become a Cross-Border Worker? 2-Minute Test',
      h1: 'Are you ready to become a cross-border worker?',
      description: 'Seven questions about the border, G permit, job, family and language, then a personal plan with the steps to work in Switzerland.',
    },
    de: {
      title: 'Bereit, Grenzgänger zu werden? Test in 2 Minuten',
      h1: 'Bist du bereit, Grenzgänger zu werden?',
      description: 'Sieben Fragen zu Grenze, G-Bewilligung, Job, Familie und Sprache, danach ein persönlicher Plan mit den Schritten zur Arbeit in der Schweiz.',
    },
    fr: {
      title: 'Prêt à devenir frontalier ? Test en 2 minutes',
      h1: 'Êtes-vous prêt à devenir frontalier ?',
      description: "Sept questions sur la frontière, le permis G, l'emploi, la famille et la langue, puis un plan personnel avec les étapes pour travailler en Suisse.",
    },
  },
  renovation: {
    en: { title: 'Italian Renovation Bonuses for Cross-Border Workers', h1: 'Home renovation bonuses in Italy: work out the deduction' },
    de: { title: 'Renovierungsbonus in Italien für Grenzgänger', h1: 'Renovierungsboni in Italien: Steuerabzug berechnen' },
    fr: { title: 'Primes de rénovation en Italie pour frontaliers', h1: 'Primes de rénovation en Italie : calculez la déduction' },
  },
  shopping: {
    en: { title: 'Grocery Prices: Switzerland vs Italy Compared', h1: 'Compare grocery prices in Switzerland and Italy' },
    de: { title: 'Lebensmittelpreise: Schweiz und Italien im Vergleich', h1: 'Supermarktpreise in der Schweiz und in Italien vergleichen' },
    fr: { title: 'Prix des courses : comparaison Suisse et Italie', h1: 'Comparer les prix des supermarchés en Suisse et en Italie' },
  },
  jobs: {
    en: { title: 'Compare Swiss Job Offers: Real Net Pay', h1: 'Compare job offers in Switzerland' },
    de: { title: 'Stellenangebote Schweiz vergleichen: echtes Netto', h1: 'Stellenangebote in der Schweiz vergleichen' },
    fr: { title: "Comparer des offres d'emploi en Suisse : net réel", h1: "Comparer vos offres d'emploi en Suisse" },
  },
  mobile: {
    en: { title: 'Swiss and Italian Mobile Plans with Roaming', h1: 'Mobile plans 2026 for cross-border workers' },
    de: { title: 'Handyabos Schweiz und Italien mit Roaming', h1: 'Handyabos 2026 für Grenzgänger' },
    fr: { title: 'Forfaits mobiles Suisse et Italie avec roaming', h1: 'Forfaits mobiles 2026 pour frontaliers' },
  },
  'cost-of-living': {
    en: { title: 'Cost of Living: Switzerland vs Italy', h1: 'Cost of living in Ticino and in Italy' },
    de: { title: 'Lebenshaltungskosten: Schweiz und Italien', h1: 'Lebenshaltungskosten im Tessin und in Italien' },
    fr: { title: 'Coût de la vie : Suisse et Italie', h1: 'Coût de la vie au Tessin et en Italie' },
  },
  sitemap: {
    en: { title: 'Site Map: All Tools, Guides and Sections', h1: 'Site map' },
    de: { title: 'Sitemap: alle Rechner, Ratgeber und Bereiche', h1: 'Sitemap' },
    fr: { title: 'Plan du site : outils, guides et rubriques', h1: 'Plan du site' },
  },
  stats: {
    en: { title: 'Cross-Border Worker and Job Statistics for Ticino', h1: 'Cross-border workers and jobs in Ticino in figures' },
    de: { title: 'Statistiken zu Grenzgängern und Arbeit im Tessin', h1: 'Grenzgänger und Arbeitsmarkt im Tessin in Zahlen' },
    fr: { title: "Statistiques sur les frontaliers et l'emploi au Tessin", h1: 'Frontaliers et emploi au Tessin en chiffres' },
  },
  livability: {
    en: {
      title: 'Best Italian Border Towns to Live In',
      h1: 'Italian border towns ranked by quality of life in 2026',
      description: 'Ranking of Italian border towns by quality of life: distance from the border, rents, local taxes, services and transport.',
    },
    de: {
      title: 'Grenzgemeinden nach Lebensqualität',
      h1: 'Die besten italienischen Grenzgemeinden zum Wohnen 2026',
      description: 'Rangliste der italienischen Grenzgemeinden nach Lebensqualität: Entfernung zur Grenze, Mieten, Gemeindesteuern, Dienste und Verkehr.',
    },
    fr: {
      title: 'Les meilleures communes italiennes de la frontière',
      h1: 'Communes frontalières 2026 classées par qualité de vie',
      description: 'Classement des communes italiennes de la frontière par qualité de vie : distance de la douane, loyers, impôts locaux, services et transports.',
    },
  },
  fuelPrices: {
    en: {
      title: 'Petrol Prices: Italy vs Switzerland at the Border',
      h1: 'Petrol prices on both sides of the border',
      description: 'Petrol prices in Italian border towns and nearby Swiss stations, with a comparison that includes the route costs you enter.',
    },
    de: {
      title: 'Benzinpreise: Italien und Schweiz an der Grenze',
      h1: 'Benzinpreise beidseits der Grenze',
      description: 'Benzinpreise in italienischen Grenzgemeinden und nahen Schweizer Tankstellen, mit einem Vergleich inklusive Ihrer Fahrtkosten.',
    },
    fr: {
      title: "Prix de l'essence : Italie et Suisse à la frontière",
      h1: "Prix de l'essence des deux côtés de la frontière",
      description: "Prix de l'essence dans les communes italiennes et les stations suisses proches, avec un comparateur qui inclut vos frais de trajet.",
    },
  },
  trafficHistory: {
    en: { title: 'Border Waiting Times by Day and Hour', h1: 'Waiting times at the Swiss–Italian border crossings' },
    de: { title: 'Wartezeiten an der Grenze nach Tag und Stunde', h1: 'Wartezeiten an den Grenzübergängen Schweiz–Italien' },
    fr: { title: 'Attente aux douanes par jour et par heure', h1: "Temps d'attente aux passages entre la Suisse et l'Italie" },
  },
  salaryCompare: {
    en: {
      title: 'Salaries in Switzerland and Italy by Job and Sector',
      h1: 'Compare salaries by job and sector',
      description: 'Gross and net salaries in Switzerland and Italy by job, sector and experience, based on FSO and SECO statistics and market estimates.',
    },
    de: {
      title: 'Löhne in der Schweiz und in Italien nach Beruf',
      h1: 'Löhne nach Beruf und Branche vergleichen',
      description: 'Brutto- und Nettolöhne in der Schweiz und in Italien nach Beruf, Branche und Erfahrung: Statistiken von BFS und SECO und Marktschätzungen.',
    },
    fr: {
      title: 'Salaires en Suisse et en Italie par métier',
      h1: 'Comparer les salaires par métier et par secteur',
      description: 'Salaires bruts et nets en Suisse et en Italie par métier, secteur et expérience : statistiques OFS et SECO et estimations du marché.',
    },
  },
  healthPremiums: {
    en: {
      title: 'Swiss Health Insurance Premiums by Municipality',
      h1: 'Compare health insurance premiums by municipality',
      description: 'Compare health insurance premiums by Swiss municipality: differences between cantons, past trends and what a move could save you.',
    },
    de: {
      title: 'Krankenkassenprämien nach Gemeinde',
      h1: 'Krankenkassenprämien nach Gemeinde vergleichen',
      description: 'Krankenkassenprämien nach Schweizer Gemeinde: Unterschiede zwischen den Kantonen, Entwicklung und mögliche Ersparnis bei einem Umzug.',
    },
    fr: {
      title: 'Primes maladie par commune en Suisse',
      h1: "Comparer les primes d'assurance maladie par commune",
      description: "Primes d'assurance maladie par commune suisse : écarts entre cantons, évolution et économies possibles en cas de déménagement.",
    },
  },
  mortgageComparison: {
    en: { title: 'Italian vs Swiss Mortgage: Payment and Interest', h1: 'Compare an Italian mortgage with a Swiss one' },
    de: { title: 'Hypothek: Italien und Schweiz im Vergleich', h1: 'Italienische und Schweizer Hypothek vergleichen' },
    fr: { title: 'Prêt immobilier : comparaison Italie et Suisse', h1: 'Comparer un prêt italien et une hypothèque suisse' },
  },
  jobsObservatory: {
    en: {
      title: 'Ticino Jobs Observatory: Salaries and Top Roles',
      h1: 'Most wanted jobs and salaries in Ticino',
      description: 'Open jobs in Ticino by role, company and location, with the salaries stated in the listings kept separate from our estimates.',
    },
    de: {
      title: 'Arbeitsmarkt Tessin: gefragte Berufe und Löhne',
      h1: 'Gefragteste Berufe und Löhne im Tessin',
      description: 'Offene Stellen im Tessin nach Beruf, Firma und Ort: Löhne aus den Inseraten und unsere Schätzungen getrennt ausgewiesen.',
    },
    fr: {
      title: "Observatoire de l'emploi au Tessin : métiers et salaires",
      h1: 'Métiers les plus recherchés et salaires au Tessin',
      description: 'Offres ouvertes au Tessin par métier, entreprise et lieu : les salaires indiqués dans les annonces sont distincts de nos estimations.',
    },
  },
  unemploymentStats: {
    en: { title: 'Swiss Unemployment Rate: SECO Data and Trend', h1: 'Unemployment in Switzerland: ten years of SECO data' },
    de: { title: 'Arbeitslosenquote Schweiz: Daten des SECO', h1: 'Arbeitslosigkeit in der Schweiz: zehn Jahre SECO-Daten' },
    fr: { title: 'Taux de chômage en Suisse : données du SECO', h1: 'Chômage en Suisse : dix ans de données du SECO' },
  },
  contracts: {
    en: { title: 'Collective Labour Agreements: Switzerland vs Italy', h1: 'Swiss and Italian collective labour agreements' },
    de: { title: 'Gesamtarbeitsverträge: Schweiz und Italien', h1: 'Schweizer und italienische Gesamtarbeitsverträge' },
    fr: { title: 'Conventions collectives : Suisse et Italie', h1: 'Conventions collectives suisses et italiennes' },
  },
  'tfr-calculator': {
    en: { title: 'TFR and Severance Pay: Switzerland vs Italy', h1: 'Italian TFR and Swiss second pillar compared' },
    de: { title: 'TFR und Abfindung: Schweiz und Italien', h1: 'Italienisches TFR und zweite Säule im Vergleich' },
    fr: { title: 'TFR et deuxième pilier : Suisse et Italie', h1: 'TFR italien et deuxième pilier suisse comparés' },
  },
  tredicesima: {
    en: { title: '13th Salary Calculator: Switzerland vs Italy', h1: 'Work out your 13th and 14th salary' },
    de: { title: '13. Monatslohn berechnen: Schweiz und Italien', h1: '13. und 14. Monatslohn für Grenzgänger berechnen' },
    fr: { title: 'Calcul du 13e salaire : Suisse et Italie', h1: 'Calculer votre 13e et 14e salaire' },
  },
  dialetto: {
    en: { title: 'Ticino Dialect: 64 Words and Expressions', h1: 'Words in the Ticino dialect' },
    de: { title: 'Tessiner Dialekt: 64 Wörter und Ausdrücke', h1: 'Wörter im Tessiner Dialekt' },
    fr: { title: 'Dialecte tessinois : 64 mots et expressions', h1: 'Mots en dialecte tessinois' },
  },
  'tool-of-week': {
    en: { title: 'Tool of the Week for Cross-Border Workers', h1: 'Tool of the week' },
    de: { title: 'Das Tool der Woche für Grenzgänger', h1: 'Tool der Woche' },
    fr: { title: "L'outil de la semaine pour frontaliers", h1: 'Outil de la semaine' },
  },
  'weekly-digest': {
    en: { title: 'Weekly Digest: Exchange Rate, Jobs and Tax Tips', h1: 'The weekly digest for cross-border workers' },
    de: { title: 'Wochenbrief: Wechselkurs, Jobs und Steuertipps', h1: 'Der Wochenbrief für Grenzgänger' },
    fr: { title: 'Digest hebdo : change, emploi et conseils fiscaux', h1: 'Le digest hebdomadaire des frontaliers' },
  },
  sindacati: {
    en: {
      title: 'Trade Unions for Cross-Border Workers in Ticino',
      h1: 'Trade unions: costs, offices and legal help',
      description: 'UNIA, OCST, Syndicom and SEV in Ticino: membership costs, offices, legal help and support with dismissal, payslips and disputes.',
    },
    de: {
      title: 'Gewerkschaften für Grenzgänger im Tessin',
      h1: 'Gewerkschaften: Kosten, Büros und Rechtshilfe',
      description: 'UNIA, OCST, Syndicom und SEV im Tessin: Mitgliederbeiträge, Büros, Rechtshilfe und Unterstützung bei Kündigung, Lohnabrechnung und Streit.',
    },
    fr: {
      title: 'Syndicats pour frontaliers au Tessin',
      h1: 'Syndicats : coûts, bureaux et aide juridique',
      description: 'UNIA, OCST, Syndicom et SEV au Tessin : cotisations, bureaux, aide juridique et soutien en cas de licenciement, fiche de paie ou litige.',
    },
  },
  'chi-siamo': {
    en: {
      title: 'About Us: Who We Are and How We Are Funded',
      h1: 'About us',
      description: 'Frontaliere Ticino is an independent information site for cross-border workers: who is responsible for it and how it is funded.',
    },
    de: {
      title: 'Über uns: wer wir sind und wie wir uns finanzieren',
      h1: 'Über uns',
      description: 'Frontaliere Ticino ist eine unabhängige Informationsseite für Grenzgänger: wer verantwortlich ist und wie sich die Seite finanziert.',
    },
    fr: {
      title: 'Qui sommes-nous et comment le site est financé',
      h1: 'Qui sommes-nous',
      description: "Frontaliere Ticino est un site d'information indépendant pour les frontaliers : qui en est responsable et comment il est financé.",
    },
  },
  'api-status': {
    en: {
      title: 'API Status: Exchange Rate, Traffic and Services',
      h1: 'Status of our services',
      description: 'Live status of the services behind Frontaliere Ticino: CHF/EUR exchange rate, border traffic, form protection and data storage.',
    },
    de: {
      title: 'API-Status: Wechselkurs, Verkehr und Dienste',
      h1: 'Status unserer Dienste',
      description: 'Aktueller Status der Dienste hinter Frontaliere Ticino: CHF-EUR-Wechselkurs, Grenzverkehr, Formularschutz und Datenspeicherung.',
    },
    fr: {
      title: 'État des API : change, trafic et services',
      h1: 'État de nos services',
      description: 'État en temps réel des services de Frontaliere Ticino : taux de change, trafic aux douanes, protection des formulaires et stockage.',
    },
  },
};

const TOOL_SOURCE_PATH_TO_SECTION: Record<string, string> = {
  '/calcola-stipendio/confronta-retribuzione-ral/': 'ral',
  '/calcola-stipendio/verifica-congedo-parentale/': 'parental-leave',
  '/calcola-stipendio/simula-busta-paga/': 'payslip',
  '/calcola-stipendio/quanto-guadagneresti-in-svizzera/': 'salaryQuiz',
  '/calcola-stipendio/stima-bonus-frontaliere/': 'bonus',
  '/calcola-stipendio/simula-cambio-residenza/': 'residency',
  '/calcola-stipendio/cosa-cambia-se/': 'whatif',
  '/contattaci/': 'contact',
  '/buongiorno-frontaliere/': 'morning',
  '/vivere-in-ticino/': 'livingCH',
  '/vivere-in-ticino/vivere-in-italia/': 'livingIT',
  '/vivere-in-ticino/attrazioni-svizzera-italiana/': 'places',
  '/vivere-in-ticino/confronta-asili-nido/': 'nursery',
  '/vivere-in-ticino/trasporti-frontalieri/': 'transport',
  '/vivere-in-ticino/scuole-svizzera-italiana/': 'schools',
  '/quiz-permesso-b-o-g/': 'permit-quiz',
  '/sei-pronto-a-diventare-frontaliere/': 'frontaliere-wizard',
  '/compara-servizi/calcola-bonus-ristrutturazione/': 'renovation',
  '/compara-servizi/confronta-prezzi-spesa/': 'shopping',
  '/compara-servizi/confronta-offerte-lavoro/': 'jobs',
  '/compara-servizi/confronta-operatori-mobili/': 'mobile',
  '/compara-servizi/costo-della-vita/': 'cost-of-living',
  '/mappa-del-sito/': 'sitemap',
  '/statistiche/': 'stats',
  '/statistiche/migliori-comuni-frontiera/': 'livability',
  '/statistiche/prezzi-benzina-confine/': 'fuelPrices',
  '/statistiche/storico-traffico-dogane/': 'trafficHistory',
  '/statistiche/confronta-stipendi/': 'salaryCompare',
  '/statistiche/premi-malattia-comuni/': 'healthPremiums',
  '/statistiche/confronto-mutui/': 'mortgageComparison',
  '/statistiche/osservatorio-stipendi-lavori-ticino/': 'jobsObservatory',
  '/statistiche/disoccupazione-svizzera/': 'unemploymentStats',
  '/contratti-lavoro-svizzera/': 'contracts',
  '/tfr-liquidazione-frontaliere/': 'tfr-calculator',
  '/calcolo-tredicesima-frontaliere/': 'tredicesima',
  '/dialetto-ticinese/': 'dialetto',
  '/strumento-della-settimana/': 'tool-of-week',
  '/digest-settimanale/': 'weekly-digest',
  '/sindacati-frontalieri/': 'sindacati',
  '/chi-siamo/': 'chi-siamo',
  '/stato-api/': 'api-status',
};

export function resolveToolLocaleSeo(section: string, locale: string): ToolLocaleSeo | null {
  if (locale !== 'en' && locale !== 'de' && locale !== 'fr') return null;
  return Object.hasOwn(TOOL_LOCALE_SEO, section) ? TOOL_LOCALE_SEO[section][locale] : null;
}

/** SPA section of a tool page, from its Italian path. */
export function toolSectionForSourcePath(sourcePath: string): string | null {
  return TOOL_SOURCE_PATH_TO_SECTION[`${sourcePath.replace(/\/+$/, '')}/`] ?? null;
}

export const TOOL_LOCALE_SEO_SOURCE_PATHS = Object.freeze(Object.keys(TOOL_SOURCE_PATH_TO_SECTION));

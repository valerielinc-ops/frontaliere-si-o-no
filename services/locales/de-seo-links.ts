// German translations — SEO internal-linking chunk.

const deSeoLinks: Record<string, string> = {
  // Footer section
  'seoLinks.footer.title': 'Aktuelle Ressourcen',
  'seoLinks.footer.fuelToday': 'Dieselpreis heute',
  'seoLinks.footer.weeklyEmployers': 'Arbeitgeber, die einstellen',
  'seoLinks.footer.jobMarket': 'Tessiner Arbeitsmarkt',
  'seoLinks.footer.healthPremiums': 'Krankenkassenprämien',
  'seoLinks.footer.newYesterday': 'Neue Stellen seit gestern',
  'seoLinks.footer.gasolineToday': 'Benzinpreis heute',
  'seoLinks.footer.healthPremiumsByCommune': 'Krankenkassenprämien pro Gemeinde',

  // Employer acquisition CTA (footer, issue #4446) — benefit-first copy.
  'seoLinks.footer.employerCta': 'Sie stellen ein? Veröffentlichen Sie Ihre Stellenanzeige',
  'seoLinks.footer.telegram': 'Telegram-Kanal',

  // Footer weekly-employers teaser (closes ~4.5k orphan sitemap entries)
  'seoLinks.footer.weeklyEmployersTeaser.title': 'Arbeitgeber, die diese Woche einstellen',

  // Homepage Quick Links grid (reduces crawl depth of border-wait + fuel pages)
  'seoLinks.quickLinks.title': 'Schnellzugriff',
  'seoLinks.quickLinks.ariaLabel': 'Schnellzugriff auf meistbesuchte Seiten',
  'seoLinks.quickLinks.trafficHub': 'Wartezeiten an der Grenze',
  'seoLinks.quickLinks.trafficHubDesc': 'Letzte verfügbare Messungen an den Tessiner Grenzübergängen',
  'seoLinks.quickLinks.crossingsMap': 'Karte der Grenzübergänge',
  'seoLinks.quickLinks.crossingsMapDesc': 'Liste der Übergänge im Tessin',
  'seoLinks.quickLinks.fuelToday': 'Dieselpreis heute',
  'seoLinks.quickLinks.fuelTodayDesc': 'Jeden Morgen aktualisiert',
  'seoLinks.quickLinks.crossingDesc': 'Wartezeit heute',

  // Home banner (SeoDailyBanner)
  'seoLinks.banner.fuelTitle': 'Dieselpreis heute',
  'seoLinks.banner.fuelDesc': 'Jeden Morgen im ganzen Tessin aktualisiert',
  'seoLinks.banner.fuelCta': 'Preise ansehen',
  'seoLinks.banner.jobsTitle': 'Neue Stellen dieser Woche',
  'seoLinks.banner.jobsDesc': 'Wöchentlicher Bericht zum Tessiner Arbeitsmarkt',
  'seoLinks.banner.jobsCta': 'Bericht ansehen',
  'seoLinks.banner.employersTitle': 'Arbeitgeber, die einstellen',
  'seoLinks.banner.employersDesc': 'Wer diese Woche im Tessin Personal sucht',
  'seoLinks.banner.employersCta': 'Arbeitgeber ansehen',
  'seoLinks.banner.ariaLabel': 'Aktuell aktualisierte Ressourcen',

  // Stats subtab banners
  'seoLinks.stats.fuelBanner': 'Willst du den Dieselpreis immer aktuell mit Details pro Stadt?',
  'seoLinks.stats.fuelBannerCta': 'Heutige Seite öffnen',
  'seoLinks.stats.healthBanner': 'Vergleiche die Krankenkassenprämien 2026 nach Kanton und Altersgruppe.',
  'seoLinks.stats.healthBannerCta': 'Seiten pro Kanton öffnen',
  'seoLinks.stats.jobsBanner': 'Der Tessiner Arbeitsmarkt Woche für Woche — neue Stellen, aktivste Arbeitgeber, gefragteste Rollen.',
  'seoLinks.stats.jobsBannerCta': 'Wochenbericht öffnen',

  // JobBoard sidebar
  'seoLinks.jobBoard.title': 'Verwandte Tools',
  'seoLinks.jobBoard.jobMarket': 'Wöchentlicher Arbeitsmarkt',
  'seoLinks.jobBoard.employers': 'Arbeitgeber, die einstellen',
  'seoLinks.jobBoard.healthPremiums': 'Krankenkassenprämien',
  'seoLinks.jobBoard.salary': 'Lohn-Benchmarks',

  // Related-links 3-cluster section headings (D-2 Expansion C).
  'related.section.nav': 'Verwandt',
  'related.section.hubs': 'Hauptseiten',
  'related.section.cross': 'Weitere Grenzgänger-Werkzeuge',
  'related.section.sibling.generic': 'Verwandte Seiten',
  'related.section.sibling.fuel_daily': 'Weitere Tessin-Regionen',
  'related.section.sibling.fuel_station': 'Weitere Tankstellen in der Region',
  'related.section.sibling.fuel_italian_city': 'Weitere italienische Grenzstädte',
  'related.section.sibling.weekly_employers': 'Weitere Tessiner Städte',
  'related.section.sibling.weekly_employer_company_city': 'Gleicher Arbeitgeber in anderen Städten',
  'related.section.sibling.job_market_snapshot': 'Vorherige Wochen',
  'related.section.sibling.health_premiums': 'Weitere Altersgruppen',
  'related.section.sibling.border_wait': 'Weitere Übergänge derselben Region',
  'related.section.sibling.orphan_landing': 'Ähnliche Suchanfragen',

  // Phase 2-UI — SEO hub-page footer entry points
  'seoHubs.footer.title': 'Website erkunden',
  'seoHubs.footer.sectors': 'Branchen erkunden',
  'seoHubs.footer.allSectors': 'Alle Branchen →',
  'seoHubs.footer.cities': 'Städte erkunden',
  'seoHubs.footer.allJobs': 'Alle Jobs →',
  'seoHubs.footer.companies': 'Einstellende Firmen',
  'seoHubs.footer.allCompanies': 'Alle Firmen →',
  'seoHubs.footer.articles': 'Neueste Artikel',
  'seoHubs.footer.allArticles': 'Alle Artikel →',
  'seoHubs.footer.allSwissArticles': 'Alle Schweiz-Artikel →',

  // Phase 2-UI — SEO hub-page
  'seo.hub.jobs.title': 'Alle Stellenangebote',
  'seo.hub.jobs.h1': 'Alle Grenzgänger-Stellenangebote',
  'seo.hub.jobs.description': 'Vollständiger Index aller indizierten Stellenangebote für Grenzgänger im Tessin.',
  'seo.hub.sectors.title': 'Alle Branchen',
  'seo.hub.sectors.h1': 'Branchen erkunden',
  'seo.hub.sectors.description': 'Stellenangebote nach Branche: Gesundheit, Ingenieurwesen, Bank, Gastronomie und über 40 Kategorien.',
  'seo.hub.companies.title': 'Alle einstellenden Firmen',
  'seo.hub.companies.h1': 'Firmen, die im Tessin einstellen',
  'seo.hub.companies.description': 'Alphabetisches Verzeichnis von 200+ Firmen, die Grenzgänger im Tessin einstellen.',
  'seo.hub.articles.title': 'Alle Grenzgänger-Artikel',
  'seo.hub.articles.h1': 'Grenzgänger-Artikel',
  'seo.hub.articles.description': 'Vollständiges Archiv von Leitfäden, Steueranalysen und Updates für Grenzgänger.',

  // Job-detail — related-jobs heading
  'job.related.title': 'Verwandte Stellen',
};

export default deSeoLinks;

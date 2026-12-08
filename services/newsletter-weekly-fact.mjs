// UST, Enquête suisse sur la structure des salaires 2024:
// https://dam-api.bfs.admin.ch/hub/api/dam/assets/36195848/master#page=1
export const SWISS_MEDIAN_WAGE = {
  it: { text: 'Nel 2024, il salario mediano in Svizzera era di CHF 7.024 lordi al mese per un posto a tempo pieno, nel pubblico e nel privato insieme.', source: 'UST' },
  en: { text: 'In 2024, the Swiss median wage for a full-time job was CHF 7,024 gross per month across the public and private sectors.', source: 'FSO' },
  de: { text: '2024 betrug der Medianlohn für eine Vollzeitstelle in der Schweiz 7’024 CHF brutto pro Monat im privaten und öffentlichen Sektor zusammen.', source: 'BFS' },
  fr: { text: 'En 2024, le salaire médian en Suisse était de 7 024 CHF bruts par mois pour un poste à plein temps, secteurs public et privé réunis.', source: 'OFS' },
};

export function getWeeklyFact(locale = 'it', nowMs = Date.now()) {
  const EPOCH = new Date('2025-01-06').getTime();
  const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
  const weekIndex = Math.floor((nowMs - EPOCH) / WEEK_MS) % 52;
  const FACTS = {
    it: [
      SWISS_MEDIAN_WAGE.it,
      { text: 'Circa 79.000 frontalieri lavorano nel Canton Ticino.', source: 'USTAT' },
      { text: 'La franchigia per i nuovi frontalieri dal 2024 \u00e8 di \u20ac10.000.', source: 'Nuovo Accordo Fiscale' },
      { text: 'Il tasso di disoccupazione in Ticino \u00e8 circa il 2.3%.', source: 'SECO' },
      { text: "L'AVS (1\u00b0 pilastro) copre circa il 40% del reddito pre-pensionamento.", source: 'BSV' },
      { text: 'Il 3\u00b0 pilastro 3a permette di dedurre fino a 7.258 CHF (2026) dalle tasse.', source: 'Admin.ch' },
    ],
    en: [
      SWISS_MEDIAN_WAGE.en,
      { text: 'About 79,000 cross-border workers commute to Canton Ticino.', source: 'USTAT' },
      { text: 'The tax allowance for new cross-border workers from 2024 is \u20ac10,000.', source: 'New Fiscal Agreement' },
      { text: 'The unemployment rate in Ticino is around 2.3%.', source: 'SECO' },
      { text: 'The AVS (1st pillar) covers about 40% of pre-retirement income.', source: 'BSV' },
      { text: 'Pillar 3a allows you to deduct up to CHF 7,258 (2026) from taxes.', source: 'Admin.ch' },
    ],
    de: [
      SWISS_MEDIAN_WAGE.de,
      { text: 'Rund 79.000 Grenzg\u00e4nger pendeln in den Kanton Tessin.', source: 'USTAT' },
      { text: 'Der Freibetrag f\u00fcr neue Grenzg\u00e4nger ab 2024 betr\u00e4gt \u20ac10.000.', source: 'Neues Steuerabkommen' },
      { text: 'Die Arbeitslosenquote im Tessin liegt bei etwa 2,3%.', source: 'SECO' },
      { text: 'Die AHV (1. S\u00e4ule) deckt rund 40% des Vorruhestandseinkommens.', source: 'BSV' },
      { text: 'S\u00e4ule 3a erm\u00f6glicht einen Steuerabzug von bis zu 7.258 CHF (2026).', source: 'Admin.ch' },
    ],
    fr: [
      SWISS_MEDIAN_WAGE.fr,
      { text: 'Environ 79 000 frontaliers travaillent dans le canton du Tessin.', source: 'USTAT' },
      { text: 'L\u2019abattement fiscal pour les nouveaux frontaliers \u00e0 partir de 2024 est de \u20ac10 000.', source: 'Nouvel Accord Fiscal' },
      { text: 'Le taux de ch\u00f4mage au Tessin est d\u2019environ 2,3%.', source: 'SECO' },
      { text: 'L\u2019AVS (1er pilier) couvre environ 40% du revenu avant la retraite.', source: 'BSV' },
      { text: 'Le pilier 3a permet de d\u00e9duire jusqu\u2019\u00e0 7 258 CHF (2026) des imp\u00f4ts.', source: 'Admin.ch' },
    ],
  };
  const localeFacts = FACTS[locale] || FACTS.it;
  return localeFacts[weekIndex % localeFacts.length];
}

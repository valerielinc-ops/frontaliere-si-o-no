export type BankComparisonLocale = 'it' | 'en' | 'de' | 'fr';

const bankComparisonUrls = {
  postfinance: 'https://www.postfinance.ch/en/private/paying-saving/banking-packages/banking-packages-for-adults/',
  ubs: 'https://www.ubs.com/content/dam/assets/rc/services/accounts-and-cards/static/fact-sheets/services-prices-en.pdf#page=30',
  intesa: 'https://www.intesasanpaolo.com/it/persone-e-famiglie/prodotti/conti-e-libretti/xme-conto-silver.html',
  unicredit: 'https://trasparenza.unicredit.it/pdfprod/CC140_CONTO%2BCORRENTE%2BGENIUS%2B.pdf',
  migration: 'https://www.ubs.com/global/it/media/display-page-ndp/it-20260318-client-migration.html',
};

const bankComparisonCopy = {
  it: {
    title: 'Confronto banche per frontalieri Svizzera–Italia',
    description: 'Confronta canoni, supplementi di residenza, carte, prelievi, bonifici e cambio CHF/EUR per chi lavora in Svizzera e vive in Italia.',
    heading: 'Quanto costa un conto per chi lavora in Svizzera e vive in Italia?',
    verdict: 'Per ricevere lo stipendio in CHF e spendere in EUR, confronta separatamente il costo del conto e gli euro che arrivano dopo il cambio. Per esempio, PostFinance costa {smart} al mese con Smart o {smartPlus} con SmartPlus nella parte fissa, per un adulto residente in Italia con un solo conto di pagamento, se il prodotto è disponibile e senza sconti sul pacchetto.',
    caption: 'Costi bancari per un residente in Italia con stipendio svizzero',
    columns: ['Piano e utilizzo', 'Canone base', 'Supplemento di residenza', 'Carta', 'Prelievo ATM', 'Bonifico', 'Cambio CHF/EUR', 'Fonte del listino'],
    month: 'al mese',
    withdrawal: 'per prelievo',
    transfer: 'per bonifico',
    rate: 'Preventivo individuale',
    unknown: 'Da verificare per il piano',
    na: 'Voce non applicabile',
    debit: 'PostFinance Card inclusa',
    smartPlusCard: 'PostFinance Card inclusa e opzione Classic/Standard o prepagata inclusa',
    atmAbroad: 'presso banche estere, con PostFinance Card',
    includedAtm: 'Incluso da PostFinance presso banche estere, con PostFinance Card',
    salary: 'Ricezione stipendio in CHF',
    euro: 'Spese in EUR',
    ubsUse: 'Conto CHF/EUR, prodotto da confermare',
    ubsFee: 'oltre i 20 anni, se applicabile',
    intesaCard: 'prima XME Debit Card',
    intesaAtm: 'alla rete Intesa Sanpaolo, altrove',
    sepaOnline: 'SEPA in EUR a distanza',
    geniusCard: 'Canone di una MyOne incluso. Emissione e consegna della carta fisica a parte',
    geniusAtm: 'alla rete UniCredit, altrove',
    geniusSepa: 'pacchetto SEPA in EUR online facoltativo, per le operazioni previste',
    geniusSepaEu: 'bonifico SEPA online in EUR in uscita verso UE/SEE',
    geniusSepaNonEu: 'bonifico SEPA online in EUR in uscita verso altra banca fuori UE/SEE (es. Svizzera)',
    checked: 'rilevato il',
    edition: 'edizione del',
    ubsTerms: 'Per residenti in Italia, UBS prevede fra le esenzioni tre accrediti salariali mensili di almeno CHF 500 ciascuno, nei tre mesi precedenti, su un conto UBS in CHF o EUR. L’esenzione riguarda il supplemento, il canone dipende dal prodotto. Il pacchetto UBS me per frontalieri è riservato alla clientela esistente.',
    intesaTerms: 'Intesa XME Conto Silver costa {silverDiscount} al mese con accredito idoneo di stipendio o pensione almeno una volta ogni due mesi.',
    geniusTerms: 'UniCredit Genius riaccredita il canone di {geniusBase} con stipendio, pensione o bonifico ricorrente canalizzato da almeno EUR 750.',
    compare: 'Prima di contare su una riduzione, verifica se e come la banca italiana riconosce lo stipendio versato in CHF. Per confrontare due soluzioni, chiedi per lo stesso importo in CHF e nello stesso momento il preventivo con commissione di ricezione, costo del bonifico, tasso applicato ed EUR accreditati. Controlla a parte le eventuali commissioni del gestore dell’ATM e il costo dei servizi in filiale oltre a quelli online.',
    migration: 'I conti ex Credit Suisse riguardano la clientela migrata a UBS. Dopo la fusione delle entità svizzere del 2024, UBS ha comunicato il completamento della migrazione svizzera il',
  },
  en: {
    title: 'Bank accounts for Swiss–Italian cross-border workers',
    description: 'Compare account fees, residence surcharges, cards, withdrawals, transfers and CHF/EUR exchange for Swiss–Italian cross-border workers.',
    heading: 'What does an account cost if you work in Switzerland and live in Italy?',
    verdict: 'To receive a salary in CHF and spend in EUR, compare account fees and the euros you receive after conversion separately. For example, PostFinance’s fixed monthly cost is {smart} for Smart or {smartPlus} for SmartPlus for an adult living in Italy with one payment account, subject to product availability and before package discounts.',
    caption: 'Banking costs for a resident of Italy earning a Swiss salary',
    columns: ['Plan and use', 'Base fee', 'Residence surcharge', 'Card', 'ATM withdrawal', 'Transfer', 'CHF/EUR conversion', 'Price source'],
    month: 'per month',
    withdrawal: 'per withdrawal',
    transfer: 'per transfer',
    rate: 'Individual quote',
    unknown: 'Check for the chosen plan',
    na: 'Not applicable',
    debit: 'PostFinance Card included',
    smartPlusCard: 'PostFinance Card plus a Classic/Standard or prepaid card included',
    atmAbroad: 'at banks abroad, with a PostFinance Card',
    includedAtm: 'Included by PostFinance at banks abroad, with a PostFinance Card',
    salary: 'Receive a CHF salary',
    euro: 'Spend in EUR',
    ubsUse: 'CHF/EUR account, confirm the product',
    ubsFee: 'for customers over 20, where applicable',
    intesaCard: 'first XME Debit Card',
    intesaAtm: 'at Intesa Sanpaolo ATMs, elsewhere',
    sepaOnline: 'remote EUR SEPA transfer',
    geniusCard: 'Fee for one MyOne card included. Physical card issuance and delivery charged separately',
    geniusAtm: 'at UniCredit ATMs, elsewhere',
    geniusSepa: 'optional online EUR SEPA package for eligible transfers',
    geniusSepaEu: 'outgoing online EUR SEPA transfer to the EU/EEA',
    geniusSepaNonEu: 'outgoing online EUR SEPA transfer to another bank outside the EU/EEA (e.g. Switzerland)',
    checked: 'checked on',
    edition: 'edition dated',
    ubsTerms: 'One UBS exemption for Italian residents requires three monthly salary payments of at least CHF 500 each in the previous three months into a UBS CHF or EUR account. The exemption covers the surcharge. The base fee depends on the product. UBS me for cross-border commuters is reserved for existing customers.',
    intesaTerms: 'Intesa XME Conto Silver costs {silverDiscount} per month with an eligible salary or pension payment at least once every two months.',
    geniusTerms: 'UniCredit Genius refunds the {geniusBase} fee when a salary, pension or qualifying recurring transfer of at least EUR 750 is paid into the account.',
    compare: 'Ask the Italian bank whether and how a salary paid in CHF qualifies before counting on a discount. Compare quotes for the same CHF amount at the same time and check the receiving fee, transfer charge, exchange rate and EUR credited. Check any charge from the ATM operator and compare branch and online services separately.',
    migration: 'Former Credit Suisse accounts concern customers migrated to UBS. Following the merger of the Swiss entities in 2024, UBS announced completion of the Swiss migration on',
  },
  de: {
    title: 'Bankkonten für Grenzgänger Schweiz–Italien',
    description: 'Kontogebühren, Wohnsitzzuschläge, Karten, Bargeldbezüge, Überweisungen und CHF/EUR-Wechsel für Grenzgänger mit Wohnsitz in Italien.',
    heading: 'Was kostet ein Konto, wenn Sie in der Schweiz arbeiten und in Italien wohnen?',
    verdict: 'Wenn Sie Ihren Lohn in CHF erhalten und in EUR bezahlen, vergleichen Sie die Kontogebühren und den Betrag in Euro nach dem Wechsel getrennt. Bei PostFinance betragen die monatlichen Fixkosten beispielsweise {smart} für Smart und {smartPlus} für SmartPlus. Das gilt für Erwachsene mit Wohnsitz in Italien und einem Zahlungskonto, sofern das Produkt verfügbar ist und keine Paketvergünstigung greift.',
    caption: 'Bankkosten bei Wohnsitz in Italien und einem Schweizer Lohn',
    columns: ['Paket und Nutzung', 'Grundgebühr', 'Wohnsitzzuschlag', 'Karte', 'Bargeldbezug', 'Überweisung', 'CHF/EUR-Wechsel', 'Preisquelle'],
    month: 'pro Monat',
    withdrawal: 'pro Bezug',
    transfer: 'pro Überweisung',
    rate: 'Individuelle Offerte',
    unknown: 'Für das gewählte Produkt prüfen',
    na: 'Nicht anwendbar',
    debit: 'PostFinance Card inbegriffen',
    smartPlusCard: 'PostFinance Card und Classic-/Standard- oder Prepaidkarte inbegriffen',
    atmAbroad: 'bei Banken im Ausland mit der PostFinance Card',
    includedAtm: 'Bei Banken im Ausland mit der PostFinance Card seitens PostFinance inbegriffen',
    salary: 'Lohneingang in CHF',
    euro: 'Ausgaben in EUR',
    ubsUse: 'CHF-/EUR-Konto, Produkt abklären',
    ubsFee: 'für Personen über 20, soweit anwendbar',
    intesaCard: 'erste XME Debit Card',
    intesaAtm: 'im Netz von Intesa Sanpaolo, sonst',
    sepaOnline: 'SEPA-Überweisung in EUR per Fernzugang',
    geniusCard: 'Gebühr für eine MyOne inbegriffen. Ausgabe und Zustellung der physischen Karte separat',
    geniusAtm: 'im Netz von UniCredit, sonst',
    geniusSepa: 'optionales Online-SEPA-Paket für die vorgesehenen EUR-Überweisungen',
    geniusSepaEu: 'ausgehende Online-SEPA-Überweisung in EUR in die EU oder den EWR',
    geniusSepaNonEu: 'ausgehende Online-SEPA-Überweisung in EUR an eine andere Bank ausserhalb von EU und EWR (z. B. Schweiz)',
    checked: 'abgerufen am',
    edition: 'Ausgabe vom',
    ubsTerms: 'Eine UBS-Ausnahme für Personen mit Wohnsitz in Italien setzt drei monatliche Lohneingänge von jeweils mindestens CHF 500 in den letzten drei Monaten auf ein UBS-Konto in CHF oder EUR voraus. Damit entfällt der Zuschlag. Die Grundgebühr hängt vom Produkt ab. UBS me für Grenzgänger steht nur der bestehenden Kundschaft zur Verfügung.',
    intesaTerms: 'Intesa XME Conto Silver kostet bei anrechenbarem Lohn- oder Renteneingang mindestens einmal alle zwei Monate {silverDiscount} pro Monat.',
    geniusTerms: 'UniCredit Genius erstattet die Gebühr von {geniusBase} bei einer Lohn- oder Rentenzahlung oder einer anrechenbaren wiederkehrenden Überweisung von mindestens EUR 750 auf das Konto.',
    compare: 'Klären Sie vorab, ob und wie die italienische Bank einen in CHF gezahlten Lohn für die Vergünstigung anerkennt. Vergleichen Sie Offerten für denselben CHF-Betrag zum selben Zeitpunkt nach Eingangsgebühr, Überweisungsgebühr, Wechselkurs und gutgeschriebenem EUR-Betrag. Prüfen Sie Gebühren der Automatenbetreiber und vergleichen Sie Filial- und Online-Dienste separat.',
    migration: 'Ehemalige Credit-Suisse-Konten betreffen die zu UBS migrierte Kundschaft. Nach der Fusion der Schweizer Einheiten im Jahr 2024 meldete UBS den Abschluss der Migration in der Schweiz am',
  },
  fr: {
    title: 'Comptes bancaires pour frontaliers Suisse–Italie',
    description: 'Comparez forfaits, suppléments de résidence, cartes, retraits, virements et change CHF/EUR pour les frontaliers Suisse–Italie.',
    heading: 'Combien coûte un compte pour une personne qui travaille en Suisse et vit en Italie ?',
    verdict: 'Pour recevoir un salaire en CHF et dépenser en EUR, comparez séparément les frais du compte et les euros reçus après conversion. Chez PostFinance, la part fixe s’élève par exemple à {smart} par mois pour Smart et à {smartPlus} pour SmartPlus, pour un adulte résidant en Italie avec un seul compte de paiement, sous réserve de disponibilité et hors réduction sur le forfait.',
    caption: 'Frais bancaires avec une résidence en Italie et un salaire suisse',
    columns: ['Offre et usage', 'Forfait de base', 'Supplément de résidence', 'Carte', 'Retrait au distributeur', 'Virement', 'Change CHF/EUR', 'Source tarifaire'],
    month: 'par mois',
    withdrawal: 'par retrait',
    transfer: 'par virement',
    rate: 'Devis individuel',
    unknown: 'À vérifier pour l’offre choisie',
    na: 'Sans objet',
    debit: 'PostFinance Card incluse',
    smartPlusCard: 'PostFinance Card et carte Classic/Standard ou prépayée incluses',
    atmAbroad: 'auprès des banques à l’étranger, avec la PostFinance Card',
    includedAtm: 'Inclus par PostFinance auprès des banques à l’étranger, avec la PostFinance Card',
    salary: 'Réception du salaire en CHF',
    euro: 'Dépenses en EUR',
    ubsUse: 'Compte en CHF ou EUR, offre à confirmer',
    ubsFee: 'pour les plus de 20 ans, selon le cas',
    intesaCard: 'première XME Debit Card',
    intesaAtm: 'dans le réseau Intesa Sanpaolo, ailleurs',
    sepaOnline: 'virement SEPA en EUR à distance',
    geniusCard: 'Cotisation d’une carte MyOne incluse. Émission et livraison de la carte physique à part',
    geniusAtm: 'dans le réseau UniCredit, ailleurs',
    geniusSepa: 'forfait SEPA en EUR en ligne facultatif pour les virements prévus',
    geniusSepaEu: 'virement SEPA sortant en EUR en ligne vers l’UE ou l’EEE',
    geniusSepaNonEu: 'virement SEPA sortant en EUR en ligne vers une autre banque hors UE et EEE (p. ex. Suisse)',
    checked: 'consulté le',
    edition: 'édition du',
    ubsTerms: 'Une exonération UBS pour les résidents en Italie exige trois versements mensuels de salaire d’au moins CHF 500 chacun au cours des trois mois précédents sur un compte UBS en CHF ou EUR. L’exonération concerne le supplément. Le forfait de base dépend de l’offre. UBS me pour les frontaliers est réservé à la clientèle existante.',
    intesaTerms: 'Intesa XME Conto Silver coûte {silverDiscount} par mois pour un versement de salaire ou de pension éligible au moins une fois tous les deux mois.',
    geniusTerms: 'UniCredit Genius rembourse les frais de {geniusBase} en cas de versement du salaire, de la pension ou d’un virement récurrent éligible d’au moins EUR 750 sur le compte.',
    compare: 'Avant de compter sur une remise, demandez à la banque italienne si et comment elle reconnaît un salaire payé en CHF. Comparez les devis pour le même montant en CHF et au même moment en vérifiant les frais de réception, les frais de virement, le taux appliqué et les EUR crédités. Vérifiez séparément les éventuels frais du distributeur et les services en agence ou en ligne.',
    migration: 'Les anciens comptes Credit Suisse concernent les clients transférés chez UBS. Après la fusion des entités suisses en 2024, UBS a annoncé la fin de la migration suisse le',
  },
} as const;

export function isBankComparisonSourcePath(italianPath: string): boolean {
  const path = italianPath.replace(/\/+$/, '');
  return path === '/compara-servizi/confronta-banche' || path === '/compara-servizi/confronta-conti-bancari';
}

export function getBankComparisonMetadata(locale: string) {
  const language = locale === 'en' || locale === 'de' || locale === 'fr' ? locale : 'it';
  const { title, description } = bankComparisonCopy[language];
  return { title, description };
}

export function getBankComparisonContent(locale: string) {
  const language = locale === 'en' || locale === 'de' || locale === 'fr' ? locale : 'it';
  const copy = bankComparisonCopy[language];
  const eur = new Intl.NumberFormat(language, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const euros = (amount: number) => `EUR ${eur.format(amount)}`;
  const format = new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeZone: 'UTC' });
  const formatDate = (date: string) => format.format(new Date(date));
  const source = (id: keyof typeof bankComparisonUrls, name: string, date: string, dateLabel: string) =>
    ({ url: bankComparisonUrls[id], name, date, dateLabel });
  const postFinanceSource = source('postfinance', 'PostFinance', '2026-12-21', copy.checked);
  const ubsSource = source('ubs', 'UBS', '2026-09-23', copy.edition);
  const intesaSource = source('intesa', 'Intesa Sanpaolo', '2026-12-22', copy.checked);
  const geniusSource = source('unicredit', 'UniCredit', '2026-11-11', copy.edition);
  const migration = { url: bankComparisonUrls.migration, date: '2026-03-18' };
  const atmEur = (network: string) => `${euros(0)} ${network} ${euros(2)} ${copy.withdrawal}`;
  const smartBase = 5;
  const smartPlusBase = 10;
  const postfinanceSurcharge = 25;
  const smartFixed = `CHF ${smartBase + postfinanceSurcharge}`;
  const smartPlusFixed = `CHF ${smartPlusBase + postfinanceSurcharge}`;
  const geniusBase = euros(1.9);
  const intesaTerms = copy.intesaTerms.replace('{silverDiscount}', euros(2.9));
  const geniusTerms = copy.geniusTerms.replace('{geniusBase}', geniusBase);
  const verdict = copy.verdict.replace('{smart}', smartFixed).replace('{smartPlus}', smartPlusFixed);
  const plans = [
    {
      slug: 'postfinance', name: 'PostFinance Smart', use: copy.salary, country: 'CH',
      availability: 'documented', fixed: `${smartFixed} ${copy.month}`, source: postFinanceSource,
      fees: [`CHF ${smartBase} ${copy.month}`, `CHF ${postfinanceSurcharge} ${copy.month}`, copy.debit,
        `CHF 5 ${copy.withdrawal} ${copy.atmAbroad}`, copy.unknown, copy.rate],
    },
    {
      slug: 'postfinance', name: 'PostFinance SmartPlus', use: copy.salary, country: 'CH',
      availability: 'documented', fixed: `${smartPlusFixed} ${copy.month}`, source: postFinanceSource,
      fees: [`CHF ${smartPlusBase} ${copy.month}`, `CHF ${postfinanceSurcharge} ${copy.month}`, copy.smartPlusCard,
        copy.includedAtm, copy.unknown, copy.rate],
    },
    {
      slug: 'ubs', name: 'UBS', use: copy.ubsUse, country: 'CH',
      availability: 'verify', terms: copy.ubsTerms, source: ubsSource,
      fees: [copy.unknown, `CHF 30 ${copy.month}, ${copy.ubsFee}`, copy.unknown, copy.unknown, copy.unknown, copy.rate],
    },
    {
      slug: 'intesa-sanpaolo', name: 'Intesa Sanpaolo XME Conto Silver', use: copy.euro, country: 'IT',
      availability: 'documented', terms: intesaTerms, source: intesaSource,
      fees: [`${euros(5.9)} ${copy.month}`, copy.na, `${euros(0)} ${copy.month}, ${copy.intesaCard}`, atmEur(copy.intesaAtm),
        `${euros(1.2)} ${copy.transfer}, ${copy.sepaOnline}`, copy.rate],
    },
    {
      slug: 'unicredit', name: 'UniCredit Genius', use: copy.euro, country: 'IT',
      availability: 'documented', terms: geniusTerms, source: geniusSource,
      fees: [`${geniusBase} ${copy.month}`, copy.na, copy.geniusCard, atmEur(copy.geniusAtm),
        `${euros(1.3)} ${copy.transfer}, ${copy.geniusSepaEu}. ${euros(5.5)} ${copy.transfer}, ${copy.geniusSepaNonEu}. ${euros(2)} ${copy.month}, ${copy.geniusSepa}`, copy.rate],
    },
  ] as const;
  return { copy, verdict, plans, ubsTerms: copy.ubsTerms, intesaTerms, geniusTerms, migration, formatDate };
}

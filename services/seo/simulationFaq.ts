// FAQ della pagina «Simulazione tasse nuovi frontalieri» (esempi, tariffe R/S/T/U,
// assegni familiari, 2027, imposta sostitutiva), in quattro lingue.
//
// Le cifre degli esempi arrivano da `data/fiscal-examples-2026.json`, il file che
// `scripts/update-fiscal-examples.ts` ricava dal motore e che
// `tests/fiscal-examples-pages.test.ts` confronta col motore: nessun numero e'
// scritto a mano in queste risposte. Il motore non si importa qui perche' questo
// modulo sta nel grafo dell'entry (seo-pages) e il motore no.
import examples from '../../data/fiscal-examples-2026.json';
import { SWISS_CHILD_ALLOWANCE_ANNUAL } from '../../constants';

export type SimulationFaqLocale = 'it' | 'en' | 'de' | 'fr';

export interface SimulationFaqEntry {
  readonly q: string;
  readonly a: string;
}

type Row = (typeof examples.rows)[number];

const ESTV_TARIFFS = 'https://www.estv.admin.ch/de/quellensteuertarife-import-in-lohnbuchhaltungssysteme';
const UFAS_SOURCE_TAX = 'https://sozialversicherungen.admin.ch/it/d/6423/download';
const LAW_83_2023 = 'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:legge:2023-06-13;83';
const DLGS_117_2026 = 'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.legislativo:2026-06-19;117';
const DOSSIER_BUDGET = 'https://documenti.camera.it/leg19/dossier/Pdf/ID0016vol1.pdf';

/** Migliaia come nelle tabelle delle pagine statiche. */
export function formatInteger(value: number, locale: SimulationFaqLocale): string {
  const rounded = Math.round(value);
  const group = locale === 'it' ? '.' : locale === 'en' ? ',' : locale === 'de' ? '’' : ' ';
  const grouped = String(Math.abs(rounded)).replace(/\B(?=(\d{3})+(?!\d))/g, group);
  return rounded < 0 ? `-${grouped}` : grouped;
}

function row(id: string): Row {
  const found = examples.rows.find((item) => item.id === id);
  if (!found) throw new Error(`simulationFaq: example "${id}" missing from data/fiscal-examples-2026.json`);
  return found;
}

export function buildSimulationFaq(locale: SimulationFaqLocale): SimulationFaqEntry[] {
  const n = (value: number) => formatInteger(value, locale);
  const fx = locale === 'en' ? examples.fx.toFixed(4) : examples.fx.toFixed(4).replace('.', ',');
  const s60 = row('single-60');
  const s80 = row('single-80');
  const m2 = row('married-single-income-2kids-80');
  const t2 = row('married-dual-income-2kids-80');
  const u1 = row('lone-parent-1kid-60');
  const baseWithAllowances = m2.grossCHF + 2 * SWISS_CHILD_ALLOWANCE_ANNUAL;
  const perChild = n(SWISS_CHILD_ALLOWANCE_ANNUAL);

  if (locale === 'en') {
    return [
      {
        q: 'Example: how much is left of CHF 60,000 and CHF 80,000 gross as a new cross-border worker?',
        a: `A new single cross-border worker living within 20 km (age ${examples.age}, no children, no health premium, exchange rate ${fx}) keeps about CHF ${n(s60.netAnnualCHF)} net a year (EUR ${n(s60.netAnnualEUR)}) from CHF ${n(s60.grossCHF)} gross, and about CHF ${n(s80.netAnnualCHF)} (EUR ${n(s80.netAnnualEUR)}) from CHF ${n(s80.grossCHF)} gross. A married worker with one income and two children and CHF ${n(m2.grossCHF)} gross keeps about CHF ${n(m2.netAnnualCHF)} (EUR ${n(m2.netAnnualEUR)}). These are calculator estimates under the 2026 rules, with LPP on the coordinated salary (legal minimum); the table with all eight profiles is on this page.`,
      },
      {
        q: 'Which withholding tariffs R, S, T and U apply to new cross-border workers?',
        a: `For new cross-border workers living within 20 km, the official Ticino 2026 tariff uses codes R (single, no children), S (married, one income), T (married, two incomes) and U (single parent); the digit after the letter is the number of children, for example R0, S2, T2, U1. These tariffs already include the 80% cap of the agreement, so no further reduction applies. Other cases (old cross-border workers, residents, more than 20 km) stay on A, B, C and H. Calculator examples: CHF ${n(s80.grossCHF)} gross, single (${s80.tariff}): CHF ${n(s80.sourceTaxCHF)} of withholding tax; married with one income and two children (${m2.tariff}): CHF ${n(m2.sourceTaxCHF)}; single parent with one child and CHF ${n(u1.grossCHF)} gross (${u1.tariff}): CHF ${n(u1.sourceTaxCHF)}. Source: ${ESTV_TARIFFS}`,
      },
      {
        q: 'Are family allowances taxed for a new cross-border worker?',
        a: `In Switzerland yes, in Italy no. Ticino family allowances (CHF 215 a month per child, CHF 268 in training; the simulator uses CHF ${perChild} a year per child) are subject to Swiss withholding tax, so they enter the tariff base: with two children, CHF ${n(m2.grossCHF)} gross becomes a base of CHF ${n(baseWithAllowances)}. For cross-border workers they are not Italian IRPEF income (Law 83/2023, art. 6). Sources: ${UFAS_SOURCE_TAX} and ${LAW_83_2023}`,
      },
      {
        q: 'What changes in 2027 for the taxation of new cross-border workers?',
        a: `From 1 January 2027 the new Italian consolidated income tax code applies (Legislative Decree 117/2026, art. 377); the EUR 10,000 allowance moves to art. 217. A budget-bill proposal (A.C. 3174-bis, art. 9) would set the second IRPEF bracket at 33% up to EUR 55,000 and a flat health contribution of EUR 30-150 a month: these are proposals, not law. At 5 December 2026 the Ticino 2027 withholding tariff (tar27ti) was not yet published, so the simulator keeps the 2026 rules until the 2027 ones are final. Sources: ${DLGS_117_2026} and ${DOSSIER_BUDGET}`,
      },
      {
        q: 'What is the 25% substitute tax option for cross-border workers?',
        a: `For cross-border workers of certain municipalities who were already working before 17 July 2023, art. 221 of the new Italian code (in force since 2024) provides an option for a substitute tax of 25% of the Swiss taxes. The simulator does not model it: check the requirements for your municipality and situation before relying on it. Source: ${DLGS_117_2026}`,
      },
    ];
  }

  if (locale === 'de') {
    return [
      {
        q: 'Beispiel: Wie viel bleibt von CHF 60.000 und CHF 80.000 brutto als neuer Grenzgänger?',
        a: `Ein neuer lediger Grenzgänger mit Wohnsitz innerhalb von 20 km (${examples.age} Jahre, keine Kinder, keine Krankenkassenprämie, Kurs ${fx}) behält von CHF ${n(s60.grossCHF)} brutto etwa CHF ${n(s60.netAnnualCHF)} netto im Jahr (EUR ${n(s60.netAnnualEUR)}) und von CHF ${n(s80.grossCHF)} brutto etwa CHF ${n(s80.netAnnualCHF)} (EUR ${n(s80.netAnnualEUR)}). Eine verheiratete Person mit einem Einkommen, zwei Kindern und CHF ${n(m2.grossCHF)} brutto behält etwa CHF ${n(m2.netAnnualCHF)} (EUR ${n(m2.netAnnualEUR)}). Es sind Schätzungen des Rechners nach den Regeln 2026, mit BVG auf dem koordinierten Lohn (gesetzliches Minimum); die Tabelle mit allen acht Profilen steht auf dieser Seite.`,
      },
      {
        q: 'Welche Quellensteuertarife R, S, T und U gelten für neue Grenzgänger?',
        a: `Für neue Grenzgänger mit Wohnsitz innerhalb von 20 km verwendet der offizielle Tessiner Tarif 2026 die Codes R (ledig, keine Kinder), S (verheiratet, ein Einkommen), T (verheiratet, zwei Einkommen) und U (alleinerziehend); die Ziffer nach dem Buchstaben ist die Kinderzahl, zum Beispiel R0, S2, T2, U1. Diese Tarife enthalten die 80-%-Grenze des Abkommens bereits, eine weitere Ermässigung gibt es nicht. Die übrigen Fälle (alte Grenzgänger, Ansässige, mehr als 20 km) bleiben bei A, B, C und H. Beispiele des Rechners: CHF ${n(s80.grossCHF)} brutto, ledig (${s80.tariff}): CHF ${n(s80.sourceTaxCHF)} Quellensteuer; verheiratet mit einem Einkommen und zwei Kindern (${m2.tariff}): CHF ${n(m2.sourceTaxCHF)}; alleinerziehend mit einem Kind und CHF ${n(u1.grossCHF)} brutto (${u1.tariff}): CHF ${n(u1.sourceTaxCHF)}. Quelle: ${ESTV_TARIFFS}`,
      },
      {
        q: 'Werden Familienzulagen für neue Grenzgänger besteuert?',
        a: `In der Schweiz ja, in Italien nein. Die Tessiner Familienzulagen (CHF 215 pro Monat und Kind, CHF 268 in Ausbildung; der Simulator rechnet mit CHF ${perChild} im Jahr pro Kind) unterliegen der Schweizer Quellensteuer und gehören deshalb zur Tarifbasis: Mit zwei Kindern werden aus CHF ${n(m2.grossCHF)} brutto eine Basis von CHF ${n(baseWithAllowances)}. Für Grenzgänger sind sie kein italienisches IRPEF-Einkommen (Gesetz 83/2023, Art. 6). Quellen: ${UFAS_SOURCE_TAX} und ${LAW_83_2023}`,
      },
      {
        q: 'Was ändert sich 2027 bei der Besteuerung neuer Grenzgänger?',
        a: `Ab dem 1. Januar 2027 gilt das neue italienische Einkommensteuer-Einheitsgesetz (gesetzesvertretendes Dekret 117/2026, Art. 377); der Freibetrag von 10.000 € rückt in Art. 217. Ein Vorschlag im Haushaltsgesetz (A.C. 3174-bis, Art. 9) würde den zweiten IRPEF-Satz von 33 % bis 55.000 € setzen und einen festen Gesundheitsbeitrag von 30-150 € pro Monat einführen: Es sind Vorschläge, kein Gesetz. Am 5. Dezember 2026 war der Tessiner Quellensteuertarif 2027 (tar27ti) noch nicht veröffentlicht; der Simulator bleibt deshalb bei den Regeln 2026, bis die von 2027 feststehen. Quellen: ${DLGS_117_2026} und ${DOSSIER_BUDGET}`,
      },
      {
        q: 'Was ist die Ersatzsteuer von 25 % für Grenzgänger?',
        a: `Für Grenzgänger bestimmter Gemeinden, die schon vor dem 17. Juli 2023 arbeiteten, sieht Art. 221 des neuen italienischen Gesetzes (seit 2024 in Kraft) eine Option für eine Ersatzsteuer von 25 % der Schweizer Steuern vor. Der Simulator bildet sie nicht ab: Prüfen Sie die Voraussetzungen für Ihre Gemeinde und Ihre Situation, bevor Sie darauf bauen. Quelle: ${DLGS_117_2026}`,
      },
    ];
  }

  if (locale === 'fr') {
    return [
      {
        q: 'Exemple : que reste-t-il de CHF 60 000 et CHF 80 000 bruts pour un nouveau frontalier ?',
        a: `Un nouveau frontalier célibataire résidant à moins de 20 km (${examples.age} ans, sans enfant, sans prime maladie, taux ${fx}) garde environ CHF ${n(s60.netAnnualCHF)} nets par an (EUR ${n(s60.netAnnualEUR)}) sur CHF ${n(s60.grossCHF)} bruts, et environ CHF ${n(s80.netAnnualCHF)} (EUR ${n(s80.netAnnualEUR)}) sur CHF ${n(s80.grossCHF)} bruts. Une personne mariée avec un seul revenu, deux enfants et CHF ${n(m2.grossCHF)} bruts garde environ CHF ${n(m2.netAnnualCHF)} (EUR ${n(m2.netAnnualEUR)}). Ce sont des estimations du calculateur selon les règles 2026, avec LPP sur le salaire coordonné (minimum légal) ; le tableau des huit profils figure sur cette page.`,
      },
      {
        q: 'Quels barèmes R, S, T et U de l\'impôt à la source s\'appliquent aux nouveaux frontaliers ?',
        a: `Pour les nouveaux frontaliers résidant à moins de 20 km, le barème officiel du Tessin 2026 utilise les codes R (personne seule sans enfant), S (marié, un seul revenu), T (marié, deux revenus) et U (parent seul) ; le chiffre après la lettre est le nombre d'enfants, par exemple R0, S2, T2, U1. Ces barèmes incluent déjà le plafond de 80 % de l'accord : aucune autre réduction ne s'applique. Les autres cas (anciens frontaliers, résidents, plus de 20 km) restent sur A, B, C et H. Exemples du calculateur : CHF ${n(s80.grossCHF)} bruts, célibataire (${s80.tariff}) : CHF ${n(s80.sourceTaxCHF)} d'impôt à la source ; marié avec un revenu et deux enfants (${m2.tariff}) : CHF ${n(m2.sourceTaxCHF)} ; parent seul avec un enfant et CHF ${n(u1.grossCHF)} bruts (${u1.tariff}) : CHF ${n(u1.sourceTaxCHF)}. Source : ${ESTV_TARIFFS}`,
      },
      {
        q: 'Les allocations familiales sont-elles imposées pour un nouveau frontalier ?',
        a: `En Suisse oui, en Italie non. Les allocations familiales tessinoises (CHF 215 par mois et par enfant, CHF 268 en formation ; le simulateur retient CHF ${perChild} par an et par enfant) sont soumises à l'impôt à la source suisse et entrent donc dans la base du barème : avec deux enfants, CHF ${n(m2.grossCHF)} bruts deviennent une base de CHF ${n(baseWithAllowances)}. Pour les frontaliers, elles ne sont pas un revenu IRPEF italien (loi 83/2023, art. 6). Sources : ${UFAS_SOURCE_TAX} et ${LAW_83_2023}`,
      },
      {
        q: 'Que change 2027 pour l\'imposition des nouveaux frontaliers ?',
        a: `Dès le 1er janvier 2027 s'applique le nouveau texte unique italien des impôts sur le revenu (décret législatif 117/2026, art. 377) ; la franchise de 10 000 € passe à l'art. 217. Une proposition de la loi de finances (A.C. 3174-bis, art. 9) fixerait la deuxième tranche de l'IRPEF à 33 % jusqu'à 55 000 € et une cotisation santé forfaitaire de 30 à 150 € par mois : ce sont des propositions, pas la loi. Au 5 décembre 2026, le barème tessinois 2027 de l'impôt à la source (tar27ti) n'était pas encore publié ; le simulateur garde donc les règles 2026 tant que celles de 2027 ne sont pas définitives. Sources : ${DLGS_117_2026} et ${DOSSIER_BUDGET}`,
      },
      {
        q: 'Qu\'est-ce que l\'impôt substitutif de 25 % pour les frontaliers ?',
        a: `Pour les frontaliers de certaines communes qui travaillaient déjà avant le 17 juillet 2023, l'art. 221 du nouveau texte italien (en vigueur depuis 2024) prévoit une option pour un impôt substitutif de 25 % des impôts suisses. Le simulateur ne la modélise pas : vérifiez les conditions pour votre commune et votre situation avant de vous y fier. Source : ${DLGS_117_2026}`,
      },
    ];
  }

  return [
    {
      q: 'Esempio: quanto resta di 60.000 e 80.000 CHF lordi come nuovo frontaliere?',
      a: `Un nuovo frontaliere single con comune entro i 20 km (${examples.age} anni, nessun figlio, nessun premio sanitario, cambio ${fx}) con ${n(s60.grossCHF)} CHF lordi ne trattiene circa ${n(s60.netAnnualCHF)} netti all'anno (${n(s60.netAnnualEUR)} euro) e con ${n(s80.grossCHF)} CHF lordi circa ${n(s80.netAnnualCHF)} (${n(s80.netAnnualEUR)} euro). Un coniugato con un solo reddito e due figli, con ${n(m2.grossCHF)} CHF lordi, ne trattiene circa ${n(m2.netAnnualCHF)} (${n(m2.netAnnualEUR)} euro). Sono stime del calcolatore con le regole 2026, con LPP sul salario coordinato (minimo legale); la tabella con tutti gli otto profili è su questa pagina.`,
    },
    {
      q: 'Quali tariffe R, S, T e U dell\'imposta alla fonte si applicano ai nuovi frontalieri?',
      a: `Per i nuovi frontalieri con comune entro i 20 km la tariffa ufficiale del Ticino 2026 usa i codici R (persona sola senza figli), S (coniugato con un solo reddito), T (coniugato con due redditi) e U (persona sola con figli); la cifra dopo la lettera è il numero di figli, per esempio R0, S2, T2, U1. Queste tariffe includono già il tetto dell'80% dell'accordo: non si applica nessun ulteriore sconto. Gli altri casi (vecchi frontalieri, residenti, oltre i 20 km) restano su A, B, C e H. Esempi del calcolatore: ${n(s80.grossCHF)} CHF lordi, single (${s80.tariff}): ${n(s80.sourceTaxCHF)} CHF di imposta alla fonte; coniugato con un reddito e due figli (${m2.tariff}): ${n(m2.sourceTaxCHF)} CHF; genitore solo con un figlio e ${n(u1.grossCHF)} CHF lordi (${u1.tariff}): ${n(u1.sourceTaxCHF)} CHF. Fonte: ${ESTV_TARIFFS}`,
    },
    {
      q: 'Gli assegni familiari si tassano per un nuovo frontaliere?',
      a: `In Svizzera sì, in Italia no. Gli assegni familiari ticinesi (215 CHF al mese per figlio, 268 in formazione; il simulatore usa ${perChild} CHF all'anno per figlio) sono soggetti all'imposta alla fonte svizzera e quindi entrano nella base della tariffa: con due figli, ${n(m2.grossCHF)} CHF lordi diventano una base di ${n(baseWithAllowances)} CHF. Per i frontalieri non sono reddito IRPEF italiano (L. 83/2023, art. 6). Fonti: ${UFAS_SOURCE_TAX} e ${LAW_83_2023}`,
    },
    {
      q: 'Cosa cambia nel 2027 per la tassazione dei nuovi frontalieri?',
      a: `Dal 1° gennaio 2027 si applica il nuovo testo unico italiano delle imposte sui redditi (D.Lgs. 117/2026, art. 377); la franchigia di 10.000 € passa all'art. 217. Una proposta della legge di bilancio (A.C. 3174-bis, art. 9) porterebbe il secondo scaglione IRPEF al 33% fino a 55.000 € e una tassa salute fissa di 30-150 € al mese: sono proposte, non legge. Al 5 dicembre 2026 la tariffa ticinese 2027 dell'imposta alla fonte (tar27ti) non era ancora pubblicata, quindi il simulatore mantiene le regole 2026 finché quelle del 2027 non sono definitive. Fonti: ${DLGS_117_2026} e ${DOSSIER_BUDGET}`,
    },
    {
      q: 'Cos\'è l\'imposta sostitutiva al 25% per i frontalieri?',
      a: `Per i frontalieri di certi comuni che lavoravano già prima del 17 luglio 2023, l'art. 221 del nuovo testo unico (in vigore dal 2024) prevede un'opzione per un'imposta sostitutiva pari al 25% delle imposte svizzere. Il simulatore non la modella: verifica i requisiti per il tuo comune e la tua situazione prima di farci affidamento. Fonte: ${DLGS_117_2026}`,
    },
  ];
}

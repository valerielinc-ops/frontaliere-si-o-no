// FAQ della pagina «Simulazione tasse nuovi frontalieri» (esempi, tariffe R/S/T/U,
// assegni familiari, 2027, imposta sostitutiva), in quattro lingue.
//
// Le cifre degli esempi arrivano da `data/fiscal-examples.json`, il file che
// `scripts/update-fiscal-examples.ts` ricava dal motore e che
// `tests/fiscal-examples-pages.test.ts` confronta col motore: nessun numero e'
// scritto a mano in queste risposte. Il motore non si importa qui perche' questo
// modulo sta nel grafo dell'entry (seo-pages) e il motore no.
import examples from '../../data/fiscal-examples.json';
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
/** Volume I: scaglioni IRPEF. Volume II (commi 386-387): contributo SSN. */
const LAW_242_2026 = 'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:legge:2026-12-30;242';
const DOSSIER_BUDGET_TAX = 'https://documenti.camera.it/leg19/dossier/Pdf/ID0016fvol1.pdf';
const DOSSIER_BUDGET_HEALTH = 'https://documenti.camera.it/leg19/dossier/Pdf/ID0016fvol2.pdf';

/** Migliaia come nelle tabelle delle pagine statiche. */
export function formatInteger(value: number, locale: SimulationFaqLocale): string {
  const rounded = Math.round(value);
  const group = locale === 'it' ? '.' : locale === 'en' ? ',' : locale === 'de' ? '’' : '\u00a0';
  const grouped = String(Math.abs(rounded)).replace(/\B(?=(\d{3})+(?!\d))/g, group);
  return rounded < 0 ? `-${grouped}` : grouped;
}

function row(id: string): Row {
  const found = examples.rows.find((item) => item.id === id);
  if (!found) throw new Error(`simulationFaq: example "${id}" missing from data/fiscal-examples.json`);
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
        a: `A new single cross-border worker living within 20 km (age ${examples.age}, no children, no health premium, fixed illustrative rate ${fx}) keeps about CHF ${n(s60.netAnnualCHF)} net a year (EUR ${n(s60.netAnnualEUR)}) from CHF ${n(s60.grossCHF)} gross, and about CHF ${n(s80.netAnnualCHF)} (EUR ${n(s80.netAnnualEUR)}) from CHF ${n(s80.grossCHF)} gross. A married worker with one income and two children and CHF ${n(m2.grossCHF)} gross keeps about CHF ${n(m2.netAnnualCHF)} (EUR ${n(m2.netAnnualEUR)}). These are calculator estimates under the ${examples.year} rules, with LPP on the coordinated salary (legal minimum); the table with all eight profiles is on this page.`,
      },
      {
        q: 'Which withholding tariffs R, S, T and U apply to new cross-border workers?',
        a: `For new cross-border workers living within 20 km, the official Ticino tariff uses codes R (single, no children), S (married, one income), T (married, two incomes) and U (single parent); the digit after the letter is the number of children, for example R0, S2, T2, U1. These tariffs already include the 80% cap of the agreement, so no further reduction applies. In 2026 the other cases (old cross-border workers, residents, more than 20 km) use A, B, C and H. From 1 January 2027, people living abroad who are not covered by the Agreement (municipality not on the list, or weekly return) and those who opt in Italy for the 25% substitute tax use tables W, X, Y and Z in Ticino, with no cantonal child deduction. Calculator examples with the ${examples.year} tariff: CHF ${n(s80.grossCHF)} gross, single (${s80.tariff}): CHF ${n(s80.sourceTaxCHF)} of withholding tax; married with one income and two children (${m2.tariff}): CHF ${n(m2.sourceTaxCHF)}; single parent with one child and CHF ${n(u1.grossCHF)} gross (${u1.tariff}): CHF ${n(u1.sourceTaxCHF)}. Source: ${ESTV_TARIFFS}`,
      },
      {
        q: 'Are family allowances taxed for a new cross-border worker?',
        a: `In Switzerland yes, in Italy no. Ticino family allowances (CHF 215 a month per child, CHF 268 in training; the simulator uses CHF ${perChild} a year per child) are subject to Swiss withholding tax, so they enter the tariff base: with two children, CHF ${n(m2.grossCHF)} gross becomes a base of CHF ${n(baseWithAllowances)}. For cross-border workers they are not Italian IRPEF income (Law 83/2023, art. 6). Sources: ${UFAS_SOURCE_TAX} and ${LAW_83_2023}`,
      },
      {
        q: 'What changes in 2027 for the taxation of new cross-border workers?',
        a: `From 1 January 2027 the new Italian consolidated income tax code applies (Legislative Decree 117/2026, art. 377); the EUR 10,000 allowance moves to art. 217. The 2027 budget law (Law 242/2026), finally approved on 29 December 2026, extends the second IRPEF bracket (33%) up to EUR 55,000 for 2027 only and sets the health contribution of old cross-border workers in the Italian health service at EUR 30-150 a month, decided by the region. Ticino's 2027 tax-at-source tariff has been published (FTA, 10 December 2026). The simulator uses the tariff for the year shown next to the result. The simulator uses the IRPEF brackets of that same year. From 2027, new cross-border workers in Ticino lose the cantonal child deduction; old ones keep it. Contributions depend on the inputs, and the LPP coordinated salary limits follow the applicable edition of the pension parameters. Sources: ${DLGS_117_2026}, ${DOSSIER_BUDGET_TAX} and ${DOSSIER_BUDGET_HEALTH}`,
      },
      {
        q: 'What is the 25% substitute tax option for cross-border workers?',
        a: `Art. 221 of the new Italian consolidated income tax code (Legislative Decree 117/2026, applicable from 2027) codifies the option introduced by art. 6 of Decree-Law 113/2024 (converted by Law 143/2024), which applies from tax year 2024. Residents of the municipalities listed in Annex H (for the provinces of Brescia and Sondrio, Annex I, with work in Ticino or Valais) can opt for a substitute tax replacing IRPEF and surcharges, equal to 25% of the Swiss taxes, if they are cross-border workers under the 2020 Agreement, if on 17 July 2023 they were working in Switzerland (Graubünden, Ticino or Valais, for a Swiss employer) or had done so between 31 December 2018 and that date, and if the income is taxed in Switzerland. From tax year 2027 residents of the municipalities in the provinces of Como and Varese listed in Annex I-bis can also choose it, if on the same dates they were working, or had worked, in Graubünden (Law 242/2026, art. 1(385)). Anyone who stopped working in Switzerland before 31 December 2018 is not covered. Swiss taxes on the same income are not deductible. In Ticino, anyone who chooses this option pays 100% of the tax at source, not 80%: for every CHF 100 of ordinary tax, 100 in Ticino and 25 in Italy. The simulator does not model it: check your municipality and the requirements before relying on it. Sources: ${DLGS_117_2026} and ${LAW_242_2026}`,
      },
    ];
  }

  if (locale === 'de') {
    return [
      {
        q: 'Beispiel: Wie viel bleibt von CHF 60.000 und CHF 80.000 brutto als neuer Grenzgänger?',
        a: `Ein neuer lediger Grenzgänger mit Wohnsitz innerhalb von 20 km (${examples.age} Jahre, keine Kinder, keine Krankenkassenprämie, fester Beispielkurs ${fx}) behält von CHF ${n(s60.grossCHF)} brutto etwa CHF ${n(s60.netAnnualCHF)} netto im Jahr (EUR ${n(s60.netAnnualEUR)}) und von CHF ${n(s80.grossCHF)} brutto etwa CHF ${n(s80.netAnnualCHF)} (EUR ${n(s80.netAnnualEUR)}). Eine verheiratete Person mit einem Einkommen, zwei Kindern und CHF ${n(m2.grossCHF)} brutto behält etwa CHF ${n(m2.netAnnualCHF)} (EUR ${n(m2.netAnnualEUR)}). Es sind Schätzungen des Rechners nach den Regeln ${examples.year}, mit BVG auf dem koordinierten Lohn (gesetzliches Minimum); die Tabelle mit allen acht Profilen steht auf dieser Seite.`,
      },
      {
        q: 'Welche Quellensteuertarife R, S, T und U gelten für neue Grenzgänger?',
        a: `Für neue Grenzgänger mit Wohnsitz innerhalb von 20 km verwendet der offizielle Tessiner Tarif die Codes R (ledig, keine Kinder), S (verheiratet, ein Einkommen), T (verheiratet, zwei Einkommen) und U (alleinerziehend); die Ziffer nach dem Buchstaben ist die Kinderzahl, zum Beispiel R0, S2, T2, U1. Diese Tarife enthalten die 80-%-Grenze des Abkommens bereits, eine weitere Ermässigung gibt es nicht. 2026 gelten für die übrigen Fälle (alte Grenzgänger, Ansässige, mehr als 20 km) A, B, C und H. Ab dem 1. Januar 2027 gelten im Tessin für Personen mit Wohnsitz im Ausland, die nicht unter das Abkommen fallen (Gemeinde nicht auf der Liste oder wöchentliche Rückkehr), und für alle, die in Italien die Ersatzsteuer von 25 % wählen, die Tarife W, X, Y und Z, ohne kantonalen Kinderabzug. Beispiele des Rechners mit dem Tarif ${examples.year}: CHF ${n(s80.grossCHF)} brutto, ledig (${s80.tariff}): CHF ${n(s80.sourceTaxCHF)} Quellensteuer; verheiratet mit einem Einkommen und zwei Kindern (${m2.tariff}): CHF ${n(m2.sourceTaxCHF)}; alleinerziehend mit einem Kind und CHF ${n(u1.grossCHF)} brutto (${u1.tariff}): CHF ${n(u1.sourceTaxCHF)}. Quelle: ${ESTV_TARIFFS}`,
      },
      {
        q: 'Werden Familienzulagen für neue Grenzgänger besteuert?',
        a: `In der Schweiz ja, in Italien nein. Die Tessiner Familienzulagen (CHF 215 pro Monat und Kind, CHF 268 in Ausbildung; der Simulator rechnet mit CHF ${perChild} im Jahr pro Kind) unterliegen der Schweizer Quellensteuer und gehören deshalb zur Tarifbasis: Mit zwei Kindern werden aus CHF ${n(m2.grossCHF)} brutto eine Basis von CHF ${n(baseWithAllowances)}. Für Grenzgänger sind sie kein italienisches IRPEF-Einkommen (Gesetz 83/2023, Art. 6). Quellen: ${UFAS_SOURCE_TAX} und ${LAW_83_2023}`,
      },
      {
        q: 'Was ändert sich 2027 bei der Besteuerung neuer Grenzgänger?',
        a: `Ab dem 1. Januar 2027 gilt das neue italienische Einkommensteuer-Einheitsgesetz (gesetzesvertretendes Dekret 117/2026, Art. 377); der Freibetrag von 10.000 € rückt in Art. 217. Das am 29. Dezember 2026 endgültig verabschiedete Haushaltsgesetz 2027 (Gesetz 242/2026) dehnt die zweite IRPEF-Stufe (33 %) nur für 2027 bis 55.000 € aus und legt den Gesundheitsbeitrag alter Grenzgänger im italienischen Gesundheitsdienst auf 30-150 € pro Monat fest, die Region bestimmt den Betrag. Der Tessiner Quellensteuertarif 2027 ist veröffentlicht (ESTV, 10. Dezember 2026). Der Simulator rechnet mit dem Tarif des Jahres, das beim Ergebnis steht. Der Simulator verwendet die IRPEF-Tarifstufen desselben Jahres. Ab 2027 verlieren neue Grenzgänger im Tessin den kantonalen Kinderabzug; alte behalten ihn. Die Beiträge hängen von den Eingaben ab. Für die Grenzen des koordinierten BVG-Lohns gelten die Vorsorgeparameter der jeweils anwendbaren Ausgabe. Quellen: ${DLGS_117_2026}, ${DOSSIER_BUDGET_TAX} und ${DOSSIER_BUDGET_HEALTH}`,
      },
      {
        q: 'Was ist die Ersatzsteuer von 25 % für Grenzgänger?',
        a: `Art. 221 des neuen italienischen Einkommensteuer-Einheitsgesetzes (gesetzesvertretendes Dekret 117/2026, anwendbar ab 2027) kodifiziert die Option aus Art. 6 des Gesetzesdekrets 113/2024 (umgewandelt durch Gesetz 143/2024), die ab dem Steuerjahr 2024 gilt. Wohnhafte in den Gemeinden der Anlage H (für die Provinzen Brescia und Sondrio Anlage I, mit Arbeit im Tessin oder Wallis) können eine Ersatzsteuer anstelle von IRPEF und Zuschlägen in Höhe von 25 % der Schweizer Steuern wählen, wenn sie Grenzgänger nach dem Abkommen von 2020 sind, am 17. Juli 2023 in der Schweiz arbeiteten (Graubünden, Tessin oder Wallis, für einen Schweizer Arbeitgeber) oder zwischen dem 31. Dezember 2018 und diesem Datum dort gearbeitet hatten, und wenn das Einkommen in der Schweiz besteuert wird. Ab dem Steuerjahr 2027 können sie auch Wohnhafte in den Gemeinden der Provinzen Como und Varese aus der Anlage I-bis wählen, die zu denselben Daten in Graubünden arbeiteten oder gearbeitet hatten (Gesetz 242/2026, Art. 1 Abs. 385). Wer vor dem 31. Dezember 2018 aufgehört hat, in der Schweiz zu arbeiten, ist nicht erfasst. Schweizer Steuern auf dasselbe Einkommen sind nicht abziehbar. Wer diese Option wählt, zahlt im Tessin 100 % der Quellensteuer und nicht 80 %: Auf 100 Franken ordentliche Steuer kommen 100 im Tessin und 25 in Italien. Der Simulator bildet sie nicht ab: Prüfen Sie Gemeinde und Voraussetzungen, bevor Sie darauf bauen. Quellen: ${DLGS_117_2026} und ${LAW_242_2026}`,
      },
    ];
  }

  if (locale === 'fr') {
    return [
      {
        q: 'Exemple : que reste-t-il de CHF 60 000 et CHF 80 000 bruts pour un nouveau frontalier ?',
        a: `Un nouveau frontalier célibataire résidant à moins de 20 km (${examples.age} ans, sans enfant, sans prime maladie, taux illustratif fixe ${fx}) garde environ CHF ${n(s60.netAnnualCHF)} nets par an (EUR ${n(s60.netAnnualEUR)}) sur CHF ${n(s60.grossCHF)} bruts, et environ CHF ${n(s80.netAnnualCHF)} (EUR ${n(s80.netAnnualEUR)}) sur CHF ${n(s80.grossCHF)} bruts. Une personne mariée avec un seul revenu, deux enfants et CHF ${n(m2.grossCHF)} bruts garde environ CHF ${n(m2.netAnnualCHF)} (EUR ${n(m2.netAnnualEUR)}). Ce sont des estimations du calculateur selon les règles ${examples.year}, avec LPP sur le salaire coordonné (minimum légal) ; le tableau des huit profils figure sur cette page.`,
      },
      {
        q: 'Quels barèmes R, S, T et U de l\'impôt à la source s\'appliquent aux nouveaux frontaliers ?',
        a: `Pour les nouveaux frontaliers résidant à moins de 20 km, le barème officiel du Tessin utilise les codes R (personne seule sans enfant), S (marié, un seul revenu), T (marié, deux revenus) et U (parent seul) ; le chiffre après la lettre est le nombre d'enfants, par exemple R0, S2, T2, U1. Ces barèmes incluent déjà le plafond de 80 % de l'accord : aucune autre réduction ne s'applique. En 2026, les autres cas (anciens frontaliers, résidents, plus de 20 km) relèvent de A, B, C et H. Dès le 1er janvier 2027, les personnes domiciliées à l'étranger qui ne relèvent pas de l'Accord (commune hors liste ou retour hebdomadaire) et celles qui optent en Italie pour l'impôt substitutif de 25 % suivent au Tessin les barèmes W, X, Y et Z, sans déduction cantonale pour enfants. Exemples du calculateur avec le barème ${examples.year} : CHF ${n(s80.grossCHF)} bruts, célibataire (${s80.tariff}) : CHF ${n(s80.sourceTaxCHF)} d'impôt à la source ; marié avec un revenu et deux enfants (${m2.tariff}) : CHF ${n(m2.sourceTaxCHF)} ; parent seul avec un enfant et CHF ${n(u1.grossCHF)} bruts (${u1.tariff}) : CHF ${n(u1.sourceTaxCHF)}. Source : ${ESTV_TARIFFS}`,
      },
      {
        q: 'Les allocations familiales sont-elles imposées pour un nouveau frontalier ?',
        a: `En Suisse oui, en Italie non. Les allocations familiales tessinoises (CHF 215 par mois et par enfant, CHF 268 en formation ; le simulateur retient CHF ${perChild} par an et par enfant) sont soumises à l'impôt à la source suisse et entrent donc dans la base du barème : avec deux enfants, CHF ${n(m2.grossCHF)} bruts deviennent une base de CHF ${n(baseWithAllowances)}. Pour les frontaliers, elles ne sont pas un revenu IRPEF italien (loi 83/2023, art. 6). Sources : ${UFAS_SOURCE_TAX} et ${LAW_83_2023}`,
      },
      {
        q: 'Que change 2027 pour l\'imposition des nouveaux frontaliers ?',
        a: `Dès le 1er janvier 2027 s'applique le nouveau texte unique italien des impôts sur le revenu (décret législatif 117/2026, art. 377) ; la franchise de 10 000 € passe à l'art. 217. La loi de finances 2027 (loi 242/2026), adoptée définitivement le 29 décembre 2026, étend la deuxième tranche de l'IRPEF (33 %) jusqu'à 55 000 € pour la seule année 2027 et fixe la contribution santé des anciens frontaliers affiliés au service de santé italien à 30-150 € par mois, selon la décision de la région. Le barème tessinois 2027 de l'impôt à la source est publié (AFC, 10 décembre 2026). Le simulateur applique le barème de l'année indiquée à côté du résultat. Le simulateur utilise les tranches de l’IRPEF de cette même année. Dès 2027, les nouveaux frontaliers du Tessin perdent la déduction cantonale pour enfants ; les anciens la gardent. Les cotisations dépendent des données saisies et les limites du salaire coordonné LPP suivent l’édition applicable des paramètres de prévoyance. Sources : ${DLGS_117_2026}, ${DOSSIER_BUDGET_TAX} et ${DOSSIER_BUDGET_HEALTH}`,
      },
      {
        q: 'Qu\'est-ce que l\'impôt substitutif de 25 % pour les frontaliers ?',
        a: `L'art. 221 du nouveau texte unique italien (décret législatif 117/2026, applicable dès 2027) codifie l'option introduite par l'art. 6 du décret-loi 113/2024 (converti par la loi 143/2024), qui vaut dès la période fiscale 2024. Les résidents des communes de l'annexe H (pour les provinces de Brescia et de Sondrio, annexe I, avec travail au Tessin ou en Valais) peuvent opter pour un impôt substitutif de l'IRPEF et des additionnelles égal à 25 % des impôts suisses, s'ils sont frontaliers au sens de l'Accord de 2020, si le 17 juillet 2023 ils travaillaient en Suisse (Grisons, Tessin ou Valais, pour un employeur suisse) ou l'avaient fait entre le 31 décembre 2018 et cette date, et si les revenus sont imposés en Suisse. Dès la période fiscale 2027, les résidents des communes des provinces de Côme et de Varèse de l'annexe I-bis peuvent aussi la choisir, si aux mêmes dates ils travaillaient, ou avaient travaillé, dans les Grisons (loi 242/2026, art. 1, al. 385). Qui a cessé de travailler en Suisse avant le 31 décembre 2018 n'est pas concerné. Les impôts suisses sur les mêmes revenus ne sont pas déductibles. Au Tessin, qui choisit cette option paie 100 % de l'impôt à la source, et non 80 % : pour 100 francs d'impôt ordinaire, 100 au Tessin et 25 en Italie. Le simulateur ne la modélise pas : vérifiez votre commune et les conditions avant de vous y fier. Sources : ${DLGS_117_2026} et ${LAW_242_2026}`,
      },
    ];
  }

  return [
    {
      q: 'Esempio: quanto resta di 60.000 e 80.000 CHF lordi come nuovo frontaliere?',
      a: `Un nuovo frontaliere single con comune entro i 20 km (${examples.age} anni, nessun figlio, nessun premio sanitario, cambio illustrativo fisso ${fx}) con ${n(s60.grossCHF)} CHF lordi ne trattiene circa ${n(s60.netAnnualCHF)} netti all'anno (${n(s60.netAnnualEUR)} euro) e con ${n(s80.grossCHF)} CHF lordi circa ${n(s80.netAnnualCHF)} (${n(s80.netAnnualEUR)} euro). Un coniugato con un solo reddito e due figli, con ${n(m2.grossCHF)} CHF lordi, ne trattiene circa ${n(m2.netAnnualCHF)} (${n(m2.netAnnualEUR)} euro). Sono stime del calcolatore con le regole ${examples.year}, con LPP sul salario coordinato (minimo legale); la tabella con tutti gli otto profili è su questa pagina.`,
    },
    {
      q: 'Quali tariffe R, S, T e U dell\'imposta alla fonte si applicano ai nuovi frontalieri?',
      a: `Per i nuovi frontalieri con comune entro i 20 km la tariffa ufficiale del Ticino usa i codici R (persona sola senza figli), S (coniugato con un solo reddito), T (coniugato con due redditi) e U (persona sola con figli); la cifra dopo la lettera è il numero di figli, per esempio R0, S2, T2, U1. Queste tariffe includono già il tetto dell'80% dell'accordo: non si applica nessun ulteriore sconto. Nel 2026 gli altri casi (vecchi frontalieri, residenti, oltre i 20 km) usano A, B, C e H. Dal 1° gennaio 2027 in Ticino chi abita all'estero e non rientra nell'Accordo (comune fuori elenco o rientro settimanale) e chi sceglie in Italia l'imposta sostitutiva del 25% usano le tabelle W, X, Y e Z, senza deduzione cantonale per i figli. Esempi del calcolatore con la tariffa ${examples.year}: ${n(s80.grossCHF)} CHF lordi, single (${s80.tariff}): ${n(s80.sourceTaxCHF)} CHF di imposta alla fonte; coniugato con un reddito e due figli (${m2.tariff}): ${n(m2.sourceTaxCHF)} CHF; genitore solo con un figlio e ${n(u1.grossCHF)} CHF lordi (${u1.tariff}): ${n(u1.sourceTaxCHF)} CHF. Fonte: ${ESTV_TARIFFS}`,
    },
    {
      q: 'Gli assegni familiari si tassano per un nuovo frontaliere?',
      a: `In Svizzera sì, in Italia no. Gli assegni familiari ticinesi (215 CHF al mese per figlio, 268 in formazione; il simulatore usa ${perChild} CHF all'anno per figlio) sono soggetti all'imposta alla fonte svizzera e quindi entrano nella base della tariffa: con due figli, ${n(m2.grossCHF)} CHF lordi diventano una base di ${n(baseWithAllowances)} CHF. Per i frontalieri non sono reddito IRPEF italiano (L. 83/2023, art. 6). Fonti: ${UFAS_SOURCE_TAX} e ${LAW_83_2023}`,
    },
    {
      q: 'Cosa cambia nel 2027 per la tassazione dei nuovi frontalieri?',
      a: `Dal 1° gennaio 2027 si applica il nuovo testo unico italiano delle imposte sui redditi (D.Lgs. 117/2026, art. 377); la franchigia di 10.000 € passa all'art. 217. La legge di bilancio 2027 (L. 242/2026), approvata in via definitiva il 29 dicembre 2026, porta per il solo 2027 il secondo scaglione IRPEF (33%) fino a 55.000 € e fissa la tassa salute dei vecchi frontalieri nel servizio sanitario italiano in 30-150 € al mese, decisi dalla Regione. La tariffa ticinese 2027 dell'imposta alla fonte è pubblicata (AFC, 10 dicembre 2026). Il simulatore usa la tariffa dell'anno scritto accanto al risultato. Il simulatore calcola l'IRPEF con gli scaglioni dello stesso anno. Dal 2027 in Ticino i nuovi frontalieri perdono la deduzione cantonale per i figli; i vecchi la mantengono. I contributi dipendono dai dati inseriti e i limiti del salario coordinato LPP seguono l'edizione applicabile dei parametri previdenziali. Fonti: ${DLGS_117_2026}, ${DOSSIER_BUDGET_TAX} e ${DOSSIER_BUDGET_HEALTH}`,
    },
    {
      q: 'Cos\'è l\'imposta sostitutiva al 25% per i frontalieri?',
      a: `L'art. 221 del nuovo testo unico (D.Lgs. 117/2026, applicabile dal 2027) codifica l'opzione introdotta dall'art. 6 del D.L. 113/2024 (convertito dalla L. 143/2024), che vale dal periodo d'imposta 2024. I residenti nei comuni elencati nell'Allegato H (per le province di Brescia e Sondrio, nell'Allegato I, con lavoro in Ticino o Vallese) possono optare per un'imposta sostitutiva di IRPEF e addizionali pari al 25% delle imposte svizzere, se sono frontalieri ai sensi dell'Accordo del 2020, se il 17 luglio 2023 lavoravano in Svizzera (Grigioni, Ticino o Vallese, per un datore svizzero) oppure lo avevano fatto tra il 31 dicembre 2018 e quella data, e se i redditi sono tassati in Svizzera. Dal periodo d'imposta 2027 possono sceglierla anche i residenti nei comuni delle province di Como e Varese dell'Allegato I-bis che nelle stesse date lavoravano, o avevano lavorato, nei Grigioni (L. 242/2026, art. 1, c. 385). Chi ha smesso di lavorare in Svizzera prima del 31 dicembre 2018 non rientra. Le imposte svizzere sugli stessi redditi non si detraggono. In Ticino chi sceglie questa opzione paga il 100% dell'imposta alla fonte, non l'80%: su 100 franchi di imposta ordinaria, 100 in Ticino e 25 in Italia. Il simulatore non la modella: verifica comune e requisiti prima di farci affidamento. Fonti: ${DLGS_117_2026} e ${LAW_242_2026}`,
    },
  ];
}

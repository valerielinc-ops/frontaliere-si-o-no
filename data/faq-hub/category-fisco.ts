import type { FaqHubEntry } from './types';

/**
 * FAQ hub — category "fisco" (AE-5).
 *
 * Scope: imposta alla fonte, regime fiscale 2026 (Accordo CH-IT
 * 17/07/2023 + LF 13 giugno 2023 n. 83), dichiarazione in Italia,
 * ritenute, deduzioni, ristorni ai comuni di confine. Entries 11-13
 * (added for issue #3653) internal-link to the tax-guide pillar pages
 * and to the evergreen salary-hub tax articles (build-plugins/salaryHubArticles.ts).
 */
export const FAQ_fisco: ReadonlyArray<FaqHubEntry> = [
  {
    id: 'fisco-imposta-fonte-ticino-2026',
    category: 'fisco',
    question: {
      it: "Come cambia l'imposta alla fonte per i frontalieri in Ticino dal 2026?",
      en: 'How does withholding tax change for cross-border workers in Ticino from 2026?',
      de: 'Wie ändert sich die Quellensteuer für Grenzgänger im Tessin ab 2026?',
      fr: "Comment change l'impôt à la source pour les frontaliers au Tessin dès 2026 ?",
    },
    titleShort: {
      it: 'Imposta alla fonte frontalieri in Ticino: cosa cambia dal 2026?',
      en: 'Ticino withholding tax 2026: what changes for cross-border workers',
      de: 'Quellensteuer für Grenzgänger im Tessin: was ändert sich 2026?',
      fr: 'Impôt à la source des frontaliers au Tessin : nouveautés 2026',
    },
    answer: {
      it:
        "L'Accordo CH-IT sui frontalieri del 23/12/2020 è in vigore dal 17/07/2023 e si applica dal 1° gennaio 2024; è stato ratificato con la Legge italiana 13 giugno 2023 n. 83 [fonte: Fedlex SR 0.642.045.43]. I «nuovi frontalieri» sono i frontalieri ai sensi dell'art. 2 dell'Accordo che non rientrano nell'art. 9. La Svizzera preleva alla fonte al massimo l'80% dell'imposta ordinaria; l'Italia tassa il reddito e riconosce il credito per l'imposta svizzera, entro la quota di IRPEF proporzionale al reddito estero [fonte: Accordo art. 3; Convenzione CH-IT art. 24; art. 165 TUIR, dal 2027 art. 185 D.Lgs. 117/2026]. I «vecchi frontalieri» restano tassati solo in Svizzera, con compensazione del 40% all'Italia fino all'anno fiscale 2033 [fonte: Accordo art. 9]. La franchigia IRPEF è di 10.000 € dal 2024 [fonte: L. 83/2023 art. 4; dal 2027 D.Lgs. 117/2026 art. 217].",
      en:
        "The CH-IT cross-border agreement of 23/12/2020 entered into force on 17/07/2023 and has applied since 1 January 2024; Italy ratified it with Law 13 June 2023 No. 83 [source: Fedlex SR 0.642.045.43]. «New» cross-border workers are those covered by art. 2 of the Agreement who do not fall under art. 9. Switzerland withholds at most 80% of the ordinary tax; Italy taxes the income and grants a credit for the Swiss tax, up to the IRPEF share proportional to foreign income [source: Agreement art. 3; CH-IT Convention art. 24; TUIR art. 165, from 2027 art. 185 Legislative Decree 117/2026]. «Old» cross-border workers stay taxed only in Switzerland, with a 40% compensation to Italy through tax year 2033 [source: Agreement art. 9]. The IRPEF exemption has been €10,000 since 2024 [source: Law 83/2023 art. 4; from 2027 Legislative Decree 117/2026 art. 217].",
      de:
        "Das CH-IT-Grenzgängerabkommen vom 23.12.2020 ist seit dem 17.07.2023 in Kraft und gilt seit dem 1. Januar 2024; Italien hat es mit Gesetz 13. Juni 2023 Nr. 83 ratifiziert [Quelle: Fedlex SR 0.642.045.43]. «Neue» Grenzgänger sind Personen nach Art. 2 des Abkommens, die nicht unter Art. 9 fallen. Die Schweiz erhebt höchstens 80 % der ordentlichen Quellensteuer; Italien besteuert das Einkommen und rechnet die Schweizer Steuer an, begrenzt auf den zum Auslandseinkommen proportionalen IRPEF-Anteil [Quelle: Abkommen Art. 3; DBA CH-IT Art. 24; TUIR Art. 165, ab 2027 Art. 185 D.Lgs. 117/2026]. «Alte» Grenzgänger bleiben nur in der Schweiz besteuert, mit einem Ausgleich von 40 % an Italien bis zum Steuerjahr 2033 [Quelle: Abkommen Art. 9]. Der IRPEF-Freibetrag beträgt seit 2024 10'000 € [Quelle: Gesetz 83/2023 Art. 4; ab 2027 D.Lgs. 117/2026 Art. 217].",
      fr:
        "L'accord CH-IT sur les frontaliers du 23/12/2020 est en vigueur depuis le 17/07/2023 et s'applique depuis le 1er janvier 2024 ; l'Italie l'a ratifié par la loi du 13 juin 2023 n° 83 [source : Fedlex SR 0.642.045.43]. Les « nouveaux » frontaliers relèvent de l'art. 2 de l'Accord sans entrer dans l'art. 9. La Suisse prélève au plus 80 % de l'impôt ordinaire ; l'Italie impose le revenu et accorde un crédit pour l'impôt suisse, dans la limite de la part d'IRPEF proportionnelle au revenu étranger [source : Accord art. 3 ; Convention CH-IT art. 24 ; art. 165 TUIR, dès 2027 art. 185 D.Lgs. 117/2026]. Les « anciens » frontaliers restent imposés uniquement en Suisse, avec une compensation de 40 % à l'Italie jusqu'à l'année fiscale 2033 [source : Accord art. 9]. La franchise IRPEF est de 10 000 € depuis 2024 [source : loi 83/2023 art. 4 ; dès 2027 D.Lgs. 117/2026 art. 217].",
    },
    relatedLinks: [
      {
        href: {
          it: '/domande-frequenti-frontalieri/fisco-imposta-fonte-ticino-2027/',
          en: '/en/frequently-asked-questions/fisco-imposta-fonte-ticino-2027/',
          de: '/de/haeufige-fragen/fisco-imposta-fonte-ticino-2027/',
          fr: '/fr/questions-frequentes/fisco-imposta-fonte-ticino-2027/',
        },
        label: {
          it: 'Novità imposta alla fonte 2027',
          en: 'Withholding tax changes in 2027',
          de: 'Änderungen der Quellensteuer 2027',
          fr: 'Nouveautés de l’impôt à la source 2027',
        },
      },

      {
        href: {
          it: '/guida-frontaliere/',
          en: '/en/cross-border-guide/',
          de: '/de/grenzgaenger-ratgeber/',
          fr: '/fr/guide-frontalier/',
        },
        label: {
          it: 'Guida alla nuova legge frontalieri 2024',
          en: 'Guide to the 2024 cross-border law',
          de: 'Leitfaden zum Grenzgängergesetz 2024',
          fr: "Guide de la nouvelle loi frontaliers 2024",
        },
      },
      {
        href: {
          it: '/tasse-e-pensione/',
          en: '/en/taxes-and-pension/',
          de: '/de/steuern-und-vorsorge/',
          fr: '/fr/impots-et-retraite/',
        },
        label: {
          it: 'Hub fiscale frontalieri',
          en: 'Cross-border tax hub',
          de: 'Steuer-Hub für Grenzgänger',
          fr: 'Hub fiscal frontaliers',
        },
      },
    ],
    sources: [
      'https://www.fedlex.admin.ch/eli/oc/2023/410/it',
      'https://www.agenziaentrate.gov.it/portale/documents/20143/5984217/1_TU_Redditi.pdf',
      'https://www4.ti.ch/dfe/dc/dichiarazione/imposte-alla-fonte-1/tabelle-di-calcolo-dellimposta-alla-fonte/',
    ],
  },
  {
    id: 'fisco-imposta-fonte-ticino-2027',
    category: 'fisco',
    question: {
      it: "Cosa cambia per l'imposta alla fonte in Ticino nel 2027?",
      en: 'What changes for Ticino withholding tax in 2027?',
      de: 'Was ändert sich bei der Tessiner Quellensteuer 2027?',
      fr: "Quels changements pour l’impôt à la source au Tessin en 2027 ?",
    },
    titleShort: {
      it: 'Imposta alla fonte Ticino 2027: novità',
      en: 'Ticino withholding tax changes in 2027',
      de: 'Tessiner Quellensteuer 2027: Änderungen',
      fr: 'Impôt à la source au Tessin : nouveautés 2027',
    },
    answer: {
      it: 'Dal 1° gennaio 2027 il Cantone distingue le tabelle A/B/C/H per dimoranti soggetti alla fonte e vecchi frontalieri, R/S/T/U per nuovi frontalieri fiscali e W/X/Y/Z per residenti esteri fuori da questi regimi e per chi sceglie in Italia l\'imposta sostitutiva del 25%. Dal 2027 in Ticino i nuovi frontalieri perdono la deduzione cantonale per i figli; i vecchi la mantengono. Anche il rientro settimanale può collocare un lavoratore fuori dal campo dell’accordo. Il codice dipende dalla situazione personale e familiare: consulta le tabelle e i diagrammi ufficiali del DFE.',
      en: 'From 1 January 2027 Ticino distinguishes A/B/C/H tables for residents subject to withholding and old cross-border workers, R/S/T/U for new cross-border workers and W/X/Y/Z for residents abroad outside these regimes and for people who choose the 25% substitute tax in Italy. From 2027, new cross-border workers in Ticino lose the cantonal child deduction; old ones keep it. Weekly return can place a worker outside the agreement. The code depends on personal and family circumstances; consult the official DFE tables and diagrams.',
      de: 'Ab 1. Januar 2027 unterscheidet das Tessin die Tabellen A/B/C/H für quellensteuerpflichtige Aufenthalter und alte Grenzgänger, R/S/T/U für neue Grenzgänger und W/X/Y/Z für im Ausland Ansässige ausserhalb dieser Regelungen und für alle, die in Italien die Ersatzsteuer von 25 % wählen. Ab 2027 verlieren neue Grenzgänger im Tessin den kantonalen Kinderabzug; alte behalten ihn. Auch wöchentliche Rückkehr kann ausserhalb des Abkommens liegen. Der Code hängt von der persönlichen und familiären Situation ab; konsultieren Sie die amtlichen DFE-Tabellen und Diagramme.',
      fr: 'Dès le 1er janvier 2027, le Tessin distingue les barèmes A/B/C/H pour les résidents imposés à la source et les anciens frontaliers, R/S/T/U pour les nouveaux frontaliers et W/X/Y/Z pour les résidents à l’étranger hors de ces régimes et pour qui choisit en Italie l\'impôt substitutif de 25 %. Dès 2027, les nouveaux frontaliers du Tessin perdent la déduction cantonale pour enfants ; les anciens la gardent. Un retour hebdomadaire peut aussi placer un travailleur hors de l’accord. Le code dépend de la situation personnelle et familiale : consultez les tableaux et schémas officiels du DFE.',
    },
    relatedLinks: [
      {
        href: {
          it: '/domande-frequenti-frontalieri/fisco-imposta-fonte-ticino-2026/',
          en: '/en/frequently-asked-questions/fisco-imposta-fonte-ticino-2026/',
          de: '/de/haeufige-fragen/fisco-imposta-fonte-ticino-2026/',
          fr: '/fr/questions-frequentes/fisco-imposta-fonte-ticino-2026/',
        },
        label: {
          it: 'Imposta alla fonte 2026',
          en: 'Withholding tax in 2026',
          de: 'Quellensteuer 2026',
          fr: 'Impôt à la source en 2026',
        },
      },
    ],
    sources: [
      'https://www4.ti.ch/dfe/dc/dichiarazione/imposte-alla-fonte-1/tabelle-di-calcolo-dellimposta-alla-fonte/',
      'https://www4.ti.ch/fileadmin/DFE/DC/DOC-IF/nuovo_accordo/Tipologia_di_lavoratore_frontalieri_ai_sensi_accordo_CH_ITA_01012027.pdf',
    ],
  },
  {
    id: 'fisco-nuovi-vs-vecchi-frontalieri',
    category: 'fisco',
    question: {
      it: 'Qual è la differenza fiscale tra «vecchi» e «nuovi» frontalieri?',
      en: 'What is the tax difference between «old» and «new» cross-border workers?',
      de: 'Was ist der steuerliche Unterschied zwischen «alten» und «neuen» Grenzgängern?',
      fr: 'Quelle est la différence fiscale entre « anciens » et « nouveaux » frontaliers ?',
    },
    titleShort: {
      en: '«Old» vs «new» cross-border workers: what is the tax difference?',
      de: '«Alte» und «neue» Grenzgänger: was ist steuerlich anders?',
      fr: 'Différence fiscale entre « anciens » et « nouveaux » frontaliers ?',
    },
    answer: {
      it:
        "Conta se lavoravi già da frontaliere prima del 17 luglio 2023, quando è entrato in vigore l'Accordo [fonte: Fedlex SR 0.642.045.43]. È vecchio frontaliere chi ha lavorato come dipendente in Ticino, nei Grigioni o in Vallese, anche per poco, tra il 31 dicembre 2018 e il 17 luglio 2023, abitando in un comune italiano che il Cantone di lavoro riconosceva allora come di confine e rientrando di regola ogni giorno. Paga le imposte su quello stipendio solo in Svizzera e questa regola non ha una data di fine [fonte: Accordo art. 9]. Chi non era in questa situazione è nuovo frontaliere: paga in Svizzera l'80% dell'imposta alla fonte ordinaria e dichiara lo stesso stipendio in Italia. Di regola si tolgono 10.000 euro di franchigia, si calcola l'IRPEF e si scala il credito per l'imposta pagata in Svizzera [fonte: L. 83/2023 art. 4; dal 2027 D.Lgs. 117/2026 art. 217]. In tutti e due i casi devi abitare in un comune dell'elenco e rientrare di regola ogni giorno; sono ammessi fino a 45 giorni l'anno senza rientro per motivi di lavoro. C'è un'eccezione per chi lavorava già in quel periodo ma abita in un comune entrato solo dopo nell'elenco: in alcuni comuni può scegliere un'imposta sostitutiva italiana pari al 25% delle imposte svizzere, al posto di IRPEF, franchigia e credito [fonte: D.L. 113/2024 art. 6; dal 2027 D.Lgs. 117/2026 art. 221]. In Ticino chi sceglie questa opzione paga il 100% dell'imposta alla fonte, non l'80%: su 100 franchi di imposta ordinaria, 100 in Ticino e 25 in Italia. Fino all'anno fiscale 2033 Ticino, Grigioni e Vallese versano all'Italia il 40% dell'imposta dei vecchi frontalieri: per chi lavora non cambia nulla.",
      en:
        "What counts is whether you were already a cross-border worker before 17 July 2023, when the Agreement took effect [source: Fedlex SR 0.642.045.43]. You are an old cross-border worker if you were employed in Ticino, Graubünden or Valais, even briefly, between 31 December 2018 and 17 July 2023 while living in an Italian municipality that the canton where you worked recognised as a border municipality at the time and, as a rule, returning home every day. You pay tax on that salary only in Switzerland, and this rule has no end date [source: Agreement art. 9]. If that was not your situation, you are a new cross-border worker: you pay 80% of the ordinary tax at source in Switzerland and declare the same salary in Italy. As a rule, a €10,000 allowance is deducted, Italian income tax is calculated and the tax paid in Switzerland is credited [source: Law 83/2023 art. 4; from 2027 Legislative Decree 117/2026 art. 217]. In both cases you must live in a listed municipality and, as a rule, return home every day; up to 45 days a year without returning are allowed for work reasons. There is an exception for people who already worked in Switzerland in that period but live in a municipality added to the list only later: in certain municipalities they can opt for an Italian substitute tax equal to 25% of the Swiss tax, instead of Italian income tax, allowance and credit [source: Decree-Law 113/2024 art. 6; from 2027 Legislative Decree 117/2026 art. 221]. In Ticino, anyone who chooses this option pays 100% of the tax at source, not 80%: for every CHF 100 of ordinary tax, 100 in Ticino and 25 in Italy. Up to tax year 2033 Ticino, Graubünden and Valais pay Italy 40% of the tax of old cross-border workers: nothing changes for the workers themselves.",
      de:
        "Entscheidend ist, ob du schon vor dem 17. Juli 2023 Grenzgänger warst, als das Abkommen in Kraft trat [Quelle: Fedlex SR 0.642.045.43]. Als alter Grenzgänger gilt, wer zwischen dem 31. Dezember 2018 und dem 17. Juli 2023, auch nur kurz, im Tessin, in Graubünden oder im Wallis angestellt war, in einer italienischen Gemeinde wohnte, die der Arbeitskanton damals als Grenzgemeinde anerkannte, und in der Regel täglich nach Hause zurückkehrte. Dieser Lohn wird nur in der Schweiz besteuert, und diese Regel hat kein Enddatum [Quelle: Abkommen Art. 9]. Wer nicht in dieser Lage war, ist neuer Grenzgänger: 80 % der ordentlichen Quellensteuer gehen an die Schweiz, und derselbe Lohn wird in Italien deklariert. In der Regel wird davon ein Freibetrag von 10'000 Euro abgezogen, die IRPEF berechnet und die in der Schweiz bezahlte Steuer angerechnet [Quelle: Gesetz 83/2023 Art. 4; ab 2027 D.Lgs. 117/2026 Art. 217]. In beiden Fällen musst du in einer Gemeinde der Liste wohnen und in der Regel täglich zurückkehren; bis zu 45 Tage pro Jahr ohne Rückkehr sind aus beruflichen Gründen erlaubt. Eine Ausnahme gilt, wenn du schon damals in der Schweiz gearbeitet hast, deine Gemeinde aber erst später auf die Liste kam: In bestimmten Gemeinden kannst du statt IRPEF, Freibetrag und Anrechnung eine italienische Ersatzsteuer von 25 % der Schweizer Steuer wählen [Quelle: D.L. 113/2024 Art. 6; ab 2027 D.Lgs. 117/2026 Art. 221]. Wer diese Option wählt, zahlt im Tessin 100 % der Quellensteuer und nicht 80 %: Auf 100 Franken ordentliche Steuer kommen 100 im Tessin und 25 in Italien. Bis zum Steuerjahr 2033 überweisen Tessin, Graubünden und Wallis Italien 40 % der Steuer der alten Grenzgänger: Für die Arbeitnehmenden ändert sich nichts.",
      fr:
        "Ce qui compte, c'est de savoir si vous étiez déjà frontalier avant le 17 juillet 2023, date d'entrée en vigueur de l'Accord [source : Fedlex SR 0.642.045.43]. Est ancien frontalier celui qui a été salarié, même brièvement, au Tessin, dans les Grisons ou en Valais entre le 31 décembre 2018 et le 17 juillet 2023, en habitant dans une commune italienne que le canton de travail reconnaissait alors comme frontalière et en rentrant en principe chaque jour. Il paie l'impôt sur ce salaire uniquement en Suisse, et cette règle n'a pas de date de fin [source : Accord art. 9]. Qui n'était pas dans cette situation est nouveau frontalier : il paie en Suisse 80 % de l'impôt à la source ordinaire et déclare le même salaire en Italie. En règle générale, on déduit un abattement de 10 000 euros, on calcule l'IRPEF et on impute le crédit pour l'impôt payé en Suisse [source : loi 83/2023 art. 4 ; dès 2027 D.Lgs. 117/2026 art. 217]. Dans les deux cas, il faut habiter dans une commune de la liste et rentrer en principe chaque jour ; jusqu'à 45 jours par an sans retour sont admis pour des raisons professionnelles. Une exception existe pour qui travaillait déjà en Suisse à cette époque mais habite dans une commune ajoutée plus tard à la liste : dans certaines communes, on peut choisir un impôt substitutif italien égal à 25 % de l'impôt suisse, à la place de l'IRPEF, de l'abattement et du crédit [source : D.L. 113/2024 art. 6 ; dès 2027 D.Lgs. 117/2026 art. 221]. Au Tessin, qui choisit cette option paie 100 % de l'impôt à la source, et non 80 % : pour 100 francs d'impôt ordinaire, 100 au Tessin et 25 en Italie. Jusqu'à l'année fiscale 2033, le Tessin, les Grisons et le Valais versent à l'Italie 40 % de l'impôt des anciens frontaliers : pour les travailleurs, rien ne change.",
    },
    relatedLinks: [
      {
        href: {
          it: '/guida-frontaliere/',
          en: '/en/cross-border-guide/',
          de: '/de/grenzgaenger-ratgeber/',
          fr: '/fr/guide-frontalier/',
        },
        label: {
          it: 'Nuova legge frontalieri 2024',
          en: 'New 2024 cross-border law',
          de: 'Neues Grenzgängergesetz 2024',
          fr: 'Nouvelle loi frontaliers 2024',
        },
      },
    ],
    sources: [
      'https://www.fedlex.admin.ch/eli/oc/2023/410/it',
      'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:legge:2023-06-13;83',
    ],
  },
  {
    id: 'fisco-franchigia-10000-euro',
    category: 'fisco',
    question: {
      it: 'Come funziona la franchigia IRPEF di 10.000 € per i frontalieri?',
      en: 'How does the €10,000 IRPEF exemption work for cross-border workers?',
      de: 'Wie funktioniert der IRPEF-Freibetrag von 10 000 € für Grenzgänger?',
      fr: 'Comment fonctionne la franchise IRPEF de 10 000 € pour les frontaliers ?',
    },
    titleShort: {
      it: 'Franchigia IRPEF 10.000 € per i frontalieri: come funziona?',
      en: '€10,000 IRPEF exemption for cross-border workers: how it works',
      de: 'IRPEF-Freibetrag von 10 000 € für Grenzgänger erklärt',
      fr: 'Franchise IRPEF de 10 000 € pour les frontaliers',
    },
    answer: {
      it:
        "La franchigia è prevista dall'art. 1, comma 175, della L. 147/2013, con il limite fissato dall'art. 4 della L. 83/2023: la quota esente del reddito di lavoro dipendente prestato all'estero in zona di frontiera o in Paesi limitrofi, in via continuativa e come oggetto esclusivo del rapporto, è di 10.000 € [fonte: Normattiva, L. 83/2023 art. 4; dal 2027 D.Lgs. 117/2026 art. 217]. L'importo vale dal periodo d'imposta 2024, prima era 7.500 €. Vale per i frontalieri che rientrano ogni giorno e pagano le imposte anche in Italia, compresi quelli che abitano fuori dai comuni dell'elenco; chi rientra una volta alla settimana non può contarci [fonte: Agenzia Entrate, circolare 25/E del 2023]. I vecchi frontalieri non ne hanno bisogno: sono tassati solo in Svizzera. Con più redditi la quota esente totale resta 10.000 €. Nel 730 lo stipendio va per intero nel quadro C con il codice 4, e la franchigia la toglie chi calcola l'imposta [fonte: Istruzioni 730/2026]. Nel modello Redditi si usa il quadro RC: codice 4 in colonna 1 e quota esente nel rigo RC5, colonna 1 [fonte: Istruzioni Redditi PF 2026].",
      en:
        "The exemption comes from art. 1 para. 175 of Italian Law 147/2013, with the limit set by art. 4 of Law 83/2023: the exempt share of employment income earned abroad in a border zone or neighbouring country, continuously and as the sole object of the employment relationship, is €10,000 [source: Normattiva, Law 83/2023 art. 4; from 2027 Legislative Decree 117/2026 art. 217]. The amount applies from tax year 2024; it was €7,500 before. It applies to cross-border workers who return home every day and are also taxed in Italy, including those who live outside the listed municipalities; people who go home once a week cannot count on it [source: Agenzia Entrate, circular 25/E of 2023]. Old cross-border workers do not need it: they are taxed only in Switzerland. With several incomes the total exempt share stays €10,000. In the 730 form the full salary goes in section C with code 4, and whoever calculates the tax deducts the allowance [source: 730/2026 instructions]. In the Redditi form you use section RC: code 4 in column 1 and the exempt share in line RC5, column 1 [source: Redditi PF 2026 instructions].",
      de:
        "Der Freibetrag beruht auf Art. 1 Abs. 175 des italienischen Gesetzes 147/2013, mit der Grenze aus Art. 4 des Gesetzes 83/2023: Der steuerfreie Anteil des Arbeitseinkommens, das im Ausland in einer Grenzzone oder einem Nachbarstaat dauerhaft und als ausschliesslicher Gegenstand des Arbeitsverhältnisses erzielt wird, beträgt 10 000 € [Quelle: Normattiva, Gesetz 83/2023 Art. 4; ab 2027 D.Lgs. 117/2026 Art. 217]. Der Betrag gilt ab Steuerjahr 2024, zuvor waren es 7 500 €. Er gilt für Grenzgänger, die täglich nach Hause zurückkehren und auch in Italien Steuern zahlen, auch wenn sie ausserhalb der Gemeinden der Liste wohnen; wer nur einmal pro Woche zurückkehrt, kann nicht damit rechnen [Quelle: Agenzia Entrate, Rundschreiben 25/E von 2023]. Alte Grenzgänger brauchen ihn nicht: Sie werden nur in der Schweiz besteuert. Bei mehreren Einkommen bleibt der steuerfreie Anteil insgesamt 10 000 €. Im Formular 730 kommt der ganze Lohn in den Abschnitt C mit Code 4, und den Freibetrag zieht ab, wer die Steuer berechnet [Quelle: Anleitung 730/2026]. Im Formular Redditi gilt der Abschnitt RC: Code 4 in Spalte 1 und der steuerfreie Anteil in Zeile RC5, Spalte 1 [Quelle: Anleitung Redditi PF 2026].",
      fr:
        "La franchise découle de l'art. 1 al. 175 de la loi italienne 147/2013, avec la limite fixée par l'art. 4 de la loi 83/2023 : la part exonérée du revenu d'activité salariée exercée à l'étranger en zone frontalière ou dans un pays limitrophe, de façon continue et comme objet exclusif du rapport de travail, est de 10 000 € [source : Normattiva, loi 83/2023 art. 4 ; dès 2027 D.Lgs. 117/2026 art. 217]. Ce montant s'applique depuis l'année fiscale 2024, il était de 7 500 € auparavant. Elle vaut pour les frontaliers qui rentrent chaque jour et paient aussi l'impôt en Italie, y compris ceux qui habitent hors des communes de la liste ; qui rentre une fois par semaine ne peut pas compter dessus [source : Agenzia Entrate, circulaire 25/E de 2023]. Les anciens frontaliers n'en ont pas besoin : ils sont imposés uniquement en Suisse. Avec plusieurs revenus la part exonérée totale reste 10 000 €. Dans le formulaire 730, le salaire entier va au cadre C avec le code 4, et c'est la personne qui calcule l'impôt qui déduit la franchise [source : instructions 730/2026]. Dans le formulaire Redditi, on utilise le cadre RC : code 4 en colonne 1 et part exonérée à la ligne RC5, colonne 1 [source : instructions Redditi PF 2026].",
    },
    relatedLinks: [
      {
        href: {
          it: '/tasse-e-pensione/',
          en: '/en/taxes-and-pension/',
          de: '/de/steuern-und-vorsorge/',
          fr: '/fr/impots-et-retraite/',
        },
        label: {
          it: 'Hub fiscale',
          en: 'Tax hub',
          de: 'Steuer-Hub',
          fr: 'Hub fiscal',
        },
      },
    ],
    sources: [
      'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:legge:2023-06-13;83',
      'https://www.agenziaentrate.gov.it/portale/documents/20143/5476618/Circolare+Smart+working+e+Frontalieri+18+ago+2023.pdf/988122df-912b-afd1-8942-c2b20f0ab64c',
      'https://www.gazzettaufficiale.it/eli/gu/2026/07/03/152/so/26/sg/pdf',
      'https://www.agenziaentrate.gov.it/portale/documents/d/guest/pf1_istruzioni_2026_agg-28-05-2026',
      'https://infoprecompilata.agenziaentrate.gov.it/portale/quadro-rc',
    ],
  },
  {
    id: 'fisco-deduzione-sanitaria-3000',
    category: 'fisco',
    question: {
      it: 'Esiste una deduzione forfetaria sanitaria di 3.000 € per i frontalieri?',
      en: 'Is there a €3,000 flat healthcare deduction for cross-border workers?',
      de: 'Gibt es einen pauschalen Gesundheitsabzug von 3 000 € für Grenzgänger?',
      fr: 'Existe-t-il une déduction santé forfaitaire de 3 000 € pour frontaliers ?',
    },
    titleShort: {
      it: 'Esiste la deduzione forfetaria sanitaria di 3.000 €?',
      en: 'Is there a €3,000 flat healthcare deduction?',
      de: 'Gibt es einen Gesundheits-Pauschalabzug von 3 000 €?',
      fr: 'La déduction santé forfaitaire de 3 000 € existe-t-elle ?',
    },
    answer: {
      it:
        "No, nelle norme sui frontalieri non risulta. L'art. 5 della L. 83/2023 (dal 2027 art. 218 D.Lgs. 117/2026) riguarda i contributi obbligatori per il prepensionamento di categoria, deducibili nell'importo documentato. Il comma 175 della L. 147/2013 è la franchigia di 10.000 € (dal 2027 art. 217 D.Lgs. 117/2026). La quota SSN («tassa salute») è prevista dai commi 237-239 della L. 213/2023: è un versamento alla Regione, non una deduzione. La deducibilità in Italia dei premi LAMal e LAINF non è confermata dalle fonti citate: va verificata con un CAF o un professionista abilitato.",
      en:
        "No, it does not appear in the rules on cross-border workers. Art. 5 of Italian Law 83/2023 (from 2027 art. 218 Legislative Decree 117/2026) concerns mandatory contributions to sector early-retirement schemes, deductible in the documented amount. Para. 175 of Law 147/2013 is the €10,000 exemption (from 2027 art. 217 Legislative Decree 117/2026). The SSN contribution («tassa salute») comes from paras. 237-239 of Law 213/2023: it is a payment to the Region, not a deduction. The Italian deductibility of LAMal and LAINF premiums is not confirmed by the sources cited: check it with a CAF or a qualified adviser.",
      de:
        "Nein, in den Vorschriften für Grenzgänger findet er sich nicht. Art. 5 des italienischen Gesetzes 83/2023 (ab 2027 Art. 218 D.Lgs. 117/2026) betrifft obligatorische Beiträge an branchenbezogene Vorruhestandsregelungen, abziehbar in belegter Höhe. Abs. 175 des Gesetzes 147/2013 ist der Freibetrag von 10 000 € (ab 2027 Art. 217 D.Lgs. 117/2026). Der SSN-Beitrag («tassa salute») stammt aus Abs. 237-239 des Gesetzes 213/2023: Er ist eine Zahlung an die Region, kein Abzug. Die Abziehbarkeit von KVG- und UVG-Prämien in Italien wird durch die genannten Quellen nicht bestätigt: Bitte bei einem CAF oder einer qualifizierten Fachperson prüfen.",
      fr:
        "Non, elle ne figure pas dans les règles sur les frontaliers. L'art. 5 de la loi italienne 83/2023 (dès 2027 art. 218 D.Lgs. 117/2026) concerne les cotisations obligatoires aux régimes de préretraite de branche, déductibles pour le montant documenté. L'al. 175 de la loi 147/2013 est la franchise de 10 000 € (dès 2027 art. 217 D.Lgs. 117/2026). La contribution SSN (« tassa salute ») découle des al. 237-239 de la loi 213/2023 : c'est un versement à la Région, pas une déduction. La déductibilité en Italie des primes LAMal et LAA n'est pas confirmée par les sources citées : à vérifier auprès d'un CAF ou d'un conseiller qualifié.",
    },
    sources: [
      'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:legge:2023-06-13;83',
      'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:legge:2023-12-30;213',
      'https://www.agenziaentrate.gov.it/portale/documents/20143/5476618/Circolare+Smart+working+e+Frontalieri+18+ago+2023.pdf/988122df-912b-afd1-8942-c2b20f0ab64c',
      'https://www.gazzettaufficiale.it/eli/gu/2026/07/03/152/so/26/sg/pdf',
    ],
  },
  {
    id: 'fisco-credito-imposta-80-percento',
    category: 'fisco',
    question: {
      it: 'Come calcolo il credito d\'imposta sulle tasse svizzere già pagate?',
      en: 'How do I compute the tax credit on Swiss tax already paid?',
      de: 'Wie berechne ich die Steueranrechnung für bereits gezahlte Schweizer Steuern?',
      fr: 'Comment calculer le crédit d\'impôt sur l\'impôt suisse déjà payé ?',
    },
    titleShort: {
      it: 'Credito d’imposta: tasse svizzere',
      de: 'Wie berechne ich die Steueranrechnung für Schweizer Steuern?',
    },
    answer: {
      it:
        "L'art. 165 TUIR (dal 2027 art. 185 D.Lgs. 117/2026) e la Convenzione CH-IT del 1976 [fonte: Fedlex SR 0.672.945.41] disciplinano il credito per imposte pagate all'estero. Il nuovo frontaliere somma al reddito imponibile IRPEF il reddito svizzero convertito in euro, applica aliquote IRPEF e addizionali, e poi detrae il minore tra (a) l'imposta svizzera pagata a titolo definitivo e (b) la quota IRPEF proporzionale al reddito estero. Non esiste un tetto dell'80% al credito: l'80% riguarda il prelievo svizzero [fonte: Accordo art. 3; Convenzione art. 24]. Se il reddito estero concorre solo in parte, anche l'imposta estera si riduce in proporzione. Il certificato di salario svizzero e le ritenute quietanzate sono i documenti probatori. Nel modello Redditi il credito va nel quadro CE. L'imposta estera eccedente non si detrae nell'anno, ma può essere riportata alle condizioni di legge fino all'ottavo periodo.",
      en:
        "Italian TUIR art. 165 (from 2027 art. 185 Legislative Decree 117/2026) and the CH-IT Convention of 1976 [source: Fedlex SR 0.672.945.41] govern the foreign-tax credit. The new cross-border worker adds the Swiss income converted into euros to the IRPEF tax base, applies IRPEF and surtaxes, then credits the lower of (a) Swiss tax paid on a final basis and (b) the IRPEF share proportional to foreign income. There is no 80% limit on the credit: the 80% refers to the Swiss levy [source: Agreement art. 3; Convention art. 24]. If foreign income is only partly taxable, the foreign tax is reduced in proportion. The Swiss salary certificate and withholding receipts are the evidence. In the Redditi form the credit goes in section CE. Foreign tax above the limit is not credited in that year, but it can be carried over under the legal conditions up to the eighth period.",
      de:
        "Der italienische TUIR-Art. 165 (ab 2027 Art. 185 D.Lgs. 117/2026) und das Abkommen CH-IT von 1976 [Quelle: Fedlex SR 0.672.945.41] regeln die Anrechnung ausländischer Steuern. Der neue Grenzgänger rechnet den in Euro umgerechneten Schweizer Lohn zur IRPEF-Basis, wendet IRPEF und Zuschläge an und rechnet den niedrigeren Betrag an von (a) der endgültig bezahlten Schweizer Steuer und (b) dem zum Auslandseinkommen proportionalen IRPEF-Anteil. Eine 80-%-Grenze für die Anrechnung gibt es nicht: Die 80 % betreffen die Schweizer Abgabe [Quelle: Abkommen Art. 3; DBA Art. 24]. Ist das Auslandseinkommen nur teilweise steuerbar, verringert sich die ausländische Steuer proportional. Belege sind Lohnausweis und Quellensteuerbescheinigung. Im Redditi-Formular gehört die Anrechnung in Block CE. Nicht angerechnete ausländische Steuer kann unter den gesetzlichen Bedingungen bis zur achten Periode vorgetragen werden.",
      fr:
        "L'art. 165 TUIR (dès 2027 art. 185 D.Lgs. 117/2026) et la Convention CH-IT de 1976 [source : Fedlex SR 0.672.945.41] régissent le crédit pour impôts payés à l'étranger. Le nouveau frontalier ajoute à la base IRPEF le revenu suisse converti en euros, applique IRPEF et surtaxes, puis déduit le moindre entre (a) l'impôt suisse payé à titre définitif et (b) la part IRPEF proportionnelle au revenu étranger. Il n'existe aucun plafond de 80 % sur le crédit : les 80 % concernent le prélèvement suisse [source : Accord art. 3 ; Convention art. 24]. Si le revenu étranger n'est imposable qu'en partie, l'impôt étranger est réduit en proportion. Documents : certificat de salaire suisse et quittances de retenue. Dans le modèle Redditi le crédit figure au cadre CE. L'impôt étranger excédentaire n'est pas imputé cette année-là, mais il peut être reporté aux conditions légales jusqu'à la huitième période.",
    },
    relatedLinks: [
      {
        href: '/calcola-stipendio/',
        label: {
          it: 'Calcolatore netto frontaliere',
          en: 'Cross-border net calculator',
          de: 'Grenzgänger-Nettorechner',
          fr: 'Calculateur net frontalier',
        },
      },
    ],
    sources: [
      'https://www.fedlex.admin.ch/eli/cc/1979/461_461_461/it',
      'https://www.fedlex.admin.ch/eli/oc/2023/410/it',
      'https://www.gazzettaufficiale.it/eli/gu/2026/07/03/152/so/26/sg/pdf',
    ],
  },
  {
    id: 'fisco-dichiarazione-redditi-pf-2026',
    category: 'fisco',
    question: {
      it: 'Quali quadri del modello Redditi PF 2026 compila un nuovo frontaliere?',
      en: 'Which sections of Italian Redditi PF 2026 must a new cross-border worker fill?',
      de: 'Welche Abschnitte der italienischen Steuererklärung Redditi PF 2026 füllt ein neuer Grenzgänger aus?',
      fr: 'Quels cadres du formulaire Redditi PF 2026 doit remplir un nouveau frontalier ?',
    },
    titleShort: {
      it: 'Quali quadri del Redditi PF 2026 compila un nuovo frontaliere?',
      en: 'Which Redditi PF 2026 sections must new cross-border workers fill?',
      de: 'Redditi PF 2026: welche Abschnitte für neue Grenzgänger?',
      fr: 'Redditi PF 2026 : quels cadres pour un nouveau frontalier ?',
    },
    answer: {
      it:
        "Il nuovo frontaliere compila almeno il quadro RC (redditi di lavoro dipendente estero, codice 4, con la quota esente nel rigo RC5) e il quadro CE (credito per imposte estere) [fonte: Istruzioni Redditi PF 2026, Agenzia Entrate]. Di regola non deve segnalare nel quadro RW i conti e gli investimenti che ha in Svizzera finché ci lavora, ma compila il quadro per l'IVAFE se la giacenza media dei conti presso lo stesso intermediario supera 5.000 euro [fonte: Istruzioni Redditi PF 2026, fascicolo 2, quadro RW]. Per immobili e beni in altri Paesi verifica le istruzioni o chiedi a un CAF. Il termine telematico per i Redditi 2026 è il 2 novembre 2026. Il salario dei vecchi frontalieri coperto dall'art. 9 è imponibile solo in Svizzera; eventuali altri redditi e obblighi italiani vanno valutati separatamente.",
      en:
        "The new cross-border worker fills at least section RC (foreign employment income, code 4, with the exempt share in line RC5) and section CE (foreign tax credit) [source: Redditi PF 2026 instructions, Agenzia Entrate]. As a rule, they do not have to report in section RW the accounts and investments they hold in Switzerland while working there, but they fill in the section for the IVAFE tax if the average balance of the accounts with the same intermediary exceeds €5,000 [source: Redditi PF 2026 instructions, booklet 2, section RW]. For real estate and assets in other countries, check the instructions or ask a CAF. The online filing deadline for Redditi 2026 is 2 November 2026. The salary of old cross-border workers covered by art. 9 is taxable only in Switzerland; any other Italian income and obligations must be assessed separately.",
      de:
        "Der neue Grenzgänger füllt mindestens Block RC (ausländisches Arbeitseinkommen, Code 4, mit dem steuerfreien Anteil in Zeile RC5) und Block CE (Steueranrechnung) aus [Quelle: Anleitungen Redditi PF 2026, Agenzia Entrate]. Konten und Anlagen in der Schweiz muss er in der Regel nicht in Block RW melden, solange er dort arbeitet; er füllt den Block aber für die Steuer IVAFE aus, wenn das durchschnittliche Guthaben der Konten beim selben Finanzintermediär 5000 Euro übersteigt [Quelle: Anleitungen Redditi PF 2026, Heft 2, Block RW]. Für Immobilien und Vermögen in anderen Ländern gelten die Anleitungen, oder Sie fragen ein CAF. Die elektronische Abgabefrist für Redditi 2026 ist der 2. November 2026. Der von Art. 9 erfasste Lohn alter Grenzgänger ist nur in der Schweiz steuerbar; andere italienische Einkünfte und Pflichten sind separat zu prüfen.",
      fr:
        "Le nouveau frontalier remplit au moins le cadre RC (revenus d'emploi étrangers, code 4, avec la part exonérée à la ligne RC5) et le cadre CE (crédit d'impôt étranger) [source : instructions Redditi PF 2026, Agenzia Entrate]. En principe, il n'a pas à signaler au cadre RW les comptes et placements qu'il a en Suisse tant qu'il y travaille, mais il remplit ce cadre pour l'IVAFE si le solde moyen des comptes auprès du même intermédiaire dépasse 5 000 euros [source : instructions Redditi PF 2026, fascicule 2, cadre RW]. Pour les immeubles et les avoirs dans d'autres pays, vérifiez les instructions ou demandez à un CAF. Le délai de transmission télématique pour Redditi 2026 est le 2 novembre 2026. Le salaire des anciens frontaliers couvert par l'art. 9 est imposable uniquement en Suisse ; les autres revenus et obligations italiens sont à évaluer séparément.",
    },
    sources: [
      'https://www.agenziaentrate.gov.it/portale/documents/d/guest/pf1_istruzioni_2026_agg-28-05-2026',
      'https://www.agenziaentrate.gov.it/portale/documents/d/guest/pf2_istruzioni_2026',
      'https://infoprecompilata.agenziaentrate.gov.it/portale/quadro-rc',
    ],
  },
  {
    id: 'fisco-imposta-fonte-aliquote-ticino',
    category: 'fisco',
    question: {
      it: 'Come scegliere le aliquote dell’imposta alla fonte in Ticino?',
      en: 'How do you choose the withholding tax tables in Ticino?',
      de: 'Wie wählt man die Tessiner Quellensteuertabellen?',
      fr: 'Comment choisir les barèmes de l’impôt à la source au Tessin ?',
    },
    titleShort: {
      it: 'Aliquote alla fonte Ticino: come scegliere la tabella',
      en: 'Ticino withholding tax: choosing a table',
      de: 'Tessiner Quellensteuer: Tabelle auswählen',
      fr: 'Impôt à la source au Tessin : choisir son barème',
    },
    answer: {
      it: 'Consulta le tabelle e i diagrammi ufficiali del Cantone per individuare il codice applicabile alla tua situazione. Dal 2027 A/B/C/H riguardano dimoranti soggetti alla fonte e vecchi frontalieri, R/S/T/U i nuovi frontalieri fiscali e W/X/Y/Z i residenti esteri fuori da questi regimi e chi sceglie in Italia l\'imposta sostitutiva del 25%. Dal 2027 in Ticino i nuovi frontalieri perdono la deduzione cantonale per i figli; i vecchi la mantengono. Nel 2026 i residenti esteri erano compresi nelle tabelle A/B/C/H, salvo i nuovi frontalieri con R/S/T/U.',
      en: 'Consult the canton’s official tables and diagrams to find the code for your circumstances. From 2027 A/B/C/H cover residents subject to withholding and old cross-border workers, R/S/T/U new cross-border workers and W/X/Y/Z residents abroad outside these regimes and people who choose the 25% substitute tax in Italy. From 2027, new cross-border workers in Ticino lose the cantonal child deduction; old ones keep it. In 2026 residents abroad were covered by A/B/C/H, except new cross-border workers using R/S/T/U.',
      de: 'Konsultieren Sie die amtlichen kantonalen Tabellen und Diagramme für den passenden Code. Ab 2027 gelten A/B/C/H für quellensteuerpflichtige Aufenthalter und alte Grenzgänger, R/S/T/U für neue Grenzgänger und W/X/Y/Z für im Ausland Ansässige ausserhalb dieser Regelungen und für alle, die in Italien die Ersatzsteuer von 25 % wählen. Ab 2027 verlieren neue Grenzgänger im Tessin den kantonalen Kinderabzug; alte behalten ihn. 2026 gehörten im Ausland Ansässige zu A/B/C/H, ausser neue Grenzgänger mit R/S/T/U. Prüfen Sie den Code auf Ihrer Lohnabrechnung und vergleichen Sie ihn mit dem Diagramm des DFE.',
      fr: 'Consultez les tableaux et schémas officiels du canton pour trouver le code adapté. Dès 2027, A/B/C/H concernent les résidents imposés à la source et les anciens frontaliers, R/S/T/U les nouveaux frontaliers et W/X/Y/Z les résidents à l’étranger hors de ces régimes et les personnes qui choisissent en Italie l\'impôt substitutif de 25 %. Dès 2027, les nouveaux frontaliers du Tessin perdent la déduction cantonale pour enfants ; les anciens la gardent. En 2026, les résidents à l’étranger relevaient de A/B/C/H, sauf les nouveaux frontaliers soumis à R/S/T/U.',
    },
    sources: [
      'https://www4.ti.ch/dfe/dc/dichiarazione/imposte-alla-fonte-1/tabelle-di-calcolo-dellimposta-alla-fonte/',
    ],
  },
  {
    id: 'fisco-ristorni-comuni-confine',
    category: 'fisco',
    question: {
      it: 'Come funzionano i ristorni ai Comuni italiani di confine?',
      en: 'How do rebates to Italian border municipalities work?',
      de: 'Wie funktionieren die Rückzahlungen an italienische Grenzgemeinden?',
      fr: 'Comment fonctionnent les ristournes aux communes italiennes frontalières ?',
    },
    titleShort: {
      de: 'Wie laufen die Rückzahlungen an italienische Grenzgemeinden ab?',
      fr: 'Comment fonctionnent les ristournes aux communes frontalières ?',
    },
    answer: {
      it:
        "L'Accordo 2020 prevede che ciascuno dei Cantoni Grigioni, Ticino e Vallese versi il 40% dell'imposta lorda dei frontalieri dell'art. 9, per gli anni fiscali fino a quello che termina il 31/12/2033 [fonte: Accordo art. 9]. Il pagamento avviene in franchi, una volta l'anno, su un conto di Tesoreria intestato al MEF; le autorità italiane trasferiscono le somme ai Comuni. Lo Stato italiano garantisce inoltre ai Comuni di frontiera 89 milioni di euro l'anno [fonte: L. 83/2023 artt. 9-10]. Per i nuovi frontalieri non è prevista compensazione.",
      en:
        "The 2020 Agreement provides that each of the cantons of Grigioni, Ticino and Valais pays 40% of the gross tax on art. 9 cross-border workers, for tax years up to the one ending on 31/12/2033 [source: Agreement art. 9]. Payment is made in francs, once a year, into a Treasury account held by the Italian MEF; the Italian authorities then transfer the sums to municipalities. The Italian State also guarantees border municipalities €89 million a year [source: Law 83/2023 arts. 9-10]. No compensation is provided for new cross-border workers.",
      de:
        "Das Abkommen 2020 sieht vor, dass die Kantone Graubünden, Tessin und Wallis je 40 % der Bruttosteuer der Grenzgänger nach Art. 9 zahlen, für die Steuerjahre bis zu jenem, das am 31.12.2033 endet [Quelle: Abkommen Art. 9]. Die Zahlung erfolgt in Franken, einmal jährlich, auf ein Tesoreria-Konto des italienischen MEF; die italienischen Behörden leiten die Beträge an die Gemeinden weiter. Der italienische Staat garantiert den Grenzgemeinden zudem 89 Millionen Euro pro Jahr [Quelle: Gesetz 83/2023 Art. 9-10]. Für neue Grenzgänger ist kein Ausgleich vorgesehen.",
      fr:
        "L'Accord de 2020 prévoit que chacun des cantons des Grisons, du Tessin et du Valais verse 40 % de l'impôt brut des frontaliers de l'art. 9, pour les années fiscales jusqu'à celle qui se termine le 31/12/2033 [source : Accord art. 9]. Le paiement se fait en francs, une fois par an, sur un compte de Trésorerie au nom du MEF italien ; les autorités italiennes transfèrent ensuite les sommes aux communes. L'État italien garantit en outre aux communes frontalières 89 millions d'euros par an [source : loi 83/2023 art. 9-10]. Aucune compensation n'est prévue pour les nouveaux frontaliers.",
    },
    sources: [
      'https://www.fedlex.admin.ch/eli/oc/2023/410/it',
      'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:legge:2023-06-13;83',
      'https://www.mef.gov.it/',
    ],
  },
  {
    id: 'fisco-deducibilita-2-pilastro',
    category: 'fisco',
    question: {
      it: 'Il riscatto del 2° pilastro svizzero è deducibile in Italia?',
      en: 'Are Swiss 2nd pillar buy-ins deductible in Italy?',
      de: 'Sind Einkäufe in die schweizerische 2. Säule in Italien abzugsfähig?',
      fr: 'Les rachats du 2e pilier suisse sont-ils déductibles en Italie ?',
    },
    titleShort: {
      de: 'Sind Einkäufe in die Schweizer 2. Säule in Italien abzugsfähig?',
    },
    answer: {
      it:
        "Il trattamento fiscale di un riscatto o di un versamento volontario al 2° pilastro svizzero non è automatico: va verificato in base alla natura del versamento, al periodo d'imposta e alla documentazione disponibile; un acquisto volontario non va assimilato ai contributi LPP obbligatori trattenuti in busta paga [fonte: TUIR, art. 10, Normattiva]. Per il trattamento svizzero occorre verificare con l'istituto di previdenza e l'autorità fiscale la procedura applicabile. Prima di compilare il quadro RP, chiedere conferma a un CAF o a un professionista abilitato.",
      en:
        "The Italian tax treatment of a Swiss 2nd-pillar buy-in or voluntary contribution is not automatic: it must be checked against the type of contribution, tax year and supporting documents; a voluntary buy-in should not be treated as equivalent to mandatory LPP contributions withheld from payroll [source: TUIR art. 10, Normattiva]. For the Swiss treatment, verify the applicable procedure with the pension institution and tax authority. Before reporting it in box RP, confirm the position with a qualified Italian tax adviser.",
      de:
        "Die steuerliche Behandlung eines freiwilligen Einkaufs oder Beitrags in die schweizerische 2. Säule ist in Italien nicht automatisch: Sie muss anhand der Beitragsart, des Steuerjahres und der Belege geprüft werden; ein freiwilliger Einkauf darf nicht mit obligatorischen BVG-Beiträgen auf der Lohnabrechnung gleichgesetzt werden [Quelle: TUIR Art. 10, Normattiva]. Für die Schweizer Behandlung sind das Vorsorgeinstitut und die Steuerbehörde zur anwendbaren Regelung zu konsultieren. Vor dem Eintrag in Block RP sollte die Situation mit einer qualifizierten italienischen Steuerberatung geklärt werden.",
      fr:
        "Le traitement fiscal italien d'un rachat ou d'une cotisation volontaire au 2e pilier suisse n'est pas automatique : il doit être vérifié selon la nature du versement, l'exercice fiscal et les justificatifs ; un rachat volontaire ne doit pas être assimilé aux cotisations LPP obligatoires retenues sur la fiche de salaire [source : TUIR, art. 10, Normattiva]. Pour le traitement suisse, il faut vérifier la procédure applicable auprès de l'institution de prévoyance et de l'autorité fiscale. Avant de le reporter au cadre RP, confirmer la situation auprès d'un conseiller fiscal italien qualifié.",
    },
    relatedLinks: [
      {
        href: {
          it: '/tasse-e-pensione/calcola-previdenza/',
          en: '/en/taxes-and-pension/calculate-retirement/',
          de: '/de/steuern-und-vorsorge/rente-berechnen/',
          fr: '/fr/impots-et-retraite/calculer-pension/',
        },
        label: {
          it: 'Guida al 2° pilastro',
          en: '2nd pillar guide',
          de: 'Leitfaden 2. Säule',
          fr: 'Guide 2e pilier',
        },
      },
    ],
    sources: [
      'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.del.presidente.della.repubblica:1986-12-22;917',
    ],
  },
  {
    id: 'fisco-tredicesima-dichiarazione',
    category: 'fisco',
    question: {
      it: 'La tredicesima svizzera rientra nella dichiarazione italiana?',
      en: 'Is the Swiss 13th-month bonus included in the Italian tax return?',
      de: 'Gehört der schweizerische 13. Monatslohn in die italienische Steuererklärung?',
      fr: 'Le 13e mois suisse entre-t-il dans la déclaration italienne ?',
    },
    titleShort: {
      de: 'Schweizer 13. Monatslohn in der italienischen Steuererklärung?',
    },
    answer: {
      it:
        "Sì. Per il nuovo frontaliere la tredicesima fa parte dello stipendio svizzero e si dichiara insieme agli altri mesi: nel 730 nel quadro C con il codice 4, nel modello Redditi Persone fisiche nel quadro RC con lo stesso codice ([istruzioni 730/2026](https://www.agenziaentrate.gov.it/portale/documents/d/guest/730_-istruzioni_2026)). Per convertirla in euro si usa il cambio del giorno in cui l'hai ricevuta, o del giorno precedente più vicino; la media del mese vale solo se in quei giorni il cambio non è stato fissato. Anche sulla tredicesima il datore trattiene l'imposta alla fonte, che rientra nel credito d'imposta. Gratifiche e premi legati al lavoro si dichiarano allo stesso modo. Per i vecchi frontalieri la tredicesima resta tassata solo in Svizzera e non entra nella dichiarazione italiana.",
      en:
        "Yes. For a new cross-border worker the 13th-month salary is part of the Swiss pay and is declared with the other months: in the 730 form in section C with code 4, in the Redditi Persone fisiche form in section RC with the same code ([730/2026 instructions, in Italian](https://www.agenziaentrate.gov.it/portale/documents/d/guest/730_-istruzioni_2026)). To convert it into euros, use the exchange rate of the day you received it, or of the closest previous day; the monthly average applies only if no rate was set on those days. The employer also deducts tax at source from the 13th-month salary, and that tax counts towards the tax credit. Bonuses paid for your work are declared in the same way. For old cross-border workers the 13th-month salary is taxed only in Switzerland and does not go in the Italian return.",
      de:
        "Ja. Bei neuen Grenzgängern gehört der 13. Monatslohn zum Schweizer Lohn und wird mit den übrigen Monaten deklariert: im Formular 730 im Abschnitt C mit Code 4, im Formular Redditi Persone fisiche im Abschnitt RC mit demselben Code ([Anleitung 730/2026, italienisch](https://www.agenziaentrate.gov.it/portale/documents/d/guest/730_-istruzioni_2026)). Für die Umrechnung in Euro gilt der Kurs des Tages, an dem du den Betrag erhalten hast, oder des nächstliegenden Vortages; der Monatsdurchschnitt gilt nur, wenn an diesen Tagen kein Kurs festgelegt wurde. Auch vom 13. Monatslohn zieht der Arbeitgeber die Quellensteuer ab, und sie zählt zur Steueranrechnung. Gratifikationen und Prämien für die Arbeit werden gleich deklariert. Bei alten Grenzgängern wird der 13. Monatslohn nur in der Schweiz besteuert und gehört nicht in die italienische Erklärung.",
      fr:
        "Oui. Pour un nouveau frontalier, le 13e mois fait partie du salaire suisse et se déclare avec les autres mois : dans le formulaire 730 au cadre C avec le code 4, dans le formulaire Redditi Persone fisiche au cadre RC avec le même code ([instructions 730/2026, en italien](https://www.agenziaentrate.gov.it/portale/documents/d/guest/730_-istruzioni_2026)). Pour la conversion en euros, on utilise le cours du jour où vous l'avez reçu, ou du jour précédent le plus proche ; la moyenne du mois ne sert que si aucun cours n'a été fixé ces jours-là. L'employeur retient aussi l'impôt à la source sur le 13e mois, et cet impôt compte pour le crédit d'impôt. Les gratifications et primes liées au travail se déclarent de la même façon. Pour les anciens frontaliers, le 13e mois reste imposé uniquement en Suisse et n'entre pas dans la déclaration italienne.",
    },
    sources: [
      'https://infoprecompilata.agenziaentrate.gov.it/portale/quadro-rc',
    ],
  },
  {
    id: 'fisco-guida-completa-tassazione-2026',
    category: 'fisco',
    question: {
      it: 'Dove trovo una guida completa e aggiornata alla tassazione dei frontalieri per il 2026?',
      en: 'Where can I find a complete, up-to-date guide to cross-border worker taxation for 2026?',
      de: 'Wo finde ich einen vollständigen, aktuellen Leitfaden zur Besteuerung von Grenzgängern für 2026?',
      fr: 'Où trouver un guide complet et à jour sur la fiscalité des frontaliers pour 2026 ?',
    },
    titleShort: {
      it: 'Guida completa alla tassazione dei frontalieri 2026',
      en: 'Where to find the complete 2026 cross-border taxation guide?',
      de: 'Wo finde ich den Leitfaden zur Grenzgänger-Besteuerung 2026?',
      fr: 'Où trouver un guide complet de la fiscalité frontalière 2026 ?',
    },
    answer: {
      it: "L'Accordo Italia-Svizzera del 23/12/2020, in vigore dal 17/07/2023, applicabile dal 1° gennaio 2024 e ratificato dalla Legge 83/2023, distingue due regimi: i «vecchi frontalieri» (residenti in Italia che soddisfano i requisiti dell'art. 9, avendo lavorato come frontalieri nei Cantoni GR, TI o VS al 17/07/2023 o tra il 31/12/2018 e quella data) restano tassati solo alla fonte in Svizzera, con compensazione del 40% all'Italia fino all'anno fiscale 2033; i «nuovi frontalieri» sono tassati sia in Svizzera sia in Italia, con franchigia di 10.000 € e credito d'imposta per evitare la doppia imposizione. Per il quadro normativo completo, le tabelle di calcolo e gli scenari pratici aggiornati al 2026 consulta la guida di riferimento e la panoramica pratica qui sotto, oltre alle tabelle ufficiali di imposta alla fonte del Cantone Ticino.",
      en: "The Italy-Switzerland Agreement of 23/12/2020, in force since 17/07/2023, applicable from 1 January 2024 and ratified by Italian Law 83/2023, sets out two regimes: 'old' cross-border workers (Italian residents who meet art. 9, having worked as cross-border workers in the cantons of GR, TI or VS on 17/07/2023 or between 31/12/2018 and that date) remain taxed only at source in Switzerland, with a 40% compensation to Italy through tax year 2033; 'new' cross-border workers are taxed in both Switzerland and Italy, with a €10,000 exemption and a foreign-tax credit to avoid double taxation. For the full legal framework, calculation tables and practical 2026 scenarios, see the reference guide and practical overview below, plus the official Canton Ticino withholding-tax tables.",
      de: "Das Abkommen Italien-Schweiz vom 23.12.2020, seit dem 17.07.2023 in Kraft, ab dem 1. Januar 2024 anwendbar und ratifiziert durch das italienische Gesetz 83/2023, unterscheidet zwei Regelungen: 'alte' Grenzgänger (Personen mit Wohnsitz in Italien, die Art. 9 erfüllen, weil sie am 17.07.2023 oder zwischen dem 31.12.2018 und diesem Datum als Grenzgänger in GR, TI oder VS arbeiteten) werden weiterhin ausschliesslich an der Quelle in der Schweiz besteuert, mit einem Ausgleich von 40 % an Italien bis zum Steuerjahr 2033; 'neue' Grenzgänger werden sowohl in der Schweiz als auch in Italien besteuert, mit einem Freibetrag von 10'000 € und einer Steueranrechnung zur Vermeidung der Doppelbesteuerung. Den vollständigen rechtlichen Rahmen, Berechnungstabellen und praxisnahe Szenarien für 2026 findest du im Referenzleitfaden und in der praktischen Übersicht unten sowie in den offiziellen Quellensteuertabellen des Kantons Tessin.",
      fr: "L'Accord Italie-Suisse du 23/12/2020, en vigueur depuis le 17/07/2023, applicable dès le 1er janvier 2024 et ratifié par la loi italienne 83/2023, distingue deux régimes : les « anciens » frontaliers (résidents italiens remplissant l'art. 9, ayant travaillé comme frontaliers dans les cantons GR, TI ou VS le 17/07/2023 ou entre le 31/12/2018 et cette date) restent imposés uniquement à la source en Suisse, avec une compensation de 40 % à l'Italie jusqu'à l'année fiscale 2033 ; les « nouveaux » frontaliers sont imposés à la fois en Suisse et en Italie, avec une franchise de 10 000 € et un crédit d'impôt pour éviter la double imposition. Pour le cadre juridique complet, les tableaux de calcul et des scénarios pratiques à jour pour 2026, consultez le guide de référence et l'aperçu pratique ci-dessous, ainsi que les barèmes officiels d'impôt à la source du canton du Tessin.",
    },
    relatedLinks: [
      {
        href: {
          it: '/guida-tassazione-frontalieri-2026/',
          en: '/en/cross-border-taxation-guide-2026/',
          de: '/de/grenzgaenger-besteuerung-leitfaden-2026/',
          fr: '/fr/guide-imposition-frontaliers-2026/',
        },
        label: {
          it: 'Guida di riferimento alla tassazione 2026',
          en: '2026 taxation reference guide',
          de: 'Referenzleitfaden Besteuerung 2026',
          fr: 'Guide de référence fiscalité 2026',
        },
      },
      {
        href: {
          it: '/guida-frontaliere/fiscalita/',
          en: '/en/cross-border-guide/taxation/',
          de: '/de/grenzgaenger-ratgeber/besteuerung/',
          fr: '/fr/guide-frontalier/fiscalite/',
        },
        label: {
          it: 'Panoramica pratica della fiscalità frontaliera',
          en: 'Practical cross-border tax overview',
          de: 'Praktische Übersicht Grenzgänger-Besteuerung',
          fr: 'Aperçu pratique de la fiscalité frontalière',
        },
      },
      {
        href: {
          it: '/guida-frontaliere/imposta-alla-fonte-ticino-tabelle-a-b-c-h/',
          en: '/en/cross-border-guide/withholding-tax-ticino-tables-a-b-c-h/',
          de: '/de/grenzgaenger-ratgeber/quellensteuer-tessin-tabellen-a-b-c-h/',
          fr: '/fr/guide-frontalier/impot-source-tessin-baremes-a-b-c-h/',
        },
        label: {
          it: 'Tabelle A/B/C/H dell’imposta alla fonte in Ticino',
          en: 'Ticino withholding-tax tables A/B/C/H',
          de: 'Quellensteuertabellen A/B/C/H im Tessin',
          fr: 'Barèmes A/B/C/H de l’impôt à la source au Tessin',
        },
      },
    ],
    sources: [
      'https://www.fedlex.admin.ch/eli/oc/2023/410/it',
      'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:legge:2023-06-13;83',
    ],
  },
  {
    id: 'fisco-impatto-coniuge-figli-netto',
    category: 'fisco',
    question: {
      it: 'Sposarsi o avere figli cambia le tasse che pago come frontaliere?',
      en: 'Does getting married or having children change the taxes I pay as a cross-border worker?',
      de: 'Ändert eine Heirat oder Kinder die Steuern, die ich als Grenzgänger zahle?',
      fr: 'Le mariage ou les enfants changent-ils les impôts que je paie en tant que frontalier ?',
    },
    titleShort: {
      en: 'Do marriage and children change my cross-border worker taxes?',
      de: 'Ändern Heirat und Kinder die Steuern für Grenzgänger?',
      fr: 'Mariage et enfants changent-ils les impôts du frontalier ?',
    },
    answer: {
      it: "Sì, ma l'effetto dipende dal tuo regime. Per i «vecchi frontalieri» (tassati solo in Svizzera) stato civile e figli incidono sulla tabella di imposta alla fonte applicata dal datore di lavoro (coniugato monoreddito, coniugato doppio reddito, con figli a carico). Per i «nuovi frontalieri» (tassati anche in Italia) contano inoltre le detrazioni per carichi di famiglia previste dal TUIR nella dichiarazione dei redditi italiana, oltre alla franchigia di 10.000 € valida indipendentemente dallo stato civile. Dal 2027 in Ticino i nuovi frontalieri perdono la deduzione cantonale per i figli; i vecchi la mantengono. L'impatto esatto sullo stipendio netto varia molto in base a reddito, cantone e numero di figli: per una stima puntuale con i tuoi dati consulta gli approfondimenti dedicati qui sotto.",
      en: "Yes, but the effect depends on your regime. For 'old' cross-border workers (taxed only in Switzerland), marital status and children affect which withholding-tax table the employer applies (single-earner married, dual-earner married, with dependent children). For 'new' cross-border workers (also taxed in Italy), family-dependant deductions under the Italian TUIR also apply in the Italian tax return, on top of the €10,000 exemption that applies regardless of marital status. From 2027, new cross-border workers in Ticino lose the cantonal child deduction; old ones keep it. The exact impact on net salary varies a lot by income, canton and number of children: see the dedicated deep-dives below for a precise estimate with your own figures.",
      de: "Ja, aber die Wirkung hängt vom jeweiligen Regime ab. Für 'alte' Grenzgänger (nur in der Schweiz besteuert) beeinflussen Zivilstand und Kinder, welche Quellensteuertabelle der Arbeitgeber anwendet (verheiratet Einverdiener, verheiratet Zweiverdiener, mit unterhaltsberechtigten Kindern). Für 'neue' Grenzgänger (auch in Italien besteuert) gelten zusätzlich die Familienabzüge nach italienischem TUIR in der italienischen Steuererklärung, zusätzlich zur Freigrenze von 10'000 €, die unabhängig vom Zivilstand gilt. Ab 2027 verlieren neue Grenzgänger im Tessin den kantonalen Kinderabzug; alte behalten ihn. Die genaue Auswirkung auf den Nettolohn hängt stark von Einkommen, Kanton und Kinderzahl ab: Für eine präzise Schätzung mit deinen eigenen Zahlen findest du unten weiterführende Analysen.",
      fr: "Oui, mais l'effet dépend de votre régime. Pour les « anciens » frontaliers (imposés uniquement en Suisse), l'état civil et les enfants déterminent le barème d'impôt à la source appliqué par l'employeur (marié un revenu, marié deux revenus, avec enfants à charge). Pour les « nouveaux » frontaliers (imposés aussi en Italie), les déductions pour charges de famille prévues par le TUIR italien s'appliquent en plus dans la déclaration italienne, en plus de la franchise de 10 000 € valable quel que soit l'état civil. Dès 2027, les nouveaux frontaliers du Tessin perdent la déduction cantonale pour enfants ; les anciens la gardent. L'impact exact sur le salaire net varie beaucoup selon le revenu, le canton et le nombre d'enfants : consultez les analyses détaillées ci-dessous pour une estimation précise avec vos propres chiffres.",
    },
    relatedLinks: [
      {
        href: {
          it: '/guida-frontaliere/quanto-incidono-figli-stipendio-netto-frontaliere/',
          en: '/en/cross-border-guide/how-children-affect-crossborder-worker-net-salary/',
          de: '/de/grenzgaenger-ratgeber/wie-kinder-nettogehalt-grenzgaenger-beeinflussen/',
          fr: '/fr/guide-frontalier/impact-enfants-salaire-net-frontalier/',
        },
        label: {
          it: 'Impatto dei figli sullo stipendio netto',
          en: 'Impact of children on net salary',
          de: 'Einfluss von Kindern auf den Nettolohn',
          fr: 'Impact des enfants sur le salaire net',
        },
      },
      {
        href: {
          it: '/guida-frontaliere/sposato-o-single-impatto-tasse-frontaliere/',
          en: '/en/cross-border-guide/married-or-single-impact-on-crossborder-taxes/',
          de: '/de/grenzgaenger-ratgeber/verheiratet-oder-ledig-auswirkung-steuern-grenzgaenger/',
          fr: '/fr/guide-frontalier/marie-ou-celibataire-impact-impots-frontalier/',
        },
        label: {
          it: 'Sposato o single: impatto sulle tasse',
          en: 'Married or single: impact on taxes',
          de: 'Verheiratet oder ledig: Einfluss auf die Steuern',
          fr: 'Marié ou célibataire : impact sur les impôts',
        },
      },
      {
        href: {
          it: '/guida-frontaliere/nuovo-vs-vecchio-frontaliere-differenze-fiscali/',
          en: '/en/cross-border-guide/new-vs-old-crossborder-worker-tax-differences/',
          de: '/de/grenzgaenger-ratgeber/neuer-vs-alter-grenzgaenger-steuerliche-unterschiede/',
          fr: '/fr/guide-frontalier/nouveau-vs-ancien-frontalier-differences-fiscales/',
        },
        label: {
          it: 'Vecchio vs nuovo frontaliere: differenze fiscali',
          en: 'Old vs new cross-border worker: tax differences',
          de: 'Alter vs neuer Grenzgänger: steuerliche Unterschiede',
          fr: 'Ancien vs nouveau frontalier : différences fiscales',
        },
      },
    ],
    sources: [
      'https://www.fedlex.admin.ch/eli/oc/2023/410/it',
      'https://www4.ti.ch/dfe/dc/dichiarazione/imposte-alla-fonte-1/tabelle-di-calcolo-dellimposta-alla-fonte/',
    ],
  },
  {
    id: 'fisco-zona-frontaliera-20km-fiscalita',
    category: 'fisco',
    question: {
      it: 'La distanza dal confine (20 km) incide sul mio status fiscale di frontaliere?',
      en: 'Does the 20 km distance from the border affect my cross-border tax status?',
      de: 'Wirkt sich die 20-km-Grenzdistanz auf meinen steuerlichen Grenzgängerstatus aus?',
      fr: 'La distance de 20 km à la frontière a-t-elle un impact sur mon statut fiscal de frontalier ?',
    },
    titleShort: {
      it: 'I 20 km dal confine incidono sullo status fiscale di frontaliere?',
      en: 'Does the 20 km border distance affect my cross-border tax status?',
      de: 'Beeinflusst die 20-km-Zone den steuerlichen Grenzgängerstatus?',
      fr: 'La zone des 20 km change-t-elle mon statut fiscal de frontalier ?',
    },
    answer: {
      it: "La qualifica richiede la residenza in un Comune dell'elenco ufficiale, il cui territorio ricade anche parzialmente nella zona di 20 km, il lavoro nei Cantoni GR, TI o VS e il rientro in linea di principio quotidiano, con tolleranza di 45 giorni l'anno per motivi professionali. Chi risiede fuori dalla fascia non è frontaliere ai sensi dell'Accordo: ritenuta alla fonte ordinaria in Svizzera e tassazione in Italia con credito. La franchigia italiana di 10.000 € non è esclusa solo per questo, se ne ricorrono i requisiti [fonte: Accordo art. 2; L. 83/2023 art. 4; dal 2027 D.Lgs. 117/2026 art. 217]. Per i dettagli su Comuni ammessi e casi limite consulta l'approfondimento dedicato qui sotto.",
      en: "The status requires residence in a municipality on the official list, whose territory falls at least partly within the 20 km zone, work in the cantons of GR, TI or VS, and returning home in principle daily, with a tolerance of 45 days a year for work reasons. Anyone living outside the zone is not a cross-border worker under the Agreement: ordinary Swiss withholding tax and taxation in Italy with a credit. The €10,000 Italian exemption is not excluded for that reason alone, if its requirements are met [source: Agreement art. 2; Law 83/2023 art. 4; from 2027 Legislative Decree 117/2026 art. 217]. For details on eligible municipalities and edge cases, see the dedicated deep-dive below.",
      de: "Der Status setzt den Wohnsitz in einer Gemeinde der offiziellen Liste voraus, deren Gebiet zumindest teilweise in der 20-km-Zone liegt, die Arbeit in den Kantonen GR, TI oder VS und die grundsätzlich tägliche Rückkehr, mit einer Toleranz von 45 Tagen pro Jahr aus beruflichen Gründen. Wer ausserhalb der Zone wohnt, ist kein Grenzgänger im Sinne des Abkommens: ordentliche Quellensteuer in der Schweiz und Besteuerung in Italien mit Anrechnung. Der italienische Freibetrag von 10'000 € ist allein deshalb nicht ausgeschlossen, sofern seine Voraussetzungen erfüllt sind [Quelle: Abkommen Art. 2; Gesetz 83/2023 Art. 4; ab 2027 D.Lgs. 117/2026 Art. 217]. Details zu zulässigen Gemeinden und Grenzfällen findest du in der Vertiefung unten.",
      fr: "Le statut exige la résidence dans une commune de la liste officielle, dont le territoire se situe au moins en partie dans la zone de 20 km, le travail dans les cantons GR, TI ou VS et le retour en principe quotidien, avec une tolérance de 45 jours par an pour raisons professionnelles. Toute personne résidant hors de la zone n'est pas frontalière au sens de l'Accord : impôt à la source ordinaire en Suisse et imposition en Italie avec crédit. La franchise italienne de 10 000 € n'est pas exclue pour cette seule raison, si ses conditions sont remplies [source : Accord art. 2 ; loi 83/2023 art. 4 ; dès 2027 D.Lgs. 117/2026 art. 217]. Pour le détail des communes éligibles et des cas limites, consultez l'analyse dédiée ci-dessous.",
    },
    relatedLinks: [
      {
        href: {
          it: '/guida-frontaliere/frontaliere-entro-o-oltre-20km-cosa-cambia/',
          en: '/en/cross-border-guide/crossborder-within-or-over-20km-what-changes/',
          de: '/de/grenzgaenger-ratgeber/grenzgaenger-innerhalb-oder-ueber-20km-was-aendert-sich/',
          fr: '/fr/guide-frontalier/frontalier-moins-ou-plus-20km-ce-qui-change/',
        },
        label: {
          it: 'Entro o oltre i 20 km: cosa cambia',
          en: 'Within or beyond 20 km: what changes',
          de: 'Innerhalb oder ausserhalb 20 km: was sich ändert',
          fr: 'À moins ou plus de 20 km : ce qui change',
        },
      },
      {
        href: {
          it: '/guida-tassazione-frontalieri-2026/',
          en: '/en/cross-border-taxation-guide-2026/',
          de: '/de/grenzgaenger-besteuerung-leitfaden-2026/',
          fr: '/fr/guide-imposition-frontaliers-2026/',
        },
        label: {
          it: 'Guida di riferimento alla tassazione 2026',
          en: '2026 taxation reference guide',
          de: 'Referenzleitfaden Besteuerung 2026',
          fr: 'Guide de référence fiscalité 2026',
        },
      },
    ],
    sources: [
      'https://www.fedlex.admin.ch/eli/oc/2023/410/it',
    ],
  },
];

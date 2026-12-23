import type { FaqHubEntry } from './types';

/**
 * FAQ hub — category "avs-lpp" (AE-5, 10/100).
 *
 * Scope: AVS (1° pilastro), LPP (2° pilastro), contributi, riscatto,
 * età pensionabile, pensione vedova, pilastro 3a.
 */
export const FAQ_avsLpp: ReadonlyArray<FaqHubEntry> = [
  {
    id: 'avs-lpp-contributi-aliquote-2026',
    category: 'avs-lpp',
    question: {
      it: 'Quali contributi AVS/AI/IPG paga un frontaliere nel 2026?',
      en: 'Which AVS/AI/APG contributions does a cross-border worker pay in 2026?',
      de: 'Welche AHV/IV/EO-Beiträge zahlt ein Grenzgänger 2026?',
      fr: 'Quelles cotisations AVS/AI/APG paie un frontalier en 2026 ?',
    },
    titleShort: {
      en: 'AVS/AI/APG 2026: what does a cross-border worker pay?',
    },
    answer: {
      it:
        "Il frontaliere paga i contributi al 1° pilastro secondo la LAVS (RS 831.10): 8,7% AVS + 1,4% AI + 0,5% IPG = 10,6% totale ripartito metà dipendente e metà datore [fonte: Fedlex LAVS RS 831.10, art. 5]. Si aggiunge il 2,2% per l'assicurazione disoccupazione (AD), diviso a metà, sulla parte del salario fino a CHF 148.200 l'anno (stato 2026). L'aliquota della quota dipendente è quindi 5,3% AVS/AI/IPG + 1,1% AD = 6,4% del salario lordo.",
      en:
        "The cross-border worker pays 1st-pillar contributions under LAVS (RS 831.10): 8.7% AVS + 1.4% AI + 0.5% APG = 10.6% total split 50/50 employee/employer [source: Fedlex LAVS RS 831.10 art. 5]. Add 2.2% unemployment insurance (AD), split equally, on the part of salary up to CHF 148,200 a year (2026 status). The employee share is therefore 5.3% AVS/AI/APG + 1.1% AD = 6.4% of gross salary.",
      de:
        "Der Grenzgänger zahlt Beiträge zur 1. Säule gemäss AHVG (SR 831.10): 8,7 % AHV + 1,4 % IV + 0,5 % EO = 10,6 % insgesamt, hälftig Arbeitnehmer/Arbeitgeber [Quelle: Fedlex AHVG SR 831.10 Art. 5]. Dazu kommen 2,2 % Arbeitslosenversicherung (ALV), je zur Hälfte, auf dem Lohnanteil bis CHF 148'200 pro Jahr (Stand 2026). Der Arbeitnehmeranteil: 5,3 % AHV/IV/EO + 1,1 % ALV = 6,4 % des Bruttolohns.",
      fr:
        "Le frontalier paie les cotisations 1er pilier selon la LAVS (RS 831.10) : 8,7 % AVS + 1,4 % AI + 0,5 % APG = 10,6 % au total, partagé 50/50 employé/employeur [source : Fedlex LAVS RS 831.10 art. 5]. S'ajoute 2,2 % d'assurance-chômage (AC), partagé par moitié, sur la part du salaire jusqu'à CHF 148 200 par an (état 2026). Part salariale : 5,3 % AVS/AI/APG + 1,1 % AC = 6,4 % du brut.",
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
          it: 'Guida AVS/LPP frontalieri',
          en: 'AVS/LPP cross-border guide',
          de: 'AHV/BVG Grenzgänger-Leitfaden',
          fr: 'Guide AVS/LPP frontaliers',
        },
      },
    ],
    sources: [
      'https://www.fedlex.admin.ch/eli/cc/63/837_843_843/it',
      'https://www.ahv-iv.ch/',
    ],
  },
  {
    id: 'avs-lpp-eta-pensione-2026',
    category: 'avs-lpp',
    question: {
      it: 'A che età posso richiedere la pensione AVS nel 2026?',
      en: 'At what age can I claim AVS pension in 2026?',
      de: 'Ab welchem Alter kann ich 2026 die AHV-Rente beantragen?',
      fr: 'À quel âge puis-je demander la rente AVS en 2026 ?',
    },
    answer: {
      it:
        "La riforma AVS21 approvata in votazione il 25 settembre 2022 e in vigore dal 1° gennaio 2024 ha introdotto la «età di riferimento» (65 anni per uomini e donne) con fasi transitorie per le donne nate 1961-1969 [fonte: Fedlex AVS21, modifiche LAVS 17/12/2021]. Nel 2026 l'età di riferimento per le donne è 64 anni e 9 mesi. È possibile anticipare di 1-24 mesi (riduzione 6,8%/anno) o rinviare fino a 70 anni (+5,2%/anno). L'Accordo CH-UE permette al frontaliere di totalizzare i periodi svizzeri + italiani per raggiungere il minimo di 15 anni pro-rata [fonte: UFAS Memento 10.02]. Si presenta la domanda alla cassa di compensazione 3-4 mesi prima via formulario 318.370.",
      en:
        "The AVS21 reform approved on 25 September 2022 (in force 1 January 2024) introduced the «reference age» (65 for men and women) with transitional phases for women born 1961-1969 [source: Fedlex AVS21, amendments LAVS 17/12/2021]. In 2026 the reference age for women is 64 years and 9 months. Early retirement 1-24 months (6.8%/year reduction) or deferral up to 70 (+5.2%/year) is possible. The CH-EU Agreement lets cross-border workers aggregate Swiss + Italian periods to reach the 15-year pro-rata minimum [source: UFAS Memento 10.02]. File the claim with the compensation office 3-4 months in advance via form 318.370.",
      de:
        "Die AVS21-Reform vom 25.09.2022 (in Kraft 01.01.2024) führt das «Referenzalter» (65 Jahre für Männer und Frauen) ein, mit Übergangsfristen für Frauen Jg. 1961-1969 [Quelle: Fedlex AVS21, AHVG-Änderungen 17.12.2021]. 2026 Referenzalter Frauen 64 J. 9 Mo. Frühbezug 1-24 Monate (Kürzung 6,8 %/Jahr) oder Aufschub bis 70 (+5,2 %/Jahr) möglich. Das CH-EU-Abkommen erlaubt Totalisierung schweizerischer und italienischer Beitragszeiten für das Minimum 15 Jahre pro rata [Quelle: BSV Merkblatt 10.02]. Antrag 3-4 Monate vorher bei der Ausgleichskasse mit Formular 318.370.",
      fr:
        "La réforme AVS21 adoptée le 25.09.2022 (en vigueur 01.01.2024) introduit l'« âge de référence » (65 ans hommes et femmes) avec phases transitoires pour les femmes 1961-1969 [source : Fedlex AVS21, modif. LAVS 17.12.2021]. En 2026 l'âge des femmes est 64 ans 9 mois. Anticipation 1-24 mois (réduction 6,8 %/an) ou ajournement jusqu'à 70 ans (+5,2 %/an). L'Accord CH-UE permet la totalisation des périodes suisses + italiennes pour atteindre les 15 ans pro-rata [source : OFAS mémento 10.02]. Demande 3-4 mois avant à la caisse de compensation, formulaire 318.370.",
    },
    sources: [
      'https://www.bsv.admin.ch/de/ahv-21',
      'https://www.ahv-iv.ch/p/10.02.i',
    ],
  },
  {
    id: 'avs-lpp-riscatto-secondo-pilastro',
    category: 'avs-lpp',
    question: {
      it: 'Posso riscattare il 2° pilastro se lascio la Svizzera?',
      en: 'Can I cash out my 2nd pillar if I leave Switzerland?',
      de: 'Kann ich die 2. Säule auszahlen lassen, wenn ich die Schweiz verlasse?',
      fr: 'Puis-je retirer le 2e pilier si je quitte la Suisse ?',
    },
    titleShort: {
      de: 'Kann ich die 2. Säule beim Wegzug aus der Schweiz beziehen?',
    },
    answer: {
      it:
        "Solo in parte. L'art. 25f LFLP (RS 831.42) stabilisce che la «parte obbligatoria» del 2° pilastro (LPP obbligatoria) non può essere riscattata in contanti se si trasferisce la residenza in uno Stato UE/AELS con obbligo di assicurazione pensionistica [fonte: Fedlex LFLP RS 831.42]. La parte sovraobbligatoria (eccedenze versate oltre il minimo LPP) può invece essere riscattata immediatamente. La parte obbligatoria può essere versata su un conto di libero passaggio o conto vincolato svizzero, disponibile solo al compimento dell'età di riferimento o per casi speciali (acquisto abitazione primaria, indipendenza economica). Per il frontaliere che rientra definitivamente in Italia senza futuri rapporti svizzeri, il 2° pilastro diventa rendita futura integrativa esportabile.",
      en:
        "Only partially. LFLP art. 25f (RS 831.42) states that the «mandatory» part of the 2nd pillar (LPP obligatoire) cannot be cashed out if residence is transferred to an EU/EFTA state with pension insurance obligation [source: Fedlex LFLP RS 831.42]. The non-mandatory part (excess beyond LPP minimum) can be cashed out. The mandatory part goes to a vested benefit account in Switzerland, payable only at reference age or for special cases (primary home purchase, self-employment). For workers definitively returning to Italy without future Swiss jobs, the 2nd pillar becomes a supplemental exportable future pension.",
      de:
        "Nur teilweise. FZG Art. 25f (SR 831.42) bestimmt, dass der obligatorische Teil der 2. Säule (BVG-Obligatorium) bei Wohnsitzwechsel in einen EU/EFTA-Staat mit Rentenversicherungspflicht nicht bar bezogen werden kann [Quelle: Fedlex FZG SR 831.42]. Der überobligatorische Teil (Übertrag über BVG-Minimum) kann bar bezogen werden. Obligatorischer Teil auf Freizügigkeitskonto, Bezug nur bei Referenzalter oder Spezialfällen (Wohneigentum, Selbständigkeit). Endgültig nach Italien zurückgekehrte Grenzgänger erhalten die 2. Säule als exportierbare Zusatzrente.",
      fr:
        "Seulement partiellement. La LFLP art. 25f (RS 831.42) dispose que la part « obligatoire » du 2e pilier (LPP obligatoire) ne peut être retirée en espèces en cas de transfert de résidence dans un État UE/AELE avec obligation d'assurance pension [source : Fedlex LFLP RS 831.42]. La part surobligatoire (excédent au-dessus du minimum LPP) peut être retirée. La part obligatoire va sur un compte de libre passage suisse, versable à l'âge de référence ou dans des cas particuliers (logement principal, indépendance). Pour un frontalier rentrant définitivement en Italie, le 2e pilier devient une rente future exportable.",
    },
    sources: [
      'https://www.fedlex.admin.ch/eli/cc/1994/2386_2386_2386/it',
      'https://www.bsv.admin.ch/it',
    ],
  },
  {
    id: 'avs-lpp-pilastro-3a-frontaliere',
    category: 'avs-lpp',
    question: {
      it: 'Un frontaliere può aprire un conto pilastro 3a?',
      en: 'Can a cross-border worker open a pillar 3a account?',
      de: 'Kann ein Grenzgänger ein Säule-3a-Konto eröffnen?',
      fr: 'Un frontalier peut-il ouvrir un compte pilier 3a ?',
    },
    answer: {
      it:
        "Sì, se hai un reddito da lavoro soggetto all'AVS ([OPP 3, art. 7](https://www.fedlex.admin.ch/eli/cc/1985/1778_1778_1778/it)). Con un secondo pilastro puoi versare fino a 7.258 franchi nel 2026 e 7.373 nel 2027; senza secondo pilastro fino al 20% del reddito da lavoro, al massimo 36.288 franchi nel 2026 e 36.864 nel 2027 ([UFAS](https://www.bsv.admin.ch/dam/it/sd-web/GZplHByBJoFc/Internet_Masszahlenarticles_25_26_i.pdf)). Versare nel pilastro 3a non riduce da solo l'imposta alla fonte. I frontalieri dell'Accordo non possono chiedere la tassazione ordinaria ulteriore. In Ticino possono però chiedere online, entro il 31 marzo dell'anno dopo, il ricalcolo dell'imposta per i versamenti al 3a e i riscatti del secondo pilastro, se almeno il 90% dei loro redditi è imponibile in Svizzera ([Cantone Ticino](https://www4.ti.ch/dfe/dc/dichiarazione/imposte-alla-fonte-1/richiesta-di-correzione-dellimposizione-alla-fonte)). Il risparmio non è garantito: l'aliquota si calcola su tutti i redditi, anche italiani. Prima di versare, verifica anche come è tassato il capitale in Italia quando lo ritiri.",
      en:
        "Yes, if you have earned income subject to OASI contributions ([OPP 3 art. 7, in Italian](https://www.fedlex.admin.ch/eli/cc/1985/1778_1778_1778/it)). If you have a second pillar you can pay in up to CHF 7,258 in 2026 and CHF 7,373 in 2027; without one, up to 20% of your earned income, with a maximum of CHF 36,288 in 2026 and CHF 36,864 in 2027 ([FSIO, in Italian](https://www.bsv.admin.ch/dam/it/sd-web/GZplHByBJoFc/Internet_Masszahlenarticles_25_26_i.pdf)). Paying into pillar 3a does not reduce tax at source by itself. Cross-border workers under the Agreement cannot request subsequent ordinary assessment. In Ticino, however, they can ask online, by 31 March of the following year, for a recalculation that takes account of 3a payments and second-pillar buy-ins, if at least 90% of their income is taxable in Switzerland ([Canton Ticino, in Italian](https://www4.ti.ch/dfe/dc/dichiarazione/imposte-alla-fonte-1/richiesta-di-correzione-dellimposizione-alla-fonte)). A saving is not guaranteed: the rate is based on all income, including income in Italy. Before you pay in, also check how Italy taxes the capital when you withdraw it.",
      de:
        "Ja, wenn du ein AHV-pflichtiges Erwerbseinkommen hast ([BVV 3, Art. 7](https://www.fedlex.admin.ch/eli/cc/1985/1778_1778_1778/de)). Mit einer zweiten Säule kannst du 2026 bis 7258 Franken und 2027 bis 7373 Franken einzahlen; ohne zweite Säule bis 20 % des Erwerbseinkommens, höchstens 36'288 Franken im Jahr 2026 und 36'864 Franken im Jahr 2027 ([BSV, italienisch](https://www.bsv.admin.ch/dam/it/sd-web/GZplHByBJoFc/Internet_Masszahlenarticles_25_26_i.pdf)). Einzahlungen in die Säule 3a senken die Quellensteuer nicht automatisch. Grenzgänger im Sinne des Abkommens können keine nachträgliche ordentliche Veranlagung beantragen. Im Tessin können sie aber bis zum 31. März des Folgejahres online eine Neuberechnung für 3a-Einzahlungen und Einkäufe in die zweite Säule verlangen, wenn mindestens 90 % ihrer Einkünfte in der Schweiz steuerbar sind ([Kanton Tessin, italienisch](https://www4.ti.ch/dfe/dc/dichiarazione/imposte-alla-fonte-1/richiesta-di-correzione-dellimposizione-alla-fonte)). Eine Ersparnis ist nicht garantiert: Der Steuersatz richtet sich nach allen Einkünften, auch nach den italienischen. Kläre vor der Einzahlung auch, wie Italien das Kapital beim Bezug besteuert.",
      fr:
        "Oui, si vous avez un revenu d'activité soumis à l'AVS ([OPP 3, art. 7](https://www.fedlex.admin.ch/eli/cc/1985/1778_1778_1778/fr)). Avec un deuxième pilier, vous pouvez verser jusqu'à 7 258 francs en 2026 et 7 373 francs en 2027 ; sans deuxième pilier, jusqu'à 20 % du revenu d'activité, au maximum 36 288 francs en 2026 et 36 864 francs en 2027 ([OFAS, en italien](https://www.bsv.admin.ch/dam/it/sd-web/GZplHByBJoFc/Internet_Masszahlenarticles_25_26_i.pdf)). Verser dans le pilier 3a ne réduit pas à lui seul l'impôt à la source. Les frontaliers au sens de l'Accord ne peuvent pas demander la taxation ordinaire ultérieure. Au Tessin, ils peuvent toutefois demander en ligne, jusqu'au 31 mars de l'année suivante, un nouveau calcul de l'impôt pour les versements 3a et les rachats dans le deuxième pilier, si au moins 90 % de leurs revenus sont imposables en Suisse ([Canton du Tessin, en italien](https://www4.ti.ch/dfe/dc/dichiarazione/imposte-alla-fonte-1/richiesta-di-correzione-dellimposizione-alla-fonte)). L'économie n'est pas garantie : le taux dépend de tous les revenus, y compris italiens. Avant de verser, vérifiez aussi comment l'Italie impose le capital au moment du retrait.",
    },
    sources: [
      'https://www.fedlex.admin.ch/eli/cc/1985/1778_1778_1778/it',
      'https://www4.ti.ch/dfe/dc/dichiarazione/imposte-alla-fonte-1/richiesta-di-correzione-dellimposizione-alla-fonte',
      'https://www.bsv.admin.ch/dam/it/sd-web/GZplHByBJoFc/Internet_Masszahlenarticles_25_26_i.pdf',
    ],
  },
  {
    id: 'avs-lpp-pensione-superstiti-vedova',
    category: 'avs-lpp',
    question: {
      it: 'La pensione di reversibilità AVS spetta anche al coniuge italiano di un frontaliere?',
      en: 'Is AVS survivor pension available to the Italian spouse of a cross-border worker?',
      de: 'Steht die AHV-Hinterlassenenrente auch dem italienischen Ehepartner eines Grenzgängers zu?',
      fr: 'La rente de survivants AVS est-elle due au conjoint italien d\'un frontalier ?',
    },
    titleShort: {
      it: 'La reversibilità AVS spetta al coniuge italiano del frontaliere?',
      en: 'Is the AVS survivor pension due to the Italian spouse?',
      de: 'Erhält der italienische Ehepartner die AHV-Hinterlassenenrente?',
      fr: 'La rente de survivants AVS est-elle due au conjoint italien ?',
    },
    answer: {
      it:
        "Sì. L'art. 23 LAVS riconosce la rendita vedovile al coniuge superstite se il defunto aveva almeno 1 anno di contributi AVS [fonte: Fedlex LAVS RS 831.10]. La rendita è pari all'80% della rendita di vecchiaia ipotetica. Per la vedova senza figli è richiesta un'età minima di 45 anni e almeno 5 anni di matrimonio. Per il vedovo dopo la votazione sentenza federale BGE 139 V 297 (parità di trattamento), il diritto sussiste fino a quando ha figli minori di 18 anni, con estensione normativa in discussione in Parlamento nel 2025. I figli ricevono la rendita di orfano (40% AVS). Le prestazioni sono esportabili in Italia via Reg. UE 883/2004 e pagate dalla Cassa svizzera di compensazione Ginevra.",
      en:
        "Yes. LAVS art. 23 grants a widow/widower pension to the surviving spouse if the deceased had at least 1 year of AVS contributions [source: Fedlex LAVS RS 831.10]. The pension is 80% of the hypothetical retirement pension. Widows without children need age 45+ and 5 years of marriage. For widowers, after Federal Court ruling BGE 139 V 297 (equal treatment), the right exists while minor children under 18 are present; legislative extension is in Parliament in 2025. Children receive the orphan pension (40% AVS). Benefits are exportable to Italy under EU Reg. 883/2004 and paid by the Swiss Compensation Office Geneva.",
      de:
        "Ja. AHVG Art. 23 gewährt dem überlebenden Ehegatten eine Hinterlassenenrente, sofern der Verstorbene mind. 1 Jahr AHV-Beiträge geleistet hat [Quelle: Fedlex AHVG SR 831.10]. Rente 80 % der hypothetischen Altersrente. Witwen ohne Kinder: Mindestalter 45 und 5 Jahre Ehe. Für Witwer nach BGE 139 V 297 (Gleichbehandlung) besteht Anspruch solange minderjährige Kinder unter 18 vorhanden sind; gesetzliche Ausdehnung 2025 im Parlament. Kinder erhalten die Waisenrente (40 % AHV). Export nach Italien gemäss EU-VO 883/2004, Auszahlung durch Schweizerische Ausgleichskasse Genf.",
      fr:
        "Oui. L'art. 23 LAVS accorde une rente au conjoint survivant si le défunt avait au moins 1 année de cotisations AVS [source : Fedlex LAVS RS 831.10]. Rente = 80 % de la rente de vieillesse hypothétique. Veuves sans enfants : âge 45+ et 5 ans de mariage. Veufs : après l'ATF 139 V 297 (égalité), droit tant qu'il y a des enfants mineurs ; extension législative en discussion en 2025. Les enfants reçoivent la rente d'orphelin (40 % AVS). Exportable en Italie via règl. UE 883/2004, versée par la Caisse suisse de compensation Genève.",
    },
    sources: [
      'https://www.fedlex.admin.ch/eli/cc/63/837_843_843/it',
      'https://www.zas.admin.ch/',
    ],
  },
  {
    id: 'avs-lpp-totalizzazione-periodi-italia',
    category: 'avs-lpp',
    question: {
      it: 'Come si totalizzano i periodi contributivi italiani e svizzeri?',
      en: 'How are Italian and Swiss contribution periods totalised?',
      de: 'Wie werden italienische und schweizerische Beitragszeiten totalisiert?',
      fr: 'Comment sont totalisées les périodes italiennes et suisses ?',
    },
    titleShort: {
      de: 'Wie totalisiert man italienische und Schweizer Beitragszeiten?',
    },
    answer: {
      it:
        "Il Regolamento UE 883/2004 e la Decisione nº H1 della Commissione UE prevedono la totalizzazione dei periodi ai fini del diritto alla pensione, senza «doppia» contabilizzazione [fonte: Eur-Lex reg. 883/2004]. In pratica: il frontaliere con 10 anni AVS e 8 anni INPS raggiunge il minimo di 15 anni per AVS e INPS separatamente. AVS paga pro-quota (10/43esimi di rendita completa); INPS paga pro-quota sulla base italiana (8 anni contributi). Le due rendite si sommano e insieme coprono la carriera. La domanda unica si presenta presso l'ente dello Stato di residenza (INPS), che inoltra alla Cassa svizzera di compensazione di Ginevra con formulario P1000. Tempo istruttoria medio: 6-12 mesi.",
      en:
        "EU Regulation 883/2004 and Commission Decision H1 provide for totalisation of periods for pension entitlement, without double counting [source: Eur-Lex reg. 883/2004]. In practice: a worker with 10 AVS years and 8 INPS years reaches the 15-year minimum for AVS and INPS separately. AVS pays pro-rata (10/43 of full pension); INPS pays pro-rata on Italian basis (8 years of contributions). The two pensions add up. The single claim is filed with the country-of-residence institution (INPS), which forwards it to the Swiss Compensation Office Geneva via form P1000. Average processing: 6-12 months.",
      de:
        "EU-VO 883/2004 und Beschluss H1 sehen Totalisierung der Versicherungszeiten für den Rentenanspruch ohne Doppelanrechnung vor [Quelle: Eur-Lex VO 883/2004]. Beispiel: 10 Jahre AHV und 8 Jahre INPS erreichen jeweils die 15 Jahre. AHV zahlt pro rata (10/43 Vollrente), INPS pro rata auf italienischer Basis (8 Jahre). Die Renten kumulieren. Einheitsantrag beim Wohnsitzträger (INPS), Weiterleitung an die Schweizerische Ausgleichskasse Genf mit Formular P1000. Bearbeitung 6-12 Monate.",
      fr:
        "Le règlement UE 883/2004 et la décision H1 prévoient la totalisation des périodes pour le droit à la pension, sans double comptage [source : Eur-Lex règl. 883/2004]. En pratique : 10 ans AVS + 8 ans INPS atteignent les 15 ans pour AVS et INPS séparément. AVS paie pro rata (10/43 de la pension complète), INPS pro rata sur base italienne (8 ans). Les deux rentes se cumulent. Demande unique auprès de l'institution du pays de résidence (INPS) qui transmet à la Caisse suisse de compensation Genève (formulaire P1000). Traitement 6-12 mois.",
    },
    sources: [
      'https://eur-lex.europa.eu/legal-content/IT/TXT/?uri=CELEX%3A32004R0883',
      'https://www.zas.admin.ch/it',
    ],
  },
  {
    id: 'avs-lpp-contributi-volontari',
    category: 'avs-lpp',
    question: {
      it: 'Posso versare contributi AVS volontari dall\'Italia?',
      en: 'Can I pay voluntary AVS contributions from Italy?',
      de: 'Kann ich aus Italien freiwillige AHV-Beiträge leisten?',
      fr: 'Puis-je verser des cotisations AVS volontaires depuis l\'Italie ?',
    },
    answer: {
      it:
        "Dal 2001 l'AVS volontaria è limitata ai cittadini svizzeri e UE/AELS residenti FUORI dall'UE/AELS (art. 2 LAVS) [fonte: Fedlex LAVS RS 831.10]. Il frontaliere residente in Italia NON può quindi versare contributi volontari AVS: durante i periodi senza attività svizzera (disoccupazione, congedo) deve versare contributi in Italia (INPS Gestione Separata o Artigiani/Commercianti). Una eccezione: i contributi AVS per persone non attive residenti in Svizzera (mariti, casalinghi a 18-65 anni) restano obbligatori ma sono rilevanti solo per titolari di permesso B/C. Chi ha lacune contributive può ricorrere alla totalizzazione dei periodi italiani tramite formulario U1/E205, ottenendo la pensione pro-rata senza dover versare volontariamente.",
      en:
        "Since 2001 voluntary AVS is restricted to Swiss and EU/EFTA citizens residing OUTSIDE EU/EFTA (LAVS art. 2) [source: Fedlex LAVS RS 831.10]. A cross-border worker residing in Italy CANNOT pay voluntary AVS; during inactive periods (unemployment, leave) they must pay in Italy (INPS Gestione Separata or Artigiani/Commercianti). An exception: AVS for non-active Swiss residents (18-65, housewives) remains mandatory but only relevant for B/C permit holders. Gaps can be closed via period totalisation using form U1/E205, earning a pro-rata pension without voluntary payments.",
      de:
        "Seit 2001 ist die freiwillige AHV auf Schweizer und EU/EFTA-Bürger mit Wohnsitz AUSSERHALB EU/EFTA beschränkt (AHVG Art. 2) [Quelle: Fedlex AHVG SR 831.10]. Grenzgänger mit Wohnsitz Italien können KEINE freiwilligen Beiträge leisten; bei Erwerbsunterbruch zahlen sie in Italien (INPS Gestione Separata oder Artigiani/Commercianti). Ausnahme: AHV für nicht erwerbstätige Schweizer Einwohner (18-65, Hausmänner/-frauen) bleibt obligatorisch, aber nur für B/C-Inhaber relevant. Lücken über Totalisierung mit U1/E205, keine freiwilligen Beiträge nötig.",
      fr:
        "Depuis 2001 l'AVS volontaire est réservée aux citoyens suisses et UE/AELE résidant HORS UE/AELE (LAVS art. 2) [source : Fedlex LAVS RS 831.10]. Le frontalier résident en Italie NE peut PAS cotiser volontairement ; en cas d'interruption il cotise en Italie (INPS Gestione Separata ou Artigiani/Commercianti). Exception : l'AVS pour non-actifs résidant en Suisse (18-65 ans, au foyer) reste obligatoire mais ne concerne que les titulaires B/C. Les lacunes se comblent par la totalisation des périodes italiennes avec le formulaire U1/E205, pension pro-rata sans versements volontaires.",
    },
    sources: [
      'https://www.fedlex.admin.ch/eli/cc/63/837_843_843/it',
    ],
  },
  {
    id: 'avs-lpp-deduzione-coordinamento',
    category: 'avs-lpp',
    question: {
      it: 'Che cos\'è la deduzione di coordinamento LPP e come influisce sul salario?',
      en: 'What is the LPP coordination deduction and how does it affect salary?',
      de: 'Was ist der BVG-Koordinationsabzug und wie wirkt er sich auf den Lohn aus?',
      fr: 'Qu\'est-ce que la déduction de coordination LPP et son impact sur le salaire ?',
    },
    titleShort: {
      it: 'Deduzione di coordinamento LPP: come incide sul salario?',
      en: 'LPP coordination deduction: how does it affect your salary?',
      de: 'BVG-Koordinationsabzug: wie wirkt er sich auf den Lohn aus?',
      fr: 'Déduction de coordination LPP : quel impact sur le salaire ?',
    },
    answer: {
      it:
        "La «deduzione di coordinamento» è la quota di salario già coperta dall'AVS che non entra nel calcolo LPP (art. 8 LPP) [fonte: Fedlex LPP RS 831.40]. Nel 2025 la deduzione è CHF 26.460, ossia 7/8 della rendita AVS massima (CHF 30.240); il salario LPP coordinato è quindi il salario annuo meno CHF 26.460, entro i limiti previsti. La riforma LPP sottoposta a votazione il 22 settembre 2024 è stata respinta: la deduzione proporzionale al 20% e il minimo di CHF 7.980 erano misure del progetto, non regole entrate in vigore nel 2026 [fonte: UFAS, riforma LPP respinta il 22/09/2024]. Per i valori applicabili, consultare le cifre di riferimento UFAS 2025-2026.",
      en:
        "The «coordination deduction» is the salary portion already covered by AVS and excluded from the LPP calculation (LPP art. 8) [source: Fedlex LPP SR 831.40]. In 2025 it was CHF 26,460, i.e. 7/8 of the maximum AVS pension (CHF 30,240); the coordinated LPP salary is therefore the annual salary less CHF 26,460 within the statutory limits. The LPP reform put to a vote on 22 September 2024 was rejected: the 20% proportional deduction and CHF 7,980 floor were proposal measures, not rules that entered into force in 2026 [source: FSIO, LPP reform rejected on 22/09/2024]. For current amounts, consult the FSIO 2025-2026 reference figures.",
      de:
        "Der «Koordinationsabzug» ist der bereits AHV-gedeckte Lohnteil, der bei der BVG-Berechnung nicht berücksichtigt wird (BVG Art. 8) [Quelle: Fedlex BVG SR 831.40]. 2025 betrug er CHF 26'460, also 7/8 der maximalen AHV-Rente (CHF 30'240); der koordinierte BVG-Lohn ist der Jahreslohn abzüglich CHF 26'460 innerhalb der gesetzlichen Grenzen. Die am 22. September 2024 zur Abstimmung gebrachte BVG-Reform wurde abgelehnt: Der proportionale Abzug von 20 % und das Minimum von CHF 7'980 waren Vorschläge und traten 2026 nicht in Kraft [Quelle: BSV, BVG-Reform am 22.09.2024 abgelehnt]. Für aktuelle Beträge sind die BSV-Richtwerte 2025-2026 maßgeblich.",
      fr:
        "La « déduction de coordination » est la part du salaire déjà couverte par l'AVS, exclue du calcul LPP (art. 8 LPP) [source : Fedlex LPP RS 831.40]. En 2025, elle était de CHF 26 460, soit 7/8 de la rente AVS maximale (CHF 30 240) ; le salaire LPP coordonné correspond donc au salaire annuel moins CHF 26 460, dans les limites légales. La réforme LPP soumise au vote le 22 septembre 2024 a été rejetée : la déduction proportionnelle de 20 % et le minimum de CHF 7 980 étaient des mesures du projet, et non des règles entrées en vigueur en 2026 [source : OFAS, réforme LPP rejetée le 22/09/2024]. Pour les montants actuels, consulter les chiffres de référence OFAS 2025-2026.",
    },
    sources: [
      'https://www.fedlex.admin.ch/eli/cc/1983/797_797_797/it',
      'https://www.bsv.admin.ch/it/riforma-lpp-2024',
    ],
  },
  {
    id: 'avs-lpp-calcolo-rendita-aliquote',
    category: 'avs-lpp',
    question: {
      it: 'Come si calcola la rendita AVS per un frontaliere con 30 anni di contributi in Svizzera?',
      en: 'How is the AVS pension computed for a cross-border worker with 30 years of Swiss contributions?',
      de: 'Wie wird die AHV-Rente bei 30 Jahren schweizerischer Beitragszeit berechnet?',
      fr: 'Comment calcule-t-on la rente AVS avec 30 ans de cotisations suisses ?',
    },
    titleShort: {
      it: 'Come si calcola la rendita AVS con 30 anni di contributi?',
      en: 'How is the AVS pension calculated after 30 years in Switzerland?',
      de: 'Wie wird die AHV-Rente bei 30 Beitragsjahren berechnet?',
      fr: 'Comment calcule-t-on la rente AVS avec 30 ans de cotisations ?',
    },
    answer: {
      it:
        "La formula LAVS usa la «rendita parziale pro-rata» (art. 38 LAVS) [fonte: Fedlex LAVS RS 831.10]. Con 30 anni su 44 di carriera teorica (1964-2008 o simile), il beneficiario riceve 30/44 = 68,2% della rendita piena corrispondente al reddito medio annuo. Nel 2025 la rendita piena max è CHF 30.240 e la min CHF 15.120. Esempio: salario medio annuo CHF 75.000 dà una rendita AVS piena di circa CHF 26.800; a 30/44 sono CHF 18.300/anno. Si somma la rendita INPS pro-rata in base ai periodi italiani. L'ESTRATTO CONTO individuale (Ecinfo) è consultabile su ahv-iv.ch e mostra anni e stipendi contabilizzati. Lacune inferiori a 1 anno sono colmate dagli «anni di gioventù» (16-20).",
      en:
        "The LAVS formula uses the pro-rata partial pension (LAVS art. 38) [source: Fedlex LAVS RS 831.10]. With 30 years out of 44 theoretical (1964-2008 or equivalent), the beneficiary gets 30/44 = 68.2% of the full pension for the average income. In 2025 max full pension is CHF 30,240 and min CHF 15,120. Example: average salary CHF 75,000 gives full AVS about CHF 26,800; at 30/44 it is CHF 18,300/year. Add the INPS pro-rata pension on Italian periods. The individual ESTRATTO CONTO (Ecinfo) is available on ahv-iv.ch showing years and income. Gaps under 1 year are filled by «youth years» (16-20).",
      de:
        "Die AHV-Formel nutzt die pro-rata-Teilrente (AHVG Art. 38) [Quelle: Fedlex AHVG SR 831.10]. Bei 30 von 44 theoretischen Jahren (1964-2008 o. ä.): 30/44 = 68,2 % der Vollrente zum Durchschnittseinkommen. 2025: max. Vollrente CHF 30'240, min. CHF 15'120. Beispiel: Durchschnittslohn CHF 75'000 ergibt AHV-Vollrente ~CHF 26'800; 30/44 sind CHF 18'300/Jahr. Plus INPS-pro-rata für italienische Perioden. Individueller Kontoauszug (Ecinfo) auf ahv-iv.ch. Lücken unter 1 Jahr werden durch «Jugendjahre» (16-20) gefüllt.",
      fr:
        "La formule LAVS utilise la rente partielle pro-rata (LAVS art. 38) [source : Fedlex LAVS RS 831.10]. Pour 30 ans sur 44 théoriques (1964-2008 ou équivalent) : 30/44 = 68,2 % de la rente complète au revenu moyen. En 2025 rente max CHF 30 240, min CHF 15 120. Exemple : salaire moyen CHF 75 000 donne AVS complète ~CHF 26 800 ; 30/44 = CHF 18 300/an. Ajouter la rente INPS pro-rata sur les périodes italiennes. Extrait individuel (Ecinfo) sur ahv-iv.ch montrant années et salaires. Lacunes <1 an comblées par les « années de jeunesse » (16-20).",
    },
    sources: [
      'https://www.fedlex.admin.ch/eli/cc/63/837_843_843/it',
      'https://www.ahv-iv.ch/p/1.01.i',
    ],
  },
  {
    id: 'avs-lpp-lacune-contributive',
    category: 'avs-lpp',
    question: {
      it: 'Come verifico se ho lacune AVS e come le colmo?',
      en: 'How do I check AVS contribution gaps and fill them?',
      de: 'Wie prüfe ich AHV-Lücken und wie fülle ich sie?',
      fr: 'Comment vérifier les lacunes AVS et comment les combler ?',
    },
    answer: {
      it:
        "Si richiede l'«estratto conto individuale» (CK/CI) alla Cassa svizzera di compensazione (Ginevra) tramite formulario 318.180, oppure online su ahv-iv.ch con AVS13. L'estratto mostra anni, mesi e importi contabilizzati dal 1948 [fonte: UFAS Memento 1.02]. Lacune fino a 3 anni possono essere colmate versando contributi retroattivi entro 5 anni dall'inizio del rapporto (art. 16 OAVS) [fonte: Fedlex OAVS RS 831.101]. Lacune oltre 3 anni non sono recuperabili ma possono essere compensate da «anni di gioventù» (tra 17 e 20) o da periodi italiani tramite totalizzazione (Reg. 883/2004). Il coniuge che non lavora ma risiede in Svizzera può versare contributi come persona non attiva (min. CHF 530/anno, 2025).",
      en:
        "Request the individual contribution statement (CK/CI) from the Swiss Compensation Office (Geneva) via form 318.180, or online on ahv-iv.ch with AVS13. The statement shows years, months and amounts since 1948 [source: UFAS Memento 1.02]. Gaps up to 3 years can be backfilled with retroactive contributions within 5 years of job start (OAVS art. 16) [source: Fedlex OAVS RS 831.101]. Gaps over 3 years are unrecoverable but may be offset by «youth years» (17-20) or Italian periods via totalisation (Reg. 883/2004). A non-working spouse resident in Switzerland can pay contributions as non-active (min. CHF 530/year, 2025).",
      de:
        "Individueller Kontoauszug (IK) bei der Schweizerischen Ausgleichskasse Genf mit Formular 318.180 oder online auf ahv-iv.ch mit AHV13. Anzeigt Jahre, Monate und Beträge seit 1948 [Quelle: BSV Merkblatt 1.02]. Lücken bis 3 Jahre mit rückwirkenden Beiträgen innerhalb 5 Jahren nach Stellenantritt schliessbar (AHVV Art. 16) [Quelle: Fedlex AHVV SR 831.101]. Lücken über 3 Jahre nicht mehr einzahlbar, aber durch «Jugendjahre» (17-20) oder italienische Perioden via Totalisierung (VO 883/2004) kompensierbar. Nichterwerbstätige Ehepartner in der Schweiz zahlen Beiträge (min. CHF 530/Jahr 2025).",
      fr:
        "Demander l'extrait de compte individuel (CI) à la Caisse suisse de compensation Genève via formulaire 318.180 ou en ligne sur ahv-iv.ch (AVS13). Il indique années, mois et montants depuis 1948 [source : OFAS mémento 1.02]. Lacunes jusqu'à 3 ans : cotisations rétroactives sous 5 ans (RAVS art. 16) [source : Fedlex RAVS RS 831.101]. Lacunes de plus de 3 ans non rachetables mais compensables par « années de jeunesse » (17-20) ou périodes italiennes via totalisation (règl. 883/2004). Le conjoint non-actif résidant en Suisse cotise comme non-actif (min. CHF 530/an 2025).",
    },
    sources: [
      'https://www.zas.admin.ch/',
      'https://www.ahv-iv.ch/p/1.02.i',
    ],
  },
];

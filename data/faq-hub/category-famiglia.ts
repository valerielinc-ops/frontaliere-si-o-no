import type { FaqHubEntry } from './types';

/**
 * FAQ hub — category "famiglia" (AE-5, 10/100).
 *
 * Scope: assegni familiari (Swiss vs IT), maternità 14 settimane,
 * figli IT vs CH, ricongiungimento G permit, congedo paternità.
 */
export const FAQ_famiglia: ReadonlyArray<FaqHubEntry> = [
  {
    id: 'famiglia-assegni-familiari-lafam',
    category: 'famiglia',
    question: {
      it: 'Come funzionano gli assegni familiari LAFam per i frontalieri?',
      en: 'How do LAFam family allowances work for cross-border workers?',
      de: 'Wie funktionieren die FamZG-Familienzulagen für Grenzgänger?',
      fr: 'Comment fonctionnent les allocations familiales LAFam pour frontaliers ?',
    },
    titleShort: {
      fr: 'Allocations familiales LAFam du frontalier : comment ça marche ?',
    },
    answer: {
      it:
        "La LAFam (RS 836.2) prevede assegni familiari per ogni lavoratore soggetto ad AVS [fonte: Fedlex LAFam RS 836.2]. In Ticino, nel 2026 e nel 2027, sono CHF 215 al mese per figlio fino a 16 anni (fino a 20 se è incapace al guadagno) e CHF 268 per un figlio in formazione postobbligatoria, dall'inizio della formazione ma al più presto dal mese in cui compie 15 anni (se a 16 anni compiuti è ancora nella scuola dell'obbligo, dal mese successivo), fino al termine della formazione e al più tardi ai 25 anni [fonti: art. 3 LAFam; UFAS, tabella degli importi 2027]. Il frontaliere ha diritto agli assegni svizzeri anche per i figli residenti in Italia (art. 67 del Regolamento UE 883/2004). Se l'altro genitore lavora in Italia, la priorità è italiana e la Svizzera versa l'integrazione differenziale, cioè la parte del proprio assegno che supera quello italiano (art. 68). In quel caso INPS paga l'Assegno Unico e la cassa di compensazione per assegni familiari svizzera versa la differenza. Il frontaliere deve fornire al datore e alla cassa CH il certificato di famiglia aggiornato + attestato INPS sull'importo dell'Assegno Unico.",
      en:
        "LAFam (RS 836.2) provides family allowances for every AVS-subject worker [source: Fedlex LAFam RS 836.2]. In Ticino, in 2026 and 2027, they are CHF 215 a month per child up to 16 (up to 20 if unable to earn a living) and CHF 268 for a child in post-compulsory training, from the start of the training but no earlier than the month of the 15th birthday (if the child is still in compulsory school after turning 16, from the following month), until the training ends and at the latest up to 25 [sources: Art. 3 LAFam; FSIO, table of amounts 2027]. A cross-border worker is entitled to the Swiss allowances for children living in Italy too (art. 67 of EU Reg. 883/2004). If the other parent works in Italy, Italy has priority and Switzerland pays the differential supplement, that is the part of its own allowance that exceeds the Italian one (art. 68). In that case INPS pays the Universal Allowance and the Swiss family allowance compensation office pays the difference. The worker must provide the employer and the CH office with an up-to-date family certificate + INPS statement of the allowance amount.",
      de:
        "FamZG (SR 836.2) sieht Familienzulagen für jeden AHV-pflichtigen Arbeitnehmer vor [Quelle: Fedlex FamZG SR 836.2]. Im Tessin sind es 2026 und 2027 CHF 215 pro Monat und Kind bis 16 Jahre (bis 20 bei Erwerbsunfähigkeit) und CHF 268 für ein Kind in nachobligatorischer Ausbildung, ab Ausbildungsbeginn, frühestens aber ab dem Monat des 15. Geburtstags (besucht das Kind nach Vollendung des 16. Altersjahrs noch die obligatorische Schule, ab dem folgenden Monat), bis zum Abschluss der Ausbildung und längstens bis 25 Jahre [Quellen: Art. 3 FamZG; BSV, Tabelle der Ansätze 2027]. Der Grenzgänger hat auch für Kinder mit Wohnsitz in Italien Anspruch auf die Schweizer Zulagen (Art. 67 der EU-VO 883/2004). Arbeitet der andere Elternteil in Italien, hat Italien Vorrang und die Schweiz zahlt den Unterschiedsbetrag, also den Teil ihrer Zulage, der die italienische übersteigt (Art. 68). Dann zahlt das INPS den Assegno Unico und die Schweizer Familienausgleichskasse die Differenz. Arbeitnehmer muss Familienbescheinigung und INPS-Auszug einreichen.",
      fr:
        "La LAFam (RS 836.2) prévoit des allocations pour tout travailleur soumis à l'AVS [source : Fedlex LAFam RS 836.2]. Au Tessin, en 2026 et en 2027, elles sont de CHF 215 par mois et par enfant jusqu'à 16 ans (jusqu'à 20 ans en cas d'incapacité de gain) et de CHF 268 pour un enfant en formation postobligatoire, dès le début de la formation mais au plus tôt dès le mois des 15 ans (si l'enfant accomplit encore sa scolarité obligatoire après 16 ans, dès le mois suivant), jusqu'à la fin de la formation et au plus tard jusqu'à 25 ans [sources : art. 3 LAFam ; OFAS, tableau des montants 2027]. Le frontalier a droit aux allocations suisses aussi pour les enfants qui vivent en Italie (art. 67 du règlement UE 883/2004). Si l'autre parent travaille en Italie, l'Italie est prioritaire et la Suisse verse le complément différentiel, soit la part de sa propre allocation qui dépasse l'allocation italienne (art. 68). Dans ce cas, l'INPS verse l'Assegno Unico et la caisse suisse d'allocations familiales paie la différence. Le frontalier fournit l'attestation de famille et le relevé INPS.",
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
          it: 'Assegni familiari frontalieri',
          en: 'Cross-border family allowances',
          de: 'Grenzgänger-Familienzulagen',
          fr: 'Allocations familiales frontaliers',
        },
      },
    ],
    sources: [
      'https://www.fedlex.admin.ch/eli/cc/2008/51/it',
      'https://www.bsv.admin.ch/dam/de/sd-web/eTEJAvQCrcOa/Ans%C3%A4tze%20FamZ-Montants%20AFam-2027.pdf',
      'https://eur-lex.europa.eu/legal-content/IT/TXT/?uri=CELEX%3A32004R0883',
    ],
  },
  {
    id: 'famiglia-assegno-unico-universale-inps',
    category: 'famiglia',
    question: {
      it: 'Come si richiede l\'Assegno Unico Universale in Italia da frontaliere?',
      en: 'How do I apply for the Italian Universal Child Allowance as a cross-border worker?',
      de: 'Wie beantrage ich den italienischen Assegno Unico als Grenzgänger?',
      fr: 'Comment demander l\'Assegno Unico italien en tant que frontalier ?',
    },
    titleShort: {
      it: 'Come richiedere l\'Assegno Unico Universale da frontaliere?',
      en: 'How to apply for the Italian Universal Child Allowance (AUU)?',
    },
    answer: {
      it:
        "L'Assegno Unico Universale (AUU) è stato istituito dal dlgs 230/2021 [fonte: Normattiva, dlgs 230/2021]. Si chiede sul sito INPS; una domanda accolta vale anche per gli anni successivi. Importi 2026: per ogni figlio minorenne da EUR 58,30 a EUR 203,80 al mese secondo l'ISEE (massimo fino a 17.468,51 € di ISEE, minimo da 46.582,71 € o senza ISEE); per i figli da 18 a 20 anni che hanno i requisiti di legge da EUR 29,10 a EUR 99,10; in alcuni casi si aggiungono maggiorazioni ([INPS, circolare n. 7 del 30 gennaio 2026, allegato 1](https://www.inps.it/content/dam/inps-site/it/scorporati/circolari-e-messaggi/2026/01/Circolare_15152/Allegati/16549_Circolare-numero-7-del-30-01-2026_Allegato-n-1.pdf)). Con la DSU presentata entro il 30 giugno spettano gli arretrati da marzo. Per il frontaliere conta chi paga per primo: se l'altro genitore lavora in Italia, dove vivono i figli, paga prima l'Italia e la Svizzera versa l'eventuale differenza; se l'altro genitore non lavora, di regola paga prima la Svizzera e l'Italia versa l'eventuale differenza ([Reg. CE 883/2004, art. 68](https://eur-lex.europa.eu/legal-content/IT/TXT/?uri=CELEX%3A32004R0883)). L'AUU non è tassato IRPEF.",
      en:
        "The Universal Child Allowance (AUU) was created by dlgs 230/2021 [source: Normattiva, dlgs 230/2021]. You apply on the INPS website; an accepted application also covers the following years. Amounts for 2026: for each minor child from EUR 58.30 to EUR 203.80 a month depending on the ISEE (maximum up to an ISEE of €17,468.51, minimum from €46,582.71 or with no ISEE); for children aged 18 to 20 who meet the legal conditions from EUR 29.10 to EUR 99.10; supplements apply in some cases ([INPS circular no. 7 of 30 January 2026, annex 1, in Italian](https://www.inps.it/content/dam/inps-site/it/scorporati/circolari-e-messaggi/2026/01/Circolare_15152/Allegati/16549_Circolare-numero-7-del-30-01-2026_Allegato-n-1.pdf)). If the DSU is filed by 30 June, arrears are paid from March. For a cross-border worker what matters is who pays first: if the other parent works in Italy, where the children live, Italy pays first and Switzerland pays any difference; if the other parent does not work, Switzerland as a rule pays first and Italy pays any difference ([Reg. EC 883/2004, art. 68](https://eur-lex.europa.eu/legal-content/IT/TXT/?uri=CELEX%3A32004R0883)). The AUU is not subject to IRPEF.",
      de:
        "Der Assegno Unico Universale (AUU) wurde durch GD 230/2021 eingeführt [Quelle: Normattiva, GD 230/2021]. Der Antrag erfolgt auf der INPS-Website; ein bewilligter Antrag gilt auch für die Folgejahre. Beträge 2026: je minderjähriges Kind 58,30 € bis 203,80 € pro Monat nach ISEE (Höchstbetrag bis 17 468,51 € ISEE, Mindestbetrag ab 46 582,71 € oder ohne ISEE); für Kinder von 18 bis 20 Jahren, die die gesetzlichen Voraussetzungen erfüllen, 29,10 € bis 99,10 €; in bestimmten Fällen kommen Zuschläge hinzu ([INPS, Rundschreiben Nr. 7 vom 30. Januar 2026, Anhang 1, italienisch](https://www.inps.it/content/dam/inps-site/it/scorporati/circolari-e-messaggi/2026/01/Circolare_15152/Allegati/16549_Circolare-numero-7-del-30-01-2026_Allegato-n-1.pdf)). Wird die DSU bis 30. Juni eingereicht, werden die Beträge ab März nachgezahlt. Für Grenzgänger zählt, wer zuerst zahlt: Arbeitet der andere Elternteil in Italien, wo die Kinder wohnen, zahlt zuerst Italien und die Schweiz eine allfällige Differenz; arbeitet der andere Elternteil nicht, zahlt in der Regel zuerst die Schweiz und Italien eine allfällige Differenz ([Verordnung (EG) 883/2004, Art. 68](https://eur-lex.europa.eu/legal-content/IT/TXT/?uri=CELEX%3A32004R0883)). Der AUU unterliegt nicht der IRPEF.",
      fr:
        "L'Assegno Unico Universale (AUU) a été instauré par le décret 230/2021 [source : Normattiva, décret 230/2021]. La demande se fait sur le site de l'INPS ; une demande acceptée vaut aussi pour les années suivantes. Montants 2026 : par enfant mineur, de 58,30 € à 203,80 € par mois selon l'ISEE (maximum jusqu'à 17 468,51 € d'ISEE, minimum dès 46 582,71 € ou sans ISEE) ; pour les enfants de 18 à 20 ans qui remplissent les conditions légales, de 29,10 € à 99,10 € ; des majorations s'ajoutent dans certains cas ([INPS, circulaire n° 7 du 30 janvier 2026, annexe 1, en italien](https://www.inps.it/content/dam/inps-site/it/scorporati/circolari-e-messaggi/2026/01/Circolare_15152/Allegati/16549_Circolare-numero-7-del-30-01-2026_Allegato-n-1.pdf)). Si la DSU est déposée avant le 30 juin, les arriérés sont versés depuis mars. Pour un frontalier, ce qui compte est qui paie en premier : si l'autre parent travaille en Italie, où vivent les enfants, l'Italie paie d'abord et la Suisse verse l'éventuelle différence ; si l'autre parent ne travaille pas, la Suisse paie en règle générale d'abord et l'Italie verse l'éventuelle différence ([Règl. CE 883/2004, art. 68](https://eur-lex.europa.eu/legal-content/IT/TXT/?uri=CELEX%3A32004R0883)). L'AUU n'est pas soumis à l'IRPEF.",
    },
    sources: [
      'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.legislativo:2021-12-21;230',
      'https://www.inps.it/content/dam/inps-site/it/scorporati/circolari-e-messaggi/2026/01/Circolare_15152/Allegati/16549_Circolare-numero-7-del-30-01-2026_Allegato-n-1.pdf',
      'https://eur-lex.europa.eu/legal-content/IT/TXT/?uri=CELEX%3A32004R0883',
    ],
  },
  {
    id: 'famiglia-maternita-congedo-ch-vs-it',
    category: 'famiglia',
    question: {
      it: 'Come funziona il congedo di maternità per una frontaliera?',
      en: 'How does maternity leave work for a cross-border worker?',
      de: 'Wie funktioniert der Mutterschaftsurlaub für Grenzgängerinnen?',
      fr: 'Comment fonctionne le congé de maternité pour une frontalière ?',
    },
    answer: {
      it:
        "In Svizzera l'IPG (LIPG RS 834.1) prevede 14 settimane di congedo retribuite all'80% del salario, max CHF 220/giorno (2025), attivabili tramite la Cassa di compensazione AVS [fonte: Fedlex LIPG RS 834.1]. La frontaliera lavoratrice svizzera ha pieno diritto come le residenti. Domanda con formulario 311.380 entro 5 anni dal parto, allegando certificato medico e Lohnausweis. In Italia parallelamente, il congedo obbligatorio è 5 mesi (2 pre + 3 post), retribuzione 80% dall'INPS (art. 16 dlgs 151/2001). Il principio di non-cumulo del Regolamento UE 883/2004 art. 10 impedisce di riscuotere due prestazioni per lo stesso evento: si riceve la svizzera e INPS integra eventualmente la parte residua. Il posto di lavoro svizzero è protetto (CO art. 336c). Allattamento: pausa 30-90 min giornalieri retribuiti fino al 1° anno.",
      en:
        "In Switzerland APG (LAPG RS 834.1) provides 14 weeks of paid leave at 80% of salary, max CHF 220/day (2025), via the AVS compensation office [source: Fedlex LAPG RS 834.1]. A cross-border worker employed in Switzerland has full rights like residents. Apply with form 311.380 within 5 years of birth, attaching medical certificate and Lohnausweis. In Italy mandatory leave is 5 months (2 pre + 3 post) paid at 80% by INPS (dlgs 151/2001 art. 16). The non-cumulation principle of EU Reg. 883/2004 art. 10 prevents double benefits for the same event: Swiss benefit is paid first, INPS tops up any residual. Swiss job is protected (CO art. 336c). Breastfeeding: 30-90 min paid daily break to age 1.",
      de:
        "In der Schweiz sieht EOG (SR 834.1) 14 Wochen bezahlten Mutterschaftsurlaub zu 80 % des Lohns, max. CHF 220/Tag (2025), via AHV-Ausgleichskasse vor [Quelle: Fedlex EOG SR 834.1]. In der CH beschäftigte Grenzgängerin voll anspruchsberechtigt. Antrag Formular 311.380 innert 5 Jahren mit Arztzeugnis und Lohnausweis. In Italien 5 Monate Pflicht (2 vor + 3 nach) zu 80 % INPS (GD 151/2001 Art. 16). EU-VO 883/2004 Art. 10 verbietet Kumulierung: CH-Leistung zuerst, INPS ergänzt Rest. Stelle geschützt (OR Art. 336c). Stillen: 30-90 Min. bezahlter Pausen bis Alter 1.",
      fr:
        "En Suisse l'APG (LAPG RS 834.1) prévoit 14 semaines de congé à 80 % du salaire, max CHF 220/jour (2025), via la caisse AVS [source : Fedlex LAPG RS 834.1]. La frontalière employée en Suisse a droit plein comme les résidentes. Demande formulaire 311.380 dans les 5 ans après la naissance avec certificat médical et Lohnausweis. En Italie le congé obligatoire est de 5 mois (2 avant + 3 après) à 80 % INPS (décret 151/2001 art. 16). Le règlement UE 883/2004 art. 10 interdit le cumul : prestation CH d'abord, INPS complète le reliquat. Poste protégé (CO art. 336c). Allaitement : 30-90 min de pause payée jusqu'à 1 an.",
    },
    sources: [
      'https://www.fedlex.admin.ch/eli/cc/2005/187/it',
      'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.legislativo:2001-03-26;151',
    ],
  },
  {
    id: 'famiglia-paternita-congedo',
    category: 'famiglia',
    question: {
      it: 'Esiste il congedo di paternità in Svizzera per i frontalieri?',
      en: 'Is there a paternity leave in Switzerland for cross-border workers?',
      de: 'Gibt es einen Vaterschaftsurlaub in der Schweiz für Grenzgänger?',
      fr: 'Existe-t-il un congé paternité en Suisse pour les frontaliers ?',
    },
    titleShort: {
      en: 'Is there paternity leave in Switzerland for cross-border workers?',
    },
    answer: {
      it:
        "Sì. Dal 1° gennaio 2021 la LIPG (art. 16i-16j) prevede 2 settimane (10 giorni lavorativi) di congedo di paternità retribuito all'80% max CHF 220/giorno, da fruire entro 6 mesi dal parto [fonte: Fedlex LIPG RS 834.1]. Domanda con formulario 318.750 alla cassa di compensazione AVS. Il frontaliere padre lavoratore in Svizzera ha pieno diritto. In Italia il congedo padre è 10 giorni obbligatori retribuiti al 100% INPS (L. 234/2021), utilizzabili entro 5 mesi dalla nascita. L'EU Reg. 883/2004 consente all'uomo frontaliere di cumulare entrambi i congedi perché sono prestazioni distinte nei due Paesi, ma con tetto del salario effettivo. Alcuni CCL svizzeri prevedono congedi più generosi (es. UBS 20 giorni, Swisscom 4 settimane).",
      en:
        "Yes. Since 1 January 2021 LAPG (art. 16i-16j) provides 2 weeks (10 working days) of paternity leave paid at 80% max CHF 220/day, to be used within 6 months of birth [source: Fedlex LAPG RS 834.1]. Apply on form 318.750 with the AVS compensation office. A father cross-border worker employed in Switzerland has full rights. In Italy, paternity leave is 10 mandatory days paid 100% INPS (Law 234/2021), usable within 5 months. EU Reg. 883/2004 lets the male cross-border worker combine both leaves because they are distinct in the two countries, but capped at actual salary. Some Swiss CLAs are more generous (UBS 20 days, Swisscom 4 weeks).",
      de:
        "Ja. Seit 01.01.2021 sieht das EOG (Art. 16i-16j) 2 Wochen (10 Arbeitstage) Vaterschaftsurlaub zu 80 %, max. CHF 220/Tag vor, innerhalb 6 Monaten nach Geburt beziehbar [Quelle: Fedlex EOG SR 834.1]. Antrag Formular 318.750 bei AHV-Ausgleichskasse. Vater als Grenzgänger in CH voll anspruchsberechtigt. In Italien 10 Pflichttage zu 100 % INPS (Gesetz 234/2021), in 5 Monaten nutzbar. EU-VO 883/2004 erlaubt Kombination beider Urlaube als verschiedene Leistungen, begrenzt auf den tatsächlichen Lohn. GAV können mehr gewähren (UBS 20 Tage, Swisscom 4 Wochen).",
      fr:
        "Oui. Depuis le 01.01.2021, l'APG (art. 16i-16j) prévoit 2 semaines (10 jours ouvrables) de congé paternité à 80 %, max CHF 220/jour, à prendre dans les 6 mois suivant la naissance [source : Fedlex LAPG RS 834.1]. Demande formulaire 318.750 à la caisse AVS. Père frontalier employé en Suisse : droit plein. En Italie : 10 jours obligatoires à 100 % INPS (loi 234/2021), à prendre en 5 mois. Le règlement UE 883/2004 permet de cumuler les deux congés (prestations distinctes) dans la limite du salaire réel. Certaines CCT suisses sont plus généreuses (UBS 20 jours, Swisscom 4 semaines).",
    },
    sources: [
      'https://www.fedlex.admin.ch/eli/cc/2005/187/it',
    ],
  },
  {
    id: 'famiglia-figli-asilo-nido-transfrontaliero',
    category: 'famiglia',
    question: {
      it: 'Posso iscrivere mio figlio all\'asilo nido in Svizzera?',
      en: 'Can I enrol my child in a Swiss daycare?',
      de: 'Kann ich mein Kind in einer Schweizer Kinderkrippe anmelden?',
      fr: 'Puis-je inscrire mon enfant à la crèche en Suisse ?',
    },
    answer: {
      it:
        "Gli asili nido («Nidi d'Infanzia»/Kita) svizzeri accettano bambini da 3 mesi a 3 anni a pagamento. I residenti pagano tariffe basate sul reddito (ordinanza cantonale LAsi 2019). I frontalieri pagano la tariffa piena (CHF 100-160/giorno, CHF 1.800-2.800/mese tempo pieno) perché i Comuni sussidiano solo i residenti [fonte: Ti.ch DECS, nidi infanzia]. Alcuni datori di lavoro (banche, industria farmaceutica) offrono nidi aziendali a tariffa ridotta come fringe benefit. Per i frontalieri la retta non riduce l'imposta alla fonte: non è tra le spese per cui il Ticino ammette il ricalcolo (alimenti, riscatti del secondo pilastro e 3a). In Italia invece il Bonus Nido INPS rimborsa fino a EUR 3.000/anno in base all'ISEE. Il frontaliere può iscrivere i figli in Italia usando il Bonus Nido italiano, mantenendo in Svizzera solo se necessario.",
      en:
        "Swiss daycare («Nidi»/Kita) take children 3 months-3 years for a fee. Residents pay income-based rates (cantonal ordinance LAsi 2019). Cross-border workers pay the full fee (CHF 100-160/day, CHF 1,800-2,800/month full-time) because municipalities only subsidise residents [source: Ti.ch DECS, daycares]. Some employers (banks, pharma) offer subsidised corporate daycares as fringe benefits. For cross-border workers the fee does not reduce tax at source: it is not among the costs for which Ticino allows a recalculation (maintenance payments, second-pillar buy-ins and 3a). In Italy the INPS Nursery Bonus refunds up to EUR 3,000/year based on ISEE. Cross-border workers often enrol children in Italy using the Italian Bonus and Swiss daycare only where needed.",
      de:
        "Schweizer Kitas nehmen Kinder von 3 Monaten bis 3 Jahren gegen Gebühr auf. Einwohner: einkommensabhängige Tarife (Kantons-VO LAsi 2019). Grenzgänger zahlen vollen Tarif (CHF 100-160/Tag, CHF 1'800-2'800/Mt. Vollzeit), da Gemeinden nur Einwohner subventionieren [Quelle: Ti.ch DECS Kitas]. Einige Arbeitgeber (Banken, Pharma) bieten verbilligte Firmen-Kitas als Fringe Benefit. Bei Grenzgängern senkt der Beitrag die Quellensteuer nicht: Er gehört nicht zu den Kosten, für die das Tessin eine Neuberechnung zulässt (Unterhaltsbeiträge, Einkäufe in die zweite Säule und Säule 3a). In Italien erstattet der INPS Bonus Nido bis 3 000 €/Jahr nach ISEE. Grenzgänger nutzen häufig IT-Kita mit Bonus und CH-Kita nur bei Bedarf.",
      fr:
        "Les crèches suisses accueillent les enfants de 3 mois à 3 ans contre paiement. Résidents : tarif selon revenu (ordonnance cantonale LAsi 2019). Les frontaliers paient le plein tarif (CHF 100-160/jour, CHF 1 800-2 800/mois temps plein) car les communes ne subventionnent que les résidents [source : Ti.ch DECS crèches]. Certains employeurs (banques, pharma) offrent des crèches d'entreprise subventionnées. Pour les frontaliers, ces frais ne réduisent pas l'impôt à la source : ils ne figurent pas parmi les dépenses pour lesquelles le Tessin admet un nouveau calcul (pensions alimentaires, rachats dans le deuxième pilier et 3a). En Italie le Bonus Nido INPS rembourse jusqu'à 3 000 €/an selon ISEE. Les frontaliers inscrivent souvent les enfants en Italie avec le Bonus et recourent à la crèche suisse en complément.",
    },
    sources: [
      'https://www4.ti.ch/decs/dipartimento',
    ],
  },
  {
    id: 'famiglia-borse-studio-figli-frontalieri',
    category: 'famiglia',
    question: {
      it: 'I figli di frontalieri possono ricevere borse di studio in Svizzera?',
      en: 'Can children of cross-border workers receive Swiss study grants?',
      de: 'Können Kinder von Grenzgängern Schweizer Stipendien erhalten?',
      fr: 'Les enfants de frontaliers peuvent-ils recevoir des bourses d\'études suisses ?',
    },
    titleShort: {
      it: 'I figli di frontalieri hanno diritto a borse di studio svizzere?',
      fr: 'Bourses d\'études suisses pour les enfants de frontaliers ?',
    },
    answer: {
      it:
        "Le borse di studio cantonali sono riservate ai residenti in Svizzera (Legge cantonale borse di studio ticinese, art. 3) [fonte: Ti.ch, Ufficio aiuti studio]. I figli di frontalieri con permesso G residenti in Italia non possono quindi accedervi. Possono invece ottenere le borse di studio italiane regionali (Lombardia: Dote Scuola) o nazionali (DSU per università) con criteri ISEE. Eccezione: i figli di frontalieri iscritti a scuole universitarie professionali (SUP) o politecnici svizzeri (USI Lugano, SUPSI) possono beneficiare di sconti tasse interne o borse di merito erogate dall'ateneo stesso, indipendentemente dalla residenza. Le borse di talento di SUPSI sono 2.000-8.000 CHF/anno in base al merito. Tutte le università svizzere applicano tasse universitarie uniformi ai residenti UE/AELS (CHF 1.500-2.000/semestre).",
      en:
        "Cantonal study grants are reserved for Swiss residents (Ticino cantonal grants law, art. 3) [source: Ti.ch, Study Aid Office]. Children of G permit cross-border workers residing in Italy cannot apply. They can apply for Italian regional grants (Lombardy: Dote Scuola) or national (DSU for universities) with ISEE criteria. Exception: children of cross-border workers enrolled at Swiss universities of applied sciences (USI Lugano, SUPSI) can receive internal fee reductions or merit scholarships regardless of residence. SUPSI talent grants are CHF 2,000-8,000/year. All Swiss universities apply uniform fees to EU/EFTA students (CHF 1,500-2,000/semester).",
      de:
        "Kantonale Stipendien sind Einwohnern vorbehalten (Tessiner Stipendiengesetz Art. 3) [Quelle: Ti.ch Amt für Ausbildungsbeiträge]. Kinder von G-Grenzgängern in Italien haben keinen Zugang. Sie können italienische Regional- (Lombardei: Dote Scuola) oder Nationalstipendien (DSU Uni) nach ISEE beantragen. Ausnahme: Kinder an Schweizer Fachhochschulen (USI Lugano, SUPSI) können interne Gebührenermässigung oder Leistungsstipendien erhalten, unabhängig vom Wohnsitz. SUPSI-Talentstipendien: CHF 2'000-8'000/Jahr. Uniform-Studiengebühren für EU/EFTA-Studenten (CHF 1'500-2'000/Semester).",
      fr:
        "Les bourses cantonales sont réservées aux résidents (loi cantonale tessinoise sur les bourses art. 3) [source : Ti.ch Office aides aux études]. Les enfants de frontaliers G en Italie n'y ont pas droit. Ils peuvent demander des bourses italiennes régionales (Lombardie : Dote Scuola) ou nationales (DSU université) selon ISEE. Exception : enfants inscrits dans des hautes écoles suisses (USI Lugano, SUPSI) peuvent bénéficier de réductions internes ou bourses au mérite indépendamment du domicile. Bourses talents SUPSI : CHF 2 000-8 000/an. Frais universitaires uniformes pour étudiants UE/AELE (CHF 1 500-2 000/semestre).",
    },
    sources: [
      'https://www4.ti.ch/decs/sa/uast/ufficio/',
    ],
  },
  {
    id: 'famiglia-ricongiungimento-coniuge-permesso-g',
    category: 'famiglia',
    question: {
      it: 'Mio coniuge non-UE può vivere in Italia con me frontaliere?',
      en: 'Can my non-EU spouse live with me in Italy as a cross-border worker?',
      de: 'Kann mein Ehepartner aus einem Drittstaat mit mir als Grenzgänger in Italien leben?',
      fr: 'Mon conjoint non-UE peut-il vivre avec moi en Italie en tant que frontalier ?',
    },
    titleShort: {
      en: 'Can my non-EU spouse join me in Italy as a cross-border worker?',
      de: 'Grenzgänger: Darf mein Drittstaaten-Ehepartner in Italien leben?',
      fr: 'Frontalier : mon conjoint non-UE peut-il me rejoindre en Italie ?',
    },
    answer: {
      it:
        "Sì. Il frontaliere cittadino UE/AELS o italiano ha diritto al ricongiungimento del coniuge non-UE in Italia secondo il dlgs 30/2007 (attuazione dir. UE 2004/38/CE) [fonte: Normattiva, dlgs 30/2007]. Documenti: certificato di matrimonio apostillato, richiesta di «carta di soggiorno di familiare di cittadino UE» presentata al Comune italiano di residenza entro 3 mesi dall'ingresso del coniuge. Durata 5 anni, rinnovabile. Non serve visto d'ingresso se viene da Paese con accordo Schengen; altrimenti visto familiare presso consolato italiano. Il coniuge può lavorare liberamente in Italia senza permesso. Per il lavoro in Svizzera però serve il permesso G o B, con procedura separata via datore di lavoro svizzero. I figli minorenni non-UE ricevono parimenti la carta di soggiorno familiare.",
      en:
        "Yes. A cross-border worker who is EU/EFTA or Italian citizen has the right to reunite a non-EU spouse in Italy under dlgs 30/2007 (transposing EU dir. 2004/38/EC) [source: Normattiva, dlgs 30/2007]. Required: apostilled marriage certificate, application for «EU family-member residence card» filed with the Italian municipality within 3 months of spouse's entry. 5-year validity, renewable. No entry visa needed from Schengen countries; otherwise family visa at Italian consulate. The spouse may freely work in Italy without a separate permit. For Swiss work a G or B permit is needed via Swiss employer. Non-EU minor children likewise receive the family residence card.",
      de:
        "Ja. EU/EFTA- oder italienischer Grenzgänger hat das Recht auf Familiennachzug des Drittstaaten-Ehegatten in Italien gemäss GD 30/2007 (Umsetzung EU-Richtlinie 2004/38/EG) [Quelle: Normattiva, GD 30/2007]. Unterlagen: apostillierte Heiratsurkunde, Antrag auf «Aufenthaltskarte für EU-Familienangehörige» bei italienischer Wohngemeinde binnen 3 Monaten nach Einreise. Gültigkeit 5 Jahre, verlängerbar. Kein Einreisevisum aus Schengen, sonst Familienvisum bei italienischer Vertretung. Ehepartner darf frei in Italien arbeiten. Für Schweizer Arbeit G- oder B-Bewilligung separat. Minderjährige Drittstaatenkinder erhalten ebenfalls die Familienaufenthaltskarte.",
      fr:
        "Oui. Un frontalier citoyen UE/AELE ou italien peut faire venir son conjoint non-UE en Italie selon le décret 30/2007 (transposition de la directive UE 2004/38/CE) [source : Normattiva décret 30/2007]. Documents : certificat de mariage apostillé, demande de « carte de séjour familial d'un citoyen UE » à la commune italienne dans les 3 mois. Validité 5 ans, renouvelable. Pas de visa d'entrée pour les Schengen ; sinon visa familial au consulat. Le conjoint peut travailler librement en Italie sans permis. Pour le travail suisse, permis G ou B nécessaire via employeur suisse. Enfants mineurs non-UE : carte de séjour familial également.",
    },
    sources: [
      'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.legislativo:2007-02-06;30',
    ],
  },
  {
    id: 'famiglia-tutela-minori-convenzione-aia',
    category: 'famiglia',
    question: {
      it: 'In caso di separazione, dove si decide l\'affidamento dei figli?',
      en: 'In case of separation, where is child custody decided?',
      de: 'Wo wird bei Trennung das Sorgerecht für Kinder entschieden?',
      fr: 'En cas de séparation, où se décide la garde des enfants ?',
    },
    answer: {
      it:
        "La competenza è del tribunale dello Stato di residenza abituale dei minori (Reg. UE 2019/1111 «Bruxelles II-ter») [fonte: Eur-Lex reg. 2019/1111]. Se la famiglia vive in Italia e il frontaliere lavora in Svizzera, il tribunale ordinario italiano (Tribunale dei minorenni o sezione specializzata) decide. Se invece la residenza dei figli è in Svizzera, competente è il tribunale cantonale svizzero secondo LDIP. La Convenzione dell'Aia del 1996 sul diritto dei minori disciplina la cooperazione tra autorità per sentenze transfrontaliere [fonte: Fedlex SR 0.211.231.011]. Per gli assegni alimentari frontalieri, si applica il Reg. UE 4/2009: sentenza italiana eseguibile direttamente in CH via certificazione. In Ticino chi paga gli alimenti può chiedere online il ricalcolo dell'imposta alla fonte, entro il 31 marzo dell'anno dopo. Mediazione familiare è obbligatoria in Ticino prima della causa (art. 297 CPC).",
      en:
        "Jurisdiction lies with the court of the child's habitual residence (EU Reg. 2019/1111 «Brussels II-ter») [source: Eur-Lex reg. 2019/1111]. If the family lives in Italy and the worker commutes to Switzerland, the Italian ordinary court (juvenile tribunal or specialised section) decides. If children reside in Switzerland, the cantonal court applies per LDIP. The 1996 Hague Convention on Child Protection governs cross-border cooperation [source: Fedlex SR 0.211.231.011]. For cross-border alimony, EU Reg. 4/2009: Italian judgment directly enforceable in CH via certification. In Ticino anyone paying maintenance can ask online for a recalculation of the tax at source, by 31 March of the following year. Family mediation is compulsory in Ticino before trial (CPC art. 297).",
      de:
        "Zuständig ist das Gericht des gewöhnlichen Kindesaufenthalts (EU-VO 2019/1111 «Brüssel II-ter») [Quelle: Eur-Lex VO 2019/1111]. Lebt die Familie in Italien und der Grenzgänger pendelt in die Schweiz, entscheidet das italienische ordentliche Gericht (Jugendgericht oder Sonderkammer). Leben die Kinder in der Schweiz: kantonales Gericht nach IPRG. Haager Kinderschutzübereinkommen 1996: grenzüberschreitende Behördenkooperation [Quelle: Fedlex SR 0.211.231.011]. Grenzüberschreitender Unterhalt: EU-VO 4/2009, italienisches Urteil in CH direkt vollstreckbar (Bescheinigung). Wer Unterhalt zahlt, kann im Tessin bis zum 31. März des Folgejahres online eine Neuberechnung der Quellensteuer verlangen. Mediation im Tessin zwingend vor Verfahren (ZPO Art. 297).",
      fr:
        "Compétence au tribunal de la résidence habituelle des enfants (règl. UE 2019/1111 « Bruxelles II-ter ») [source : Eur-Lex règl. 2019/1111]. Si la famille vit en Italie et le frontalier travaille en Suisse, le tribunal ordinaire italien (tribunal pour mineurs ou section spécialisée) décide. Si les enfants résident en Suisse : tribunal cantonal selon LDIP. Convention de La Haye 1996 sur la protection des enfants : coopération transfrontalière [source : Fedlex RS 0.211.231.011]. Pensions alimentaires : règl. UE 4/2009, jugement italien directement exécutoire en CH via certification. Au Tessin, la personne qui verse la pension peut demander en ligne un nouveau calcul de l'impôt à la source, jusqu'au 31 mars de l'année suivante. Médiation familiale obligatoire au Tessin avant procès (CPC art. 297).",
    },
    sources: [
      'https://eur-lex.europa.eu/legal-content/IT/TXT/?uri=CELEX%3A32019R1111',
    ],
  },
  {
    id: 'famiglia-anf-italia-restituzione-arretrati',
    category: 'famiglia',
    question: {
      it: 'Gli arretrati dell\'ANF italiano possono essere richiesti dal frontaliere?',
      en: 'Can a cross-border worker claim back Italian ANF arrears?',
      de: 'Kann ein Grenzgänger italienische ANF-Rückstände einfordern?',
      fr: 'Un frontalier peut-il réclamer les arriérés d\'ANF italiens ?',
    },
    titleShort: {
      it: 'Il frontaliere può richiedere gli arretrati dell\'ANF italiano?',
    },
    answer: {
      it:
        "Solo per i mesi non ancora prescritti, e con regole diverse per ANF e Assegno unico. Per le famiglie con figli l'ANF è finito il 28 febbraio 2022: dal 1° marzo 2022 c'è l'Assegno unico (AUU) [fonte: Normattiva, D.Lgs. 230/2021]. Gli ANF arretrati che ti spettavano si prescrivono in cinque anni, contati dal mese successivo a quello di lavoro: senza una richiesta che interrompa il termine, quelli di febbraio 2022 scadono all'inizio di marzo 2027. Per l'Assegno unico conta la data della domanda: presentata tra il 1° marzo e il 30 giugno vale da marzo, dopo il 30 giugno dal mese seguente, e i mesi precedenti non si recuperano. Se lavori in Svizzera fai prima verificare a un patronato quale Paese deve pagare la prestazione nel tuo caso.",
      en:
        "Only for months that are not yet time-barred, and ANF and the single allowance follow different rules. For families with children ANF ended on 28 February 2022: since 1 March 2022 there has been the single allowance (AUU) [source: Normattiva, Legislative Decree 230/2021]. ANF arrears you were entitled to lapse after five years, counted from the month after the month worked: without a claim that interrupts the period, those for February 2022 lapse at the beginning of March 2027. For the AUU the date of the application counts: filed between 1 March and 30 June it runs from March, after 30 June from the following month, and earlier months cannot be recovered. If you work in Switzerland, first ask a patronato (free advice office) which country has to pay the benefit in your case.",
      de:
        "Nur für Monate, die noch nicht verjährt sind, und für ANF und Einheitszulage gelten verschiedene Regeln. Für Familien mit Kindern endete die ANF am 28. Februar 2022: Seit dem 1. März 2022 gibt es die Einheitszulage (AUU) [Quelle: Normattiva, D.Lgs. 230/2021]. ANF-Rückstände, auf die Sie Anspruch hatten, verjähren nach fünf Jahren, gezählt ab dem Monat nach dem Arbeitsmonat: Ohne einen Antrag, der die Frist unterbricht, verfallen jene für Februar 2022 Anfang März 2027. Bei der AUU zählt das Datum des Antrags: Zwischen dem 1. März und dem 30. Juni eingereicht, gilt sie ab März, danach ab dem folgenden Monat; frühere Monate lassen sich nicht nachholen. Wenn Sie in der Schweiz arbeiten, lassen Sie zuerst bei einem Patronato prüfen, welches Land in Ihrem Fall zahlen muss.",
      fr:
        "Seulement pour les mois qui ne sont pas encore prescrits, et l'ANF et l'allocation unique suivent des règles différentes. Pour les familles avec enfants, l'ANF a pris fin le 28 février 2022 : depuis le 1er mars 2022, il y a l'allocation unique (AUU) [source : Normattiva, D.Lgs. 230/2021]. Les arriérés d'ANF auxquels vous aviez droit se prescrivent par cinq ans, comptés à partir du mois qui suit le mois travaillé : sans demande qui interrompe le délai, ceux de février 2022 s'éteignent au début de mars 2027. Pour l'AUU, c'est la date de la demande qui compte : déposée entre le 1er mars et le 30 juin, elle vaut dès mars, après le 30 juin dès le mois suivant, et les mois antérieurs ne se récupèrent pas. Si vous travaillez en Suisse, faites d'abord vérifier par un patronato quel pays doit verser la prestation dans votre cas.",
    },
    sources: [
      'https://www.normattiva.it/eli/id/2021/12/30/21G00252/CONSOLIDATED/20220103',
      'https://www.inps.it/content/dam/inps-site/it/scorporati/circolari-e-messaggi/2022/02/Circolare_13742/Allegati/13394_Circolare-numero-34-del-28-02-2022.pdf',
      'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.legge:1974-03-02;30~art16bis',
      'https://www.inps.it/it/it/dettaglio-scheda.it.schede-servizio-strumento.schede-servizi.assegno-unico-e-universale-per-i-figli-a-carico-55984.assegno-unico-e-universale-per-i-figli-a-carico.html',
    ],
  },
  {
    id: 'famiglia-cura-genitori-anziani-ricongiungimento',
    category: 'famiglia',
    question: {
      it: 'Posso assistere i miei genitori anziani in Italia come frontaliere?',
      en: 'Can I care for my elderly parents in Italy as a cross-border worker?',
      de: 'Kann ich als Grenzgänger meine betagten Eltern in Italien pflegen?',
      fr: 'Puis-je m\'occuper de mes parents âgés en Italie en tant que frontalier ?',
    },
    titleShort: {
      it: 'Posso assistere i genitori anziani in Italia da frontaliere?',
      en: 'Can I care for elderly parents in Italy as a cross-border worker?',
      fr: 'Frontalier : puis-je m\'occuper de mes parents âgés en Italie ?',
    },
    answer: {
      it:
        "Sì. Il frontaliere residente in Italia può beneficiare dei permessi italiani L. 104/1992 (3 giorni/mese) se ha genitori disabili e continua a lavorare in Svizzera [fonte: Normattiva, L. 104/1992]. In questi casi la retribuzione del giorno è a carico INPS via datore svizzero che compensa con la Cassa di compensazione AVS (Reg. UE 883/2004 art. 21). Per assenze prolungate il frontaliere può richiedere congedo straordinario retribuito di 2 anni cumulabili art. 42 cpv. 5 dlgs 151/2001 [fonte: Normattiva, dlgs 151/2001]. Il datore svizzero è obbligato a concedere congedi non retribuiti per cure familiari per assimilazione ALC. In Svizzera esiste anche il congedo di cura per familiari gravemente malati (14 settimane pagato 80% IPG, art. 16n LIPG dal 2021) accessibile al frontaliere.",
      en:
        "Yes. An Italian-resident cross-border worker can use Italian L. 104/1992 leaves (3 days/month) for disabled parents while working in Switzerland [source: Normattiva, L. 104/1992]. The daily pay is covered by INPS through the Swiss employer in compensation with the AVS office (EU Reg. 883/2004 art. 21). For longer absences, extraordinary paid leave of up to 2 years cumulative is possible per dlgs 151/2001 art. 42 para. 5 [source: Normattiva, dlgs 151/2001]. The Swiss employer must grant unpaid family-care leave by AFMP assimilation. Switzerland also has care leave for severely ill family members (14 weeks paid 80% APG, LAPG art. 16n since 2021) available to cross-border workers.",
      de:
        "Ja. Ein in Italien wohnhafter Grenzgänger kann italienische L. 104/1992 Urlaube (3 Tage/Mt.) für behinderte Eltern nutzen, während er in CH arbeitet [Quelle: Normattiva, L. 104/1992]. Lohn zahlt INPS via Schweizer Arbeitgeber mit Ausgleich über AHV-Kasse (EU-VO 883/2004 Art. 21). Längere Abwesenheiten: bezahlter Sonderurlaub bis 2 Jahre kumulativ nach GD 151/2001 Art. 42 Abs. 5 [Quelle: Normattiva, GD 151/2001]. Schweizer Arbeitgeber muss unbezahlten Pflegurlaub analog FZA gewähren. In CH gibt es ferner den Betreuungsurlaub für schwerkranke Familienangehörige (14 Wochen 80 % EOG, LAPG Art. 16n seit 2021).",
      fr:
        "Oui. Le frontalier résidant en Italie peut utiliser les congés italiens L. 104/1992 (3 jours/mois) pour parents handicapés tout en travaillant en Suisse [source : Normattiva L. 104/1992]. La rémunération de la journée est à la charge de l'INPS via l'employeur suisse avec compensation par la caisse AVS (règl. UE 883/2004 art. 21). Pour des absences plus longues : congé extraordinaire payé jusqu'à 2 ans cumulés selon décret 151/2001 art. 42 al. 5 [source : Normattiva décret 151/2001]. L'employeur suisse doit accorder un congé non payé pour soins familiaux par assimilation ALCP. En Suisse existe aussi le congé de prise en charge (14 semaines à 80 % APG, LAPG art. 16n depuis 2021).",
    },
    sources: [
      'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:legge:1992-02-05;104',
    ],
  },
];

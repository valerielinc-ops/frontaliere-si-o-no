import type { FaqHubEntry } from './types';

/**
 * FAQ hub — category "lamal" (AE-5, 10/100).
 *
 * Scope: premi LAMal, franchigia, sussidi, medici di frontiera,
 * diritto d'opzione per il SSN italiano, modelli assicurativi.
 */
export const FAQ_lamal: ReadonlyArray<FaqHubEntry> = [
  {
    id: 'lamal-obbligo-assicurazione-frontalieri',
    category: 'lamal',
    question: {
      it: 'I frontalieri devono obbligatoriamente assicurarsi con la LAMal?',
      en: 'Must cross-border workers mandatorily take out LAMal insurance?',
      de: 'Müssen Grenzgänger zwingend eine KVG-Versicherung abschliessen?',
      fr: 'Les frontaliers doivent-ils obligatoirement souscrire une assurance LAMal ?',
    },
    titleShort: {
      fr: 'Les frontaliers doivent-ils souscrire une assurance LAMal ?',
    },
    answer: {
      it:
        "In linea di principio sì: chi lavora in Svizzera deve assicurarsi con la LAMal, frontalieri inclusi. Chi abita in Italia ha però tre mesi dall'inizio del lavoro per chiedere al Cantone in cui lavora l'esenzione dalla LAMal e restare nel servizio sanitario italiano ([UFSP, lavoratori frontalieri](https://www.bag.admin.ch/it/assicurazione-malattie-lavoratori-frontalieri-in-svizzera)). Essere iscritti al servizio sanitario italiano non basta: serve una domanda formale, con la prova della copertura nel Paese di residenza. Se non fai domanda, vale l'obbligo di assicurarti in Svizzera. La scelta resta valida finché continui a lavorare in Svizzera senza interruzioni. Con la LAMal puoi farti curare sia in Svizzera sia in Italia, e non solo per le urgenze. Il premio è quello fissato per chi risiede in Italia: nel 2026, per un adulto senza infortuni, tra 279.00 e 487.20 franchi al mese ([UFSP, premi per l'Italia](https://www.priminfo.admin.ch/downloads/praemien_eu_2026.pdf)).",
      en:
        "In principle yes: anyone who works in Switzerland must take out LAMal insurance, cross-border workers included. If you live in Italy, however, you have three months from the start of your job to ask the canton where you work for an exemption from LAMal and stay in the Italian health service ([FOPH, cross-border workers, in Italian](https://www.bag.admin.ch/it/assicurazione-malattie-lavoratori-frontalieri-in-svizzera)). Being registered with the Italian health service is not enough: you need a formal application, with proof of cover in your country of residence. If you do not apply, you must take out insurance in Switzerland. The choice stands for as long as you keep working in Switzerland without a break. With LAMal you can get treatment in both Switzerland and Italy, not only in an emergency. The premium is the one set for people who live in Italy: in 2026, for an adult without accident cover, between CHF 279.00 and CHF 487.20 a month ([FOPH, premiums for Italy](https://www.priminfo.admin.ch/downloads/praemien_eu_2026.pdf)).",
      de:
        "Grundsätzlich ja: Wer in der Schweiz arbeitet, muss sich nach KVG versichern, auch Grenzgängerinnen und Grenzgänger. Wer in Italien wohnt, kann aber innert drei Monaten nach Stellenantritt beim Arbeitskanton die Befreiung von der KVG-Versicherungspflicht beantragen und im italienischen Gesundheitsdienst bleiben ([BAG, Grenzgänger, italienisch](https://www.bag.admin.ch/it/assicurazione-malattie-lavoratori-frontalieri-in-svizzera)). Die Anmeldung beim italienischen Gesundheitsdienst genügt nicht: Es braucht ein formelles Gesuch mit dem Nachweis der Deckung im Wohnsitzland. Ohne Gesuch gilt die Versicherungspflicht in der Schweiz. Die Wahl gilt, solange du ohne Unterbruch in der Schweiz arbeitest. Mit der Versicherung nach KVG kannst du dich sowohl in der Schweiz als auch in Italien behandeln lassen, nicht nur im Notfall. Es gilt die Prämie für Personen mit Wohnsitz in Italien: 2026 für Erwachsene ohne Unfalldeckung zwischen 279.00 und 487.20 Franken pro Monat ([BAG, Prämien für Italien](https://www.priminfo.admin.ch/downloads/praemien_eu_2026.pdf)).",
      fr:
        "En principe oui : quiconque travaille en Suisse doit s'assurer selon la LAMal, frontaliers compris. Si vous habitez en Italie, vous avez toutefois trois mois dès le début de votre emploi pour demander au canton où vous travaillez l'exemption de la LAMal et rester dans le service de santé italien ([OFSP, frontaliers, en italien](https://www.bag.admin.ch/it/assicurazione-malattie-lavoratori-frontalieri-in-svizzera)). Être inscrit au service de santé italien ne suffit pas : il faut une demande formelle, avec la preuve de la couverture dans le pays de résidence. Sans demande, l'obligation de s'assurer en Suisse s'applique. Le choix vaut tant que vous travaillez en Suisse sans interruption. Avec la LAMal, vous pouvez vous faire soigner en Suisse et en Italie, pas seulement en cas d'urgence. La prime est celle fixée pour les personnes domiciliées en Italie : en 2026, pour un adulte sans couverture accidents, entre 279.00 et 487.20 francs par mois ([OFSP, primes pour l'Italie](https://www.priminfo.admin.ch/downloads/praemien_eu_2026.pdf)).",
    },
    relatedLinks: [
      {
        href: '/guida-frontaliere/lamal-frontalieri/',
        label: {
          it: 'Guida LAMal frontalieri',
          en: 'LAMal cross-border guide',
          de: 'KVG Grenzgänger-Leitfaden',
          fr: 'Guide LAMal frontaliers',
        },
      },
    ],
    sources: [
      'https://www.bag.admin.ch/it/assicurazione-malattie-lavoratori-frontalieri-in-svizzera',
      'https://www.fedlex.admin.ch/eli/cc/1995/1328_1328_1328/it',
      'https://www.priminfo.admin.ch/downloads/praemien_eu_2026.pdf',
    ],
  },
  {
    id: 'lamal-diritto-opzione-ssn',
    category: 'lamal',
    question: {
      it: 'Come si esercita il diritto d\'opzione per il SSN italiano?',
      en: 'How is the option right for the Italian SSN exercised?',
      de: 'Wie wird das Optionsrecht für das italienische SSN ausgeübt?',
      fr: 'Comment exercer le droit d\'option pour le SSN italien ?',
    },
    answer: {
      it:
        "Chi lavora in Svizzera e abita in Italia ha tre mesi dall'inizio del lavoro per chiedere all'autorità competente del Cantone in cui lavora l'esenzione dalla LAMal e restare nel servizio sanitario italiano ([UFSP, lavoratori frontalieri](https://www.bag.admin.ch/it/assicurazione-malattie-lavoratori-frontalieri-in-svizzera)). Alla domanda va allegata la prova della copertura nel Paese di residenza; l'iscrizione al servizio sanitario italiano da sola non vale come scelta. Se non fai domanda, vale l'obbligo di assicurarti in Svizzera. La scelta resta valida finché continui a lavorare in Svizzera senza interruzioni: un nuovo datore, un altro Cantone o un premio più alto non la riaprono. Per chi è assicurato in Svizzera, il matrimonio e la nascita di un figlio danno altri tre mesi per decidere. Con il servizio sanitario italiano il datore di lavoro svizzero non trattiene nessun contributo sanitario dallo stipendio.",
      en:
        "If you work in Switzerland and live in Italy, you have three months from the start of your job to ask the competent authority of the canton where you work for an exemption from LAMal and stay in the Italian health service ([FOPH, cross-border workers, in Italian](https://www.bag.admin.ch/it/assicurazione-malattie-lavoratori-frontalieri-in-svizzera)). You attach proof of cover in your country of residence to the application; being registered with the Italian health service does not count as a choice by itself. If you do not apply, you must take out insurance in Switzerland. The choice stands for as long as you keep working in Switzerland without a break: a new employer, another canton or a higher premium does not reopen it. For people insured in Switzerland, marriage and the birth of a child give another three months to decide. If you are with the Italian health service, your Swiss employer does not deduct any health contribution from your salary.",
      de:
        "Wer in der Schweiz arbeitet und in Italien wohnt, kann innert drei Monaten nach Stellenantritt bei der zuständigen Behörde des Arbeitskantons die Befreiung von der KVG-Versicherungspflicht beantragen und im italienischen Gesundheitsdienst bleiben ([BAG, Grenzgänger, italienisch](https://www.bag.admin.ch/it/assicurazione-malattie-lavoratori-frontalieri-in-svizzera)). Dem Gesuch liegt der Nachweis der Deckung im Wohnsitzland bei; die Anmeldung beim italienischen Gesundheitsdienst allein gilt nicht als Wahl. Ohne Gesuch gilt die Versicherungspflicht in der Schweiz. Die Wahl gilt, solange du ohne Unterbruch in der Schweiz arbeitest: Eine neue Stelle, ein anderer Kanton oder eine höhere Prämie ändern daran nichts. Wer in der Schweiz versichert ist, hat nach einer Heirat oder der Geburt eines Kindes erneut drei Monate Zeit. Wer im italienischen Gesundheitsdienst bleibt, dem zieht der Schweizer Arbeitgeber keinen Gesundheitsbeitrag vom Lohn ab.",
      fr:
        "Si vous travaillez en Suisse et habitez en Italie, vous avez trois mois dès le début de votre emploi pour demander à l'autorité compétente du canton où vous travaillez l'exemption de la LAMal et rester dans le service de santé italien ([OFSP, frontaliers, en italien](https://www.bag.admin.ch/it/assicurazione-malattie-lavoratori-frontalieri-in-svizzera)). Vous joignez à la demande la preuve de la couverture dans votre pays de résidence ; l'inscription au service de santé italien ne vaut pas choix à elle seule. Sans demande, l'obligation de s'assurer en Suisse s'applique. Le choix vaut tant que vous travaillez en Suisse sans interruption : un nouvel employeur, un autre canton ou une prime plus élevée ne le rouvrent pas. Pour les personnes assurées en Suisse, le mariage et la naissance d'un enfant ouvrent un nouveau délai de trois mois. Avec le service de santé italien, l'employeur suisse ne retient aucune cotisation santé sur le salaire.",
    },
    relatedLinks: [
      {
        href: '/guida-frontaliere/lamal-frontalieri/',
        label: {
          it: 'Diritto di opzione LAMal',
          en: 'LAMal option right',
          de: 'KVG-Optionsrecht',
          fr: "Droit d'option LAMal",
        },
      },
    ],
    sources: [
      'https://www.bag.admin.ch/it/assicurazione-malattie-lavoratori-frontalieri-in-svizzera',
      'https://www.fedlex.admin.ch/eli/cc/2023/410/it',
    ],
  },
  {
    id: 'lamal-franchigia-ordinaria-scelta',
    category: 'lamal',
    question: {
      it: 'Qual è la franchigia LAMal più conveniente per un frontaliere?',
      en: 'Which LAMal deductible is most convenient for a cross-border worker?',
      de: 'Welche KVG-Franchise ist für einen Grenzgänger am günstigsten?',
      fr: 'Quelle franchise LAMal est la plus avantageuse pour un frontalier ?',
    },
    titleShort: {
      en: 'Which LAMal deductible is best for a cross-border worker?',
      fr: 'Quelle franchise LAMal choisir en tant que frontalier ?',
    },
    answer: {
      it:
        "Per chi abita in Italia la franchigia è una sola: 300 franchi l'anno per gli adulti e nessuna per i bambini. Le franchigie più alte, fino a 2.500 franchi, e i modelli HMO, Telmed o medico di famiglia sono riservati a chi abita in Svizzera ([OAMal, art. 101a](https://www.fedlex.admin.ch/eli/cc/1995/3867_3867_3867/it)). Superata la franchigia si paga il 10% dei costi, fino a un massimo di 700 franchi l'anno per gli adulti ([OAMal, art. 103](https://www.fedlex.admin.ch/eli/cc/1995/3867_3867_3867/it)). L'unica scelta che cambia il premio è quindi la cassa malati: le differenze tra un assicuratore e l'altro sono grandi, perché nel 2027 un adulto residente in Italia paga tra 306.90 e 509.40 franchi al mese senza infortuni ([UFSP, premi UE/AELS](https://www.priminfo.admin.ch/downloads/gesamtbericht_eu-2027.pdf)). Se ti trasferisci in Svizzera puoi invece scegliere la franchigia: il calcolatore ufficiale è su priminfo.admin.ch.",
      en:
        "People who live in Italy have a single deductible: CHF 300 a year for adults and none for children. Higher deductibles, up to CHF 2,500, and the HMO, Telmed or family doctor models are not available to them ([KVV art. 101a, in Italian](https://www.fedlex.admin.ch/eli/cc/1995/3867_3867_3867/it)). Once you have used up the deductible you pay 10% of the costs, up to CHF 700 a year for adults ([KVV art. 103, in Italian](https://www.fedlex.admin.ch/eli/cc/1995/3867_3867_3867/it)). The only choice that changes your premium is therefore the insurer, and the differences are large: in 2027 an adult living in Italy pays between CHF 306.90 and CHF 509.40 a month without accident cover ([FOPH, EU/EFTA premiums](https://www.priminfo.admin.ch/downloads/gesamtbericht_eu-2027.pdf)). If you move to Switzerland you can choose your deductible: the official calculator is on priminfo.admin.ch.",
      de:
        "Für Versicherte mit Wohnsitz in Italien gibt es nur eine Franchise: 300 Franken pro Jahr für Erwachsene, keine für Kinder. Höhere Franchisen bis 2500 Franken sowie HMO-, Telmed- oder Hausarztmodelle sind Personen mit Wohnsitz in der Schweiz vorbehalten ([KVV, Art. 101a](https://www.fedlex.admin.ch/eli/cc/1995/3867_3867_3867/de)). Nach der Franchise zahlst du 10 % der Kosten, höchstens 700 Franken pro Jahr für Erwachsene ([KVV, Art. 103](https://www.fedlex.admin.ch/eli/cc/1995/3867_3867_3867/de)). Die einzige Wahl, die deine Prämie verändert, ist also die Krankenkasse, und die Unterschiede sind gross: 2027 zahlen Erwachsene mit Wohnsitz in Italien ohne Unfalldeckung zwischen 306.90 und 509.40 Franken pro Monat ([BAG, Prämien EU/EFTA](https://www.priminfo.admin.ch/downloads/gesamtbericht_eu-2027.pdf)). Wer in die Schweiz zieht, kann die Franchise wählen: Den offiziellen Rechner gibt es auf priminfo.admin.ch.",
      fr:
        "Pour les personnes domiciliées en Italie, il n'existe qu'une seule franchise : 300 francs par an pour les adultes, aucune pour les enfants. Les franchises plus élevées, jusqu'à 2 500 francs, et les modèles HMO, Telmed ou médecin de famille sont réservés aux personnes domiciliées en Suisse ([OAMal, art. 101a](https://www.fedlex.admin.ch/eli/cc/1995/3867_3867_3867/fr)). Une fois la franchise atteinte, vous payez 10 % des coûts, au maximum 700 francs par an pour les adultes ([OAMal, art. 103](https://www.fedlex.admin.ch/eli/cc/1995/3867_3867_3867/fr)). Le seul choix qui change la prime est donc celui de la caisse maladie, et les écarts sont importants : en 2027, un adulte domicilié en Italie paie entre 306.90 et 509.40 francs par mois sans couverture accidents ([OFSP, primes UE/AELE](https://www.priminfo.admin.ch/downloads/gesamtbericht_eu-2027.pdf)). Si vous vous installez en Suisse, vous pouvez choisir la franchise : le calculateur officiel se trouve sur priminfo.admin.ch.",
    },
    sources: [
      'https://www.fedlex.admin.ch/eli/cc/1995/3867_3867_3867/it',
      'https://www.priminfo.admin.ch/downloads/gesamtbericht_eu-2027.pdf',
    ],
  },
  {
    id: 'lamal-sussidi-premi',
    category: 'lamal',
    question: {
      it: 'Un frontaliere con LAMal ha diritto ai sussidi per i premi?',
      en: 'Is a cross-border worker under LAMal entitled to premium subsidies?',
      de: 'Hat ein Grenzgänger mit KVG Anrecht auf Prämienverbilligung?',
      fr: 'Un frontalier sous LAMal a-t-il droit aux subventions de primes ?',
    },
    titleShort: {
      en: 'Are cross-border workers entitled to LAMal premium subsidies?',
    },
    answer: {
      it:
        "Sì, se la tua condizione economica è modesta: la legge federale chiede ai Cantoni di ridurre i premi anche ai frontalieri che abitano nell'Unione europea e ai loro familiari ([LAMal, art. 65a](https://www.fedlex.admin.ch/eli/cc/1995/1328_1328_1328/it)). Se lavori in Ticino la domanda va all'Istituto delle assicurazioni sociali, che guarda il reddito e la composizione della famiglia; per chi non risiede in Svizzera il reddito si calcola con le regole federali ([regolamento LCAMal, art. 14](https://m3.ti.ch/CAN/RLeggi/public/index.php/raccolta-leggi/pdfatto/atto/371)). Non c'è una soglia uguale per tutti: il Cantone offre un simulatore, con un risultato indicativo. La domanda va inviata entro il 31 dicembre dell'anno prima, e la regola vale anche per chi è tassato alla fonte; se arriva più tardi, la riduzione parte dal mese seguente ([IAS, istruzioni per la richiesta 2027](https://www4.ti.ch/fileadmin/DSS/IAS/pdf/approfondimenti/Istruzioni_per_la_richiesta_di_RIPAM_2027.pdf)). L'importo va direttamente alla cassa malati, che abbassa la fattura.",
      en:
        "Yes, if your means are modest: federal law requires the cantons to reduce premiums for cross-border workers who live in the European Union and for their family members too ([LAMal art. 65a, in Italian](https://www.fedlex.admin.ch/eli/cc/1995/1328_1328_1328/it)). If you work in Ticino you apply to the canton's social insurance institute (IAS), which looks at income and household; for people who do not live in Switzerland, income is worked out under federal rules ([LCAMal regulation art. 14, in Italian](https://m3.ti.ch/CAN/RLeggi/public/index.php/raccolta-leggi/pdfatto/atto/371)). There is no single threshold for everyone: the canton offers a simulator, with an indicative result. The application must be sent by 31 December of the previous year, and the rule also applies to people taxed at source; if it arrives later, the reduction starts the following month ([IAS, instructions for the 2027 application, in Italian](https://www4.ti.ch/fileadmin/DSS/IAS/pdf/approfondimenti/Istruzioni_per_la_richiesta_di_RIPAM_2027.pdf)). The amount goes straight to the health insurer, which lowers your bill.",
      de:
        "Ja, bei bescheidenen wirtschaftlichen Verhältnissen: Das Bundesgesetz verlangt von den Kantonen, die Prämien auch für Grenzgänger mit Wohnsitz in der Europäischen Union und für ihre Familienangehörigen zu verbilligen ([KVG, Art. 65a](https://www.fedlex.admin.ch/eli/cc/1995/1328_1328_1328/de)). Wer im Tessin arbeitet, stellt den Antrag beim kantonalen Sozialversicherungsinstitut (IAS). Es prüft Einkommen und Zusammensetzung der Familie; für Personen ohne Wohnsitz in der Schweiz gelten bei der Berechnung des Einkommens die Bundesregeln ([Verordnung zum LCAMal, Art. 14, italienisch](https://m3.ti.ch/CAN/RLeggi/public/index.php/raccolta-leggi/pdfatto/atto/371)). Eine einheitliche Einkommensgrenze gibt es nicht: Der Kanton bietet einen Rechner mit unverbindlichem Ergebnis an. Der Antrag ist bis zum 31. Dezember des Vorjahres einzureichen, auch von quellenbesteuerten Personen; kommt er später, beginnt die Verbilligung im Folgemonat ([IAS, Anleitung für den Antrag 2027, italienisch](https://www4.ti.ch/fileadmin/DSS/IAS/pdf/approfondimenti/Istruzioni_per_la_richiesta_di_RIPAM_2027.pdf)). Der Betrag geht direkt an die Krankenkasse, die die Rechnung entsprechend senkt.",
      fr:
        "Oui, si votre situation économique est modeste : la loi fédérale demande aux cantons de réduire aussi les primes des frontaliers qui habitent dans l'Union européenne et des membres de leur famille ([LAMal, art. 65a](https://www.fedlex.admin.ch/eli/cc/1995/1328_1328_1328/fr)). Si vous travaillez au Tessin, la demande va à l'Institut des assurances sociales du canton (IAS), qui examine le revenu et la composition de la famille ; pour les personnes qui ne résident pas en Suisse, le revenu se calcule selon les règles fédérales ([règlement LCAMal, art. 14, en italien](https://m3.ti.ch/CAN/RLeggi/public/index.php/raccolta-leggi/pdfatto/atto/371)). Il n'y a pas de seuil unique : le canton propose un simulateur, au résultat indicatif. La demande doit être envoyée au plus tard le 31 décembre de l'année précédente, y compris par les personnes imposées à la source ; si elle arrive plus tard, la réduction commence le mois suivant ([IAS, instructions pour la demande 2027, en italien](https://www4.ti.ch/fileadmin/DSS/IAS/pdf/approfondimenti/Istruzioni_per_la_richiesta_di_RIPAM_2027.pdf)). Le montant va directement à la caisse maladie, qui réduit la facture.",
    },
    sources: [
      'https://www4.ti.ch/dss/ias/prestazioni-e-contributi/scheda/p/s/dettaglio/riduzione-dei-premi-dellassicurazione-malattia-ripam-1/',
      'https://www4.ti.ch/fileadmin/DSS/IAS/pdf/approfondimenti/Istruzioni_per_la_richiesta_di_RIPAM_2027.pdf',
      'https://www.fedlex.admin.ch/eli/cc/1995/1328_1328_1328/it',
      'https://m3.ti.ch/CAN/RLeggi/public/index.php/raccolta-leggi/pdfatto/atto/371',
    ],
  },
  {
    id: 'lamal-medico-frontaliera',
    category: 'lamal',
    question: {
      it: 'Posso scegliere un medico in Italia con la LAMal?',
      en: 'Can I choose a doctor in Italy under LAMal?',
      de: 'Kann ich unter der KVG einen Arzt in Italien wählen?',
      fr: 'Puis-je choisir un médecin en Italie avec la LAMal ?',
    },
    answer: {
      it:
        "Sì: i frontalieri coperti da LAMal e residenti in uno Stato UE/AELS godono del diritto all'«assistenza internazionale» previsto dall'art. 41 cpv. 2ter LAMal e dal Regolamento UE 883/2004 [fonte: Fedlex LAMal RS 832.10]. Significa che possono farsi curare sia in Svizzera sia nel Paese di residenza (Italia) alle tariffe del sistema SSN italiano, con il documento S1 rilasciato dall'Istituto comune LAMal. I medici di libera scelta (non convenzionati LAMal) in Italia sono quindi accessibili tramite SSN. Per cure non urgenti in un terzo Stato UE serve la preautorizzazione S2. La LAMal rimborsa fino al doppio della tariffa svizzera se si sceglie un fornitore privato non convenzionato in Italia.",
      en:
        "Yes: cross-border workers under LAMal who reside in an EU/EFTA state enjoy the «international care» right of LAMal art. 41 para. 2ter and EU Regulation 883/2004 [source: Fedlex LAMal RS 832.10]. They can be treated in Switzerland or in their country of residence (Italy) at Italian SSN rates via the S1 document from the LAMal Joint Institution. Any Italian SSN doctor is accessible. Non-urgent care in a third EU state requires prior S2 authorisation. LAMal reimburses up to twice the Swiss tariff for private Italian providers.",
      de:
        "Ja: KVG-Grenzgänger mit Wohnsitz in einem EU/EFTA-Staat haben Anspruch auf «internationale Leistungserbringung» gemäss KVG Art. 41 Abs. 2ter und EU-VO 883/2004 [Quelle: Fedlex KVG SR 832.10]. Behandlung wahlweise in der Schweiz oder im Wohnland (Italien) zu SSN-Tarifen mittels Dokument S1 der Gemeinsamen Einrichtung KVG. Jeder SSN-Arzt zugänglich. Nicht dringende Behandlung in einem dritten EU-Land braucht S2-Vorbewilligung. KVG erstattet bis zum doppelten Schweizer Tarif bei privaten Leistungserbringern in Italien.",
      fr:
        "Oui : les frontaliers LAMal résidant dans un État UE/AELE ont droit aux « soins internationaux » art. 41 al. 2ter LAMal et règlement UE 883/2004 [source : Fedlex LAMal RS 832.10]. Soins possibles en Suisse ou dans le pays de résidence (Italie) aux tarifs SSN via le document S1 de l'Institution commune LAMal. Tout médecin SSN accessible. Les soins non urgents dans un État tiers UE requièrent l'autorisation S2. LAMal rembourse jusqu'au double du tarif suisse chez un prestataire privé italien.",
    },
    sources: [
      'https://www.fedlex.admin.ch/eli/cc/1995/1328_1328_1328/it',
      'https://eur-lex.europa.eu/legal-content/IT/TXT/?uri=CELEX%3A32004R0883',
    ],
  },
  {
    id: 'lamal-modelli-assicurativi',
    category: 'lamal',
    question: {
      it: 'Qual è la differenza tra modello di base, medico di famiglia e HMO?',
      en: 'What is the difference between standard, family-doctor and HMO models?',
      de: 'Was ist der Unterschied zwischen Standardmodell, Hausarzt und HMO?',
      fr: 'Quelle différence entre modèle standard, médecin de famille et HMO ?',
    },
    titleShort: {
      it: 'Qual è la differenza tra modello base, medico di famiglia e HMO?',
      en: 'What is the difference between standard, family-doctor and HMO?',
      fr: 'Modèle standard, médecin de famille ou HMO : quelle différence ?',
    },
    answer: {
      it:
        "Con il modello di base scegli liberamente il medico e paghi il premio pieno. I modelli alternativi costano meno perché limitano la scelta: con il medico di famiglia passi sempre prima da un medico di riferimento, con l'HMO vai in un centro sanitario convenzionato, con Telmed chiami prima un servizio medico telefonico ([LAMal, art. 62](https://www.fedlex.admin.ch/eli/cc/1995/1328_1328_1328/it)). Lo sconto cambia da cassa a cassa, mentre le prestazioni coperte sono le stesse. Attenzione, però: questi modelli sono riservati a chi abita in Svizzera. Chi vive in Italia ha solo il modello di base, con libera scelta del medico e una franchigia unica di 300 franchi l'anno per gli adulti ([OAMal, art. 101a](https://www.fedlex.admin.ch/eli/cc/1995/3867_3867_3867/it)). Per un frontaliere, quindi, il confronto utile è tra i premi delle casse malati per chi risiede in Italia, non tra i modelli.",
      en:
        "With the standard model you choose your doctor freely and pay the full premium. Alternative models cost less because they limit your choice: with the family doctor model you always see a reference doctor first, with an HMO you go to a contracted health centre, and with Telmed you call a medical helpline first ([KVG art. 62, in Italian](https://www.fedlex.admin.ch/eli/cc/1995/1328_1328_1328/it)). The discount varies from one insurer to another, while the services covered are the same. Please note that these models are not available to people who live in Italy. They only have the standard model, with free choice of doctor and a single deductible of CHF 300 a year for adults ([KVV art. 101a, in Italian](https://www.fedlex.admin.ch/eli/cc/1995/3867_3867_3867/it)). For a cross-border worker the useful comparison is therefore between insurers' premiums for people who live in Italy, not between models.",
      de:
        "Im Standardmodell wählst du den Arzt frei und zahlst die volle Prämie. Alternative Modelle kosten weniger, weil sie die Wahl einschränken: Beim Hausarztmodell gehst du immer zuerst zu einer festgelegten Praxis, beim HMO-Modell in ein Gesundheitszentrum, bei Telmed rufst du zuerst eine medizinische Beratung an ([KVG, Art. 62](https://www.fedlex.admin.ch/eli/cc/1995/1328_1328_1328/de)). Der Rabatt ist je nach Krankenkasse verschieden, die gedeckten Leistungen sind gleich. Wichtig: Diese Modelle sind Personen mit Wohnsitz in der Schweiz vorbehalten. Wer in Italien wohnt, hat nur das Standardmodell mit freier Arztwahl und einer einzigen Franchise von 300 Franken pro Jahr für Erwachsene ([KVV, Art. 101a](https://www.fedlex.admin.ch/eli/cc/1995/3867_3867_3867/de)). Für Grenzgänger lohnt sich deshalb der Vergleich der Prämien für Personen mit Wohnsitz in Italien, nicht der Vergleich der Modelle.",
      fr:
        "Avec le modèle standard, vous choisissez librement votre médecin et payez la prime entière. Les modèles alternatifs coûtent moins cher parce qu'ils limitent ce choix : avec le médecin de famille, vous consultez toujours d'abord un médecin de référence ; avec un HMO, vous allez dans un centre de santé conventionné ; avec Telmed, vous appelez d'abord un service médical ([LAMal, art. 62](https://www.fedlex.admin.ch/eli/cc/1995/1328_1328_1328/fr)). Le rabais varie d'une caisse à l'autre, tandis que les prestations couvertes sont les mêmes. Attention toutefois : ces modèles sont réservés aux personnes domiciliées en Suisse. Si vous habitez en Italie, vous n'avez que le modèle standard, avec libre choix du médecin et une franchise unique de 300 francs par an pour les adultes ([OAMal, art. 101a](https://www.fedlex.admin.ch/eli/cc/1995/3867_3867_3867/fr)). Pour un frontalier, la comparaison utile porte donc sur les primes des caisses pour les personnes domiciliées en Italie, pas sur les modèles.",
    },
    sources: [
      'https://www.fedlex.admin.ch/eli/cc/1995/1328_1328_1328/it',
      'https://www.fedlex.admin.ch/eli/cc/1995/3867_3867_3867/it',
    ],
  },
  {
    id: 'lamal-premi-2026-ticino',
    category: 'lamal',
    question: {
      it: 'Quali sono i premi LAMal medi in Ticino per il 2026?',
      en: 'What are the average 2026 LAMal premiums in Ticino?',
      de: 'Wie hoch sind die durchschnittlichen KVG-Prämien 2026 im Tessin?',
      fr: 'Quelles sont les primes LAMal moyennes 2026 au Tessin ?',
    },
    answer: {
      it:
        "Nel 2026 il premio medio mensile per chi abita in Ticino è di 582.30 franchi per gli adulti, 404.20 per i giovani adulti e 148.20 per i bambini. Tra i Cantoni le differenze sono ampie: per un adulto 321.40 franchi in Appenzello Interno e 585.40 a Ginevra. Nel 2027 in Ticino si passa a 603.60 franchi per gli adulti (+3,7%), 418.40 per i giovani adulti (+3,5%) e 153.20 per i bambini (+3,4%). I valori vengono tutti dalla tabella UFSP di settembre 2026, che ha rivisto leggermente i premi 2026 pubblicati un anno prima ([UFSP, premi medi 2026/2027](https://cms.news.admin.ch/fileservice/sdweb-docs-prod-nsbcch-files/files/2026/09/29/f21880a8-516b-414a-8044-15f6e1c84c18.pdf)). Se abiti in Italia e scegli la LAMal non paghi il premio del Ticino: ogni cassa malati fissa un premio per chi risiede in Italia e l'UFSP lo approva. Un adulto senza infortuni paga tra 279.00 e 487.20 franchi al mese nel 2026 ([UFSP, premi per l'Italia](https://www.priminfo.admin.ch/downloads/praemien_eu_2026.pdf)) e tra 306.90 e 509.40 nel 2027.",
      en:
        "In 2026 the average monthly premium for people living in Ticino is CHF 582.30 for adults, CHF 404.20 for young adults and CHF 148.20 for children. Differences between cantons are wide: for an adult, CHF 321.40 in Appenzell Innerrhoden and CHF 585.40 in Geneva. In 2027 the Ticino figures are CHF 603.60 for adults (+3.7%), CHF 418.40 for young adults (+3.5%) and CHF 153.20 for children (+3.4%). All the figures come from the FOPH table of September 2026, which slightly revised the 2026 premiums published a year earlier ([FOPH, average premiums 2026/2027](https://cms.news.admin.ch/fileservice/sdweb-docs-prod-nsbcch-files/files/2026/09/29/f21880a8-516b-414a-8044-15f6e1c84c18.pdf)). If you live in Italy and choose LAMal, you do not pay the Ticino premium: each health insurer sets a premium for people who live in Italy and the FOPH approves it. An adult without accident cover pays between CHF 279.00 and CHF 487.20 a month in 2026 ([FOPH, premiums for Italy](https://www.priminfo.admin.ch/downloads/praemien_eu_2026.pdf)) and between CHF 306.90 and CHF 509.40 in 2027.",
      de:
        "2026 beträgt die mittlere Monatsprämie für Personen mit Wohnsitz im Tessin 582.30 Franken für Erwachsene, 404.20 Franken für junge Erwachsene und 148.20 Franken für Kinder. Zwischen den Kantonen gibt es grosse Unterschiede: Erwachsene zahlen in Appenzell Innerrhoden 321.40 Franken, in Genf 585.40 Franken. 2027 sind es im Tessin 603.60 Franken für Erwachsene (+3,7 %), 418.40 Franken für junge Erwachsene (+3,5 %) und 153.20 Franken für Kinder (+3,4 %). Alle Werte stammen aus der BAG-Tabelle vom September 2026, die die ein Jahr zuvor veröffentlichten Prämien 2026 leicht angepasst hat ([BAG, mittlere Prämien 2026/2027](https://cms.news.admin.ch/fileservice/sdweb-docs-prod-nsbcch-files/files/2026/09/29/f21880a8-516b-414a-8044-15f6e1c84c18.pdf)). Wer in Italien wohnt und sich für die Versicherung nach KVG entscheidet, zahlt nicht die Tessiner Prämie: Jede Krankenkasse legt eine Prämie für Versicherte mit Wohnsitz in Italien fest, die das BAG genehmigt. Erwachsene ohne Unfalldeckung zahlen 2026 zwischen 279.00 und 487.20 Franken pro Monat ([BAG, Prämien für Italien](https://www.priminfo.admin.ch/downloads/praemien_eu_2026.pdf)), 2027 zwischen 306.90 und 509.40 Franken.",
      fr:
        "En 2026, la prime mensuelle moyenne pour les personnes domiciliées au Tessin est de 582.30 francs pour les adultes, 404.20 francs pour les jeunes adultes et 148.20 francs pour les enfants. Les écarts entre cantons sont importants : pour un adulte, 321.40 francs en Appenzell Rhodes-Intérieures et 585.40 francs à Genève. En 2027, au Tessin, on passe à 603.60 francs pour les adultes (+3,7 %), 418.40 francs pour les jeunes adultes (+3,5 %) et 153.20 francs pour les enfants (+3,4 %). Toutes les valeurs viennent du tableau de l'OFSP de septembre 2026, qui a légèrement révisé les primes 2026 publiées un an plus tôt ([OFSP, primes moyennes 2026/2027](https://cms.news.admin.ch/fileservice/sdweb-docs-prod-nsbcch-files/files/2026/09/29/f21880a8-516b-414a-8044-15f6e1c84c18.pdf)). Si vous habitez en Italie et choisissez la LAMal, vous ne payez pas la prime du Tessin : chaque caisse maladie fixe une prime pour les personnes domiciliées en Italie, approuvée par l'OFSP. Un adulte sans couverture accidents paie entre 279.00 et 487.20 francs par mois en 2026 ([OFSP, primes pour l'Italie](https://www.priminfo.admin.ch/downloads/praemien_eu_2026.pdf)) et entre 306.90 et 509.40 francs en 2027.",
    },
    relatedLinks: [
      {
        href: '/statistiche/premi-malattia-comuni/',
        label: {
          it: 'Confronto premi LAMal',
          en: 'LAMal premium comparison',
          de: 'KVG-Prämienvergleich',
          fr: 'Comparaison des primes LAMal',
        },
      },
    ],
    sources: [
      'https://cms.news.admin.ch/fileservice/sdweb-docs-prod-nsbcch-files/files/2026/09/29/f21880a8-516b-414a-8044-15f6e1c84c18.pdf',
      'https://www.priminfo.admin.ch/downloads/praemien_eu_2026.pdf',
      'https://www.priminfo.admin.ch/downloads/gesamtbericht_eu-2027.pdf',
    ],
  },
  {
    id: 'lamal-cambio-assicuratore',
    category: 'lamal',
    question: {
      it: 'Come cambio assicuratore LAMal e quando?',
      en: 'How do I change LAMal insurer and when?',
      de: 'Wie und wann wechsle ich die KVG-Versicherung?',
      fr: 'Comment et quand changer d\'assureur LAMal ?',
    },
    answer: {
      it:
        "La LAMal garantisce la libera scelta dell'assicuratore (art. 7 LAMal) [fonte: Fedlex LAMal RS 832.10]. Si può disdire la polizza per il 31 dicembre inviando la lettera raccomandata entro il 30 novembre, oppure per il 30 giugno con preavviso al 31 marzo (solo se la franchigia è quella minima CHF 300). La disdetta per aumento del premio deve avvenire entro un mese dal ricevimento della comunicazione. Nessun certificato medico è richiesto per l'assicurazione di base, che gli assicuratori devono accettare per obbligo. Le complementari invece possono rifiutare o applicare sovrappremi. Confronta sempre su priminfo.admin.ch e verifica il modello (famiglia, HMO, Telmed) e la franchigia scelta.",
      en:
        "LAMal guarantees free choice of insurer (art. 7) [source: Fedlex LAMal RS 832.10]. You can cancel by 31 December (registered letter by 30 November) or by 30 June (notice by 31 March) — the latter only with the CHF 300 minimum deductible. Cancellation due to premium increase must be filed within one month of notice. No medical certificate is required for basic insurance; insurers must accept applicants. Supplementary covers can refuse or apply surcharges. Always compare on priminfo.admin.ch and check model and deductible.",
      de:
        "Das KVG garantiert freie Versichererwahl (Art. 7) [Quelle: Fedlex KVG SR 832.10]. Kündigung per 31. Dezember (eingeschriebener Brief bis 30. November) oder per 30. Juni (Kündigung bis 31. März) — Letzteres nur bei Mindestfranchise CHF 300. Kündigung wegen Prämienerhöhung innert 1 Monat ab Mitteilung. Für die Grundversicherung kein Arztzeugnis nötig; Annahmepflicht. Zusatzversicherungen können ablehnen oder Zuschläge erheben. Vergleich auf priminfo.admin.ch.",
      fr:
        "La LAMal garantit le libre choix de l'assureur (art. 7) [source : Fedlex LAMal RS 832.10]. Résiliation au 31 décembre (lettre recommandée avant 30 novembre) ou au 30 juin (préavis au 31 mars) — ce dernier uniquement avec franchise minimale CHF 300. Résiliation pour hausse de prime : 1 mois dès réception. Aucun certificat médical pour l'assurance de base, obligation d'accepter. Les complémentaires peuvent refuser ou majorer. Comparer sur priminfo.admin.ch.",
    },
    sources: [
      'https://www.fedlex.admin.ch/eli/cc/1995/1328_1328_1328/it',
      'https://www.priminfo.admin.ch/',
    ],
  },
  {
    id: 'lamal-cure-dentali',
    category: 'lamal',
    question: {
      it: 'Le cure dentarie sono coperte dalla LAMal?',
      en: 'Does LAMal cover dental care?',
      de: 'Werden Zahnbehandlungen von der KVG gedeckt?',
      fr: 'Les soins dentaires sont-ils couverts par la LAMal ?',
    },
    answer: {
      it:
        "No, in via generale. L'art. 31 LAMal copre solo cure dentarie causate da malattia grave e inevitabile (es. leucemia, AIDS) o da incidente (se non c'è LAINF) [fonte: Fedlex LAMal RS 832.10]. Otturazioni, igiene, ortodonzia e protesi non sono rimborsate dalla base. Per queste prestazioni occorre una assicurazione complementare dentaria (da CHF 15-40 al mese) o una polizza privata con tetto annuo (CHF 1.500-3.000). Alcune polizze complementari rimborsano fino al 75% dei costi dopo un periodo di attesa di 3-6 mesi. Il frontaliere può anche farsi curare in Italia a prezzi più bassi usando il SSN o studi privati transfrontalieri: nessun rimborso LAMal, ma costi generalmente 40-60% inferiori rispetto alla Svizzera.",
      en:
        "Generally no. LAMal art. 31 covers dental care only if caused by serious unavoidable illness (e.g. leukaemia, AIDS) or by accident (without LAINF) [source: Fedlex LAMal RS 832.10]. Fillings, cleaning, orthodontics and prostheses are not reimbursed by basic insurance. Supplementary dental cover (CHF 15-40/month) or private policies with annual caps (CHF 1,500-3,000) are needed. Some supplementary plans reimburse up to 75% after 3-6 months waiting. Cross-border workers may also get treated in Italy at much lower prices via SSN or private cross-border practices: no LAMal reimbursement, but costs typically 40-60% lower.",
      de:
        "Grundsätzlich nein. KVG Art. 31 deckt zahnärztliche Leistungen nur bei schwerer, unvermeidbarer Krankheit (z. B. Leukämie, AIDS) oder Unfall (ohne UVG) [Quelle: Fedlex KVG SR 832.10]. Füllungen, Hygiene, Zahnspange und Prothesen sind nicht Teil der Grundversicherung. Nötig ist eine Zahnzusatzversicherung (CHF 15-40/Monat) oder Privatpolice mit Jahreslimit (CHF 1'500-3'000). Manche Zusatzversicherungen erstatten bis 75 % nach 3-6 Monaten Wartezeit. Behandlung in Italien via SSN oder grenznahe Privatpraxen ist 40-60 % günstiger — keine KVG-Erstattung.",
      fr:
        "En règle générale non. L'art. 31 LAMal ne couvre que les soins dentaires causés par maladie grave et inévitable (leucémie, SIDA…) ou accident (sans LAA) [source : Fedlex LAMal RS 832.10]. Plombages, hygiène, orthodontie et prothèses ne sont pas remboursés par l'assurance de base. Il faut une complémentaire dentaire (CHF 15-40/mois) ou une police privée avec plafond annuel (CHF 1 500-3 000). Certaines complémentaires remboursent jusqu'à 75 % après 3-6 mois de carence. Les frontaliers peuvent aussi se faire soigner en Italie (SSN ou privé transfrontalier) à des prix 40-60 % plus bas, sans remboursement LAMal.",
    },
    sources: [
      'https://www.fedlex.admin.ch/eli/cc/1995/1328_1328_1328/it',
    ],
  },
  {
    id: 'lamal-infortuni-copertura-lainf',
    category: 'lamal',
    question: {
      it: 'Devo includere la copertura infortuni nella LAMal?',
      en: 'Should I include accident cover in LAMal?',
      de: 'Muss ich die Unfalldeckung in die KVG einschliessen?',
      fr: 'Dois-je inclure la couverture accidents dans la LAMal ?',
    },
    answer: {
      it:
        "Se lavori almeno 8 ore/settimana presso un datore di lavoro svizzero sei coperto obbligatoriamente dalla LAINF (Legge infortuni, RS 832.20) contro gli infortuni professionali e non professionali [fonte: Fedlex LAINF RS 832.20]. In questo caso puoi sospendere la copertura infortuni nella LAMal, riducendo il premio di circa CHF 8-15/mese. Comunica per iscritto all'assicuratore LAMal la sospensione allegando attestato del datore. Se cambi lavoro, sei disoccupato o riduci l'orario sotto le 8 ore, devi riattivare la copertura LAMal entro un mese. I frontalieri con più datori di lavoro part-time sommano le ore per verificare la soglia. Per infortuni all'estero valgono le stesse regole, con copertura in Italia ai tariffari SSN.",
      en:
        "If you work at least 8 hours/week for a Swiss employer you are automatically covered by LAINF (Accident Insurance Law, RS 832.20) for work and leisure accidents [source: Fedlex LAINF RS 832.20]. You can then suspend accident cover in LAMal, saving about CHF 8-15/month. Notify your LAMal insurer in writing with employer certificate. If you change jobs, become unemployed or drop below 8 hours, reactivate LAMal cover within one month. Workers with multiple part-time employers aggregate hours. For accidents abroad, Italian SSN rates apply.",
      de:
        "Bei mindestens 8 Wochenstunden beim Schweizer Arbeitgeber besteht obligatorische UVG-Deckung (SR 832.20) für Berufs- und Freizeitunfälle [Quelle: Fedlex UVG SR 832.20]. Dann kann die Unfalldeckung in der KVG sistiert werden (Prämie -CHF 8-15/Monat). Schriftliche Meldung an KVG-Versicherer mit Arbeitgeberbescheinigung. Bei Stellenwechsel, Arbeitslosigkeit oder weniger als 8 Stunden KVG-Deckung binnen 1 Monat reaktivieren. Teilzeitstunden werden addiert. Auslandsunfälle zu SSN-Tarifen.",
      fr:
        "Avec au moins 8 heures/semaine chez un employeur suisse, couverture LAA obligatoire (RS 832.20) pour accidents professionnels et non professionnels [source : Fedlex LAA RS 832.20]. Possibilité de suspendre la couverture accidents dans la LAMal (-CHF 8-15/mois). Notification écrite à l'assureur LAMal avec attestation employeur. En cas de changement, chômage ou sous 8 heures, réactivation sous 1 mois. Heures cumulées si plusieurs employeurs partiels. Accidents à l'étranger : tarifs SSN italiens.",
    },
    sources: [
      'https://www.fedlex.admin.ch/eli/cc/1982/1676_1676_1676/it',
    ],
  },
];

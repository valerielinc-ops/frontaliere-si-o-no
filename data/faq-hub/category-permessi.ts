import type { FaqHubEntry } from './types';

/**
 * FAQ hub — category "permessi" (AE-5, 10/100).
 *
 * Scope: permessi G, B, passaggio G→B, rinnovi, residenza,
 * regola 45 min / 20 km, ricongiungimento familiare.
 */
export const FAQ_permessi: ReadonlyArray<FaqHubEntry> = [
  {
    id: 'permessi-differenza-g-b',
    category: 'permessi',
    question: {
      it: 'Qual è la differenza tra permesso G e permesso B?',
      en: 'What is the difference between G and B permits?',
      de: 'Was ist der Unterschied zwischen G- und B-Bewilligung?',
      fr: 'Quelle est la différence entre les permis G et B ?',
    },
    answer: {
      it:
        "Conta dove abiti. Chi risiede in Italia e torna a casa almeno una volta alla settimana ha il permesso G; chi trasferisce la residenza in Svizzera chiede il permesso B ([Accordo sulla libera circolazione, allegato I](https://www.fedlex.admin.ch/eli/cc/2002/243/it)). Per i cittadini UE/AELS il permesso G vale in tutta la Svizzera, senza limiti di distanza dal confine, ma non dà diritto a risiedere in Svizzera. Nessuna norma obbliga i frontalieri a passare dal permesso G al permesso B, né nel 2026 né nel 2027. Il tipo di permesso non cambia i contributi: chi lavora in Svizzera paga AVS, AI, IPG e disoccupazione, e il secondo pilastro se il salario supera la soglia di legge. Con il permesso G si paga l'imposta alla fonte e i nuovi frontalieri dichiarano lo stesso stipendio anche in Italia. Chi risiede in Ticino con il permesso B passa alla tassazione ordinaria obbligatoria se il salario supera i 120.000 CHF lordi l'anno ([Cantone Ticino](https://www4.ti.ch/dfe/dc/dichiarazione/imposte-alla-fonte-1/richiesta-di-correzione-dellimposizione-alla-fonte)).",
      en:
        "What matters is where you live. People who live in Italy and go home at least once a week hold a G permit; people who move their residence to Switzerland apply for a B permit ([Agreement on the Free Movement of Persons, Annex I](https://www.fedlex.admin.ch/eli/cc/2002/243/it)). For EU/EFTA citizens the G permit is valid throughout Switzerland, with no limit on distance from the border, but it gives no right to live in Switzerland. No rule requires cross-border workers to switch from a G permit to a B permit, in 2026 or in 2027. The type of permit does not change your contributions: if you work in Switzerland you pay OASI, DI, EO and unemployment insurance, plus the second pillar if your salary is above the legal threshold. G permit holders pay tax at source, and new cross-border workers also declare the same salary in Italy. People living in Ticino on a B permit move to mandatory ordinary assessment once their gross salary exceeds CHF 120,000 a year ([Canton Ticino](https://www4.ti.ch/dfe/dc/dichiarazione/imposte-alla-fonte-1/richiesta-di-correzione-dellimposizione-alla-fonte)).",
      de:
        "Entscheidend ist der Wohnort. Wer in Italien wohnt und mindestens einmal pro Woche nach Hause zurückkehrt, hat den Ausweis G; wer seinen Wohnsitz in die Schweiz verlegt, beantragt den Ausweis B ([Freizügigkeitsabkommen, Anhang I](https://www.fedlex.admin.ch/eli/cc/2002/243/de)). Für Staatsangehörige der EU/EFTA gilt der Ausweis G in der ganzen Schweiz, ohne Begrenzung der Entfernung zur Grenze, gibt aber kein Recht auf Wohnsitz in der Schweiz. Keine Vorschrift verpflichtet Grenzgängerinnen und Grenzgänger, vom Ausweis G zum Ausweis B zu wechseln, weder 2026 noch 2027. Die Art der Bewilligung ändert nichts an den Beiträgen: Wer in der Schweiz arbeitet, zahlt AHV, IV, EO und ALV sowie die zweite Säule, wenn der Lohn über der gesetzlichen Schwelle liegt. Mit dem Ausweis G zahlt man Quellensteuer, und neue Grenzgänger deklarieren denselben Lohn auch in Italien. Wer mit dem Ausweis B im Tessin wohnt, wird ab einem Bruttolohn von mehr als 120'000 CHF pro Jahr obligatorisch ordentlich veranlagt ([Kanton Tessin](https://www4.ti.ch/dfe/dc/dichiarazione/imposte-alla-fonte-1/richiesta-di-correzione-dellimposizione-alla-fonte)).",
      fr:
        "C'est le lieu de résidence qui compte. Si vous habitez en Italie et rentrez chez vous au moins une fois par semaine, vous avez un permis G ; si vous transférez votre domicile en Suisse, vous demandez un permis B ([Accord sur la libre circulation, annexe I](https://www.fedlex.admin.ch/eli/cc/2002/243/fr)). Pour les ressortissants de l'UE/AELE, le permis G est valable dans toute la Suisse, sans limite de distance par rapport à la frontière, mais il ne donne pas le droit d'habiter en Suisse. Aucune règle n'oblige les frontaliers à passer du permis G au permis B, ni en 2026 ni en 2027. Le type de permis ne change pas les cotisations : quiconque travaille en Suisse paie l'AVS, l'AI, les APG et l'assurance-chômage, ainsi que le deuxième pilier si le salaire dépasse le seuil légal. Avec le permis G, on paie l'impôt à la source, et les nouveaux frontaliers déclarent aussi le même salaire en Italie. Les personnes domiciliées au Tessin avec un permis B passent à la taxation ordinaire obligatoire si leur salaire brut dépasse 120 000 CHF par an ([Canton du Tessin](https://www4.ti.ch/dfe/dc/dichiarazione/imposte-alla-fonte-1/richiesta-di-correzione-dellimposizione-alla-fonte)).",
    },
    relatedLinks: [
      {
        href: {
          it: '/guida-frontaliere/permessi-di-lavoro/',
          en: '/en/cross-border-guide/work-permits-guide/',
          de: '/de/grenzgaenger-ratgeber/arbeitsbewilligungen/',
          fr: '/fr/guide-frontalier/permis-de-travail/',
        },
        label: {
          it: 'Guida ai permessi di lavoro',
          en: 'Work permits guide',
          de: 'Leitfaden Arbeitsbewilligungen',
          fr: 'Guide des permis de travail',
        },
      },
    ],
    sources: [
      'https://www.fedlex.admin.ch/eli/cc/2002/243/it',
      'https://www.fedlex.admin.ch/eli/cc/2007/758/it',
      'https://www4.ti.ch/dfe/dc/dichiarazione/imposte-alla-fonte-1/richiesta-di-correzione-dellimposizione-alla-fonte',
    ],
  },
  {
    id: 'permessi-regola-45-minuti',
    category: 'permessi',
    question: {
      it: 'Esiste ancora la regola dei 20 km o dei 45 minuti per i frontalieri?',
      en: 'Is the 20 km / 45 minutes rule for cross-border workers still in force?',
      de: 'Gilt die 20-km- oder 45-Minuten-Regel für Grenzgänger noch?',
      fr: 'La règle des 20 km ou 45 minutes pour frontaliers est-elle encore en vigueur ?',
    },
    titleShort: {
      it: 'Esiste ancora la regola dei 20 km o 45 minuti per i frontalieri?',
      en: 'Is the 20 km / 45 min rule for cross-border workers still valid?',
      fr: 'Frontaliers : la règle des 20 km ou 45 minutes existe-t-elle ?',
    },
    answer: {
      it:
        "In forma diversa. Per i cittadini UE/AELS la SEM indica che non esistono più zone di frontiera: il permesso G non richiede una distanza o un tempo massimo, ma il rientro di regola quotidiano o almeno settimanale. La zona di frontiera resta per i cittadini di Stati terzi. Ai fini fiscali la zona di 20 km è una condizione per essere frontaliere sia vecchio sia nuovo: l'Accordo CH-IT 2020 (art. 2) richiede la residenza in un Comune il cui territorio si trovi, in tutto o in parte, entro 20 km dal confine [fonte: Fedlex SR 0.642.045.43]. Vecchi e nuovi si distinguono in base all'attività svolta nel periodo 31/12/2018-17/07/2023. L'Accordo non prevede limiti di tempo di percorrenza; i 45 giorni dell'Accordo riguardano invece il mancato rientro per motivi professionali.",
      en:
        "In a different form. For EU/EFTA nationals SEM states that border zones no longer exist: the G permit requires no maximum distance or travel time, only a return home that is normally daily or at least weekly. The border zone still applies to third-country nationals. For tax purposes the 20 km zone is a condition for being a cross-border worker, old or new: the CH-IT 2020 Agreement (art. 2) requires residence in a municipality whose territory lies, entirely or partly, within 20 km of the border [source: Fedlex SR 0.642.045.43]. Old and new workers are distinguished by their activity in the period 31/12/2018-17/07/2023. The Agreement sets no travel-time limit; its 45 days concern non-return for work reasons.",
      de:
        "In anderer Form. Für EU/EFTA-Bürger gibt es laut SEM keine Grenzzonen mehr: Die G-Bewilligung verlangt keine maximale Distanz oder Reisezeit, sondern die in der Regel tägliche oder mindestens wöchentliche Rückkehr. Für Drittstaatsangehörige bleibt die Grenzzone bestehen. Steuerlich ist die 20-km-Zone eine Voraussetzung für alte wie neue Grenzgänger: Das CH-IT-Abkommen 2020 (Art. 2) verlangt den Wohnsitz in einer Gemeinde, deren Gebiet ganz oder teilweise innerhalb von 20 km von der Grenze liegt [Quelle: Fedlex SR 0.642.045.43]. Alte und neue Grenzgänger unterscheiden sich durch die Tätigkeit im Zeitraum 31.12.2018-17.07.2023. Das Abkommen kennt keine Reisezeitgrenze; seine 45 Tage betreffen die Nichtrückkehr aus beruflichen Gründen.",
      fr:
        "Sous une autre forme. Pour les ressortissants UE/AELE, le SEM indique que les zones frontalières n'existent plus : le permis G n'exige ni distance ni durée de trajet maximale, seulement un retour en règle générale quotidien ou au moins hebdomadaire. La zone frontalière subsiste pour les ressortissants d'États tiers. Fiscalement, la zone de 20 km est une condition pour être frontalier, ancien ou nouveau : l'Accord CH-IT 2020 (art. 2) exige la résidence dans une commune dont le territoire se trouve, en tout ou partie, à moins de 20 km de la frontière [source : Fedlex SR 0.642.045.43]. Anciens et nouveaux se distinguent par l'activité exercée durant la période 31/12/2018-17/07/2023. L'Accord ne fixe aucune limite de temps de trajet ; ses 45 jours concernent le non-retour pour raisons professionnelles.",
    },
    sources: [
      'https://www.fedlex.admin.ch/eli/oc/2023/410/it',
      'https://www.sem.admin.ch/sem/en/home/themen/aufenthalt/eu_efta/ausweis_g_eu_efta.html',
      'https://www.sem.admin.ch/sem/en/home/themen/aufenthalt/nicht_eu_efta/ausweis_g__grenzgaengerbewilligung.html',
      'https://www.sem.admin.ch/sem/it/home/themen/aufenthalt/eu_efta.html',
    ],
  },
  {
    id: 'permessi-rinnovo-g-scadenza',
    category: 'permessi',
    question: {
      it: 'Quanto dura il permesso G e come si rinnova?',
      en: 'How long is the G permit valid and how is it renewed?',
      de: 'Wie lange ist die G-Bewilligung gültig und wie wird sie erneuert?',
      fr: 'Quelle est la durée du permis G et comment le renouveler ?',
    },
    answer: {
      it:
        "Per i cittadini UE/AELS il permesso G dura cinque anni se il contratto è a tempo indeterminato o supera un anno; altrimenti dura quanto il contratto ([Accordo sulla libera circolazione, allegato I art. 7](https://www.fedlex.admin.ch/eli/cc/2002/243/it)). Vale in tutta la Svizzera, senza limiti di distanza dal confine. Il rinnovo non è automatico: in Ticino va chiesto all'Ufficio della migrazione almeno 14 giorni prima della scadenza ([Cantone Ticino, avvertenze sul permesso G](https://m4.ti.ch/fileadmin/DI/DI_DI/SEZPOP/documentazione/avvertenze/2017/G_Avvertenze_Cittadini_UE-27_AELS_e_datori_di_lavoro.pdf)). Se cambi datore di lavoro non ti serve un nuovo permesso, ma devi comunicarlo all'autorità cantonale prima di iniziare ([OLCP, art. 9](https://www.fedlex.admin.ch/eli/cc/2002/261/it)). Se smetti di lavorare, in Ticino lo comunichi entro 14 giorni e il permesso G perde validità dopo sei mesi. Per i cittadini di Stati che non fanno parte dell'UE o dell'AELS le regole sono diverse.",
      en:
        "For EU/EFTA citizens the G permit lasts five years if the contract is open-ended or longer than one year; otherwise it lasts as long as the contract ([Agreement on the Free Movement of Persons, Annex I art. 7](https://www.fedlex.admin.ch/eli/cc/2002/243/it)). It is valid throughout Switzerland, with no limit on distance from the border. Renewal is not automatic: in Ticino you must apply to the Migration Office at least 14 days before it expires ([Canton Ticino, notes on the G permit, in Italian](https://m4.ti.ch/fileadmin/DI/DI_DI/SEZPOP/documentazione/avvertenze/2017/G_Avvertenze_Cittadini_UE-27_AELS_e_datori_di_lavoro.pdf)). If you change employer you do not need a new permit, but you must notify the cantonal authority before you start ([OLCP art. 9, in Italian](https://www.fedlex.admin.ch/eli/cc/2002/261/it)). If you stop working, in Ticino you must give notice within 14 days and the G permit loses its validity after six months. Different rules apply to citizens of countries outside the EU and EFTA.",
      de:
        "Für Staatsangehörige der EU/EFTA ist der Ausweis G fünf Jahre gültig, wenn der Arbeitsvertrag unbefristet ist oder länger als ein Jahr dauert; sonst gilt er so lange wie der Vertrag ([Freizügigkeitsabkommen, Anhang I Art. 7](https://www.fedlex.admin.ch/eli/cc/2002/243/de)). Er gilt in der ganzen Schweiz, ohne Begrenzung der Entfernung zur Grenze. Die Verlängerung erfolgt nicht automatisch: Im Tessin muss sie mindestens 14 Tage vor Ablauf beim Migrationsamt beantragt werden ([Kanton Tessin, Hinweise zum Ausweis G, italienisch](https://m4.ti.ch/fileadmin/DI/DI_DI/SEZPOP/documentazione/avvertenze/2017/G_Avvertenze_Cittadini_UE-27_AELS_e_datori_di_lavoro.pdf)). Bei einem Stellenwechsel brauchst du keinen neuen Ausweis, musst den Wechsel aber der kantonalen Behörde melden, bevor du die neue Stelle antrittst ([VFP, Art. 9](https://www.fedlex.admin.ch/eli/cc/2002/261/de)). Wenn du nicht mehr arbeitest, meldest du das im Tessin innert 14 Tagen; der Ausweis G verliert seine Gültigkeit nach sechs Monaten. Für Staatsangehörige von Ländern ausserhalb der EU und der EFTA gelten andere Regeln.",
      fr:
        "Pour les ressortissants de l'UE/AELE, le permis G dure cinq ans si le contrat est à durée indéterminée ou dépasse un an ; sinon, il dure autant que le contrat ([Accord sur la libre circulation, annexe I art. 7](https://www.fedlex.admin.ch/eli/cc/2002/243/fr)). Il est valable dans toute la Suisse, sans limite de distance par rapport à la frontière. Le renouvellement n'est pas automatique : au Tessin, il faut le demander à l'office des migrations au moins 14 jours avant l'échéance ([Canton du Tessin, informations sur le permis G, en italien](https://m4.ti.ch/fileadmin/DI/DI_DI/SEZPOP/documentazione/avvertenze/2017/G_Avvertenze_Cittadini_UE-27_AELS_e_datori_di_lavoro.pdf)). Si vous changez d'employeur, vous n'avez pas besoin d'un nouveau permis, mais vous devez l'annoncer à l'autorité cantonale avant de commencer ([OLCP, art. 9](https://www.fedlex.admin.ch/eli/cc/2002/261/fr)). Si vous cessez de travailler, au Tessin vous l'annoncez dans les 14 jours et le permis G perd sa validité après six mois. D'autres règles s'appliquent aux ressortissants d'États hors de l'UE et de l'AELE.",
    },
    sources: [
      'https://www.fedlex.admin.ch/eli/cc/2002/243/it',
      'https://www.fedlex.admin.ch/eli/cc/2002/261/it',
      'https://m4.ti.ch/fileadmin/DI/DI_DI/SEZPOP/documentazione/avvertenze/2017/G_Avvertenze_Cittadini_UE-27_AELS_e_datori_di_lavoro.pdf',
    ],
  },
  {
    id: 'permessi-trasferimento-residenza-b',
    category: 'permessi',
    question: {
      it: 'Come passo dal permesso G al permesso B?',
      en: 'How do I switch from G permit to B permit?',
      de: 'Wie wechsle ich von der G- zur B-Bewilligung?',
      fr: 'Comment passer du permis G au permis B ?',
    },
    answer: {
      it:
        "Occorre trasferire la residenza effettiva in Svizzera (art. 33 LStrI) [fonte: Fedlex LStrI RS 142.20]. La procedura: (1) trovare alloggio in Svizzera e firmare contratto di locazione; (2) notificare l'arrivo al Controllo abitanti del Comune entro 14 giorni con passaporto, contratto di lavoro e contratto di locazione; (3) il Comune inoltra la richiesta al Servizio migrazione; (4) ritirare il permesso biometrico in 4-8 settimane. Costo: circa CHF 120-160. Contestualmente occorre iscriversi all'AIRE presso il Comune italiano di provenienza entro 90 giorni, cancellarsi dal SSN italiano e attivare LAMal svizzera. Il reddito non è un requisito del permesso B: i 120.000 CHF lordi annui sono solo la soglia oltre la quale, per chi risiede in Svizzera, la tassazione ordinaria diventa obbligatoria. Il passaggio non è mai imposto: serve solo a chi si trasferisce.",
      en:
        "You must effectively move to Switzerland (FNA art. 33) [source: Fedlex FNA RS 142.20]. Procedure: (1) find a Swiss dwelling and sign a lease; (2) notify the Municipal registry office within 14 days of arrival with passport, work contract and lease; (3) the Commune forwards the request to the Migration Office; (4) collect the biometric permit in 4-8 weeks. Cost: about CHF 120-160. You must also register at AIRE at your Italian originating municipality within 90 days, deregister from the Italian SSN and activate Swiss LAMal. Income is not a requirement for the B permit: CHF 120,000 gross a year is only the threshold above which ordinary assessment becomes mandatory for Swiss residents. You are never forced to switch: only people who move to Switzerland need a B permit.",
      de:
        "Tatsächlicher Wohnsitzwechsel in die Schweiz (AIG Art. 33) [Quelle: Fedlex AIG SR 142.20]. Ablauf: (1) Schweizer Wohnung mieten; (2) innert 14 Tagen beim Einwohnerkontrollamt anmelden mit Pass, Arbeitsvertrag, Mietvertrag; (3) Gemeinde leitet an Migrationsdienst weiter; (4) biometrische Bewilligung in 4-8 Wochen abholen. Kosten ~CHF 120-160. Zeitgleich Eintrag im italienischen AIRE-Register (90 Tage), Austritt aus SSN, KVG-Abschluss. Das Einkommen ist keine Voraussetzung für den Ausweis B: 120'000 CHF brutto pro Jahr sind nur die Schwelle, ab der die ordentliche Veranlagung für Personen mit Wohnsitz in der Schweiz obligatorisch wird. Einen Zwang zum Wechsel gibt es nicht: Den Ausweis B braucht nur, wer in die Schweiz zieht.",
      fr:
        "Transfert effectif du domicile en Suisse (LEI art. 33) [source : Fedlex LEI RS 142.20]. Procédure : (1) trouver un logement et signer un bail ; (2) annoncer l'arrivée au Contrôle des habitants de la commune dans les 14 jours avec passeport, contrat de travail et bail ; (3) la commune transmet au Service des migrations ; (4) retrait du permis biométrique en 4-8 semaines. Coût ~CHF 120-160. Il faut aussi s'inscrire à l'AIRE dans la commune italienne sous 90 jours, se désinscrire du SSN italien et souscrire la LAMal. Le revenu n'est pas une condition du permis B : 120 000 CHF bruts par an ne sont que le seuil au-delà duquel la taxation ordinaire devient obligatoire pour les personnes domiciliées en Suisse. Le changement n'est jamais imposé : seul celui qui s'installe en Suisse a besoin du permis B.",
    },
    sources: [
      'https://www.fedlex.admin.ch/eli/cc/2007/758/it',
    ],
  },
  {
    id: 'permessi-ricongiungimento-familiare-g',
    category: 'permessi',
    question: {
      it: 'Posso portare la famiglia in Svizzera con il permesso G?',
      en: 'Can I bring my family to Switzerland under the G permit?',
      de: 'Kann ich meine Familie mit der G-Bewilligung in die Schweiz bringen?',
      fr: 'Puis-je faire venir ma famille en Suisse avec le permis G ?',
    },
    titleShort: {
      de: 'Familiennachzug mit der G-Bewilligung in die Schweiz möglich?',
    },
    answer: {
      it:
        "Il permesso G non prevede diritto automatico al ricongiungimento in Svizzera perché non conferisce residenza (art. 42 LStrI si applica ai permessi di dimora). Tuttavia il Regolamento ALC Allegato I, art. 3, consente al coniuge e ai figli di cittadini UE/AELS di installarsi nel luogo di lavoro del lavoratore se vi sono motivi comprovati (scuola internazionale, formazione) [fonte: Fedlex ALC SR 0.142.112.681]. In pratica, il ricongiungimento richiede in Svizzera un alloggio adeguato e risorse sufficienti, e va richiesto al Servizio migrazione. Più comune è il contrario: il frontaliere mantiene la famiglia in Italia e rientra ogni sera. Se si vuole stabilmente convivere in Svizzera conviene convertire in permesso B, che dà pieno diritto al ricongiungimento.",
      en:
        "The G permit does not give an automatic family reunification right in Switzerland because it is not a residence permit (FNA art. 42 applies to settlement permits). However AFMP Annex I art. 3 allows spouses and children of EU/EFTA nationals to settle at the worker's place of work if justified (international school, training) [source: Fedlex AFMP SR 0.142.112.681]. In practice, reunification requires suitable housing and sufficient means, submitted to the Migration Office. More commonly the worker keeps the family in Italy and returns each night. Converting to a B permit is simpler for permanent cohabitation.",
      de:
        "Die G-Bewilligung gewährt keinen automatischen Familiennachzug in die Schweiz, da sie keine Aufenthaltsbewilligung ist (AIG Art. 42 gilt für Niederlassung). FZA Anhang I Art. 3 erlaubt jedoch Ehepartnern und Kindern von EU/EFTA-Bürgern die Niederlassung am Arbeitsort bei triftigem Grund (internationale Schule, Ausbildung) [Quelle: Fedlex FZA SR 0.142.112.681]. Nachzug verlangt geeignete Wohnung und ausreichende Mittel, Antrag beim Migrationsdienst. Häufiger bleibt die Familie in Italien. Zur dauerhaften Ansiedlung ist der B-Wechsel einfacher.",
      fr:
        "Le permis G ne donne pas de droit automatique au regroupement familial en Suisse car il n'est pas un permis de résidence (LEI art. 42 pour les permis d'établissement). Toutefois l'Annexe I de l'ALCP art. 3 permet au conjoint et enfants des citoyens UE/AELE de s'installer au lieu de travail pour motif justifié (école internationale, formation) [source : Fedlex ALCP RS 0.142.112.681]. En pratique, logement adéquat et ressources suffisantes requis, demande au Service des migrations. Le plus souvent la famille reste en Italie. Pour une cohabitation stable, passer au permis B.",
    },
    sources: [
      'https://www.fedlex.admin.ch/eli/cc/2002/243/it',
    ],
  },
  {
    id: 'permessi-residenza-aire-italia',
    category: 'permessi',
    question: {
      it: 'Devo iscrivermi all\'AIRE se ho il permesso G?',
      en: 'Must I register with AIRE if I hold a G permit?',
      de: 'Muss ich mich beim AIRE registrieren, wenn ich eine G-Bewilligung habe?',
      fr: 'Dois-je m\'inscrire à l\'AIRE si je détiens un permis G ?',
    },
    titleShort: {
      it: 'Permesso G e iscrizione AIRE',
      de: 'Muss ich mich mit G-Bewilligung beim AIRE registrieren?',
    },
    answer: {
      it:
        "No. L'AIRE (Anagrafe Italiani Residenti all'Estero) riguarda i cittadini italiani che trasferiscono la residenza fuori d'Italia per oltre 12 mesi [fonte: Ministero Affari Esteri, dlgs 470/1988]. Il frontaliere con permesso G mantiene residenza anagrafica in Italia, quindi NON si iscrive all'AIRE. Se invece trasferisce il domicilio in Svizzera (permesso B o C) deve iscriversi all'AIRE entro 90 giorni tramite consolato italiano di Lugano (portale FAST IT) e cancellarsi dal Comune italiano. L'iscrizione AIRE cambia gli obblighi fiscali (tassazione mondiale si sposta in Svizzera), sanitari (niente SSN, obbligo LAMal) e politici (voto solo per elezioni nazionali via corrispondenza). Restano validi passaporto e carta d'identità italiani.",
      en:
        "No. AIRE (Italian Citizens Resident Abroad Register) applies to Italians moving residence outside Italy for over 12 months [source: Italian MFA, dlgs 470/1988]. The G permit holder keeps Italian residence, so does NOT register with AIRE. Conversely, moving domicile to Switzerland (B or C permit) requires AIRE registration within 90 days via the Lugano Italian Consulate (FAST IT portal) and deregistration from the Italian municipality. AIRE registration changes tax (worldwide taxation shifts to Switzerland), health (no SSN, LAMal required) and political rights (only national elections by mail). Italian passport and ID remain valid.",
      de:
        "Nein. Das AIRE (Register der im Ausland ansässigen italienischen Staatsbürger) betrifft Italiener, die ihren Wohnsitz länger als 12 Monate ins Ausland verlegen [Quelle: italienisches Aussenministerium, Gesetzesdekret 470/1988]. G-Grenzgänger behalten den italienischen Wohnsitz und registrieren sich nicht im AIRE. Bei Wohnsitzwechsel in die Schweiz (B oder C) ist die AIRE-Einschreibung binnen 90 Tagen über das italienische Konsulat Lugano (Portal FAST IT) und Abmeldung in Italien zwingend. AIRE verändert Steuer-, Gesundheits- und Politikstatus (Weltsteuer CH, KVG, Briefwahl).",
      fr:
        "Non. L'AIRE (registre des Italiens résidant à l'étranger) concerne les Italiens qui transfèrent leur résidence hors d'Italie pour plus de 12 mois [source : MAE italien, décret 470/1988]. Le frontalier avec permis G garde sa résidence en Italie, donc NE s'inscrit PAS à l'AIRE. En revanche, le transfert du domicile en Suisse (permis B ou C) impose l'inscription à l'AIRE dans les 90 jours via le consulat de Lugano (portail FAST IT) et la désinscription de la commune italienne. L'AIRE modifie les obligations fiscales (taxation mondiale en Suisse), sanitaires (LAMal) et politiques (vote par correspondance).",
    },
    sources: [
      'https://www.esteri.it/it/servizi-opportunita/italiani-all-estero/aire_0/',
    ],
  },
  {
    id: 'permessi-lavoro-secondario-ticino',
    category: 'permessi',
    question: {
      it: 'Posso avere due datori di lavoro in Svizzera con un permesso G?',
      en: 'Can I have two Swiss employers with one G permit?',
      de: 'Kann ich mit einer G-Bewilligung zwei Schweizer Arbeitgeber haben?',
      fr: 'Puis-je avoir deux employeurs suisses avec un permis G ?',
    },
    answer: {
      it:
        "Sì, un frontaliere può avere due datori di lavoro in Svizzera con lo stesso permesso G: l'inizio del secondo impiego va comunicato all'autorità cantonale prima di cominciare ([OLCP, art. 9](https://www.fedlex.admin.ch/eli/cc/2002/261/it)). Ogni datore trattiene l'imposta alla fonte sullo stipendio che paga, ma l'aliquota tiene conto di tutti gli impieghi: il salario viene convertito al grado di occupazione complessivo. Per questo devi dire a ciascun datore che lavori anche altrove e con quale percentuale; se non lo fai, l'aliquota si calcola come se quel lavoro fosse al 100% ([AFC, Circolare 45, n. 7.3.2](https://m4.ti.ch/fileadmin/DFE/DC/DOC-IF/Direttive/AFC_circolare_45_2021.pdf)). Esempio: con due impieghi al 50% da 4.500 e 4.000 franchi al mese, le aliquote si leggono a 9.000 e a 8.000 franchi. La tabella resta la tua, secondo stato civile, figli e tipo di frontaliere. Per il secondo pilastro, nel 2026 l'obbligo scatta con un salario annuo superiore a 22.680 franchi presso lo stesso datore ([UFAS](https://www.bsv.admin.ch/dam/it/sd-web/GZplHByBJoFc/Internet_Masszahlenarticles_25_26_i.pdf)).",
      en:
        "Yes, a cross-border worker can have two Swiss employers with the same G permit: you must notify the cantonal authority before you start the second job ([OLCP art. 9, in Italian](https://www.fedlex.admin.ch/eli/cc/2002/261/it)). Each employer deducts tax at source from the salary it pays, but the rate takes all your jobs into account: the salary is converted to your total working percentage. You must therefore tell each employer that you also work elsewhere and for what percentage; if you do not, the rate is worked out as if that job were full time ([Federal Tax Administration, Circular 45, no. 7.3.2, in Italian](https://m4.ti.ch/fileadmin/DFE/DC/DOC-IF/Direttive/AFC_circolare_45_2021.pdf)). Example: with two 50% jobs paying CHF 4,500 and CHF 4,000 a month, the rates are read at CHF 9,000 and CHF 8,000. The table stays the same, based on marital status, children and type of cross-border worker. For the second pillar, in 2026 cover is compulsory once you earn more than CHF 22,680 a year with the same employer ([FSIO, in Italian](https://www.bsv.admin.ch/dam/it/sd-web/GZplHByBJoFc/Internet_Masszahlenarticles_25_26_i.pdf)).",
      de:
        "Ja, Grenzgänger können mit demselben Ausweis G zwei Arbeitgeber in der Schweiz haben: Die zweite Stelle musst du der kantonalen Behörde vor dem Antritt melden ([VFP, Art. 9](https://www.fedlex.admin.ch/eli/cc/2002/261/de)). Jeder Arbeitgeber zieht die Quellensteuer von seinem Lohn ab, der Steuersatz berücksichtigt aber alle Stellen: Der Lohn wird auf das gesamte Arbeitspensum umgerechnet. Du musst deshalb jedem Arbeitgeber mitteilen, dass du noch anderswo arbeitest und mit welchem Pensum; sonst wird der Satz berechnet, als wäre es eine Vollzeitstelle ([ESTV, Kreisschreiben 45, Ziff. 7.3.2, italienisch](https://m4.ti.ch/fileadmin/DFE/DC/DOC-IF/Direttive/AFC_circolare_45_2021.pdf)). Beispiel: Bei zwei 50-Prozent-Stellen mit 4500 und 4000 Franken pro Monat gelten die Sätze für 9000 und 8000 Franken. Der Tarif bleibt derselbe, je nach Zivilstand, Kindern und Art des Grenzgängers. Die zweite Säule ist 2026 obligatorisch, sobald du beim selben Arbeitgeber mehr als 22'680 Franken pro Jahr verdienst ([BSV, italienisch](https://www.bsv.admin.ch/dam/it/sd-web/GZplHByBJoFc/Internet_Masszahlenarticles_25_26_i.pdf)).",
      fr:
        "Oui, un frontalier peut avoir deux employeurs en Suisse avec le même permis G : il faut annoncer le deuxième emploi à l'autorité cantonale avant de commencer ([OLCP, art. 9](https://www.fedlex.admin.ch/eli/cc/2002/261/fr)). Chaque employeur retient l'impôt à la source sur le salaire qu'il verse, mais le taux tient compte de tous les emplois : le salaire est converti selon le taux d'occupation total. Vous devez donc dire à chaque employeur que vous travaillez aussi ailleurs et à quel pourcentage ; sinon, le taux est calculé comme si cet emploi était à 100 % ([AFC, Circulaire 45, ch. 7.3.2, en italien](https://m4.ti.ch/fileadmin/DFE/DC/DOC-IF/Direttive/AFC_circolare_45_2021.pdf)). Exemple : avec deux emplois à 50 % payés 4 500 et 4 000 francs par mois, les taux se lisent à 9 000 et à 8 000 francs. Le barème reste le vôtre, selon l'état civil, les enfants et le type de frontalier. Pour le deuxième pilier, l'affiliation est obligatoire en 2026 dès que le salaire dépasse 22 680 francs par an chez le même employeur ([OFAS, en italien](https://www.bsv.admin.ch/dam/it/sd-web/GZplHByBJoFc/Internet_Masszahlenarticles_25_26_i.pdf)).",
    },
    sources: [
      'https://www.fedlex.admin.ch/eli/cc/2002/261/it',
      'https://m4.ti.ch/fileadmin/DFE/DC/DOC-IF/Direttive/AFC_circolare_45_2021.pdf',
      'https://www.bsv.admin.ch/dam/it/sd-web/GZplHByBJoFc/Internet_Masszahlenarticles_25_26_i.pdf',
    ],
  },
  {
    id: 'permessi-disoccupazione-g-permit',
    category: 'permessi',
    question: {
      it: 'Se perdo il lavoro cosa succede al permesso G?',
      en: 'What happens to my G permit if I lose my job?',
      de: 'Was passiert mit meiner G-Bewilligung bei Jobverlust?',
      fr: 'Que devient mon permis G si je perds mon emploi ?',
    },
    answer: {
      it:
        "In Ticino comunichi la fine del lavoro entro 14 giorni e il permesso G perde validità dopo sei mesi ([Cantone Ticino, avvertenze sul permesso G](https://m4.ti.ch/fileadmin/DI/DI_DI/SEZPOP/documentazione/avvertenze/2017/G_Avvertenze_Cittadini_UE-27_AELS_e_datori_di_lavoro.pdf)). Se trovi un nuovo impiego mentre il permesso è ancora valido non ti serve un permesso nuovo, ma devi comunicare il cambio all'autorità cantonale prima di iniziare ([OLCP, art. 9](https://www.fedlex.admin.ch/eli/cc/2002/261/it)). Se abiti in Italia, la disoccupazione completa la paga l'Italia: chiedi la NASpI all'INPS allegando il documento U1 con i periodi di lavoro svizzeri ([Reg. (CE) 883/2004, art. 65](https://eur-lex.europa.eu/legal-content/IT/TXT/?uri=CELEX%3A32004R0883)). Nel 2026 la NASpI è pari al 75% della retribuzione media mensile fino a 1.456,72 euro, più il 25% della parte che supera questa cifra, con un massimo di 1.584,70 euro lordi al mese ([INPS](https://www.inps.it/it/it/inps-comunica/notizie/dettaglio-news-page.news.2026.01.integrazione-salariale-assegni-disoccupazione-e-fondi-importi-2026.html)). Se invece l'orario è solo ridotto e il contratto continua, paga la Svizzera.",
      en:
        "In Ticino you give notice that your job has ended within 14 days, and the G permit loses its validity after six months ([Canton Ticino, notes on the G permit, in Italian](https://m4.ti.ch/fileadmin/DI/DI_DI/SEZPOP/documentazione/avvertenze/2017/G_Avvertenze_Cittadini_UE-27_AELS_e_datori_di_lavoro.pdf)). If you find a new job while the permit is still valid you do not need a new one, but you must notify the cantonal authority of the change before you start ([OLCP art. 9, in Italian](https://www.fedlex.admin.ch/eli/cc/2002/261/it)). If you live in Italy, full unemployment benefit is paid by Italy: you apply to INPS for NASpI and attach the U1 form showing your Swiss periods of work ([Reg. (EC) 883/2004, art. 65](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX%3A32004R0883)). In 2026 NASpI equals 75% of your average monthly pay up to €1,456.72, plus 25% of the part above that figure, with a maximum of €1,584.70 gross a month ([INPS, in Italian](https://www.inps.it/it/it/inps-comunica/notizie/dettaglio-news-page.news.2026.01.integrazione-salariale-assegni-disoccupazione-e-fondi-importi-2026.html)). If your hours are only reduced and the contract continues, Switzerland pays.",
      de:
        "Im Tessin meldest du das Ende der Arbeit innert 14 Tagen, und der Ausweis G verliert seine Gültigkeit nach sechs Monaten ([Kanton Tessin, Hinweise zum Ausweis G, italienisch](https://m4.ti.ch/fileadmin/DI/DI_DI/SEZPOP/documentazione/avvertenze/2017/G_Avvertenze_Cittadini_UE-27_AELS_e_datori_di_lavoro.pdf)). Findest du eine neue Stelle, solange der Ausweis noch gültig ist, brauchst du keinen neuen, musst den Wechsel aber der kantonalen Behörde melden, bevor du beginnst ([VFP, Art. 9](https://www.fedlex.admin.ch/eli/cc/2002/261/de)). Wer in Italien wohnt, erhält bei voller Arbeitslosigkeit Leistungen aus Italien: Du beantragst die NASpI beim INPS und legst das Formular U1 mit den Schweizer Arbeitszeiten bei ([Verordnung (EG) 883/2004, Art. 65](https://eur-lex.europa.eu/legal-content/DE/TXT/?uri=CELEX%3A32004R0883)). 2026 beträgt die NASpI 75 % des durchschnittlichen Monatslohns bis 1.456,72 Euro plus 25 % des darüber liegenden Teils, höchstens 1.584,70 Euro brutto pro Monat ([INPS, italienisch](https://www.inps.it/it/it/inps-comunica/notizie/dettaglio-news-page.news.2026.01.integrazione-salariale-assegni-disoccupazione-e-fondi-importi-2026.html)). Wird nur die Arbeitszeit reduziert und läuft der Vertrag weiter, zahlt die Schweiz.",
      fr:
        "Au Tessin, vous annoncez la fin de votre emploi dans les 14 jours et le permis G perd sa validité après six mois ([Canton du Tessin, informations sur le permis G, en italien](https://m4.ti.ch/fileadmin/DI/DI_DI/SEZPOP/documentazione/avvertenze/2017/G_Avvertenze_Cittadini_UE-27_AELS_e_datori_di_lavoro.pdf)). Si vous trouvez un nouvel emploi tant que le permis est valable, il ne vous en faut pas un nouveau, mais vous devez annoncer le changement à l'autorité cantonale avant de commencer ([OLCP, art. 9](https://www.fedlex.admin.ch/eli/cc/2002/261/fr)). Si vous habitez en Italie, c'est l'Italie qui paie le chômage complet : vous demandez la NASpI à l'INPS en joignant le document U1 avec vos périodes de travail en Suisse ([Règl. (CE) 883/2004, art. 65](https://eur-lex.europa.eu/legal-content/FR/TXT/?uri=CELEX%3A32004R0883)). En 2026, la NASpI correspond à 75 % du salaire mensuel moyen jusqu'à 1 456,72 euros, plus 25 % de la part qui dépasse ce montant, avec un maximum de 1 584,70 euros bruts par mois ([INPS, en italien](https://www.inps.it/it/it/inps-comunica/notizie/dettaglio-news-page.news.2026.01.integrazione-salariale-assegni-disoccupazione-e-fondi-importi-2026.html)). Si l'horaire est seulement réduit et que le contrat continue, c'est la Suisse qui paie.",
    },
    relatedLinks: [
      {
        href: {
          it: '/guida-frontaliere/disoccupazione-transfrontaliera/',
          en: '/en/cross-border-guide/unemployment-benefits/',
          de: '/de/grenzgaenger-ratgeber/arbeitslosengeld/',
          fr: '/fr/guide-frontalier/allocations-chomage/',
        },
        label: {
          it: 'Disoccupazione frontalieri',
          en: 'Cross-border unemployment',
          de: 'Arbeitslosigkeit Grenzgänger',
          fr: 'Chômage frontaliers',
        },
      },
    ],
    sources: [
      'https://m4.ti.ch/fileadmin/DI/DI_DI/SEZPOP/documentazione/avvertenze/2017/G_Avvertenze_Cittadini_UE-27_AELS_e_datori_di_lavoro.pdf',
      'https://www.fedlex.admin.ch/eli/cc/2002/261/it',
      'https://eur-lex.europa.eu/legal-content/IT/TXT/?uri=CELEX%3A32004R0883',
      'https://www.inps.it/it/it/inps-comunica/notizie/dettaglio-news-page.news.2026.01.integrazione-salariale-assegni-disoccupazione-e-fondi-importi-2026.html',
    ],
  },
  {
    id: 'permessi-cambio-datore-lavoro',
    category: 'permessi',
    question: {
      it: 'Se cambio datore di lavoro devo cambiare anche il permesso G?',
      en: 'If I change employer do I need to change the G permit?',
      de: 'Brauche ich bei Arbeitgeberwechsel eine neue G-Bewilligung?',
      fr: 'Si je change d\'employeur, dois-je changer le permis G ?',
    },
    answer: {
      it:
        "No. Se cambi datore di lavoro non ti serve un nuovo permesso, ma devi comunicarlo all'autorità cantonale prima di iniziare ([OLCP, art. 9 cpv. 3](https://www.fedlex.admin.ch/eli/cc/2002/261/it)). La comunicazione spetta a te, non al nuovo datore: l'annuncio al fisco per l'imposta alla fonte è un'altra pratica, e quella la fa l'azienda. Per i cittadini UE/AELS il permesso G vale in tutta la Svizzera, quindi puoi lavorare anche in un altro Cantone. Se tra i due contratti resti senza lavoro, in Ticino comunichi la fine dell'attività entro 14 giorni e il permesso perde validità dopo sei mesi ([Cantone Ticino, avvertenze sul permesso G](https://m4.ti.ch/fileadmin/DI/DI_DI/SEZPOP/documentazione/avvertenze/2017/G_Avvertenze_Cittadini_UE-27_AELS_e_datori_di_lavoro.pdf)). Per le tasse dei vecchi frontalieri non cambia nulla: cambiare datore o interrompere il lavoro non fa perdere la tassazione solo in Svizzera, se restano i requisiti dell'Accordo ([AFC, domande e risposte](https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf)).",
      en:
        "No. If you change employer you do not need a new permit, but you must notify the cantonal authority before you start ([OLCP art. 9 para. 3, in Italian](https://www.fedlex.admin.ch/eli/cc/2002/261/it)). It is up to you to give this notice, not your new employer: registering you with the tax office for tax at source is a separate step, handled by the company. For EU/EFTA citizens the G permit is valid throughout Switzerland, so you can also work in another canton. If you are out of work between two contracts, in Ticino you must give notice within 14 days and the permit loses its validity after six months ([Canton Ticino, notes on the G permit, in Italian](https://m4.ti.ch/fileadmin/DI/DI_DI/SEZPOP/documentazione/avvertenze/2017/G_Avvertenze_Cittadini_UE-27_AELS_e_datori_di_lavoro.pdf)). Nothing changes for the taxes of old cross-border workers: changing employer or taking a break from work does not end taxation in Switzerland only, as long as the requirements of the Agreement are met ([Federal Tax Administration FAQ, in Italian](https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf)).",
      de:
        "Nein. Bei einem Stellenwechsel brauchst du keinen neuen Ausweis, musst den Wechsel aber der kantonalen Behörde melden, bevor du die neue Stelle antrittst ([VFP, Art. 9 Abs. 3](https://www.fedlex.admin.ch/eli/cc/2002/261/de)). Diese Meldung machst du selbst, nicht der neue Arbeitgeber: Die Anmeldung beim Steueramt für die Quellensteuer ist ein anderer Schritt, den der Betrieb übernimmt. Für Staatsangehörige der EU/EFTA gilt der Ausweis G in der ganzen Schweiz, du kannst also auch in einem anderen Kanton arbeiten. Bist du zwischen zwei Verträgen ohne Arbeit, meldest du das im Tessin innert 14 Tagen, und der Ausweis verliert seine Gültigkeit nach sechs Monaten ([Kanton Tessin, Hinweise zum Ausweis G, italienisch](https://m4.ti.ch/fileadmin/DI/DI_DI/SEZPOP/documentazione/avvertenze/2017/G_Avvertenze_Cittadini_UE-27_AELS_e_datori_di_lavoro.pdf)). Für die Steuern der alten Grenzgänger ändert sich nichts: Ein Stellenwechsel oder ein Arbeitsunterbruch beendet die Besteuerung nur in der Schweiz nicht, solange die Voraussetzungen des Abkommens erfüllt sind ([ESTV, Fragen und Antworten, italienisch](https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf)).",
      fr:
        "Non. Si vous changez d'employeur, vous n'avez pas besoin d'un nouveau permis, mais vous devez l'annoncer à l'autorité cantonale avant de commencer ([OLCP, art. 9 al. 3](https://www.fedlex.admin.ch/eli/cc/2002/261/fr)). C'est à vous de faire cette annonce, pas au nouvel employeur : l'annonce au fisc pour l'impôt à la source est une autre démarche, dont se charge l'entreprise. Pour les ressortissants de l'UE/AELE, le permis G est valable dans toute la Suisse : vous pouvez donc aussi travailler dans un autre canton. Si vous êtes sans emploi entre deux contrats, au Tessin vous l'annoncez dans les 14 jours et le permis perd sa validité après six mois ([Canton du Tessin, informations sur le permis G, en italien](https://m4.ti.ch/fileadmin/DI/DI_DI/SEZPOP/documentazione/avvertenze/2017/G_Avvertenze_Cittadini_UE-27_AELS_e_datori_di_lavoro.pdf)). Rien ne change pour l'impôt des anciens frontaliers : changer d'employeur ou interrompre son travail ne fait pas perdre l'imposition uniquement en Suisse, si les conditions de l'Accord restent remplies ([AFC, questions et réponses, en italien](https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf)).",
    },
    sources: [
      'https://www.fedlex.admin.ch/eli/cc/2002/261/it',
      'https://m4.ti.ch/fileadmin/DI/DI_DI/SEZPOP/documentazione/avvertenze/2017/G_Avvertenze_Cittadini_UE-27_AELS_e_datori_di_lavoro.pdf',
      'https://www.estv.admin.ch/dam/it/sd-web/Zbr5Jb-40aYm/int-laender-it-faktenblatt-faqs-it.pdf',
    ],
  },
  {
    id: 'permessi-familiari-frontalieri-g',
    category: 'permessi',
    question: {
      it: 'Il coniuge e i figli possono avere un permesso G familiare?',
      en: 'Can spouse and children hold a family G permit?',
      de: 'Können Ehepartner und Kinder eine G-Familienbewilligung haben?',
      fr: 'Le conjoint et les enfants peuvent-ils avoir un permis G familial ?',
    },
    titleShort: {
      fr: 'Conjoint et enfants peuvent-ils avoir un permis G familial ?',
    },
    answer: {
      it:
        "Sì. L'ALC Allegato I art. 3 consente ai familiari (coniuge, figli minori di 21 anni o a carico, ascendenti a carico) di cittadini UE/AELS frontalieri di esercitare un'attività lucrativa in Svizzera e ottenere a loro volta un permesso G di 5 anni [fonte: Fedlex ALC SR 0.142.112.681]. Non serve un contratto minimo di durata. La notifica al Servizio migrazione è identica a quella del titolare principale. Il coniuge mantiene la residenza in Italia e la tassazione resta alla fonte (o ordinaria in caso di superamento dei CHF 120.000). Se invece il familiare lavora in Italia, non ha bisogno di permesso svizzero. In mancanza di lavoro, il coniuge e i figli non ricevono automaticamente un permesso G: serve un ricongiungimento a un permesso B o C in Svizzera.",
      en:
        "Yes. AFMP Annex I art. 3 allows family members (spouse, children under 21 or dependents, dependent parents) of EU/EFTA cross-border workers to work in Switzerland and obtain their own 5-year G permit [source: Fedlex AFMP SR 0.142.112.681]. No minimum contract duration is required. The migration notification is identical to the main holder's. The spouse keeps Italian residence and withholding taxation (or ordinary above CHF 120,000). If the family member works in Italy they don't need a Swiss permit. Without employment, spouse and children do not get an automatic G: they need family reunification to a B or C permit.",
      de:
        "Ja. FZA Anhang I Art. 3 erlaubt Familienangehörigen (Ehepartner, Kinder unter 21 Jahren oder unterhaltsberechtigte, unterhaltsberechtigte Eltern) von EU/EFTA-Grenzgängern eine Erwerbstätigkeit in der Schweiz und damit eine eigene G-Bewilligung für 5 Jahre [Quelle: Fedlex FZA SR 0.142.112.681]. Keine Mindestvertragsdauer. Meldung identisch. Wohnsitz und Quellensteuer bleiben in Italien (ordentlich ab CHF 120'000). Beim Arbeiten in Italien kein CH-Bewilligung nötig. Ohne Arbeit kein automatisches G; nur Nachzug zur B- oder C-Bewilligung.",
      fr:
        "Oui. ALCP Annexe I art. 3 permet aux membres de la famille (conjoint, enfants < 21 ans ou à charge, ascendants à charge) des frontaliers UE/AELE de travailler en Suisse et d'obtenir leur propre permis G de 5 ans [source : Fedlex ALCP RS 0.142.112.681]. Pas de durée minimale de contrat. Notification identique. Le conjoint garde sa résidence en Italie et l'imposition à la source (ou ordinaire >CHF 120 000). S'il travaille en Italie, pas besoin de permis suisse. Sans emploi, pas de G automatique : regroupement familial sur permis B ou C.",
    },
    sources: [
      'https://www.fedlex.admin.ch/eli/cc/2002/243/it',
    ],
  },
];

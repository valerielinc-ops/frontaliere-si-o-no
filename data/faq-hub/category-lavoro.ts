import type { FaqHubEntry } from './types';

/**
 * FAQ hub — category "lavoro" (AE-5, 10/100).
 *
 * Scope: cerca lavoro, agenzie (gratuità per candidato), concorsi pubblici,
 * CV svizzero, URC/Caisse, intervista, contratto.
 */
export const FAQ_lavoro: ReadonlyArray<FaqHubEntry> = [
  {
    id: 'lavoro-agenzie-gratuite-candidato',
    category: 'lavoro',
    question: {
      it: 'Le agenzie di collocamento in Svizzera sono gratuite per il candidato?',
      en: 'Are Swiss placement agencies free for the candidate?',
      de: 'Sind Schweizer Arbeitsvermittler für die Bewerber kostenlos?',
      fr: 'Les agences de placement suisses sont-elles gratuites pour le candidat ?',
    },
    titleShort: {
      it: 'Agenzie di collocamento svizzere: sono gratuite per il candidato?',
      fr: 'Agences de placement suisses : gratuites pour le candidat ?',
    },
    answer: {
      it:
        "Sì, obbligatoriamente gratuite per il candidato. La Legge sul collocamento e il personale a prestito (LC, RS 823.11) art. 9 vieta di addebitare commissioni al lavoratore [fonte: Fedlex LC RS 823.11]. Le agenzie incassano la commissione dal datore di lavoro cliente. Il lavoratore interinale (temporaneo) è pagato dalla agenzia stessa (Adecco, Randstad, Manpower, Kelly) secondo il CCL per il lavoro a prestito, con minimi salariali garantiti e indennità di anzianità. In caso di richiesta di pagamento di fee o abbonamento da parte dell'agenzia, occorre segnalare alla SECO (cantone Ticino: Ufficio per la sorveglianza del mercato del lavoro). Le agenzie online gratuite più usate sono jobs.ch, jobup.ch, jobsuchmaschine.ch. I frontalieri possono registrarsi all'URC (Ufficio regionale di collocamento) svizzero solo se disoccupati con formulario U1.",
      en:
        "Yes, mandatorily free for the candidate. The Employment Services and Hiring of Services Act (LC, RS 823.11) art. 9 forbids charging the worker [source: Fedlex LC RS 823.11]. Agencies are paid by the employer client. Temporary workers (interim) are paid directly by the agency (Adecco, Randstad, Manpower, Kelly) under the collective temp-work CLA, with guaranteed minimum salaries and seniority bonuses. If an agency requests fees or subscriptions, report to SECO (Ticino: market supervision office). Most used free online agencies: jobs.ch, jobup.ch, jobsuchmaschine.ch. Cross-border workers can register with the Swiss URC (Regional Employment Office) only if unemployed with U1 form.",
      de:
        "Ja, für Bewerber zwingend kostenlos. Arbeitsvermittlungsgesetz (AVG SR 823.11) Art. 9 verbietet Abrechnung beim Arbeitnehmer [Quelle: Fedlex AVG SR 823.11]. Agenturen kassieren vom Kunden-Arbeitgeber. Temporärarbeitende werden von der Agentur bezahlt (Adecco, Randstad, Manpower, Kelly) nach GAV Personalverleih mit Mindestlöhnen und Dienstaltersentschädigung. Bei Gebühren- oder Abo-Forderung Meldung an SECO (Tessin: Amt für Arbeitsmarktaufsicht). Meistgenutzte Plattformen: jobs.ch, jobup.ch. Grenzgänger melden sich beim RAV nur mit Formular U1 (arbeitslos).",
      fr:
        "Oui, obligatoirement gratuites pour le candidat. La loi sur le service de l'emploi (LSE RS 823.11) art. 9 interdit toute facturation au travailleur [source : Fedlex LSE RS 823.11]. Les agences sont payées par l'employeur client. Les intérimaires sont rémunérés par l'agence (Adecco, Randstad, Manpower, Kelly) selon la CCT location de services avec salaires minimaux et primes d'ancienneté. Toute demande de frais : signalement au SECO (Tessin : office de surveillance du marché du travail). Plateformes gratuites : jobs.ch, jobup.ch. Inscription à l'ORP (office régional de placement) uniquement si chômage avec formulaire U1.",
    },
    relatedLinks: [
      {
        href: '/cerca-lavoro-svizzera/',
        label: {
          it: 'Offerte di lavoro in Ticino',
          en: 'Ticino job board',
          de: 'Tessin Stellenangebote',
          fr: 'Offres d\'emploi Tessin',
        },
      },
    ],
    sources: [
      'https://www.fedlex.admin.ch/eli/cc/1991/392_392_392/it',
    ],
  },
  {
    id: 'lavoro-cv-svizzero-formato',
    category: 'lavoro',
    question: {
      it: 'Come si struttura un CV svizzero efficace?',
      en: 'How do I structure an effective Swiss CV?',
      de: 'Wie strukturiere ich einen wirkungsvollen Schweizer Lebenslauf?',
      fr: 'Comment structurer un CV suisse efficace ?',
    },
    answer: {
      it:
        "Il CV svizzero segue il modello europeo ma con alcune specificità: foto professionale, dati personali essenziali (nome, data nascita, nazionalità, stato civile, permesso G/B), formazione in ordine cronologico inverso (dal più recente), esperienze lavorative con riferimenti al CCL applicato o azienda completa, competenze linguistiche secondo il quadro europeo (A1-C2), referenze disponibili (è normale fornire 2-3 nomi con contatti diretti) [fonte: SECO, guida CV]. Lunghezza ideale 2 pagine, formato PDF. Il «diploma» va specificato con titolo, anno e ente (es. «Diploma di Geometra, 2010, ITG Bellinzona»). Foto obbligatoria (non è considerata discriminazione in Svizzera). Lettera di accompagnamento sempre in tedesco, francese o italiano a seconda della regione. Allegare certificati di servizio (Arbeitszeugnis) e diplomi.",
      en:
        "The Swiss CV follows the European model with specifics: professional photo, essential personal data (name, DOB, nationality, civil status, permit G/B), reverse-chronological education, work experience citing the applicable CLA or full company name, language skills per European framework (A1-C2), references (2-3 direct contacts) [source: SECO CV guide]. Ideal length 2 pages, PDF. Diploma must be stated with title, year and issuing body (e.g. «Surveyor diploma, 2010, ITG Bellinzona»). Photo is standard (not discriminatory in Switzerland). Cover letter in German, French or Italian per region. Attach work certificates (Arbeitszeugnis) and diplomas.",
      de:
        "Der Schweizer CV folgt dem europäischen Modell mit Besonderheiten: professionelles Foto, essentielle Personendaten (Name, Geburtsdatum, Nationalität, Zivilstand, G/B-Ausweis), Bildung rückwärts-chronologisch, Berufserfahrung mit GAV oder vollständigem Firmennamen, Sprachkenntnisse nach GER (A1-C2), Referenzen (2-3 Direktkontakte) [Quelle: SECO CV-Leitfaden]. Ideallänge 2 Seiten, PDF. Diplom mit Titel, Jahr, Aussteller (z. B. «Geometer-Diplom 2010, ITG Bellinzona»). Foto Standard (nicht diskriminierend in CH). Anschreiben in der Regionalsprache. Arbeitszeugnisse und Diplome beilegen.",
      fr:
        "Le CV suisse suit le modèle européen avec quelques spécificités : photo professionnelle, données personnelles essentielles (nom, date de naissance, nationalité, état civil, permis G/B), formation par ordre antichronologique, expérience avec CCT ou nom complet de l'entreprise, langues selon le cadre européen (A1-C2), références (2-3 contacts directs) [source : guide CV SECO]. Longueur idéale 2 pages, PDF. Diplôme avec titre, année et organisme (ex. « Diplôme de géomètre 2010, ITG Bellinzona »). Photo standard. Lettre de motivation en langue régionale. Joindre certificats de travail (Arbeitszeugnis) et diplômes.",
    },
    sources: [
      'https://www.arbeit.swiss/it',
    ],
  },
  {
    id: 'lavoro-urc-iscrizione-frontaliere',
    category: 'lavoro',
    question: {
      it: 'Mi posso iscrivere all\'URC (Ufficio regionale di collocamento) da frontaliere?',
      en: 'Can I register with the Swiss URC as a cross-border worker?',
      de: 'Kann ich mich als Grenzgänger beim RAV (Regionale Arbeitsvermittlung) anmelden?',
      fr: 'Puis-je m\'inscrire à l\'ORP en tant que frontalier ?',
    },
    titleShort: {
      it: 'Il frontaliere può iscriversi all\'URC (ufficio di collocamento)?',
      de: 'Kann sich ein Grenzgänger beim RAV (Arbeitsvermittlung) anmelden?',
    },
    answer: {
      it:
        "Iscrizione come lavoratore occupato: no. L'URC assiste solo le persone iscritte alla disoccupazione svizzera, cioè residenti in Svizzera. Il frontaliere residente in Italia in cerca di lavoro può consultare liberamente i siti ufficiali come arbeit.swiss (SECO) e gli URC cantonali online [fonte: SECO, sito URC]. Può partecipare a eventi e fiere dell'impiego. Se perde il lavoro, secondo Regolamento UE 883/2004 art. 65 l'URC svizzero può fornire assistenza al collocamento se il frontaliere accede ai servizi italiani NASpI contemporaneamente, ma l'indennità è italiana [fonte: Eur-Lex reg. 883/2004]. I Centri per l'Impiego italiani (CPI) della Regione Lombardia hanno sportelli transfrontalieri (es. Como, Varese) con supporto dedicato ai frontalieri. Esistono anche gli EURES (European Employment Services) per la mobilità UE.",
      en:
        "Registration as an employed worker: no. The URC only helps persons registered as Swiss unemployed, i.e. Swiss residents. Italian-resident cross-border job seekers can freely consult arbeit.swiss (SECO) and cantonal URC websites [source: SECO URC site]. They can attend events and job fairs. If they lose their job, EU Reg. 883/2004 art. 65 says the Swiss URC can assist placement while Italian NASpI is accessed, but the benefit is Italian [source: Eur-Lex reg. 883/2004]. Italian Employment Centres (CPI) of Lombardy have cross-border desks (Como, Varese) dedicated to cross-border workers. EURES (European Employment Services) supports EU mobility.",
      de:
        "Als Beschäftigter: nein. Das RAV betreut nur in der Schweiz arbeitslos gemeldete Personen (d. h. CH-Wohnsitz). In Italien wohnhafte Stellensuchende können arbeit.swiss (SECO) und kantonale RAV-Sites frei nutzen [Quelle: SECO RAV-Site]. Teilnahme an Events/Messen möglich. Nach Arbeitsverlust: gemäss EU-VO 883/2004 Art. 65 RAV-Stellenvermittlung während NASpI in Italien, Leistung bleibt italienisch [Quelle: Eur-Lex VO 883/2004]. Italienische Arbeitsämter Lombardei (CPI) haben Grenzschalter (Como, Varese). EURES für EU-Mobilität.",
      fr:
        "En tant qu'employé : non. L'ORP n'assiste que les personnes inscrites au chômage suisse (domicile en Suisse). Frontalier résidant en Italie en recherche : consultation libre de arbeit.swiss (SECO) et sites ORP cantonaux [source : site SECO ORP]. Participation aux événements/forums possible. En cas de perte d'emploi : règl. UE 883/2004 art. 65 : l'ORP suisse peut assister au placement pendant la NASpI italienne, prestation italienne [source : Eur-Lex règl. 883/2004]. Les CPI de Lombardie ont des guichets transfrontaliers (Côme, Varèse). EURES pour la mobilité UE.",
    },
    sources: [
      'https://www.arbeit.swiss/it',
      'https://eur-lex.europa.eu/legal-content/IT/TXT/?uri=CELEX%3A32004R0883',
    ],
  },
  {
    id: 'lavoro-concorsi-pubblici-svizzera',
    category: 'lavoro',
    question: {
      it: 'I frontalieri possono partecipare ai concorsi pubblici svizzeri?',
      en: 'Can cross-border workers take part in Swiss public competitions?',
      de: 'Können Grenzgänger an öffentlichen Wettbewerben in der Schweiz teilnehmen?',
      fr: 'Les frontaliers peuvent-ils participer aux concours publics suisses ?',
    },
    titleShort: {
      de: 'Öffentliche Wettbewerbe in der Schweiz: auch für Grenzgänger?',
      fr: 'Concours publics suisses : ouverts aux frontaliers ?',
    },
    answer: {
      it:
        "Sì, ma con vincoli. La Confederazione e i Cantoni applicano il principio di non discriminazione ALC (art. 9 Allegato I) per i cittadini UE/AELS [fonte: Fedlex ALC SR 0.142.112.681]. Concorsi aperti: amministrazione federale (admin.ch/stelleninserate), amministrazione cantonale ticinese (ti.ch, sezione concorsi), enti pubblici autonomi (FFS, Posta, IKRK, EPFL). Alcune posizioni specifiche richiedono cittadinanza svizzera per motivi di sovranità: forze armate, polizia di confine, magistratura, diplomazia. Per l'insegnamento pubblico serve il diploma riconosciuto dalla CDPE (Conferenza direttori cantonali pubblica educazione). Molti concorsi comunali ticinesi preferiscono candidati con buona conoscenza del contesto locale. Tempi di selezione 2-4 mesi, contratti spesso di diritto pubblico con stipendi superiori al privato.",
      en:
        "Yes, with constraints. The Confederation and Cantons apply the AFMP non-discrimination principle (Annex I art. 9) for EU/EFTA citizens [source: Fedlex AFMP SR 0.142.112.681]. Open competitions: federal administration (admin.ch/stelleninserate), Ticino cantonal administration (ti.ch, jobs section), autonomous entities (SBB, Post, ICRC, EPFL). Some positions require Swiss citizenship for sovereignty: armed forces, border police, judiciary, diplomacy. Public teaching requires a diploma recognised by CDPE (Cantonal Directors of Public Education). Many Ticino municipal competitions favour locals. Selection 2-4 months, public-law contracts with salaries often above private sector.",
      de:
        "Ja, mit Einschränkungen. Bund und Kantone wenden das FZA-Nichtdiskriminierungsprinzip (Anhang I Art. 9) auf EU/EFTA-Bürger an [Quelle: Fedlex FZA SR 0.142.112.681]. Offene Ausschreibungen: Bundesverwaltung (admin.ch/stelleninserate), Tessiner Kantonsverwaltung (ti.ch), selbständige Anstalten (SBB, Post, IKRK, EPFL). Einige Stellen verlangen Schweizer Bürgerrecht (Armee, Grenzpolizei, Justiz, Diplomatie). Öffentlicher Unterricht: EDK-anerkanntes Diplom. Tessiner Gemeindeausschreibungen bevorzugen oft Ortskenner. Auswahl 2-4 Monate, öffentlich-rechtliche Verträge mit höheren Löhnen.",
      fr:
        "Oui, sous contraintes. Confédération et cantons appliquent le principe ALCP de non-discrimination (Annexe I art. 9) aux citoyens UE/AELE [source : Fedlex ALCP RS 0.142.112.681]. Concours ouverts : administration fédérale (admin.ch/stelleninserate), administration cantonale tessinoise (ti.ch), entités autonomes (CFF, Poste, CICR, EPFL). Certaines fonctions exigent la nationalité suisse (armée, corps des gardes-frontière, magistrature, diplomatie). Enseignement public : diplôme reconnu CDIP. Concours communaux tessinois favorisent souvent la connaissance locale. Sélection 2-4 mois, contrats de droit public aux salaires supérieurs au privé.",
    },
    sources: [
      'https://www.fedlex.admin.ch/eli/cc/2002/243/it',
      'https://www.stelle.admin.ch/',
    ],
  },
  {
    id: 'lavoro-contratto-lavoro-preavviso',
    category: 'lavoro',
    question: {
      it: 'Quali sono i termini di preavviso nei contratti svizzeri?',
      en: 'What are the notice periods in Swiss employment contracts?',
      de: 'Welche Kündigungsfristen gelten in Schweizer Arbeitsverträgen?',
      fr: 'Quels sont les délais de préavis dans les contrats suisses ?',
    },
    answer: {
      it:
        "L'art. 335c CO stabilisce i preavvisi minimi [fonte: Fedlex CO RS 220]: 7 giorni durante il periodo di prova (solitamente 1-3 mesi all'inizio, art. 335b CO), 1 mese nel 1° anno di servizio, 2 mesi dal 2° al 9° anno, 3 mesi dal 10° anno. I CCL possono prolungarli (es. banche fino a 6 mesi per dirigenti). Il preavviso inizia il 1° del mese successivo alla ricezione della lettera di disdetta. La disdetta può avvenire per qualunque causa ma non nei periodi protetti (art. 336c CO: malattia, gravidanza, servizio militare, vacanza già fissata). In questi periodi la disdetta è nulla o sospesa. Il mancato rispetto del preavviso obbliga al pagamento del salario per il periodo non rispettato (art. 337c CO). La disdetta deve essere scritta se richiesta dalla controparte.",
      en:
        "CO art. 335c sets minimum notice periods [source: Fedlex CO RS 220]: 7 days during trial period (typically 1-3 months at start, CO art. 335b), 1 month in year 1, 2 months years 2-9, 3 months from year 10. CLAs may extend (e.g. 6 months for bank executives). Notice starts on the 1st of the month after delivery of the cancellation letter. Cancellation may be for any reason except during protected periods (CO art. 336c: illness, pregnancy, military service, booked holidays). In those periods cancellation is void or suspended. Failing to observe notice triggers pay for the missed period (CO art. 337c). Cancellation must be written if requested.",
      de:
        "OR Art. 335c setzt Mindestfristen [Quelle: Fedlex OR SR 220]: 7 Tage in der Probezeit (i. d. R. 1-3 Monate, OR Art. 335b), 1 Mt. im 1. Jahr, 2 Mt. 2.-9. Jahr, 3 Mt. ab 10. Jahr. GAV können verlängern (Banken 6 Mt. für Kader). Fristbeginn am 1. des Folgemonats nach Zugang der Kündigung. Kündigung frei, jedoch nicht während Sperrfristen (OR Art. 336c: Krankheit, Schwangerschaft, Militärdienst, Ferien). Kündigungen sind nichtig oder ruhend. Nichtbeachtung: Lohnzahlung für die nicht eingehaltene Dauer (OR Art. 337c). Schriftlichkeit auf Verlangen.",
      fr:
        "L'art. 335c CO fixe les délais minimaux [source : Fedlex CO RS 220] : 7 jours pendant le temps d'essai (habituellement 1-3 mois au début, CO art. 335b), 1 mois en 1re année, 2 mois 2e-9e année, 3 mois dès la 10e. Les CCT peuvent prolonger (banques cadres 6 mois). Délai dès le 1er du mois suivant la réception. Résiliation libre sauf périodes protégées (CO art. 336c : maladie, grossesse, service militaire, vacances fixées). Nulle ou suspendue dans ces cas. Non-respect : salaire dû pour la période non respectée (CO art. 337c). Forme écrite sur demande.",
    },
    relatedLinks: [
      {
        href: '/guida-frontaliere/',
        label: {
          it: 'Diritto del lavoro',
          en: 'Labour law',
          de: 'Arbeitsrecht',
          fr: 'Droit du travail',
        },
      },
    ],
    sources: [
      'https://www.fedlex.admin.ch/eli/cc/27/317_321_377/it',
    ],
  },
  {
    id: 'lavoro-riconoscimento-diplomi',
    category: 'lavoro',
    question: {
      it: 'Come faccio riconoscere il mio diploma italiano in Svizzera?',
      en: 'How do I get my Italian diploma recognised in Switzerland?',
      de: 'Wie lasse ich mein italienisches Diplom in der Schweiz anerkennen?',
      fr: 'Comment faire reconnaître mon diplôme italien en Suisse ?',
    },
    answer: {
      it:
        "Dipende dalla professione. Per quelle regolamentate serve un riconoscimento, e lo rilascia un ente diverso secondo il mestiere: la Croce Rossa Svizzera (CRS) per molte professioni sanitarie, tra cui infermieri e OSS; la MEBEKO per medici, dentisti e farmacisti; la CDPE per i diplomi d'insegnamento; la SEFRI (in tedesco SBFI) per le altre professioni di sua competenza. Tariffe pubblicate, consultate a dicembre 2026: SEFRI CHF 550 per un riconoscimento; CRS CHF 550 per i diplomi infermieristici elencati nella direttiva 2005/36/CE, altrimenti CHF 930 senza misure compensative e CHF 1.000 con, più CHF 130 per l'eventuale registrazione; MEBEKO da CHF 800 a CHF 1.000. Per le professioni non regolamentate il riconoscimento non è obbligatorio e decide il datore; la SEFRI può rilasciare un attestato di livello (CHF 350).",
      en:
        "It depends on the profession. Regulated ones need recognition, issued by a different body depending on the job: the Swiss Red Cross (SRK) for many health professions, including nurses and healthcare assistants; MEBEKO for doctors, dentists and pharmacists; the EDK for teaching diplomas; SERI for the other professions under its remit. Published fees, checked in December 2026: SERI CHF 550 for a recognition; Red Cross CHF 550 for nursing diplomas listed in Directive 2005/36/EC, otherwise CHF 930 without compensation measures and CHF 1,000 with them, plus CHF 130 for any registration; MEBEKO from CHF 800 to CHF 1,000. For non-regulated professions recognition is not mandatory and the employer decides; SERI can issue a level confirmation (CHF 350).",
      de:
        "Das hängt vom Beruf ab. Reglementierte Berufe brauchen eine Anerkennung, für die je nach Beruf eine andere Stelle zuständig ist: das Schweizerische Rote Kreuz (SRK) für viele Gesundheitsberufe, darunter Pflege und FaGe; die MEBEKO für Ärzte, Zahnärzte und Apotheker; die EDK für Lehrdiplome; das SBFI für die übrigen Berufe in seiner Zuständigkeit. Veröffentlichte Gebühren, Stand Dezember 2026: SBFI CHF 550 für eine Anerkennung; SRK CHF 550 für Pflegediplome nach der Richtlinie 2005/36/EG, sonst CHF 930 ohne und CHF 1.000 mit Ausgleichsmassnahmen, plus CHF 130 für eine allfällige Registrierung; MEBEKO CHF 800 bis CHF 1.000. Bei nicht reglementierten Berufen ist keine Anerkennung nötig, der Arbeitgeber entscheidet; das SBFI kann eine Niveaubestätigung ausstellen (CHF 350).",
      fr:
        "Cela dépend de la profession. Les professions réglementées exigent une reconnaissance, délivrée par un organisme différent selon le métier : la Croix-Rouge suisse (CRS) pour de nombreuses professions de santé, dont les infirmiers et les ASSC ; la MEBEKO pour les médecins, dentistes et pharmaciens ; la CDIP pour les diplômes d'enseignement ; le SEFRI pour les autres professions de sa compétence. Tarifs publiés, consultés en décembre 2026 : SEFRI CHF 550 pour une reconnaissance ; Croix-Rouge CHF 550 pour les diplômes infirmiers visés par la directive 2005/36/CE, sinon CHF 930 sans mesures de compensation et CHF 1 000 avec, plus CHF 130 pour un éventuel enregistrement ; MEBEKO de CHF 800 à CHF 1 000. Pour les professions non réglementées, la reconnaissance n'est pas obligatoire et l'employeur décide ; le SEFRI peut délivrer une attestation de niveau (CHF 350).",
    },
    sources: [
      'https://www.sbfi.admin.ch/de/faq-anerkennungsverfahren-von-berufsqualifikationen',
      'https://www.redcross.ch/fr/reconnaissance-des-titres-professionnels-etrangers/reconnaissance-des-titres-professionnels',
      'https://www.bag.admin.ch/de/gesuch-einreichen-fuer-ein-diplom-der-medizinalberufe-aus-einem-eu-efta-staat',
    ],
  },
  {
    id: 'lavoro-lingue-ticino-necessarie',
    category: 'lavoro',
    question: {
      it: 'Quali lingue servono per lavorare in Ticino?',
      en: 'Which languages are needed to work in Ticino?',
      de: 'Welche Sprachen braucht man, um im Tessin zu arbeiten?',
      fr: 'Quelles langues faut-il pour travailler au Tessin ?',
    },
    answer: {
      it:
        "L'italiano è la lingua principale (art. 1 Costituzione cantonale ticinese) [fonte: ti.ch, costituzione]. Nelle professioni commerciali, finanziarie e di accoglienza è richiesto il tedesco a livello B2-C1 (banche, private banking), con francese apprezzato. L'inglese è quasi sempre richiesto a livello B2+ nelle multinazionali, farmaceutiche (es. Roche a Mendrisio) e tech. Il settore pubblico cantonale (concorsi) richiede italiano madrelingua scritto e orale, e spesso tedesco B1 per posizioni interfaccia con la Confederazione. Nel settore edilizio e manifatturiero è sufficiente italiano con rudimenti di tedesco per cantieri misti. Il certificato linguistico CELI (Perugia) o TELC o Goethe-Zertifikat è spesso richiesto per prove formali. L'Ufficio della formazione professionale offre corsi gratuiti di tedesco A1-B2 per frontalieri registrati all'URC.",
      en:
        "Italian is the main language (Ticino Constitution art. 1) [source: ti.ch constitution]. Commercial, financial and hospitality roles require German B2-C1 (banks, private banking), French is appreciated. English is nearly always required at B2+ in multinationals, pharma (e.g. Roche Mendrisio) and tech. Cantonal public sector requires native Italian (written and oral) and often German B1 for federal-interface positions. Construction and manufacturing: Italian plus some German for mixed sites. Language certificates CELI (Perugia), TELC or Goethe-Zertifikat are often required. The Vocational Training Office offers free German A1-B2 courses for URC-registered cross-border workers.",
      de:
        "Italienisch ist die Hauptsprache (Tessiner Verfassung Art. 1) [Quelle: ti.ch Verfassung]. Im Handel, Finanzsektor und Gastgewerbe B2-C1 Deutsch gefragt (Banken, Private Banking), Französisch geschätzt. Englisch fast immer B2+ in Multinationals, Pharma (z. B. Roche Mendrisio) und Tech. Kantonaler öffentlicher Dienst: Italienisch als Muttersprache, oft Deutsch B1 für Bundesbezug. Bau und Fertigung: Italienisch plus etwas Deutsch. Zertifikate CELI (Perugia), TELC oder Goethe-Zertifikat oft nötig. Amt für Berufsbildung bietet Grenzgängern gratis Deutschkurse A1-B2.",
      fr:
        "L'italien est la langue principale (Constitution tessinoise art. 1) [source : ti.ch constitution]. Dans le commerce, la finance et l'accueil : allemand B2-C1 (banques, private banking), français apprécié. Anglais B2+ quasi partout dans les multinationales, pharma (Roche Mendrisio) et tech. Secteur public cantonal : italien langue maternelle, souvent allemand B1 pour interface fédérale. BTP et industrie : italien + bases d'allemand. Certificats CELI (Pérouse), TELC ou Goethe-Zertifikat souvent exigés. L'Office de la formation professionnelle propose des cours gratuits d'allemand A1-B2 aux frontaliers inscrits à l'ORP.",
    },
    sources: [
      'https://www4.ti.ch/can/sgcds/legislazione/legislazione',
    ],
  },
  {
    id: 'lavoro-colloquio-differenze-culturali',
    category: 'lavoro',
    question: {
      it: 'Quali sono le principali differenze culturali nei colloqui di lavoro in Ticino?',
      en: 'What are the main cultural differences in Ticino job interviews?',
      de: 'Was sind die wichtigsten kulturellen Unterschiede bei Bewerbungsgesprächen im Tessin?',
      fr: 'Quelles sont les principales différences culturelles dans les entretiens au Tessin ?',
    },
    titleShort: {
      it: 'Quali differenze culturali nei colloqui di lavoro in Ticino?',
      de: 'Was ist bei Bewerbungsgesprächen im Tessin kulturell anders?',
      fr: 'Quelles différences culturelles dans les entretiens au Tessin ?',
    },
    answer: {
      it:
        "Il colloquio ticinese mescola la formalità svizzera con la calore latino. Puntualità assoluta (5 minuti d'anticipo è il minimo), abbigliamento formale per banche e assicurazioni, business casual altrove. Stretta di mano ferma e occhi negli occhi. Evitare eccessiva familiarità: «lei» formale finché non invitato al «tu» (raro al primo colloquio). Le domande sono dirette ma cortesi: esperienza, motivazione, conoscenza aziendale, disponibilità. Evitare di denigrare ex-datori di lavoro. La franchezza sul salario è normale: indicare una fascia realistica basata sul CCL. Portare sempre copia cartacea del CV, certificato di salario precedente (Arbeitszeugnis), diplomi, referenze. Il follow-up con email di ringraziamento entro 24 ore è gradito. Tempi medi di risposta 2-4 settimane [fonte: Camera di commercio Cantone Ticino, guida colloqui].",
      en:
        "Ticino interviews blend Swiss formality with Latin warmth. Absolute punctuality (5 minutes early minimum), formal attire for banks/insurance, business casual elsewhere. Firm handshake, eye contact. Avoid excess familiarity: formal «you» until invited to first-name basis (rare in first interview). Questions are direct but polite: experience, motivation, company knowledge, availability. Do not denigrate past employers. Salary openness is normal: give a realistic range based on the CLA. Always bring paper CV copy, prior Arbeitszeugnis, diplomas, references. Thank-you email within 24 hours is appreciated. Average response time 2-4 weeks [source: Ticino Chamber of Commerce interview guide].",
      de:
        "Tessiner Vorstellungsgespräche verbinden Schweizer Formalität mit lateinischer Wärme. Pünktlichkeit absolut (5 Min. früher), formelle Kleidung bei Banken/Versicherungen, Business Casual sonst. Fester Händedruck, Blickkontakt. Keine übertriebene Vertraulichkeit: Siezen, bis zum Duzen eingeladen (selten im Erstgespräch). Fragen direkt, aber höflich: Erfahrung, Motivation, Firmenwissen, Verfügbarkeit. Vorheriger Arbeitgeber nicht schlecht machen. Lohnangabe üblich: Spanne nach GAV. Papier-CV, Arbeitszeugnis, Diplome, Referenzen mitbringen. Dank-E-Mail binnen 24 h geschätzt. Antwortzeit 2-4 Wochen [Quelle: Tessiner Handelskammer Interview-Guide].",
      fr:
        "Les entretiens tessinois mêlent formalité suisse et chaleur latine. Ponctualité absolue (5 minutes d'avance), tenue formelle banques/assurances, business casual ailleurs. Poignée de main ferme, contact visuel. Éviter la familiarité : vouvoiement jusqu'à invitation au tutoiement (rare). Questions directes mais polies : expérience, motivation, connaissance de l'entreprise, disponibilité. Ne pas dénigrer les anciens employeurs. Ouverture sur le salaire normale : fourchette réaliste selon CCT. Apporter CV papier, Arbeitszeugnis, diplômes, références. E-mail de remerciement sous 24 h apprécié. Réponse 2-4 semaines [source : guide entretiens Chambre de commerce Tessin].",
    },
    sources: [
      'https://www.cc-ti.ch/',
    ],
  },
  {
    id: 'lavoro-settori-assumono-ticino',
    category: 'lavoro',
    question: {
      it: 'Quali sono i settori che assumono di più in Ticino?',
      en: 'Which sectors hire most in Ticino?',
      de: 'Welche Branchen stellen im Tessin am meisten ein?',
      fr: 'Quels secteurs recrutent le plus au Tessin ?',
    },
    answer: {
      it:
        "Una graduatoria ufficiale delle assunzioni per settore in Ticino non esiste. L'Ufficio di statistica del Cantone pubblica ogni trimestre i posti liberi di tutto il cantone, senza dividerli per ramo: alla fine del terzo trimestre 2026 erano circa 2.400, meno dell'1% degli impieghi, e il numero oscilla molto da un trimestre all'altro [fonte: USTAT, notiziario 2026-42]. Per capire chi cerca adesso guarda gli annunci: la nostra bacheca si filtra per settore e la classifica settimanale mostra le aziende con più annunci aperti. Tieni conto che un annuncio non è un'assunzione: le agenzie di collocamento pubblicano molte ricerche, e alcuni datori usano altri canali.",
      en:
        "There is no official ranking of hires by sector in Ticino. Every quarter the cantonal statistics office publishes the number of vacancies for the whole canton, without a breakdown by industry: at the end of the third quarter of 2026 there were about 2,400, less than 1% of all jobs, and the figure swings a lot from one quarter to the next [source: USTAT, bulletin 2026-42]. To see who is hiring now, look at the ads: our job board can be filtered by sector, and the weekly ranking shows the companies with the most open ads. An ad is not a hire, though: staffing agencies post many searches, and some employers use other channels.",
      de:
        "Eine offizielle Rangliste der Einstellungen nach Branche gibt es im Tessin nicht. Das kantonale Statistikamt veröffentlicht jedes Quartal die offenen Stellen für den ganzen Kanton, ohne Aufteilung nach Branche: Ende des dritten Quartals 2026 waren es rund 2'400, weniger als 1 % aller Stellen, und die Zahl schwankt von Quartal zu Quartal stark [Quelle: USTAT, Bulletin 2026-42]. Wer gerade sucht, zeigen die Inserate: Unsere Stellenbörse lässt sich nach Branche filtern, und die wöchentliche Rangliste zeigt die Firmen mit den meisten offenen Inseraten. Ein Inserat ist aber keine Einstellung: Personalvermittler schreiben viele Stellen aus, und manche Arbeitgeber nutzen andere Wege.",
      fr:
        "Il n'existe pas de classement officiel des embauches par secteur au Tessin. L'office cantonal de statistique publie chaque trimestre les postes vacants de tout le canton, sans les répartir par branche : à la fin du troisième trimestre 2026, ils étaient environ 2 400, moins de 1 % des emplois, et le chiffre varie beaucoup d'un trimestre à l'autre [source : USTAT, bulletin 2026-42]. Pour voir qui recrute maintenant, regardez les annonces : notre bourse d'emploi se filtre par secteur, et le classement hebdomadaire montre les entreprises qui ont le plus d'annonces ouvertes. Une annonce n'est toutefois pas une embauche : les agences de placement en publient beaucoup, et certains employeurs passent par d'autres canaux.",
    },
    relatedLinks: [
      {
        href: {
          it: '/aziende-che-assumono/ticino/settimana-corrente/',
          en: '/en/companies-hiring/ticino/current-week/',
          de: '/de/unternehmen-einstellen/ticino/aktuelle-woche/',
          fr: '/fr/entreprises-recrutent/ticino/semaine-courante/',
        },
        label: {
          it: 'Aziende che assumono in Ticino questa settimana',
          en: 'Companies hiring in Ticino this week',
          de: 'Firmen, die diese Woche im Tessin einstellen',
          fr: 'Entreprises qui recrutent au Tessin cette semaine',
        },
      },
    ],
    sources: [
      'https://www3.ti.ch/DFE/DR/USTAT/allegati/news/261732ns_2026-42.pdf',
      'https://m3.ti.ch/DFE/DR/USTAT/allegati/digitale/mercato_lavoro/psml/',
    ],
  },
  {
    id: 'lavoro-permesso-lavoro-tempo-determinato',
    category: 'lavoro',
    question: {
      it: 'Un contratto a tempo determinato dà diritto al permesso G?',
      en: 'Does a fixed-term contract give right to a G permit?',
      de: 'Gibt ein befristeter Vertrag Anrecht auf die G-Bewilligung?',
      fr: 'Un contrat à durée déterminée donne-t-il droit au permis G ?',
    },
    answer: {
      it:
        "Sì, il permesso G è rilasciato anche per contratti a tempo determinato (CTD), con durata pari al contratto fino a un massimo di 5 anni [fonte: Fedlex OLCP RS 142.203 art. 7]. Per contratti fino a 3 mesi basta la notifica online via EasyGov senza rilascio fisico del permesso (procedura semplificata ALC art. 9 Allegato I). Per contratti 3-12 mesi si rilascia il permesso di durata limitata. Alla scadenza del CTD il permesso decade salvo rinnovo o nuovo contratto. Se il contratto si trasforma in tempo indeterminato, il permesso si prolunga automaticamente a 5 anni. L'interinale (via Adecco, Randstad) ottiene un permesso G collegato a un unico «datore di lavoro a prestito» anche se cambia mandato. I contratti stagionali (hotellerie, edilizia) seguono la stessa procedura.",
      en:
        "Yes, the G permit is also issued for fixed-term contracts (CTD), for the contract duration up to 5 years [source: Fedlex OLCP RS 142.203 art. 7]. Contracts up to 3 months require only online notification on EasyGov without physical permit (simplified AFMP art. 9 Annex I procedure). Contracts 3-12 months get a time-limited permit. On expiry the permit lapses unless renewed or replaced by a new contract. Conversion to open-ended extends the permit to 5 years automatically. Temp agency workers (Adecco, Randstad) get a G linked to a single «service provider» employer even when assignments change. Seasonal contracts (hospitality, construction) follow the same procedure.",
      de:
        "Ja, die G-Bewilligung wird auch für befristete Verträge (CTD) erteilt, Dauer = Vertragsdauer, max. 5 Jahre [Quelle: Fedlex VFP SR 142.203 Art. 7]. Verträge bis 3 Monate: nur Online-Meldung EasyGov ohne physische Bewilligung (vereinfachtes Verfahren FZA Art. 9 Anhang I). 3-12 Mt.: zeitlich beschränkte Bewilligung. Bei Ablauf erlischt sie, sofern kein Neuvertrag. Umwandlung in unbefristet: automatische Verlängerung auf 5 Jahre. Temporärarbeitende (Adecco, Randstad) erhalten G-Bewilligung auf den Personalverleiher auch bei Mandatswechsel. Saisonverträge analog.",
      fr:
        "Oui, le permis G est également délivré pour les CDD, durée = contrat, max 5 ans [source : Fedlex OLCP RS 142.203 art. 7]. Contrats jusqu'à 3 mois : simple annonce en ligne sur EasyGov sans permis physique (procédure simplifiée ALCP art. 9 Annexe I). 3-12 mois : permis de durée limitée. À l'échéance le permis cesse sauf renouvellement. Transformation en CDI : permis prolongé automatiquement à 5 ans. Intérimaires (Adecco, Randstad) : G lié à un seul « bailleur de services » même en cas de changement de mission. Contrats saisonniers : même procédure.",
    },
    sources: [
      'https://www.fedlex.admin.ch/eli/cc/2007/759/it',
    ],
  },
];

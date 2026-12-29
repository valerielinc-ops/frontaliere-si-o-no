/**
 * Employer Brand Registry.
 *
 * Curated editorial metadata for top-searched Ticino employers.
 * Used to enrich the company landing pages under
 * `/cerca-lavoro-ticino/azienda-{slug}/` with brand-specific content:
 * - Long-form description (avoids thin content warnings)
 * - Benefits / locations / FAQ sections
 * - JSON-LD Organization + FAQPage in the static HTML
 *
 * Adding a new brand (e.g. Lidl, Aldi, Manor):
 *   1. Pick a `brandKey` matching `canonicalCompanyRouteSlug(company, companyKey)`.
 *      See `components/community/JobBoard.tsx::canonicalCompanyRouteSlug`.
 *   2. Fill all 4 locales with *real* content (no TODOs). Target: each locale
 *      `description` + FAQs + benefits combined >= 400 words so the page body
 *      comfortably clears the "thin content" threshold (50 words, per
 *      CLAUDE.md NON-NEGOTIABLE rule #4).
 *   3. Use only verifiable data points — link to the official site instead of
 *      inventing numbers.
 *   4. Register under `EMPLOYER_BRANDS` and add a test case in
 *      `tests/components/EmployerBrandHub.test.tsx`.
 */

import type { Locale } from './i18n';
import { baseCompanySlug } from '../build-plugins/shared/companyProfileSlug.mjs';

export interface EmployerBenefit {
  /** Short label, e.g. "Formazione continua" */
  readonly title: string;
  /** One-sentence explanation. */
  readonly desc: string;
}

export interface EmployerFaq {
  readonly q: string;
  readonly a: string;
}

export interface EmployerBrandCopy {
  /** H1 / display name in this locale. */
  readonly h1: string;
  /** Short one-line subtitle under the H1. */
  readonly tagline: string;
  /** Long-form description, 3-5 paragraphs, first paragraph ~100 words. */
  readonly paragraphs: readonly string[];
  /** Section headings per locale. */
  readonly sectionHeadings: {
    readonly locations: string;
    readonly benefits: string;
    readonly openRoles: string;
    readonly howToApply: string;
    readonly faq: string;
    readonly about: string;
  };
  /** "Come candidarsi" body copy. */
  readonly howToApply: string;
  /** 4-8 key benefits. */
  readonly benefits: readonly EmployerBenefit[];
  /** 4-8 FAQs. */
  readonly faqs: readonly EmployerFaq[];
  /** Locations list intro sentence. */
  readonly locationsIntro: string;
  /** "Non ci sono posizioni aperte" fallback copy. */
  readonly emptyStateNote: string;
  /** Meta title template (<=65 chars). */
  readonly metaTitle: string;
  /** Meta description (<=160 chars). */
  readonly metaDescription: string;
}

export interface EmployerBrand {
  /** Canonical slug key — matches `canonicalCompanyRouteSlug(company, companyKey)`. */
  readonly brandKey: string;
  /** Explicit employer-key variants that resolve to this curated brand. */
  readonly aliases?: readonly string[];
  /** Display name, e.g. "EOC – Ente Ospedaliero Cantonale". */
  readonly name: string;
  /** Compact brand name, e.g. "EOC". */
  readonly shortName: string;
  /** Full legal / descriptive name. */
  readonly fullName: string;
  /** Official website. */
  readonly website: string;
  /** Official careers portal (used for "Candidati" CTA). */
  readonly careersUrl: string;
  /** Physical operating locations / sites (display labels). */
  readonly locations: readonly string[];
  /** Headquarters address (used for Organization JSON-LD). */
  readonly headquarters: {
    readonly streetAddress: string;
    readonly postalCode: string;
    readonly addressLocality: string;
    readonly addressRegion: string;
    readonly addressCountry: string;
  };
  /** Other URLs for `sameAs` (LinkedIn, Wikipedia…). Optional. */
  readonly sameAs?: readonly string[];
  /** Localized editorial copy. All 4 locales required. */
  readonly copy: Readonly<Record<Locale, EmployerBrandCopy>>;
}

// ─────────────────────────────────────────────────────────────────────────────
// EOC — Ente Ospedaliero Cantonale
// Sources: https://www.eoc.ch, annual report 2025, staff regulation (ROC) in force
// since 2026-01-01 (verified 2026-12-29)
// ─────────────────────────────────────────────────────────────────────────────

const EOC: EmployerBrand = {
  brandKey: 'eoc-ente-ospedaliero-cantonale',
  name: 'EOC – Ente Ospedaliero Cantonale',
  shortName: 'EOC',
  fullName: 'Ente Ospedaliero Cantonale',
  website: 'https://www.eoc.ch',
  careersUrl: 'https://www.eoc.ch/lavorare-in-eoc.html',
  locations: [
    'Ospedale Regionale di Bellinzona e Valli (Bellinzona, Acquarossa, Faido)',
    'Ospedale Regionale di Lugano (Civico e Italiano)',
    'Ospedale Regionale di Locarno (La Carità)',
    'Ospedale Regionale di Mendrisio (Beata Vergine)',
    'Istituto Oncologico della Svizzera Italiana (IOSI)',
    'Istituto Cardiocentro Ticino (Lugano)',
    'Clinica di Riabilitazione EOC (Novaggio, Faido)',
  ],
  headquarters: {
    streetAddress: 'Viale Officina 3',
    postalCode: '6500',
    addressLocality: 'Bellinzona',
    addressRegion: 'TI',
    addressCountry: 'CH',
  },
  sameAs: [
    'https://www.linkedin.com/company/ente-ospedaliero-cantonale',
    'https://it.wikipedia.org/wiki/Ente_ospedaliero_cantonale',
  ],
  copy: {
    it: {
      // SEO target: query "eoc offerte di lavoro" (rank ~3.1). H1 leads with
      // the exact query phrase verbatim; meta-title also keyword-first so the
      // SERP snippet shows the phrase immediately.
      h1: 'EOC offerte di lavoro — Ente Ospedaliero Cantonale del Canton Ticino',
      tagline: 'EOC offerte di lavoro: ospedali a Bellinzona, Lugano, Locarno e Mendrisio, stipendi pubblicati e come candidarsi da frontaliere.',
      paragraphs: [
        "EOC offerte di lavoro: qui trovi gli annunci dell'Ente Ospedaliero Cantonale che raccogliamo, con il collegamento alla candidatura ufficiale. L'EOC è l'ente di diritto pubblico che gestisce gli ospedali pubblici del Canton Ticino. Nel 2025 ha registrato 43'853 pazienti stazionari e 695'945 consulti ambulatoriali. Nello stesso anno ci lavoravano 6'845 persone, contro le 6'724 del 2024. L'EOC si presenta come il secondo datore di lavoro del Cantone.",
        "Gli ospedali regionali sono 4. Quello di Bellinzona e Valli comprende il San Giovanni di Bellinzona, Acquarossa e Faido. A Lugano ci sono il Civico e l'Italiano, a Locarno La Carità, a Mendrisio il Beata Vergine. Della rete fanno parte anche l'Istituto Oncologico della Svizzera Italiana (IOSI), l'Istituto Cardiocentro Ticino di Lugano e la Clinica di riabilitazione, con sedi a Novaggio e a Faido. Chi è già assunto può chiedere il trasferimento a un altro istituto: lo prevede il regolamento del personale.",
        "L'EOC non cerca solo medici e infermieri. Assume personale medico, infermieristico e medico-tecnico, ma anche amministrativo, tecnico, informatico e alberghiero. Di regola il posto è a tempo indeterminato, a tempo pieno o parziale.",
        "Le condizioni di lavoro sono scritte nel Regolamento organico cantonale dell'EOC, il ROC. La versione in vigore dal 1° gennaio 2026 vale per il periodo 2026-2029 ed è stata rinnovata con i sindacati OCST e VPOD. Prevede 40 ore di lavoro a settimana, la tredicesima e 13,5 giorni festivi infrasettimanali all'anno. Per i medici assistenti c'è un contratto collettivo separato, del 2023.",
      ],
      sectionHeadings: {
        locations: 'Sedi e ospedali EOC',
        benefits: 'Perché lavorare in EOC',
        openRoles: 'Posizioni aperte oggi',
        howToApply: 'Come candidarsi in EOC',
        faq: 'Domande frequenti',
        about: "Chi è EOC",
      },
      howToApply: 'Ci si candida solo online, dalla pagina «Offerte di lavoro» del sito eoc.ch. Prepara il curriculum e i certificati di lavoro; spesso è chiesta anche la lettera di motivazione. Le candidature spontanee valgono solo per le aree elencate nella pagina dedicata del sito. Se hai un diploma sanitario estero, il riconoscimento lo chiedi tu: alla Croce Rossa Svizzera per infermieri, levatrici, fisioterapisti e altre professioni sanitarie non mediche, alla MEBEKO per medici, dentisti e farmacisti. Per lavorare da frontaliere serve il permesso G, che viene chiesto dal datore di lavoro.',
      benefits: [
        { title: 'Stipendi pubblicati', desc: "Il ROC indica gli stipendi annui. Nel 2026 un infermiere va da CHF 66'651 a 96'252, un operatore sociosanitario da CHF 60'346 a 77'298, un addetto alle cure da CHF 56'654 a 68'393." },
        { title: 'Indennità di turno', desc: "Nel 2026 un'ora di sera vale CHF 5.90 in più e un'ora festiva CHF 6 in più. La notte dà CHF 4 all'ora e il 10% di tempo in più. È compensato anche il picchetto." },
        { title: 'Vacanze', desc: 'Con il ROC 2026 sono 4 settimane fino al 5° anno di servizio e poi 5. Le settimane sono 5 anche dopo i 40 anni di età e 6 dopo i 50.' },
        { title: 'Maternità e paternità', desc: 'A dicembre 2026 il congedo maternità è di 19 settimane e quello di paternità di 3, tutti e due a salario pieno.' },
        { title: 'Corsi interni', desc: 'Il servizio EOFORM aveva 536 corsi a catalogo nel 2025. In media ogni dipendente ha fatto 2,2 giornate di formazione.' },
        { title: 'Tempo parziale e telelavoro', desc: 'Nel 2025 il 52% del personale lavorava a tempo parziale. Dove la funzione lo permette, il telelavoro arriva al 50%.' },
        { title: 'Abbonamento Arcobaleno', desc: "L'EOC paga il 50% dell'abbonamento ai mezzi pubblici dei dipendenti (rapporto 2025)." },
      ],
      faqs: [
        { q: 'EOC assume frontalieri italiani?', a: "Sì, nell'EOC lavorano anche persone che abitano fuori dalla Svizzera: nel 2025 a loro è andato il 13,9% dei costi del personale. Chi abita in Italia ha bisogno del permesso G, che viene chiesto dal datore di lavoro." },
        { q: 'Quali sono gli stipendi in EOC?', a: "L'EOC ha una propria scala salariale, fissata nel ROC. Le cifre per infermieri, operatori sociosanitari e addetti alle cure sono in questa pagina, tra i vantaggi. Come confronto, nella rilevazione UST 2024 la mediana lorda mensile a tempo pieno in Ticino per i servizi sanitari è di CHF 6'408, con un dodicesimo della tredicesima. È un dato di settore, non dell'EOC." },
        { q: 'Chi riconosce un diploma sanitario italiano?', a: "La Croce Rossa Svizzera, per infermieri, levatrici, fisioterapisti e altre professioni sanitarie non mediche. Per medici, dentisti, farmacisti, veterinari e chiropratici c'è la MEBEKO, la commissione federale delle professioni mediche. La domanda la fa la persona interessata." },
        { q: "Si può mandare una candidatura spontanea all'EOC?", a: 'Solo per le aree elencate nella pagina «Candidature spontanee» del sito eoc.ch. Per tutto il resto si risponde a un annuncio aperto.' },
        { q: "L'EOC forma apprendisti e studenti?", a: "Sì. Nel 2025 c'erano 96 apprendisti e 420 medici assistenti. Negli ospedali si formano anche studenti SUPSI in cure infermieristiche, ostetricia, fisioterapia ed ergoterapia." },
        { q: 'Dove sono gli ospedali EOC?', a: 'A Bellinzona (San Giovanni), Acquarossa, Faido, Lugano (Civico e Italiano), Locarno (La Carità) e Mendrisio (Beata Vergine). La Clinica di riabilitazione è a Novaggio e a Faido.' },
      ],
      locationsIntro: "Le sedi vanno da Mendrisio ad Acquarossa e Faido. Prima di candidarti controlla nell'annuncio in quale istituto si lavora.",
      emptyStateNote: 'Ora non abbiamo annunci EOC in archivio. Guarda la pagina «Offerte di lavoro» del sito eoc.ch: le candidature spontanee valgono solo per le aree indicate lì.',
      metaTitle: 'EOC offerte di lavoro Ticino: posizioni aperte oggi | Frontaliere Ticino',
      metaDescription: "EOC offerte di lavoro: annunci dell'Ente Ospedaliero Cantonale a Bellinzona, Lugano, Locarno e Mendrisio, stipendi 2026 e come candidarsi da frontaliere.",
    },
    en: {
      h1: 'Careers at EOC — Ente Ospedaliero Cantonale, Canton Ticino',
      tagline: 'EOC jobs: hospitals in Bellinzona, Lugano, Locarno and Mendrisio, published pay scales and how to apply as a cross-border worker.',
      paragraphs: [
        'This page lists the EOC job ads we collect, with a link to the official application. EOC (Ente Ospedaliero Cantonale) is the public-law body that runs the public hospitals of Canton Ticino. In 2025 it recorded 43,853 inpatients and 695,945 outpatient consultations. In the same year 6,845 people worked there, up from 6,724 in 2024. EOC describes itself as the second-largest employer in the canton.',
        'There are 4 regional hospitals. Bellinzona e Valli covers San Giovanni in Bellinzona, Acquarossa and Faido. Lugano has the Civico and the Italiano, Locarno has La Carità and Mendrisio has the Beata Vergine. The network also includes the Oncology Institute of Southern Switzerland (IOSI), the Istituto Cardiocentro Ticino in Lugano and the rehabilitation clinic, with sites in Novaggio and Faido. Staff who already work there can ask to move to another institute: the staff regulation provides for it.',
        'EOC does not only look for doctors and nurses. It hires medical, nursing and medical-technical staff, as well as administrative, technical, IT and hospitality staff. As a rule the job is permanent, full time or part time.',
        "Working conditions are set out in EOC's cantonal staff regulation, known as the ROC. The version in force since 1 January 2026 covers the period 2026-2029 and was renewed with the OCST and VPOD unions. It sets a 40-hour week, a thirteenth monthly salary and 13.5 public holidays a year that fall on weekdays. Junior doctors have a separate collective agreement, dated 2023.",
      ],
      sectionHeadings: {
        locations: 'EOC sites and hospitals',
        benefits: 'Why work at EOC',
        openRoles: 'Open positions today',
        howToApply: 'How to apply at EOC',
        faq: 'Frequently asked questions',
        about: 'About EOC',
      },
      howToApply: 'You can only apply online, from the "Offerte di lavoro" page on eoc.ch. Prepare your CV and work certificates; a cover letter is often requested too. Speculative applications are accepted only for the areas listed on the dedicated page of the site. If your healthcare diploma is from abroad, you request the recognition yourself: from the Swiss Red Cross for nurses, midwives, physiotherapists and other non-medical health professions, from MEBEKO for doctors, dentists and pharmacists. To work as a cross-border commuter you need a G permit, which the employer applies for.',
      benefits: [
        { title: 'Published pay scales', desc: 'The ROC states yearly salaries. In 2026 a nurse earns from CHF 66,651 to 96,252, a healthcare assistant (OSS) from CHF 60,346 to 77,298 and a care aide from CHF 56,654 to 68,393.' },
        { title: 'Shift allowances', desc: 'In 2026 an evening hour pays CHF 5.90 extra and a public-holiday hour CHF 6 extra. Night work gives CHF 4 an hour and 10% extra time. On-call duty is compensated too.' },
        { title: 'Holidays', desc: 'Under the 2026 ROC you get 4 weeks until your 5th year of service, then 5. You also get 5 weeks after the age of 40 and 6 after the age of 50.' },
        { title: 'Maternity and paternity', desc: 'As of December 2026 maternity leave lasts 19 weeks and paternity leave 3, both on full pay.' },
        { title: 'In-house courses', desc: 'The EOFORM training service had 536 courses in its 2025 catalogue. On average each employee did 2.2 days of training.' },
        { title: 'Part-time and remote work', desc: 'In 2025, 52% of staff worked part time. Where the job allows it, remote work can reach 50%.' },
        { title: 'Arcobaleno travel pass', desc: "EOC pays 50% of its employees' public transport pass (2025 report)." },
      ],
      faqs: [
        { q: 'Does EOC hire Italian cross-border workers?', a: 'Yes, people who live outside Switzerland also work at EOC: in 2025 they accounted for 13.9% of staff costs. If you live in Italy you need a G permit, which the employer applies for.' },
        { q: 'What are EOC salaries?', a: 'EOC has its own pay scale, set out in the ROC. The figures for nurses, healthcare assistants and care aides are on this page, among the benefits. For comparison, in the 2024 Federal Statistical Office survey the full-time gross monthly median in Ticino for human health activities is CHF 6,408, including one twelfth of the thirteenth salary. It is a sector figure, not an EOC one.' },
        { q: 'Who recognises an Italian healthcare diploma?', a: 'The Swiss Red Cross, for nurses, midwives, physiotherapists and other non-medical health professions. For doctors, dentists, pharmacists, vets and chiropractors it is MEBEKO, the federal commission for the medical professions. The person concerned makes the request.' },
        { q: 'Can I send EOC a speculative application?', a: 'Only for the areas listed on the "Candidature spontanee" page of eoc.ch. For everything else you reply to an open ad.' },
        { q: 'Does EOC train apprentices and students?', a: 'Yes. In 2025 there were 96 apprentices and 420 junior doctors. SUPSI students in nursing, midwifery, physiotherapy and occupational therapy also train in the hospitals.' },
        { q: 'Where are the EOC hospitals?', a: 'In Bellinzona (San Giovanni), Acquarossa, Faido, Lugano (Civico and Italiano), Locarno (La Carità) and Mendrisio (Beata Vergine). The rehabilitation clinic is in Novaggio and Faido.' },
      ],
      locationsIntro: 'The sites stretch from Mendrisio to Acquarossa and Faido. Before applying, check in the ad which institute the job is at.',
      emptyStateNote: 'We have no EOC ads on file right now. See the "Offerte di lavoro" page on eoc.ch: speculative applications are accepted only for the areas listed there.',
      metaTitle: 'EOC Ticino Jobs | Ente Ospedaliero Cantonale Careers Switzerland',
      metaDescription: 'EOC Ticino jobs: ads from the public hospitals in Bellinzona, Lugano, Locarno and Mendrisio, 2026 pay scales and how to apply as a cross-border worker.',
    },
    de: {
      h1: 'Arbeiten beim EOC — Ente Ospedaliero Cantonale, Kanton Tessin',
      tagline: 'Stellen beim EOC: Spitäler in Bellinzona, Lugano, Locarno und Mendrisio, veröffentlichte Löhne und Bewerbung als Grenzgänger.',
      paragraphs: [
        "Auf dieser Seite stehen die Stelleninserate des EOC, die wir sammeln, mit dem Link zur offiziellen Bewerbung. Das EOC (Ente Ospedaliero Cantonale) ist die öffentlich-rechtliche Körperschaft, welche die öffentlichen Spitäler des Kantons Tessin führt. 2025 zählte es 43'853 stationäre Patientinnen und Patienten und 695'945 ambulante Konsultationen. Im selben Jahr arbeiteten dort 6'845 Personen, 2024 waren es 6'724. Das EOC bezeichnet sich als zweitgrössten Arbeitgeber des Kantons.",
        'Es gibt 4 Regionalspitäler. Zu Bellinzona e Valli gehören San Giovanni in Bellinzona, Acquarossa und Faido. In Lugano sind es das Civico und das Italiano, in Locarno La Carità, in Mendrisio das Beata Vergine. Zum Netz gehören auch das Onkologische Institut der italienischen Schweiz (IOSI), das Istituto Cardiocentro Ticino in Lugano und die Rehabilitationsklinik mit Standorten in Novaggio und Faido. Wer bereits angestellt ist, kann die Versetzung in ein anderes Institut beantragen: So steht es im Personalreglement.',
        'Das EOC sucht nicht nur Ärztinnen, Ärzte und Pflegefachpersonen. Es stellt medizinisches, pflegerisches und medizinisch-technisches Personal ein, aber auch Personal für Verwaltung, Technik, Informatik und Hotellerie. In der Regel ist die Stelle unbefristet, in Voll- oder Teilzeit.',
        'Die Arbeitsbedingungen stehen im kantonalen Personalreglement des EOC, dem ROC. Die seit dem 1. Januar 2026 gültige Fassung gilt für die Jahre 2026-2029 und wurde mit den Gewerkschaften OCST und VPOD erneuert. Sie sieht 40 Arbeitsstunden pro Woche, einen Dreizehnten und 13,5 Feiertage pro Jahr vor, die auf Werktage fallen. Für Assistenzärztinnen und Assistenzärzte gibt es einen eigenen Gesamtarbeitsvertrag von 2023.',
      ],
      sectionHeadings: {
        locations: 'EOC-Standorte und Spitäler',
        benefits: 'Warum beim EOC arbeiten',
        openRoles: 'Offene Stellen heute',
        howToApply: 'Bewerbung beim EOC',
        faq: 'Häufige Fragen',
        about: 'Über das EOC',
      },
      howToApply: 'Die Bewerbung ist nur online möglich, über die Seite «Offerte di lavoro» auf eoc.ch. Bereiten Sie Lebenslauf und Arbeitszeugnisse vor; oft wird auch ein Motivationsschreiben verlangt. Spontanbewerbungen sind nur für die Bereiche möglich, die auf der entsprechenden Seite aufgeführt sind. Wer ein ausländisches Diplom in einem Gesundheitsberuf hat, beantragt die Anerkennung selbst: beim Schweizerischen Roten Kreuz für Pflegefachpersonen, Hebammen, Physiotherapeuten und andere nichtärztliche Gesundheitsberufe, bei der MEBEKO für Ärzte, Zahnärzte und Apotheker. Für die Arbeit als Grenzgängerin oder Grenzgänger braucht es die Bewilligung G, die der Arbeitgeber beantragt.',
      benefits: [
        { title: 'Veröffentlichte Löhne', desc: "Das ROC nennt die Jahreslöhne. 2026 verdient eine Pflegefachperson CHF 66'651 bis 96'252, eine Fachperson Gesundheit (OSS) CHF 60'346 bis 77'298 und eine Pflegehilfe CHF 56'654 bis 68'393." },
        { title: 'Zulagen für Schichten', desc: '2026 gibt es für eine Abendstunde CHF 5.90 und für eine Feiertagsstunde CHF 6 zusätzlich. Nachtarbeit bringt CHF 4 pro Stunde und 10% mehr Zeit. Auch der Pikettdienst wird entschädigt.' },
        { title: 'Ferien', desc: 'Nach dem ROC 2026 sind es 4 Wochen bis zum 5. Dienstjahr, danach 5. Ebenfalls 5 Wochen gibt es ab 40 Jahren und 6 ab 50 Jahren.' },
        { title: 'Mutterschaft und Vaterschaft', desc: 'Stand Dezember 2026 dauert der Mutterschaftsurlaub 19 Wochen und der Vaterschaftsurlaub 3, beide bei vollem Lohn.' },
        { title: 'Interne Kurse', desc: 'Der Dienst EOFORM hatte 536 Kurse im Katalog 2025. Im Schnitt machte jede angestellte Person 2,2 Tage Weiterbildung.' },
        { title: 'Teilzeit und Homeoffice', desc: '2025 arbeiteten 52% des Personals in Teilzeit. Wo es die Funktion zulässt, sind bis zu 50% Homeoffice möglich.' },
        { title: 'Arcobaleno-Abo', desc: 'Das EOC zahlt 50% des ÖV-Abos seiner Mitarbeitenden (Bericht 2025).' },
      ],
      faqs: [
        { q: 'Stellt das EOC italienische Grenzgänger ein?', a: 'Ja, beim EOC arbeiten auch Personen, die ausserhalb der Schweiz wohnen: 2025 entfielen auf sie 13,9% der Personalkosten. Wer in Italien wohnt, braucht die Bewilligung G, die der Arbeitgeber beantragt.' },
        { q: 'Wie hoch sind die EOC-Löhne?', a: "Das EOC hat eine eigene Lohnskala, festgelegt im ROC. Die Zahlen für Pflegefachpersonen, Fachpersonen Gesundheit und Pflegehilfen stehen auf dieser Seite bei den Vorteilen. Zum Vergleich: In der Erhebung 2024 des Bundesamts für Statistik beträgt der Bruttomedian pro Monat bei Vollzeit im Tessin für das Gesundheitswesen CHF 6'408, inklusive eines Zwölftels des Dreizehnten. Das ist ein Branchenwert, keine Zahl des EOC." },
        { q: 'Wer anerkennt ein italienisches Diplom in einem Gesundheitsberuf?', a: 'Das Schweizerische Rote Kreuz, und zwar für Pflegefachpersonen, Hebammen, Physiotherapeuten und andere nichtärztliche Gesundheitsberufe. Für Ärzte, Zahnärzte, Apotheker, Tierärzte und Chiropraktoren ist es die MEBEKO, die eidgenössische Medizinalberufekommission. Den Antrag stellt die betroffene Person.' },
        { q: 'Kann ich dem EOC eine Spontanbewerbung schicken?', a: 'Nur für die Bereiche auf der Seite «Candidature spontanee» von eoc.ch. In allen anderen Fällen bewirbt man sich auf ein offenes Inserat.' },
        { q: 'Bildet das EOC Lernende und Studierende aus?', a: 'Ja. 2025 gab es 96 Lernende und 420 Assistenzärztinnen und Assistenzärzte. In den Spitälern lernen auch SUPSI-Studierende der Pflege, der Geburtshilfe, der Physiotherapie und der Ergotherapie.' },
        { q: 'Wo sind die EOC-Spitäler?', a: 'In Bellinzona (San Giovanni), Acquarossa, Faido, Lugano (Civico und Italiano), Locarno (La Carità) und Mendrisio (Beata Vergine). Die Rehabilitationsklinik ist in Novaggio und Faido.' },
      ],
      locationsIntro: 'Die Standorte reichen von Mendrisio bis Acquarossa und Faido. Prüfen Sie vor der Bewerbung im Inserat, in welchem Institut die Stelle ist.',
      emptyStateNote: 'Zurzeit haben wir keine EOC-Inserate im Archiv. Schauen Sie auf der Seite «Offerte di lavoro» von eoc.ch nach: Spontanbewerbungen sind nur für die dort genannten Bereiche möglich.',
      metaTitle: 'Jobs beim EOC Tessin | Ente Ospedaliero Cantonale Karriere',
      metaDescription: 'EOC Tessin: Stellen in den öffentlichen Spitälern von Bellinzona, Lugano, Locarno und Mendrisio, Löhne 2026 und Bewerbung als Grenzgänger.',
    },
    fr: {
      h1: "Travailler à l'EOC — Ente Ospedaliero Cantonale, Canton du Tessin",
      tagline: 'Emplois EOC : hôpitaux à Bellinzone, Lugano, Locarno et Mendrisio, salaires publiés et candidature en tant que frontalier.',
      paragraphs: [
        "Cette page réunit les annonces de l'EOC que nous collectons, avec le lien vers la candidature officielle. L'EOC (Ente Ospedaliero Cantonale) est l'établissement de droit public qui gère les hôpitaux publics du canton du Tessin. En 2025, il a compté 43'853 patients hospitalisés et 695'945 consultations ambulatoires. La même année, 6'845 personnes y travaillaient, contre 6'724 en 2024. L'EOC se présente comme le deuxième employeur du canton.",
        "Les hôpitaux régionaux sont au nombre de 4. Celui de Bellinzona e Valli comprend le San Giovanni de Bellinzone, Acquarossa et Faido. À Lugano, il y a le Civico et l'Italiano, à Locarno La Carità, à Mendrisio le Beata Vergine. Le réseau comprend aussi l'Institut oncologique de la Suisse italienne (IOSI), l'Istituto Cardiocentro Ticino de Lugano et la clinique de réadaptation, avec des sites à Novaggio et à Faido. Une personne déjà engagée peut demander son transfert dans un autre institut : le règlement du personnel le prévoit.",
        "L'EOC ne cherche pas seulement des médecins et des infirmiers. Il engage du personnel médical, soignant et médico-technique, mais aussi administratif, technique, informatique et hôtelier. En règle générale, le poste est à durée indéterminée, à temps plein ou partiel.",
        "Les conditions de travail figurent dans le règlement cantonal du personnel de l'EOC, le ROC. La version en vigueur depuis le 1er janvier 2026 couvre la période 2026-2029 et a été renouvelée avec les syndicats OCST et VPOD. Elle prévoit 40 heures de travail par semaine, le treizième salaire et 13,5 jours fériés par an qui tombent en semaine. Les médecins assistants ont une convention collective séparée, de 2023.",
      ],
      sectionHeadings: {
        locations: 'Sites et hôpitaux EOC',
        benefits: "Pourquoi travailler à l'EOC",
        openRoles: 'Postes ouverts aujourd\'hui',
        howToApply: "Comment postuler à l'EOC",
        faq: 'Questions fréquentes',
        about: "À propos de l'EOC",
      },
      howToApply: "La candidature se fait uniquement en ligne, depuis la page « Offerte di lavoro » du site eoc.ch. Préparez votre CV et vos certificats de travail ; une lettre de motivation est souvent demandée aussi. Les candidatures spontanées ne valent que pour les domaines indiqués sur la page prévue à cet effet. Si votre diplôme de santé est étranger, c'est à vous d'en demander la reconnaissance : à la Croix-Rouge suisse pour les infirmiers, sages-femmes, physiothérapeutes et autres professions de santé non médicales, à la MEBEKO pour les médecins, dentistes et pharmaciens. Pour travailler comme frontalier, il faut le permis G, que l'employeur demande.",
      benefits: [
        { title: 'Salaires publiés', desc: "Le ROC indique les salaires annuels. En 2026, un infermier gagne de CHF 66'651 à 96'252, un assistant en soins (OSS) de CHF 60'346 à 77'298 et un aide-soignant de CHF 56'654 à 68'393." },
        { title: "Indemnités d'horaire", desc: 'En 2026, une heure du soir rapporte CHF 5.90 de plus et une heure de jour férié CHF 6 de plus. La nuit donne CHF 4 par heure et 10 % de temps en plus. Le service de piquet est aussi indemnisé.' },
        { title: 'Vacances', desc: "Selon le ROC 2026, 4 semaines jusqu'à la 5e année de service, puis 5. On a aussi 5 semaines après 40 ans et 6 après 50 ans." },
        { title: 'Maternité et paternité', desc: 'En décembre 2026, le congé maternité est de 19 semaines et le congé paternité de 3, tous deux à plein salaire.' },
        { title: 'Cours internes', desc: 'Le service EOFORM avait 536 cours à son catalogue en 2025. En moyenne, chaque personne a suivi 2,2 jours de formation.' },
        { title: 'Temps partiel et télétravail', desc: 'En 2025, 52 % du personnel travaillait à temps partiel. Quand la fonction le permet, le télétravail peut atteindre 50 %.' },
        { title: 'Abonnement Arcobaleno', desc: "L'EOC paie 50 % de l'abonnement de transports publics de son personnel (rapport 2025)." },
      ],
      faqs: [
        { q: "L'EOC engage-t-il des frontaliers italiens ?", a: "Oui, des personnes qui habitent hors de Suisse travaillent aussi à l'EOC : en 2025, elles représentaient 13,9 % des coûts de personnel. Si vous habitez en Italie, il vous faut le permis G, que l'employeur demande." },
        { q: "Quels sont les salaires à l'EOC ?", a: "L'EOC a sa propre échelle salariale, fixée dans le ROC. Les chiffres pour les infirmiers, les assistants en soins et les aides-soignants figurent sur cette page, parmi les avantages. À titre de comparaison, dans l'enquête 2024 de l'Office fédéral de la statistique, la médiane brute mensuelle à plein temps au Tessin pour les activités de santé est de CHF 6'408, un douzième du treizième salaire compris. C'est un chiffre de branche, pas celui de l'EOC." },
        { q: 'Qui reconnaît un diplôme de santé italien ?', a: "La Croix-Rouge suisse, pour les infirmiers, les sages-femmes, les physiothérapeutes et les autres professions de santé non médicales. Pour les médecins, dentistes, pharmaciens, vétérinaires et chiropraticiens, c'est la MEBEKO, la commission fédérale des professions médicales. La demande est faite par la personne concernée." },
        { q: "Peut-on envoyer une candidature spontanée à l'EOC ?", a: 'Seulement pour les domaines indiqués sur la page « Candidature spontanee » du site eoc.ch. Pour tout le reste, on répond à une annonce ouverte.' },
        { q: "L'EOC forme-t-il des apprentis et des étudiants ?", a: 'Oui. En 2025, il y avait 96 apprentis et 420 médecins assistants. Des étudiants de la SUPSI en soins infirmiers, obstétrique, physiothérapie et ergothérapie se forment aussi dans les hôpitaux.' },
        { q: 'Où se trouvent les hôpitaux EOC ?', a: 'À Bellinzone (San Giovanni), Acquarossa, Faido, Lugano (Civico et Italiano), Locarno (La Carità) et Mendrisio (Beata Vergine). La clinique de réadaptation est à Novaggio et à Faido.' },
      ],
      locationsIntro: "Les sites vont de Mendrisio à Acquarossa et Faido. Avant de postuler, vérifiez dans l'annonce dans quel institut se trouve le poste.",
      emptyStateNote: "Nous n'avons pas d'annonce EOC en ce moment. Consultez la page « Offerte di lavoro » du site eoc.ch : les candidatures spontanées ne valent que pour les domaines indiqués.",
      metaTitle: 'Emplois EOC Tessin | Carrières Ente Ospedaliero Cantonale',
      metaDescription: 'EOC Tessin : postes dans les hôpitaux publics de Bellinzone, Lugano, Locarno et Mendrisio, salaires 2026 et candidature en tant que frontalier.',
    },
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// Lidl Schweiz / Lidl Svizzera
// Sources: https://team.lidl.ch, https://www.lidl.ch, Lidl collective agreement
// valid from 2026-03-01 (verified 2026-12-29)
// Canonical slug collapses all Lidl variants to "lidl" (see JobBoard).
// ─────────────────────────────────────────────────────────────────────────────

const LIDL: EmployerBrand = {
  brandKey: 'lidl',
  aliases: ['lidl-svizzera'],
  name: 'Lidl Svizzera',
  shortName: 'Lidl',
  fullName: 'Lidl Schweiz DL AG',
  website: 'https://www.lidl.ch',
  careersUrl: 'https://team.lidl.ch/it/cerca-opportunita',
  locations: [
    'Sede centrale e centro di distribuzione Weinfelden (TG)',
    'Centro di distribuzione Sévaz (FR)',
    "13 filiali in Ticino (dicembre 2026): Arbedo, Ascona, Balerna, Biasca, Giubiasco, Gravesano, Locarno, Lugano, Minusio, Riazzino, Sant'Antonino, Sorengo, Viganello",
    'Oltre 190 filiali in Svizzera (dicembre 2026)',
  ],
  headquarters: {
    streetAddress: 'Dunantstrasse 15',
    postalCode: '8570',
    addressLocality: 'Weinfelden',
    addressRegion: 'TG',
    addressCountry: 'CH',
  },
  sameAs: [
    'https://www.linkedin.com/company/lidl-schweiz',
    'https://de.wikipedia.org/wiki/Lidl',
  ],
  copy: {
    it: {
      h1: 'Lavorare in Lidl Svizzera — filiali in Ticino',
      tagline: 'Offerte di lavoro Lidl in Ticino: vendita, responsabili di filiale, apprendistato. Stipendi minimi, sedi e come candidarsi.',
      paragraphs: [
        "Lidl Svizzera fa parte del Gruppo Schwarz. La società svizzera esiste dalla fine del 2003 e ha aperto le prime filiali il 19 marzo 2009. A dicembre 2026 indica oltre 190 filiali in Svizzera e 2'000 articoli in assortimento. La sede è a Weinfelden, nel Canton Turgovia, dove si trova anche uno dei 2 centri logistici. L'altro è a Sévaz, nel Canton Friburgo. In Ticino Lidl non ha un centro logistico: i posti in cantone sono quelli delle filiali.",
        "A dicembre 2026 le filiali in Ticino sono 13. Nel Mendrisiotto c'è Balerna. Nel Luganese ci sono Gravesano, Lugano, Sorengo e Viganello. Nel Bellinzonese trovi Arbedo, Giubiasco e Sant'Antonino, nel Locarnese Ascona, Locarno, Minusio e Riazzino. Nelle Tre Valli c'è Biasca. Nel Moesano non risulta nessuna filiale.",
        'Nelle filiali Lidl cerca venditori, tuttofare, venditori con responsabilità del turno, vice responsabili, responsabili di filiale e apprendisti. Il grado di occupazione dipende dalla funzione. Il portale del lavoro, a dicembre 2026, indica 20-80% per i venditori, 20-40% per i tuttofare, 60-80% per chi ha la responsabilità del turno e 80-100% per vice e responsabili di filiale. Da venditore si può crescere fino a vice responsabile e responsabile.',
        "Lidl Svizzera ha un contratto collettivo di lavoro proprio, firmato con il sindacato Syna e con la Società degli impiegati del commercio. Vale per l'azienda in tutta la Svizzera, dal 1° marzo 2025 al 29 febbraio 2028. Il testo aggiornato al 1° marzo 2026 fissa 41 ore a settimana, la tredicesima, le vacanze, i supplementi e i salari minimi. Un contratto collettivo nazionale per tutto il commercio al dettaglio invece non esiste.",
      ],
      sectionHeadings: {
        locations: 'Sedi e filiali Lidl in Ticino',
        benefits: 'Perché lavorare in Lidl',
        openRoles: 'Posizioni aperte oggi',
        howToApply: 'Come candidarsi in Lidl',
        faq: 'Domande frequenti',
        about: 'Chi è Lidl Svizzera',
      },
      howToApply: 'Ci si candida online sul portale team.lidl.ch, dove cerchi il posto per funzione e per luogo. Secondo Lidl i documenti vengono controllati entro 48 ore e la risposta arriva al più tardi dopo 14 giorni (dicembre 2026). Si comincia sempre il primo giorno lavorativo del mese; gli apprendisti cominciano in agosto. Per lavorare da frontaliere serve il permesso G, che viene chiesto dal datore di lavoro.',
      benefits: [
        { title: 'Salari minimi scritti nel contratto', desc: 'Il contratto collettivo 2026 fissa i minimi per 41 ore a settimana e 13 mensilità, uguali in tutta la Svizzera. Le cifre sono tra le domande di questa pagina.' },
        { title: 'Vacanze', desc: 'Con il contratto 2026 sono 5 settimane, 6 dai 50 anni e per gli apprendisti, 7 dai 60 anni.' },
        { title: 'Domenica e notte', desc: 'Il contratto 2026 prevede il 50% in più per il lavoro di domenica e il 25% in più per il lavoro notturno temporaneo.' },
        { title: 'Turni comunicati prima', desc: 'Il piano di lavoro va comunicato almeno 3 settimane prima (contratto 2026).' },
        { title: 'Maternità e paternità', desc: 'Con il contratto 2026 il congedo maternità è di 18 settimane e quello di paternità di 4, a salario pieno.' },
        { title: 'Cassa pensione', desc: "L'azienda versa almeno quanto il dipendente. Il salario è assicurato senza deduzione di coordinamento (contratto 2026)." },
        { title: 'Salario degli apprendisti', desc: "Nel 2026 sono CHF 1'100 al mese il primo anno, 1'300 il secondo e 1'600 il terzo." },
      ],
      faqs: [
        { q: 'Si può lavorare in Lidl da frontaliere?', a: 'Sì, con il permesso G. Chi abita in Italia e lavora in una filiale ticinese ne ha bisogno, e lo chiede il datore di lavoro. Non abbiamo trovato un dato ufficiale di Lidl su quanti frontalieri impiega.' },
        { q: 'Che stipendio paga Lidl in Svizzera?', a: "I minimi 2026 del contratto collettivo Lidl, per 41 ore a settimana e 13 mensilità, sono CHF 4'650 lordi al mese senza formazione, CHF 4'700 con un certificato CFP di 2 anni e CHF 4'750 con un attestato AFC di 3 anni." },
        { q: 'Quante filiali ha Lidl in Ticino?', a: "A dicembre 2026 sono 13: Arbedo, Ascona, Balerna, Biasca, Giubiasco, Gravesano, Locarno, Lugano, Minusio, Riazzino, Sant'Antonino, Sorengo e Viganello." },
        { q: 'Lidl offre apprendistati?', a: 'Sì, nel commercio al dettaglio: 3 anni per diventare impiegato o impiegata con AFC, 2 anni per il certificato CFP. Nel 2026 gli apprendisti hanno 6 settimane di vacanza.' },
        { q: 'Si può mandare una candidatura spontanea a Lidl?', a: "No, ci si candida a un posto pubblicato sul portale team.lidl.ch. Se oggi non c'è quello che cerchi, conviene ricontrollare il portale." },
        { q: 'Lidl ha un magazzino in Ticino?', a: 'No. I 2 centri logistici svizzeri sono a Weinfelden (Turgovia) e a Sévaz (Friburgo), dato di dicembre 2026. In Ticino si lavora nelle filiali.' },
      ],
      locationsIntro: 'In Ticino Lidl ha filiali da Balerna fino a Biasca. I centri logistici sono fuori cantone.',
      emptyStateNote: 'Ora non abbiamo annunci Lidl in archivio per il Ticino. Controlla i posti aperti sul portale ufficiale team.lidl.ch.',
      metaTitle: 'Lavorare in Lidl Svizzera | Offerte di lavoro Ticino',
      metaDescription: 'Lidl Svizzera in Ticino: le 13 filiali, i salari minimi 2026, vacanze, apprendistato e come candidarsi da frontaliere sul portale ufficiale.',
    },
    en: {
      h1: 'Careers at Lidl Switzerland — stores in Ticino',
      tagline: 'Lidl jobs in Ticino: sales, store management, apprenticeships. Minimum pay, stores and how to apply.',
      paragraphs: [
        'Lidl Switzerland is part of the Schwarz Group. The Swiss company has existed since the end of 2003 and opened its first stores on 19 March 2009. As of December 2026 it reports more than 190 stores in Switzerland and a range of 2,000 products. Its head office is in Weinfelden, in Canton Thurgau, where one of its 2 logistics centres is also located. The other is in Sévaz, in Canton Fribourg. Lidl has no logistics centre in Ticino: the jobs in the canton are the ones in the stores.',
        "As of December 2026 there are 13 stores in Ticino. The Mendrisio area has Balerna. The Lugano area has Gravesano, Lugano, Sorengo and Viganello. Around Bellinzona you find Arbedo, Giubiasco and Sant'Antonino, around Locarno Ascona, Locarno, Minusio and Riazzino. The Tre Valli have Biasca. No store is listed in the Moesano area.",
        'In its stores Lidl looks for sales assistants, all-rounders, sales assistants in charge of a shift, deputy store managers, store managers and apprentices. The workload depends on the job. As of December 2026 the job portal shows 20-80% for sales assistants, 20-40% for all-rounders, 60-80% for shift leads and 80-100% for deputy managers and managers. A sales assistant can move up to deputy manager and store manager.',
        'Lidl Switzerland has its own collective agreement, signed with the Syna union and the Swiss Association of Commercial Employees. It covers the company throughout Switzerland, from 1 March 2025 to 29 February 2028. The text updated on 1 March 2026 sets a 41-hour week, a thirteenth monthly salary, holidays, supplements and minimum pay. There is no national collective agreement for retail as a whole.',
      ],
      sectionHeadings: {
        locations: 'Lidl sites and stores in Ticino',
        benefits: 'Why work at Lidl',
        openRoles: 'Open positions today',
        howToApply: 'How to apply at Lidl',
        faq: 'Frequently asked questions',
        about: 'About Lidl Switzerland',
      },
      howToApply: 'You apply online on the team.lidl.ch portal, where you can search by job and by place. According to Lidl, documents are checked within 48 hours and a reply comes after 14 days at the latest (December 2026). Work always starts on the first working day of the month; apprentices start in August. To work as a cross-border commuter you need a G permit, which the employer applies for.',
      benefits: [
        { title: 'Minimum pay written in the agreement', desc: 'The 2026 collective agreement sets the minimums for a 41-hour week and 13 monthly salaries, the same all over Switzerland. The figures are among the questions on this page.' },
        { title: 'Holidays', desc: 'Under the 2026 agreement you get 5 weeks, 6 from the age of 50 and for apprentices, 7 from the age of 60.' },
        { title: 'Sundays and nights', desc: 'The 2026 agreement provides 50% extra for Sunday work and 25% extra for temporary night work.' },
        { title: 'Shifts announced early', desc: 'The work schedule must be announced at least 3 weeks ahead (2026 agreement).' },
        { title: 'Maternity and paternity', desc: 'Under the 2026 agreement maternity leave is 18 weeks and paternity leave 4, on full pay.' },
        { title: 'Pension fund', desc: 'The company pays in at least as much as the employee. Pay is insured without the coordination deduction (2026 agreement).' },
        { title: 'Apprentice pay', desc: 'In 2026 it is CHF 1,100 a month in the first year, 1,300 in the second and 1,600 in the third.' },
      ],
      faqs: [
        { q: 'Can I work at Lidl as a cross-border commuter?', a: 'Yes, with a G permit. If you live in Italy and work in a Ticino store you need one, and the employer applies for it. We found no official Lidl figure on how many cross-border workers it employs.' },
        { q: 'What does Lidl pay in Switzerland?', a: 'The 2026 minimums in the Lidl collective agreement, for a 41-hour week and 13 monthly salaries, are CHF 4,650 gross a month without training, CHF 4,700 with a 2-year EBA certificate and CHF 4,750 with a 3-year EFZ diploma.' },
        { q: 'How many Lidl stores are there in Ticino?', a: "As of December 2026 there are 13: Arbedo, Ascona, Balerna, Biasca, Giubiasco, Gravesano, Locarno, Lugano, Minusio, Riazzino, Sant'Antonino, Sorengo and Viganello." },
        { q: 'Does Lidl offer apprenticeships?', a: 'Yes, in retail: 3 years to become a retail specialist with an EFZ diploma, 2 years for the EBA certificate. In 2026 apprentices get 6 weeks of holiday.' },
        { q: 'Can I send Lidl a speculative application?', a: 'No, you apply for a job published on the team.lidl.ch portal. If what you want is not there today, it is worth checking the portal again.' },
        { q: 'Does Lidl have a warehouse in Ticino?', a: 'No. The 2 Swiss logistics centres are in Weinfelden (Thurgau) and Sévaz (Fribourg), as of December 2026. In Ticino the work is in the stores.' },
      ],
      locationsIntro: 'In Ticino Lidl has stores from Balerna up to Biasca. The logistics centres are outside the canton.',
      emptyStateNote: 'We have no Lidl ads for Ticino on file right now. Check the open jobs on the official portal team.lidl.ch.',
      metaTitle: 'Jobs at Lidl Switzerland | Open roles in Canton Ticino',
      metaDescription: 'Lidl Switzerland in Ticino: the 13 stores, 2026 minimum pay, holidays, apprenticeships and how to apply as a cross-border worker on the official portal.',
    },
    de: {
      h1: 'Arbeiten bei Lidl Schweiz — Filialen im Tessin',
      tagline: 'Lidl-Stellen im Tessin: Verkauf, Filialleitung, Lehrstellen. Mindestlöhne, Standorte und Bewerbung.',
      paragraphs: [
        "Lidl Schweiz gehört zur Schwarz-Gruppe. Die Schweizer Gesellschaft besteht seit Ende 2003 und eröffnete am 19. März 2009 ihre ersten Filialen. Im Dezember 2026 nennt sie über 190 Filialen in der Schweiz und 2'000 Artikel im Sortiment. Der Hauptsitz ist in Weinfelden im Kanton Thurgau, wo auch eines der 2 Logistikzentren steht. Das andere ist in Sévaz im Kanton Freiburg. Im Tessin hat Lidl kein Logistikzentrum: Die Stellen im Kanton sind jene in den Filialen.",
        "Im Dezember 2026 gibt es im Tessin 13 Filialen. Im Mendrisiotto ist es Balerna. Im Luganese sind es Gravesano, Lugano, Sorengo und Viganello. In der Region Bellinzona gibt es Arbedo, Giubiasco und Sant'Antonino, in der Region Locarno Ascona, Locarno, Minusio und Riazzino. In den Tre Valli ist es Biasca. Im Moesano ist keine Filiale aufgeführt.",
        'In den Filialen sucht Lidl Verkäuferinnen und Verkäufer, Allrounder, Verkaufspersonal mit Schichtverantwortung, stellvertretende Filialleitungen, Filialleitungen und Lernende. Das Pensum hängt von der Funktion ab. Das Stellenportal nennt (Stand Dezember 2026) 20-80% für den Verkauf, 20-40% für Allrounder, 60-80% mit Schichtverantwortung und 80-100% für die Filialleitung und ihre Stellvertretung. Vom Verkauf aus kann man bis zur Stellvertretung und zur Filialleitung aufsteigen.',
        'Lidl Schweiz hat einen eigenen Gesamtarbeitsvertrag (GAV), abgeschlossen mit der Gewerkschaft Syna und dem Kaufmännischen Verband. Er gilt für das Unternehmen in der ganzen Schweiz, vom 1. März 2025 bis zum 29. Februar 2028. Die auf den 1. März 2026 angepasste Fassung regelt 41 Stunden pro Woche, den Dreizehnten, die Ferien, die Zuschläge und die Mindestlöhne. Einen nationalen GAV für den ganzen Detailhandel gibt es hingegen nicht.',
      ],
      sectionHeadings: {
        locations: 'Lidl-Standorte und Filialen im Tessin',
        benefits: 'Warum bei Lidl arbeiten',
        openRoles: 'Offene Stellen heute',
        howToApply: 'Bewerbung bei Lidl',
        faq: 'Häufige Fragen',
        about: 'Über Lidl Schweiz',
      },
      howToApply: 'Die Bewerbung läuft online über das Portal team.lidl.ch, wo Sie nach Funktion und Ort suchen können. Laut Lidl werden die Unterlagen innert 48 Stunden geprüft, und die Antwort kommt spätestens nach 14 Tagen (Dezember 2026). Arbeitsbeginn ist immer der erste Arbeitstag des Monats; Lernende beginnen im August. Für die Arbeit als Grenzgängerin oder Grenzgänger braucht es die Bewilligung G, die der Arbeitgeber beantragt.',
      benefits: [
        { title: 'Mindestlöhne im Vertrag', desc: 'Der GAV 2026 legt die Mindestlöhne für 41 Stunden pro Woche und 13 Monatslöhne fest, in der ganzen Schweiz gleich. Die Zahlen stehen bei den Fragen auf dieser Seite.' },
        { title: 'Ferien', desc: 'Nach dem GAV 2026 sind es 5 Wochen, 6 ab 50 Jahren und für Lernende, 7 ab 60 Jahren.' },
        { title: 'Sonntag und Nacht', desc: 'Der GAV 2026 sieht 50% Zuschlag für Sonntagsarbeit und 25% für vorübergehende Nachtarbeit vor.' },
        { title: 'Einsatzpläne im Voraus', desc: 'Der Einsatzplan muss mindestens 3 Wochen vorher bekannt sein (GAV 2026).' },
        { title: 'Mutterschaft und Vaterschaft', desc: 'Nach dem GAV 2026 dauert der Mutterschaftsurlaub 18 Wochen und der Vaterschaftsurlaub 4, bei vollem Lohn.' },
        { title: 'Pensionskasse', desc: 'Das Unternehmen zahlt mindestens so viel ein wie die angestellte Person. Der Lohn ist ohne Koordinationsabzug versichert (GAV 2026).' },
        { title: 'Lohn der Lernenden', desc: "2026 sind es CHF 1'100 pro Monat im ersten Jahr, 1'300 im zweiten und 1'600 im dritten." },
      ],
      faqs: [
        { q: 'Kann man als Grenzgänger bei Lidl arbeiten?', a: 'Ja, mit der Bewilligung G. Wer in Italien wohnt und in einer Tessiner Filiale arbeitet, braucht sie, und der Arbeitgeber beantragt sie. Eine offizielle Zahl von Lidl zu den Grenzgängerinnen und Grenzgängern haben wir nicht gefunden.' },
        { q: 'Wie hoch sind die Lidl-Löhne in der Schweiz?', a: "Die Mindestlöhne 2026 im GAV von Lidl betragen bei 41 Stunden pro Woche und 13 Monatslöhnen CHF 4'650 brutto pro Monat ohne Ausbildung, CHF 4'700 mit einem Attest EBA von 2 Jahren und CHF 4'750 mit einem Fähigkeitszeugnis EFZ von 3 Jahren." },
        { q: 'Wie viele Lidl-Filialen gibt es im Tessin?', a: "Im Dezember 2026 sind es 13: Arbedo, Ascona, Balerna, Biasca, Giubiasco, Gravesano, Locarno, Lugano, Minusio, Riazzino, Sant'Antonino, Sorengo und Viganello." },
        { q: 'Bietet Lidl Lehrstellen an?', a: 'Ja, im Detailhandel: 3 Jahre bis zum Fähigkeitszeugnis EFZ als Detailhandelsfachperson, 2 Jahre bis zum Attest EBA. 2026 haben Lernende 6 Wochen Ferien.' },
        { q: 'Kann ich Lidl eine Spontanbewerbung schicken?', a: 'Nein, man bewirbt sich auf eine Stelle, die auf dem Portal team.lidl.ch publiziert ist. Ist heute nichts Passendes dabei, lohnt es sich, später wieder nachzusehen.' },
        { q: 'Hat Lidl ein Lager im Tessin?', a: 'Nein. Die 2 Schweizer Logistikzentren sind in Weinfelden (Thurgau) und Sévaz (Freiburg), Stand Dezember 2026. Im Tessin arbeitet man in den Filialen.' },
      ],
      locationsIntro: 'Im Tessin hat Lidl Filialen von Balerna bis Biasca. Die Logistikzentren liegen ausserhalb des Kantons.',
      emptyStateNote: 'Zurzeit haben wir keine Lidl-Inserate für das Tessin im Archiv. Schauen Sie die offenen Stellen auf dem offiziellen Portal team.lidl.ch an.',
      metaTitle: 'Jobs bei Lidl Schweiz | Offene Stellen Kanton Tessin',
      metaDescription: 'Lidl Schweiz im Tessin: die 13 Filialen, Mindestlöhne 2026, Ferien, Lehrstellen und Bewerbung als Grenzgänger auf dem offiziellen Portal.',
    },
    fr: {
      h1: 'Travailler chez Lidl Suisse — magasins au Tessin',
      tagline: 'Emplois Lidl au Tessin : vente, gestion de magasin, apprentissage. Salaires minimaux, magasins et candidature.',
      paragraphs: [
        "Lidl Suisse fait partie du groupe Schwarz. La société suisse existe depuis la fin de 2003 et a ouvert ses premiers magasins le 19 mars 2009. En décembre 2026, elle indique plus de 190 magasins en Suisse et 2'000 articles en assortiment. Son siège est à Weinfelden, dans le canton de Thurgovie, où se trouve aussi l'un de ses 2 centres logistiques. L'autre est à Sévaz, dans le canton de Fribourg. Lidl n'a pas de centre logistique au Tessin : les postes du canton sont ceux des magasins.",
        "En décembre 2026, il y a 13 magasins au Tessin. Dans le Mendrisiotto, c'est Balerna. Dans la région de Lugano, il y a Gravesano, Lugano, Sorengo et Viganello. Autour de Bellinzone, on trouve Arbedo, Giubiasco et Sant'Antonino, autour de Locarno, Ascona, Locarno, Minusio et Riazzino. Dans les Tre Valli, c'est Biasca. Aucun magasin n'est indiqué dans le Moesano.",
        "Dans ses magasins, Lidl cherche des vendeurs, des employés polyvalents, des vendeurs responsables d'équipe, des responsables adjoints, des responsables de magasin et des apprentis. Le taux d'occupation dépend de la fonction. En décembre 2026, le portail d'emploi indique 20-80 % pour les vendeurs, 20-40 % pour les employés polyvalents, 60-80 % pour les responsables d'équipe et 80-100 % pour les responsables et leurs adjoints. Un vendeur peut évoluer jusqu'aux postes d'adjoint et de responsable de magasin.",
        "Lidl Suisse a sa propre convention collective de travail (CCT), signée avec le syndicat Syna et la Société des employés de commerce. Elle vaut pour l'entreprise dans toute la Suisse, du 1er mars 2025 au 29 février 2028. Le texte mis à jour au 1er mars 2026 fixe 41 heures par semaine, le treizième salaire, les vacances, les suppléments et les salaires minimaux. En revanche, il n'existe pas de CCT nationale pour l'ensemble du commerce de détail.",
      ],
      sectionHeadings: {
        locations: 'Sites et magasins Lidl au Tessin',
        benefits: 'Pourquoi travailler chez Lidl',
        openRoles: 'Postes ouverts aujourd\'hui',
        howToApply: 'Comment postuler chez Lidl',
        faq: 'Questions fréquentes',
        about: 'À propos de Lidl Suisse',
      },
      howToApply: "La candidature se fait en ligne sur le portail team.lidl.ch, où vous cherchez par fonction et par lieu. Selon Lidl, les documents sont vérifiés dans les 48 heures et la réponse arrive au plus tard après 14 jours (décembre 2026). On commence toujours le premier jour ouvrable du mois ; les apprentis commencent en août. Pour travailler comme frontalier, il faut le permis G, que l'employeur demande.",
      benefits: [
        { title: 'Salaires minimaux dans la convention', desc: 'La CCT 2026 fixe les minimums pour 41 heures par semaine et 13 salaires mensuels, identiques dans toute la Suisse. Les chiffres sont parmi les questions de cette page.' },
        { title: 'Vacances', desc: 'Avec la CCT 2026, 5 semaines, 6 dès 50 ans et pour les apprentis, 7 dès 60 ans.' },
        { title: 'Dimanche et nuit', desc: 'La CCT 2026 prévoit 50 % de plus pour le travail du dimanche et 25 % de plus pour le travail de nuit temporaire.' },
        { title: "Horaires annoncés à l'avance", desc: 'Le plan de travail doit être communiqué au moins 3 semaines avant (CCT 2026).' },
        { title: 'Maternité et paternité', desc: 'Avec la CCT 2026, le congé maternité est de 18 semaines et le congé paternité de 4, à plein salaire.' },
        { title: 'Caisse de pension', desc: "L'entreprise verse au moins autant que l'employé. Le salaire est assuré sans déduction de coordination (CCT 2026)." },
        { title: 'Salaire des apprentis', desc: "En 2026, CHF 1'100 par mois la première année, 1'300 la deuxième et 1'600 la troisième." },
      ],
      faqs: [
        { q: 'Peut-on travailler chez Lidl comme frontalier ?', a: "Oui, avec le permis G. Une personne qui habite en Italie et travaille dans un magasin tessinois en a besoin, et c'est l'employeur qui le demande. Nous n'avons pas trouvé de chiffre officiel de Lidl sur le nombre de frontaliers." },
        { q: 'Quels salaires paie Lidl en Suisse ?', a: "Les minimums 2026 de la CCT Lidl, pour 41 heures par semaine et 13 salaires mensuels, sont de CHF 4'650 bruts par mois sans formation, CHF 4'700 avec une attestation AFP de 2 ans et CHF 4'750 avec un certificat CFC de 3 ans." },
        { q: 'Combien de magasins Lidl au Tessin ?', a: "En décembre 2026, il y en a 13 : Arbedo, Ascona, Balerna, Biasca, Giubiasco, Gravesano, Locarno, Lugano, Minusio, Riazzino, Sant'Antonino, Sorengo et Viganello." },
        { q: 'Lidl propose-t-il des apprentissages ?', a: "Oui, dans le commerce de détail : 3 ans pour devenir gestionnaire avec un CFC, 2 ans pour l'attestation AFP. En 2026, les apprentis ont 6 semaines de vacances." },
        { q: 'Peut-on envoyer une candidature spontanée à Lidl ?', a: "Non, on postule à un poste publié sur le portail team.lidl.ch. Si rien ne correspond aujourd'hui, mieux vaut revenir voir le portail plus tard." },
        { q: 'Lidl a-t-il un entrepôt au Tessin ?', a: 'Non. Les 2 centres logistiques suisses sont à Weinfelden (Thurgovie) et à Sévaz (Fribourg), en décembre 2026. Au Tessin, on travaille dans les magasins.' },
      ],
      locationsIntro: 'Au Tessin, Lidl a des magasins de Balerna à Biasca. Les centres logistiques sont hors du canton.',
      emptyStateNote: "Nous n'avons pas d'annonce Lidl pour le Tessin en ce moment. Consultez les postes ouverts sur le portail officiel team.lidl.ch.",
      metaTitle: 'Emplois Lidl Suisse | Postes ouverts Canton du Tessin',
      metaDescription: 'Lidl Suisse au Tessin : les 13 magasins, salaires minimaux 2026, vacances, apprentissage et candidature de frontalier sur le portail officiel.',
    },
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// ALDI SUISSE
// Sources: https://www.jobs.aldi.ch, Ticino retail collective agreement, press
// (verified 2026-12-29; www.aldi-suisse.ch refuses automated checks)
// ─────────────────────────────────────────────────────────────────────────────

const ALDI: EmployerBrand = {
  brandKey: 'aldi-suisse',
  name: 'ALDI SUISSE',
  shortName: 'ALDI',
  fullName: 'ALDI SUISSE AG',
  website: 'https://www.aldi-suisse.ch',
  careersUrl: 'https://www.jobs.aldi.ch/it/',
  locations: [
    'Sede centrale Schwarzenbach (SG)',
    'Centro logistico Schwarzenbach (SG)',
    'Centro logistico Perlen (LU)',
    'Centro logistico Domdidier (FR)',
    '17 filiali in Ticino (settembre 2024)',
    '244 filiali in Svizzera (gennaio 2026)',
  ],
  headquarters: {
    streetAddress: 'Niederstettenstrasse 3',
    postalCode: '9536',
    addressLocality: 'Schwarzenbach',
    addressRegion: 'SG',
    addressCountry: 'CH',
  },
  sameAs: [
    'https://www.linkedin.com/company/aldi-suisse',
    'https://de.wikipedia.org/wiki/Aldi_Suisse',
  ],
  copy: {
    it: {
      h1: 'Lavorare in ALDI SUISSE — filiali in Ticino',
      tagline: 'Offerte di lavoro ALDI in Ticino: vendita, gerenti di filiale, apprendistato. Stipendio minimo, vacanze e come candidarsi.',
      paragraphs: [
        'ALDI SUISSE è la società svizzera del gruppo ALDI SÜD. Ha aperto le prime 4 filiali il 27 ottobre 2005, ad Altenrhein, Amriswil, Gebenstorf e Weinfelden. A fine gennaio 2026 le filiali in Svizzera erano 244. La sede è a Schwarzenbach, nel Canton San Gallo. I centri logistici sono 3: Schwarzenbach, Perlen nel Canton Lucerna e Domdidier nel Canton Friburgo. Nessuno è in Ticino, quindi i posti di logistica sono fuori cantone.',
        "A settembre 2024 le filiali in Ticino erano 17. Quella di Pambio Noranco ha aperto il 12 settembre 2024. Minusio aveva aperto a giugno 2024 ed era la filiale numero 5 nel Locarnese. ALDI è anche a Massagno, e nei suoi annunci compaiono Giubiasco e Losone. Per l'elenco completo e aggiornato fa fede il sito di ALDI SUISSE.",
        "Nelle filiali ALDI cerca collaboratori di vendita, vice gerenti, gerenti di filiale e apprendisti. Cerca anche area manager, cioè chi segue più filiali. C'è lavoro a tempo parziale. Da collaboratore si può arrivare a gerente di filiale, con i corsi dell'Accademia ALDI SUISSE. Per chi ha una laurea ci sono percorsi d'ingresso separati.",
        'A ottobre 2024 ALDI SUISSE non risultava avere un contratto collettivo proprio. Per chi lavora nella vendita in Ticino conta il contratto collettivo cantonale del commercio al dettaglio, obbligatorio fino al 30 giugno 2027. Prevede la tredicesima e il 50% in più per il lavoro di domenica e nei giorni festivi. Non si applica solo alle aziende che hanno un contratto collettivo equivalente.',
      ],
      sectionHeadings: {
        locations: 'Sedi e filiali ALDI in Ticino',
        benefits: 'Perché lavorare in ALDI',
        openRoles: 'Posizioni aperte oggi',
        howToApply: 'Come candidarsi in ALDI',
        faq: 'Domande frequenti',
        about: 'Chi è ALDI SUISSE',
      },
      howToApply: 'Ci si candida online sul portale jobs.aldi.ch. Servono lettera di motivazione, curriculum, diplomi e certificati di lavoro. ALDI indica una risposta entro circa 2 settimane (dicembre 2026). A seconda del posto possono seguire una telefonata, un video con 4-6 domande, un colloquio online o di persona, un assessment o una giornata di prova. Per lavorare da frontaliere serve il permesso G, che viene chiesto dal datore di lavoro.',
      benefits: [
        { title: 'Stipendio minimo pubblicato', desc: "A dicembre 2026 ALDI indica un minimo di CHF 4'760 lordi al mese per 42 ore a settimana, in tutta la Svizzera. Nel 2027 gli stipendi aumentano dello 0,5%." },
        { title: 'Tredicesima', desc: 'Lo stipendio è pagato in 13 mensilità, come annunciato da ALDI a dicembre 2024.' },
        { title: 'Vacanze', desc: "A dicembre 2026 sono 5 settimane, 6 per gli apprendisti e per chi ha più di 50 anni, 7 per chi ne ha più di 60. Si può comprare 1 settimana in più all'anno." },
        { title: 'Maternità e paternità', desc: 'A dicembre 2026 il congedo maternità è di 18 settimane e quello di paternità di 4.' },
        { title: 'Cassa pensione', desc: 'Per chi non ha una funzione dirigente ALDI paga 2/3 dei contributi (dicembre 2026). Nel 2027 i contributi aumentano dello 0,5%.' },
        { title: 'Domenica e festivi', desc: 'In Ticino il contratto cantonale, valido fino al 2027, dà il 50% in più.' },
        { title: 'Corsi interni', desc: "L'Accademia ALDI SUISSE prepara chi passa da collaboratore a gerente di filiale." },
      ],
      faqs: [
        { q: 'Si può lavorare in ALDI da frontaliere?', a: 'Sì, con il permesso G. Chi abita in Italia e lavora in una filiale ticinese ne ha bisogno, e lo chiede il datore di lavoro. Non abbiamo trovato un dato ufficiale di ALDI su quanti frontalieri impiega.' },
        { q: 'Quanto paga ALDI in Svizzera?', a: "Il minimo pubblicato è di CHF 4'760 lordi al mese per 13 mensilità. ALDI lo ha annunciato il 5 dicembre 2024 e lo indica ancora a dicembre 2026, per 42 ore a settimana. Per le funzioni di responsabilità fa fede l'annuncio." },
        { q: 'Quante filiali ALDI ci sono in Ticino?', a: "Erano 17 a settembre 2024, con l'apertura di Pambio Noranco. È l'ultimo numero che abbiamo potuto verificare." },
        { q: 'ALDI offre apprendistati?', a: "Sì. Nella vendita ci sono l'AFC in 3 anni e il CFP in 2 anni; altri apprendistati sono in logistica, commercio e informatica. I posti in vendita e logistica escono di norma in agosto per l'anno dopo, solo sul portale. Si comincia la prima settimana di agosto." },
        { q: 'Come funziona la candidatura spontanea in ALDI?', a: "Ci si candida ai posti aperti. Se non ce n'è uno adatto puoi attivare il «job alarm» del portale, che ti avvisa in base ai filtri scelti. Dopo un rifiuto i tuoi dati restano in archivio solo se lo confermi." },
        { q: 'ALDI ha un magazzino in Ticino?', a: 'No. I 3 centri logistici sono a Schwarzenbach, Perlen e Domdidier (dicembre 2026). In Ticino si lavora nelle filiali.' },
      ],
      locationsIntro: 'In Ticino ALDI lavora solo con le filiali. Sede e centri logistici sono nella Svizzera tedesca e nel Canton Friburgo.',
      emptyStateNote: 'Ora non abbiamo annunci ALDI in archivio per il Ticino. Controlla i posti aperti sul portale ufficiale jobs.aldi.ch.',
      metaTitle: 'Lavorare in ALDI SUISSE | Offerte di lavoro Ticino',
      metaDescription: 'ALDI SUISSE in Ticino: stipendio minimo pubblicato, vacanze, filiali, apprendistato e come candidarsi da frontaliere sul portale ufficiale.',
    },
    en: {
      h1: 'Careers at ALDI SUISSE — stores in Ticino',
      tagline: 'ALDI jobs in Ticino: sales, store managers, apprenticeships. Minimum pay, holidays and how to apply.',
      paragraphs: [
        'ALDI SUISSE is the Swiss company of the ALDI SÜD group. It opened its first 4 stores on 27 October 2005, in Altenrhein, Amriswil, Gebenstorf and Weinfelden. At the end of January 2026 it had 244 stores in Switzerland. The head office is in Schwarzenbach, in Canton St. Gallen. There are 3 logistics centres: Schwarzenbach, Perlen in Canton Lucerne and Domdidier in Canton Fribourg. None is in Ticino, so logistics jobs are outside the canton.',
        'In September 2024 there were 17 stores in Ticino. The one in Pambio Noranco opened on 12 September 2024. Minusio had opened in June 2024 and was store number 5 in the Locarno area. ALDI is also in Massagno, and its job ads mention Giubiasco and Losone. For the full and current list, rely on the ALDI SUISSE website.',
        'In its stores ALDI looks for sales assistants, deputy store managers, store managers and apprentices. It also looks for area managers, who look after several stores. Part-time work is available. A sales assistant can become a store manager, with courses from the ALDI SUISSE Academy. Graduates have separate entry programmes.',
        'In October 2024 ALDI SUISSE did not appear to have a collective agreement of its own. For sales staff in Ticino, what counts is the cantonal collective agreement for retail, mandatory until 30 June 2027. It provides for a thirteenth monthly salary and 50% extra for work on Sundays and public holidays. It does not apply only to companies that have an equivalent collective agreement.',
      ],
      sectionHeadings: {
        locations: 'ALDI sites and stores in Ticino',
        benefits: 'Why work at ALDI',
        openRoles: 'Open positions today',
        howToApply: 'How to apply at ALDI',
        faq: 'Frequently asked questions',
        about: 'About ALDI SUISSE',
      },
      howToApply: 'You apply online on the jobs.aldi.ch portal. You need a cover letter, a CV, diplomas and work certificates. ALDI says it replies within about 2 weeks (December 2026). Depending on the job, the next steps can be a phone call, a video with 4-6 questions, an interview online or in person, an assessment or a trial day. To work as a cross-border commuter you need a G permit, which the employer applies for.',
      benefits: [
        { title: 'Published minimum pay', desc: 'As of December 2026 ALDI states a minimum of CHF 4,760 gross a month for a 42-hour week, throughout Switzerland. In 2027 salaries rise by 0.5%.' },
        { title: 'Thirteenth salary', desc: 'Pay comes in 13 monthly salaries, as ALDI announced in December 2024.' },
        { title: 'Holidays', desc: 'As of December 2026 you get 5 weeks, 6 for apprentices and people over 50, 7 for people over 60. You can buy 1 extra week a year.' },
        { title: 'Maternity and paternity', desc: 'As of December 2026 maternity leave is 18 weeks and paternity leave 4.' },
        { title: 'Pension fund', desc: 'For staff without a management role ALDI pays 2/3 of the contributions (December 2026). In 2027 contributions rise by 0.5%.' },
        { title: 'Sundays and public holidays', desc: 'In Ticino the cantonal agreement, valid until 2027, gives 50% extra.' },
        { title: 'In-house courses', desc: 'The ALDI SUISSE Academy prepares people moving from sales assistant to store manager.' },
      ],
      faqs: [
        { q: 'Can I work at ALDI as a cross-border commuter?', a: 'Yes, with a G permit. If you live in Italy and work in a Ticino store you need one, and the employer applies for it. We found no official ALDI figure on how many cross-border workers it employs.' },
        { q: 'What does ALDI pay in Switzerland?', a: 'The published minimum is CHF 4,760 gross a month for 13 monthly salaries. ALDI announced it on 5 December 2024 and still states it in December 2026, for a 42-hour week. For jobs with more responsibility, rely on the job ad.' },
        { q: 'How many ALDI stores are there in Ticino?', a: 'There were 17 in September 2024, with the opening of Pambio Noranco. It is the latest number we could verify.' },
        { q: 'Does ALDI offer apprenticeships?', a: 'Yes. In sales there is the EFZ diploma in 3 years and the EBA certificate in 2 years; other apprenticeships are in logistics, commerce and IT. Sales and logistics places are usually published in August for the following year, only on the portal. They start in the first week of August.' },
        { q: 'How do speculative applications work at ALDI?', a: "You apply for open jobs. If none suits you, you can switch on the portal's job alarm, which alerts you based on the filters you choose. After a rejection your data stay on file only if you confirm it." },
        { q: 'Does ALDI have a warehouse in Ticino?', a: 'No. The 3 logistics centres are in Schwarzenbach, Perlen and Domdidier (December 2026). In Ticino the work is in the stores.' },
      ],
      locationsIntro: 'In Ticino ALDI only has stores. The head office and the logistics centres are in German-speaking Switzerland and Canton Fribourg.',
      emptyStateNote: 'We have no ALDI ads for Ticino on file right now. Check the open jobs on the official portal jobs.aldi.ch.',
      metaTitle: 'Jobs at ALDI SUISSE | Open roles in Canton Ticino',
      metaDescription: 'ALDI SUISSE in Ticino: published minimum pay, holidays, stores, apprenticeships and how to apply as a cross-border worker on the official portal.',
    },
    de: {
      h1: 'Arbeiten bei ALDI SUISSE — Filialen im Tessin',
      tagline: 'ALDI-Stellen im Tessin: Verkauf, Filialleitung, Lehrstellen. Mindestlohn, Ferien und Bewerbung.',
      paragraphs: [
        'ALDI SUISSE ist die Schweizer Gesellschaft der Gruppe ALDI SÜD. Am 27. Oktober 2005 eröffnete sie ihre ersten 4 Filialen, in Altenrhein, Amriswil, Gebenstorf und Weinfelden. Ende Januar 2026 gab es in der Schweiz 244 Filialen. Der Hauptsitz ist in Schwarzenbach im Kanton St. Gallen. Es gibt 3 Logistikzentren: Schwarzenbach, Perlen im Kanton Luzern und Domdidier im Kanton Freiburg. Keines liegt im Tessin, die Logistikstellen sind also ausserhalb des Kantons.',
        'Im September 2024 gab es im Tessin 17 Filialen. Jene in Pambio Noranco ging am 12. September 2024 auf. Minusio war im Juni 2024 dazugekommen, als Filiale Nummer 5 in der Region Locarno. ALDI ist auch in Massagno, und in den Inseraten kommen Giubiasco und Losone vor. Für die vollständige und aktuelle Liste ist die Website von ALDI SUISSE massgebend.',
        'In den Filialen sucht ALDI Mitarbeitende im Verkauf, stellvertretende Filialleitungen, Filialleitungen und Lernende. Gesucht werden auch Area Manager, die mehrere Filialen betreuen. Teilzeit ist möglich. Vom Verkauf aus kann man bis zur Filialleitung aufsteigen, mit Kursen der ALDI SUISSE Akademie. Für Personen mit Hochschulabschluss gibt es eigene Einstiegsprogramme.',
        'Im Oktober 2024 hatte ALDI SUISSE nach unserem Stand keinen eigenen Gesamtarbeitsvertrag (GAV). Für das Verkaufspersonal im Tessin zählt der kantonale GAV des Detailhandels, der bis zum 30. Juni 2027 allgemeinverbindlich ist. Er sieht den Dreizehnten und 50% Zuschlag für Arbeit an Sonn- und Feiertagen vor. Ausgenommen sind nur Unternehmen mit einem gleichwertigen Gesamtarbeitsvertrag.',
      ],
      sectionHeadings: {
        locations: 'ALDI-Standorte und Filialen im Tessin',
        benefits: 'Warum bei ALDI arbeiten',
        openRoles: 'Offene Stellen heute',
        howToApply: 'Bewerbung bei ALDI',
        faq: 'Häufige Fragen',
        about: 'Über ALDI SUISSE',
      },
      howToApply: 'Die Bewerbung läuft online über das Portal jobs.aldi.ch. Nötig sind Motivationsschreiben, Lebenslauf, Diplome und Arbeitszeugnisse. ALDI nennt eine Antwort innert rund 2 Wochen (Dezember 2026). Je nach Stelle folgen ein Telefongespräch, ein Video mit 4-6 Fragen, ein Gespräch online oder vor Ort, ein Assessment oder ein Probetag. Für die Arbeit als Grenzgängerin oder Grenzgänger braucht es die Bewilligung G, die der Arbeitgeber beantragt.',
      benefits: [
        { title: 'Veröffentlichter Mindestlohn', desc: "Im Dezember 2026 nennt ALDI für die ganze Schweiz ein Minimum von CHF 4'760 brutto pro Monat bei 42 Stunden pro Woche. 2027 steigen die Löhne um 0,5%." },
        { title: 'Dreizehnter', desc: 'Der Lohn wird 13 Mal ausbezahlt, wie ALDI im Dezember 2024 mitteilte.' },
        { title: 'Ferien', desc: 'Im Dezember 2026 sind es 5 Wochen, 6 für Lernende und Personen über 50, 7 für Personen über 60. Pro Jahr kann man 1 zusätzliche Woche kaufen.' },
        { title: 'Mutterschaft und Vaterschaft', desc: 'Im Dezember 2026 dauert der Mutterschaftsurlaub 18 Wochen und der Vaterschaftsurlaub 4.' },
        { title: 'Pensionskasse', desc: 'Für Mitarbeitende ohne Kaderfunktion zahlt ALDI 2/3 der Beiträge (Dezember 2026). 2027 steigen die Beiträge um 0,5%.' },
        { title: 'Sonn- und Feiertage', desc: 'Im Tessin bringt der kantonale GAV, gültig bis 2027, 50% mehr.' },
        { title: 'Interne Kurse', desc: 'Die ALDI SUISSE Akademie bereitet auf den Schritt vom Verkauf zur Filialleitung vor.' },
      ],
      faqs: [
        { q: 'Kann man als Grenzgänger bei ALDI arbeiten?', a: 'Ja, mit der Bewilligung G. Wer in Italien wohnt und in einer Tessiner Filiale arbeitet, braucht sie, und der Arbeitgeber beantragt sie. Eine offizielle Zahl von ALDI zu den Grenzgängerinnen und Grenzgängern haben wir nicht gefunden.' },
        { q: 'Wie hoch sind die ALDI-Löhne in der Schweiz?', a: "Das veröffentlichte Minimum beträgt CHF 4'760 brutto pro Monat, 13 Mal ausbezahlt. ALDI hat es am 5. Dezember 2024 angekündigt und nennt es auch im Dezember 2026, für 42 Stunden pro Woche. Für Stellen mit mehr Verantwortung ist das Inserat massgebend." },
        { q: 'Wie viele ALDI-Filialen gibt es im Tessin?', a: 'Im September 2024 waren es 17, mit der Eröffnung von Pambio Noranco. Das ist die letzte Zahl, die wir überprüfen konnten.' },
        { q: 'Bietet ALDI Lehrstellen an?', a: 'Ja. Im Verkauf gibt es das EFZ in 3 Jahren und das EBA in 2 Jahren; weitere Lehrstellen gibt es in Logistik, KV und Informatik. Die Stellen in Verkauf und Logistik erscheinen in der Regel im August für das folgende Jahr, nur auf dem Portal. Lehrbeginn ist in der ersten Augustwoche.' },
        { q: 'Wie funktioniert eine Spontanbewerbung bei ALDI?', a: 'Man bewirbt sich auf offene Stellen. Passt keine, können Sie im Portal den «Jobalarm» einrichten, der Sie nach Ihren Filtern benachrichtigt. Nach einer Absage bleiben Ihre Daten nur gespeichert, wenn Sie zustimmen.' },
        { q: 'Hat ALDI ein Lager im Tessin?', a: 'Nein. Die 3 Logistikzentren sind in Schwarzenbach, Perlen und Domdidier (Dezember 2026). Im Tessin arbeitet man in den Filialen.' },
      ],
      locationsIntro: 'Im Tessin hat ALDI nur Filialen. Hauptsitz und Logistikzentren liegen in der Deutschschweiz und im Kanton Freiburg.',
      emptyStateNote: 'Zurzeit haben wir keine ALDI-Inserate für das Tessin im Archiv. Schauen Sie die offenen Stellen auf dem offiziellen Portal jobs.aldi.ch an.',
      metaTitle: 'Jobs bei ALDI SUISSE | Offene Stellen Kanton Tessin',
      metaDescription: 'ALDI SUISSE im Tessin: veröffentlichter Mindestlohn, Ferien, Filialen, Lehrstellen und Bewerbung als Grenzgänger auf dem offiziellen Portal.',
    },
    fr: {
      h1: 'Travailler chez ALDI SUISSE — magasins au Tessin',
      tagline: 'Emplois ALDI au Tessin : vente, gérants de filiale, apprentissage. Salaire minimum, vacances et candidature.',
      paragraphs: [
        "ALDI SUISSE est la société suisse du groupe ALDI SÜD. Elle a ouvert ses 4 premiers magasins le 27 octobre 2005, à Altenrhein, Amriswil, Gebenstorf et Weinfelden. Fin janvier 2026, elle comptait 244 magasins en Suisse. Le siège est à Schwarzenbach, dans le canton de Saint-Gall. Il y a 3 centres logistiques : Schwarzenbach, Perlen dans le canton de Lucerne et Domdidier dans le canton de Fribourg. Aucun n'est au Tessin : les postes de logistique sont donc hors du canton.",
        "En septembre 2024, il y avait 17 magasins au Tessin. Celui de Pambio Noranco a ouvert le 12 septembre 2024. Minusio avait ouvert en juin 2024 et était le magasin numéro 5 de la région de Locarno. ALDI est aussi à Massagno, et ses annonces mentionnent Giubiasco et Losone. Pour la liste complète et à jour, le site d'ALDI SUISSE fait foi.",
        "Dans ses magasins, ALDI cherche des collaborateurs de vente, des gérants adjoints, des gérants de filiale et des apprentis. L'entreprise cherche aussi des area managers, qui suivent plusieurs magasins. Le temps partiel est possible. Un collaborateur peut devenir gérant de filiale, avec les cours de l'Académie ALDI SUISSE. Les diplômés d'une haute école ont des programmes d'entrée séparés.",
        "En octobre 2024, ALDI SUISSE ne semblait pas avoir de convention collective propre. Pour le personnel de vente au Tessin, c'est la convention collective (CCT) cantonale du commerce de détail qui compte, obligatoire jusqu'au 30 juin 2027. Elle prévoit le treizième salaire et 50 % de plus pour le travail du dimanche et des jours fériés. Seules les entreprises qui ont une convention équivalente en sont exclues.",
      ],
      sectionHeadings: {
        locations: 'Sites et magasins ALDI au Tessin',
        benefits: 'Pourquoi travailler chez ALDI',
        openRoles: 'Postes ouverts aujourd\'hui',
        howToApply: 'Comment postuler chez ALDI',
        faq: 'Questions fréquentes',
        about: 'À propos d\'ALDI SUISSE',
      },
      howToApply: "La candidature se fait en ligne sur le portail jobs.aldi.ch. Il faut une lettre de motivation, un CV, les diplômes et les certificats de travail. ALDI annonce une réponse dans les 2 semaines environ (décembre 2026). Selon le poste, la suite peut être un appel téléphonique, une vidéo avec 4-6 questions, un entretien en ligne ou sur place, un assessment ou une journée d'essai. Pour travailler comme frontalier, il faut le permis G, que l'employeur demande.",
      benefits: [
        { title: 'Salaire minimum publié', desc: "En décembre 2026, ALDI indique un minimum de CHF 4'760 bruts par mois pour 42 heures par semaine, dans toute la Suisse. En 2027, les salaires augmentent de 0,5 %." },
        { title: 'Treizième salaire', desc: "Le salaire est versé en 13 mensualités, comme ALDI l'a annoncé en décembre 2024." },
        { title: 'Vacances', desc: 'En décembre 2026, 5 semaines, 6 pour les apprentis et les plus de 50 ans, 7 pour les plus de 60 ans. On peut acheter 1 semaine de plus par an.' },
        { title: 'Maternité et paternité', desc: 'En décembre 2026, le congé maternité est de 18 semaines et le congé paternité de 4.' },
        { title: 'Caisse de pension', desc: 'Pour le personnel sans fonction dirigeante, ALDI paie 2/3 des cotisations (décembre 2026). En 2027, les cotisations augmentent de 0,5 %.' },
        { title: 'Dimanche et jours fériés', desc: "Au Tessin, la CCT cantonale, valable jusqu'en 2027, donne 50 % de plus." },
        { title: 'Cours internes', desc: "L'Académie ALDI SUISSE prépare celles et ceux qui passent de la vente à la gérance de filiale." },
      ],
      faqs: [
        { q: 'Peut-on travailler chez ALDI comme frontalier ?', a: "Oui, avec le permis G. Une personne qui habite en Italie et travaille dans un magasin tessinois en a besoin, et c'est l'employeur qui le demande. Nous n'avons pas trouvé de chiffre officiel d'ALDI sur le nombre de frontaliers." },
        { q: 'Quels salaires paie ALDI en Suisse ?', a: "Le minimum publié est de CHF 4'760 bruts par mois, sur 13 mensualités. ALDI l'a annoncé le 5 décembre 2024 et l'indique encore en décembre 2026, pour 42 heures par semaine. Pour les postes à responsabilité, l'annonce fait foi." },
        { q: 'Combien de magasins ALDI au Tessin ?', a: "Il y en avait 17 en septembre 2024, avec l'ouverture de Pambio Noranco. C'est le dernier chiffre que nous avons pu vérifier." },
        { q: 'ALDI propose-t-il des apprentissages ?', a: "Oui. Dans la vente, il y a le CFC en 3 ans et l'AFP en 2 ans ; d'autres apprentissages existent en logistique, commerce et informatique. Les places en vente et en logistique paraissent en général en août pour l'année suivante, uniquement sur le portail. On commence la première semaine d'août." },
        { q: 'Comment fonctionne la candidature spontanée chez ALDI ?', a: 'On postule aux postes ouverts. Si aucun ne convient, vous pouvez activer le « job alarm » du portail, qui vous avertit selon les filtres choisis. Après un refus, vos données ne sont conservées que si vous le confirmez.' },
        { q: 'ALDI a-t-il un entrepôt au Tessin ?', a: 'Non. Les 3 centres logistiques sont à Schwarzenbach, Perlen et Domdidier (décembre 2026). Au Tessin, on travaille dans les magasins.' },
      ],
      locationsIntro: "Au Tessin, ALDI n'a que des magasins. Le siège et les centres logistiques sont en Suisse alémanique et dans le canton de Fribourg.",
      emptyStateNote: "Nous n'avons pas d'annonce ALDI pour le Tessin en ce moment. Consultez les postes ouverts sur le portail officiel jobs.aldi.ch.",
      metaTitle: 'Emplois ALDI SUISSE | Postes ouverts Canton du Tessin',
      metaDescription: 'ALDI SUISSE au Tessin : salaire minimum publié, vacances, magasins, apprentissage et candidature de frontalier sur le portail officiel.',
    },
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// McDonald's Switzerland
// Sources: https://jobs.mcdonalds.ch, https://l-gav.ch, press
// (verified 2026-12-29; www.mcdonalds.ch refuses automated checks)
// ─────────────────────────────────────────────────────────────────────────────

const MCDONALDS: EmployerBrand = {
  brandKey: 'mcdonald-s-switzerland',
  name: "McDonald's Switzerland",
  shortName: "McDonald's",
  fullName: 'McDonald\'s Suisse Restaurants Sàrl',
  website: 'https://www.mcdonalds.ch',
  careersUrl: 'https://jobs.mcdonalds.ch/it/lavoro-ristorazione',
  locations: [
    "Sede centrale McDonald's Suisse, Crissier (VD)",
    'Lamone, Via Serta 28',
    'Lugano, Riva Albertolli 1',
    'Lugano-Pazzallo, Via alla Castellana',
    "Sant'Antonino, Via Cantonale",
    'Muralto, Via Stazione 1',
    '9 ristoranti in Ticino (aprile 2026)',
    '190 ristoranti in Svizzera (marzo 2026)',
  ],
  headquarters: {
    streetAddress: 'Rue de Morges 23',
    postalCode: '1023',
    addressLocality: 'Crissier',
    addressRegion: 'VD',
    addressCountry: 'CH',
  },
  sameAs: [
    'https://www.linkedin.com/company/mcdonald-s-suisse',
    'https://de.wikipedia.org/wiki/McDonald%E2%80%99s_Suisse',
  ],
  copy: {
    it: {
      h1: "Lavorare in McDonald's Svizzera — ristoranti in Ticino",
      tagline: "Offerte di lavoro McDonald's in Ticino: crew, responsabili di turno, apprendistato. Stipendi, orari, come candidarsi.",
      paragraphs: [
        "McDonald's è in Svizzera dal 1976, quando ha aperto il primo ristorante a Ginevra, in Rue du Mont-Blanc. A marzo 2026 i ristoranti in Svizzera erano 190: 177 in franchising e 13 gestiti direttamente dalla società. Sempre a marzo 2026 la catena contava in Svizzera 8'400 dipendenti e 275'000 ospiti al giorno. La sede svizzera è a Crissier, nel Canton Vaud.",
        "In Ticino i ristoranti sono 9 da fine aprile 2026, quando ha aperto quello di Lamone. Gli annunci ufficiali riportano questi luoghi di lavoro: Lamone in Via Serta 28, Lugano in Riva Albertolli 1, Lugano-Pazzallo in Via alla Castellana, Sant'Antonino in Via Cantonale e Muralto in Via Stazione 1. Per gli altri ristoranti guarda l'indirizzo scritto nell'annuncio.",
        "I ruoli in ristorante sono Crew, Host o Hostess, Guest Experience Leader, coordinatore del turno (Shift Leader), assistente e Restaurant Manager. Per la crew non serve esperienza. La teoria si impara su una piattaforma interna, la pratica con un formatore in ristorante. Il percorso indicato da McDonald's va da Crew a Shift Leader, poi assistente e infine Restaurant Manager. Chi passa alla gestione può seguire corsi nei campus Hamburger University di Londra, Parigi e Monaco.",
        'Per chi lavora nei ristoranti vale il contratto collettivo nazionale della ristorazione (CCNL). È obbligatorio in tutta la Svizzera fino al 2027. Prevede la tredicesima, 5 settimane di vacanza e al massimo 42 ore a settimana in media. Sere, fine settimana e giorni festivi fanno parte dei turni.',
      ],
      sectionHeadings: {
        locations: "Ristoranti McDonald's in Ticino",
        benefits: "Perché lavorare in McDonald's",
        openRoles: 'Posizioni aperte oggi',
        howToApply: "Come candidarsi in McDonald's",
        faq: 'Domande frequenti',
        about: "Chi è McDonald's Svizzera",
      },
      howToApply: 'Ci si candida online sul portale jobs.mcdonalds.ch: si sceglie il ristorante, si allega il curriculum e si compila un modulo con la propria disponibilità. Di regola si può lavorare in ristorante dai 16 anni (dicembre 2026). Per lavorare da frontaliere serve il permesso G, che viene chiesto dal datore di lavoro.',
      benefits: [
        { title: 'Salario minimo del contratto collettivo', desc: "Senza formazione sono CHF 3'713 al mese nel 2026 e CHF 3'735 nel 2027. Con un attestato AFC sono CHF 4'528 nel 2026 e CHF 4'555 nel 2027. Le cifre valgono in Svizzera per 13 mensilità." },
        { title: 'Minimi per chi coordina', desc: "A dicembre 2026 McDonald's indica per la Svizzera, di solito, almeno CHF 4'295 al mese per lo Shift Leader, CHF 5'200 per l'assistente e CHF 6'100 per il Restaurant Manager." },
        { title: 'Turni secondo la disponibilità', desc: 'I turni tengono conto delle disponibilità che hai indicato. Si può lavorare anche a tempo parziale e durante gli studi.' },
        { title: 'Sconto del 50%', desc: "A dicembre 2026 vale su tutti i prodotti, in tutti i ristoranti McDonald's in Svizzera." },
        { title: 'Corsi e abbonamenti', desc: "L'accesso a LinkedIn Learning è gratuito e gli abbonamenti Sunrise costano meno (dicembre 2026)." },
        { title: 'Salario degli apprendisti', desc: "A dicembre 2026 sono CHF 1'020 al mese il primo anno, 1'300 il secondo e 1'550 il terzo." },
      ],
      faqs: [
        { q: "Si può lavorare da McDonald's in Ticino da frontaliere?", a: "Sì, con il permesso G. Chi abita in Italia e lavora in un ristorante ticinese ne ha bisogno, e lo chiede il datore di lavoro. Non abbiamo trovato un dato ufficiale su quanti frontalieri lavorano nei ristoranti McDonald's." },
        { q: "Quanto paga McDonald's in Svizzera?", a: "Valgono i minimi del contratto collettivo della ristorazione, tredicesima compresa: le cifre 2026 e 2027 sono in questa pagina, tra i vantaggi. Come confronto, nella rilevazione UST 2024 la mediana lorda mensile a tempo pieno in Ticino per la ristorazione è di CHF 4'066, con un dodicesimo della tredicesima. È un dato di settore, non di McDonald's." },
        { q: 'Serve esperienza?', a: 'No, per i ruoli di crew non è richiesta. La formazione si fa in ristorante e su una piattaforma interna.' },
        { q: "McDonald's offre apprendistati in Ticino?", a: "Sì, nella gastronomia standardizzata: 3 anni per l'attestato AFC, 2 anni per il certificato CFP. Si può cominciare dai 14 anni compiuti, finita la scuola dell'obbligo. In Ticino la scuola professionale è la SPAI al centro di Lugano-Trevano (dicembre 2026)." },
        { q: 'Si può lavorare a tempo parziale?', a: "Sì. McDonald's lo propone anche a chi studia: nella candidatura indichi giorni e orari in cui sei disponibile." },
        { q: "Quanti ristoranti McDonald's ci sono in Ticino?", a: "Sono 9 da fine aprile 2026, con l'apertura di Lamone. In tutta la Svizzera erano 190 a marzo 2026." },
      ],
      locationsIntro: 'Questi sono gli indirizzi ticinesi che compaiono negli annunci ufficiali. La sede svizzera è a Crissier.',
      emptyStateNote: "Ora non abbiamo annunci McDonald's in archivio per il Ticino. Controlla i posti aperti sul portale ufficiale jobs.mcdonalds.ch.",
      metaTitle: "Lavorare in McDonald's Svizzera | Offerte di lavoro Ticino",
      metaDescription: "McDonald's in Ticino: ristoranti, salari minimi 2026 e 2027, turni, apprendistato e come candidarsi da frontaliere sul portale ufficiale.",
    },
    en: {
      h1: "Careers at McDonald's Switzerland — restaurants in Ticino",
      tagline: "McDonald's jobs in Ticino: crew, shift leaders, apprenticeships. Pay, working hours, how to apply.",
      paragraphs: [
        "McDonald's has been in Switzerland since 1976, when it opened its first restaurant in Geneva, on Rue du Mont-Blanc. In March 2026 there were 190 restaurants in Switzerland: 177 franchised and 13 run directly by the company. Also in March 2026 the chain had 8,400 employees and 275,000 guests a day in Switzerland. The Swiss head office is in Crissier, in Canton Vaud.",
        "Ticino has had 9 restaurants since the end of April 2026, when the one in Lamone opened. The official ads give these workplaces: Lamone at Via Serta 28, Lugano at Riva Albertolli 1, Lugano-Pazzallo on Via alla Castellana, Sant'Antonino on Via Cantonale and Muralto at Via Stazione 1. For the other restaurants, check the address in the ad.",
        "Restaurant roles are Crew, Host or Hostess, Guest Experience Leader, Shift Leader, assistant and Restaurant Manager. Crew members need no experience. You learn the theory on an internal platform and the practice with a trainer in the restaurant. The path McDonald's describes goes from Crew to Shift Leader, then assistant and finally Restaurant Manager. People moving into management can take courses at the Hamburger University campuses in London, Paris and Munich.",
        'Restaurant staff are covered by the national collective agreement for the hotel and restaurant industry (L-GAV). It is mandatory throughout Switzerland until 2027. It provides for a thirteenth monthly salary, 5 weeks of holiday and at most 42 hours a week on average. Evenings, weekends and public holidays are part of the shifts.',
      ],
      sectionHeadings: {
        locations: "McDonald's restaurants in Ticino",
        benefits: "Why work at McDonald's",
        openRoles: 'Open positions today',
        howToApply: "How to apply at McDonald's",
        faq: 'Frequently asked questions',
        about: "About McDonald's Switzerland",
      },
      howToApply: 'You apply online on the jobs.mcdonalds.ch portal: choose the restaurant, attach your CV and fill in a form with your availability. As a rule you can work in a restaurant from the age of 16 (December 2026). To work as a cross-border commuter you need a G permit, which the employer applies for.',
      benefits: [
        { title: 'Minimum pay in the collective agreement', desc: 'Without training it is CHF 3,713 a month in 2026 and CHF 3,735 in 2027. With an EFZ diploma it is CHF 4,528 in 2026 and CHF 4,555 in 2027. The figures apply in Switzerland, for 13 monthly salaries.' },
        { title: 'Minimums for team leads', desc: "As of December 2026 McDonald's states that in Switzerland pay usually starts at CHF 4,295 a month for a Shift Leader, CHF 5,200 for an assistant and CHF 6,100 for a Restaurant Manager." },
        { title: 'Shifts based on availability', desc: 'Shifts take account of the availability you gave. You can also work part time and while studying.' },
        { title: '50% discount', desc: "As of December 2026 it applies to all products, in all McDonald's restaurants in Switzerland." },
        { title: 'Courses and phone plans', desc: 'Access to LinkedIn Learning is free and Sunrise plans cost less (December 2026).' },
        { title: 'Apprentice pay', desc: 'As of December 2026 it is CHF 1,020 a month in the first year, 1,300 in the second and 1,550 in the third.' },
      ],
      faqs: [
        { q: "Can I work at McDonald's in Ticino as a cross-border commuter?", a: "Yes, with a G permit. If you live in Italy and work in a Ticino restaurant you need one, and the employer applies for it. We found no official figure on how many cross-border workers McDonald's restaurants employ." },
        { q: "What does McDonald's pay in Switzerland?", a: "The minimums of the restaurant industry agreement apply, thirteenth salary included: the 2026 and 2027 figures are on this page, among the benefits. For comparison, in the 2024 Federal Statistical Office survey the full-time gross monthly median in Ticino for food and beverage services is CHF 4,066, including one twelfth of the thirteenth salary. It is a sector figure, not a McDonald's one." },
        { q: 'Do I need experience?', a: 'No, it is not required for crew roles. Training takes place in the restaurant and on an internal platform.' },
        { q: "Does McDonald's offer apprenticeships in Ticino?", a: 'Yes, in system gastronomy: 3 years for the EFZ diploma, 2 years for the EBA certificate. You can start from the age of 14, once compulsory school is finished. In Ticino the vocational school is SPAI, at the Lugano-Trevano centre (December 2026).' },
        { q: 'Can I work part time?', a: "Yes. McDonald's also offers it to students: in the application you state the days and hours when you are available." },
        { q: "How many McDonald's restaurants are there in Ticino?", a: 'There have been 9 since the end of April 2026, with the opening of Lamone. Switzerland as a whole had 190 in March 2026.' },
      ],
      locationsIntro: 'These are the Ticino addresses that appear in the official ads. The Swiss head office is in Crissier.',
      emptyStateNote: "We have no McDonald's ads for Ticino on file right now. Check the open jobs on the official portal jobs.mcdonalds.ch.",
      metaTitle: "Jobs at McDonald's Switzerland | Open roles in Canton Ticino",
      metaDescription: "McDonald's in Ticino: restaurants, 2026 and 2027 minimum pay, shifts, apprenticeships and how to apply as a cross-border worker.",
    },
    de: {
      h1: "Arbeiten bei McDonald's Schweiz — Restaurants im Tessin",
      tagline: "McDonald's-Stellen im Tessin: Crew, Schichtleitung, Lehrstellen. Löhne, Arbeitszeiten, Bewerbung.",
      paragraphs: [
        "McDonald's ist seit 1976 in der Schweiz, als das erste Restaurant in Genf an der Rue du Mont-Blanc aufging. Im März 2026 gab es in der Schweiz 190 Restaurants: 177 im Franchising und 13 direkt von der Gesellschaft geführte. Ebenfalls im März 2026 zählte die Kette in der Schweiz 8'400 Mitarbeitende und 275'000 Gäste pro Tag. Der Schweizer Hauptsitz ist in Crissier im Kanton Waadt.",
        "Im Tessin gibt es 9 Restaurants, seit Ende April 2026 jenes in Lamone dazugekommen ist. Die offiziellen Inserate nennen diese Arbeitsorte: Lamone, Via Serta 28; Lugano, Riva Albertolli 1; Lugano-Pazzallo, Via alla Castellana; Sant'Antonino, Via Cantonale; Muralto, Via Stazione 1. Bei den anderen Restaurants steht die Adresse im Inserat.",
        "Die Funktionen im Restaurant sind Crew, Host oder Hostess, Guest Experience Leader, Shift Leader, Assistenz und Restaurant Manager. Für die Crew braucht es keine Erfahrung. Die Theorie lernt man auf einer internen Plattform, die Praxis mit einer Ausbildnerin oder einem Ausbildner im Restaurant. Der Weg, den McDonald's beschreibt, führt von der Crew zum Shift Leader, dann zur Assistenz und schliesslich zum Restaurant Manager. Wer in die Führung wechselt, kann Kurse an den Standorten der Hamburger University in London, Paris und München besuchen.",
        'Für das Restaurantpersonal gilt der Landes-Gesamtarbeitsvertrag des Gastgewerbes (L-GAV). Er ist bis 2027 in der ganzen Schweiz verbindlich. Er sieht den Dreizehnten, 5 Wochen Ferien und im Schnitt höchstens 42 Stunden pro Woche vor. Abende, Wochenenden und Feiertage gehören zu den Schichten.',
      ],
      sectionHeadings: {
        locations: "McDonald's-Restaurants im Tessin",
        benefits: "Warum bei McDonald's arbeiten",
        openRoles: 'Offene Stellen heute',
        howToApply: "Bewerbung bei McDonald's",
        faq: 'Häufige Fragen',
        about: "Über McDonald's Schweiz",
      },
      howToApply: 'Die Bewerbung läuft online über das Portal jobs.mcdonalds.ch: Restaurant wählen, Lebenslauf anhängen und ein Formular mit der eigenen Verfügbarkeit ausfüllen. In der Regel kann man ab 16 Jahren im Restaurant arbeiten (Dezember 2026). Für die Arbeit als Grenzgängerin oder Grenzgänger braucht es die Bewilligung G, die der Arbeitgeber beantragt.',
      benefits: [
        { title: 'Mindestlohn im Gesamtarbeitsvertrag', desc: "Ohne Ausbildung sind es 2026 CHF 3'713 pro Monat und 2027 CHF 3'735. Mit einem EFZ sind es 2026 CHF 4'528 und 2027 CHF 4'555. Die Zahlen gelten in der Schweiz für 13 Monatslöhne." },
        { title: 'Minimum für Führungsaufgaben', desc: "Im Dezember 2026 nennt McDonald's für die Schweiz in der Regel mindestens CHF 4'295 pro Monat für Shift Leader, CHF 5'200 für die Assistenz und CHF 6'100 für Restaurant Manager." },
        { title: 'Schichten nach Verfügbarkeit', desc: 'Die Schichten richten sich nach der Verfügbarkeit, die Sie angegeben haben. Teilzeit und Arbeit neben dem Studium sind möglich.' },
        { title: '50% Rabatt', desc: "Im Dezember 2026 gilt er auf alle Produkte, in allen McDonald's-Restaurants der Schweiz." },
        { title: 'Kurse und Abos', desc: 'Der Zugang zu LinkedIn Learning ist gratis, und Sunrise-Abos kosten weniger (Dezember 2026).' },
        { title: 'Lohn der Lernenden', desc: "Im Dezember 2026 sind es CHF 1'020 pro Monat im ersten Jahr, 1'300 im zweiten und 1'550 im dritten." },
      ],
      faqs: [
        { q: "Kann man als Grenzgänger bei McDonald's im Tessin arbeiten?", a: "Ja, mit der Bewilligung G. Wer in Italien wohnt und in einem Tessiner Restaurant arbeitet, braucht sie, und der Arbeitgeber beantragt sie. Eine offizielle Zahl zu den Grenzgängerinnen und Grenzgängern in den McDonald's-Restaurants haben wir nicht gefunden." },
        { q: "Wie viel zahlt McDonald's in der Schweiz?", a: "Es gelten die Mindestlöhne des Gastgewerbes, Dreizehnter inbegriffen: Die Zahlen für 2026 und 2027 stehen auf dieser Seite bei den Vorteilen. Zum Vergleich: In der Erhebung 2024 des Bundesamts für Statistik beträgt der Bruttomedian pro Monat bei Vollzeit im Tessin für die Gastronomie CHF 4'066, inklusive eines Zwölftels des Dreizehnten. Das ist ein Branchenwert, keine Zahl von McDonald's." },
        { q: 'Braucht es Erfahrung?', a: 'Nein, für die Crew wird keine verlangt. Die Ausbildung läuft im Restaurant und auf einer internen Plattform.' },
        { q: "Bietet McDonald's Lehrstellen im Tessin?", a: 'Ja, in der Systemgastronomie: 3 Jahre bis zum Fähigkeitszeugnis EFZ, 2 Jahre bis zum Attest EBA. Man kann ab 14 Jahren beginnen, wenn die obligatorische Schule abgeschlossen ist. Die Berufsschule im Tessin ist die SPAI im Zentrum Lugano-Trevano (Dezember 2026).' },
        { q: 'Ist Teilzeit möglich?', a: "Ja. McDonald's bietet das auch Studierenden an: In der Bewerbung geben Sie an, an welchen Tagen und zu welchen Zeiten Sie verfügbar sind." },
        { q: "Wie viele McDonald's-Restaurants gibt es im Tessin?", a: 'Es sind 9, seit Ende April 2026 jenes in Lamone dazugekommen ist. In der ganzen Schweiz waren es 190 (März 2026).' },
      ],
      locationsIntro: 'Das sind die Tessiner Adressen, die in den offiziellen Inseraten stehen. Der Schweizer Hauptsitz ist in Crissier.',
      emptyStateNote: "Zurzeit haben wir keine McDonald's-Inserate für das Tessin im Archiv. Schauen Sie die offenen Stellen auf dem offiziellen Portal jobs.mcdonalds.ch an.",
      metaTitle: "Jobs bei McDonald's Schweiz | Offene Stellen Kanton Tessin",
      metaDescription: "McDonald's im Tessin: Restaurants, Mindestlöhne 2026 und 2027, Schichten, Lehrstellen und Bewerbung als Grenzgänger.",
    },
    fr: {
      h1: "Travailler chez McDonald's Suisse — restaurants au Tessin",
      tagline: "Emplois McDonald's au Tessin : équipiers, responsables d'équipe, apprentissage. Salaires, horaires, candidature.",
      paragraphs: [
        "McDonald's est en Suisse depuis 1976, année d'ouverture du premier restaurant à Genève, à la Rue du Mont-Blanc. En mars 2026, il y avait 190 restaurants en Suisse : 177 en franchise et 13 gérés directement par la société. Toujours en mars 2026, la chaîne comptait en Suisse 8'400 employés et 275'000 clients par jour. Le siège suisse est à Crissier, dans le canton de Vaud.",
        "Le Tessin compte 9 restaurants depuis fin avril 2026, date d'ouverture de celui de Lamone. Les annonces officielles donnent ces lieux de travail : Lamone, Via Serta 28 ; Lugano, Riva Albertolli 1 ; Lugano-Pazzallo, Via alla Castellana ; Sant'Antonino, Via Cantonale ; Muralto, Via Stazione 1. Pour les autres restaurants, regardez l'adresse indiquée dans l'annonce.",
        "Les rôles en restaurant sont Crew, Host ou Hostess, Guest Experience Leader, Shift Leader, assistant et Restaurant Manager. Pour la crew, aucune expérience n'est demandée. La théorie s'apprend sur une plateforme interne, la pratique avec un formateur au restaurant. Le parcours décrit par McDonald's va de Crew à Shift Leader, puis assistant et enfin Restaurant Manager. Les personnes qui passent à la gestion peuvent suivre des cours sur les campus Hamburger University de Londres, Paris et Munich.",
        "Le personnel des restaurants est soumis à la convention collective nationale de l'hôtellerie-restauration (CCNT). Elle est obligatoire dans toute la Suisse jusqu'en 2027. Elle prévoit le treizième salaire, 5 semaines de vacances et au maximum 42 heures par semaine en moyenne. Les soirs, les week-ends et les jours fériés font partie des horaires.",
      ],
      sectionHeadings: {
        locations: "Restaurants McDonald's au Tessin",
        benefits: "Pourquoi travailler chez McDonald's",
        openRoles: 'Postes ouverts aujourd\'hui',
        howToApply: "Comment postuler chez McDonald's",
        faq: 'Questions fréquentes',
        about: "À propos de McDonald's Suisse",
      },
      howToApply: "La candidature se fait en ligne sur le portail jobs.mcdonalds.ch : on choisit le restaurant, on joint son CV et on remplit un formulaire avec ses disponibilités. En règle générale, on peut travailler en restaurant dès 16 ans (décembre 2026). Pour travailler comme frontalier, il faut le permis G, que l'employeur demande.",
      benefits: [
        { title: 'Salaire minimum de la convention collective', desc: "Sans formation, CHF 3'713 par mois en 2026 et CHF 3'735 en 2027. Avec un CFC, CHF 4'528 en 2026 et CHF 4'555 en 2027. Ces chiffres valent en Suisse, pour 13 salaires mensuels." },
        { title: "Minimums pour l'encadrement", desc: "En décembre 2026, McDonald's indique pour la Suisse, en général, au moins CHF 4'295 par mois pour un Shift Leader, CHF 5'200 pour un assistant et CHF 6'100 pour un Restaurant Manager." },
        { title: 'Horaires selon les disponibilités', desc: 'Les horaires tiennent compte des disponibilités que vous avez indiquées. On peut aussi travailler à temps partiel et pendant ses études.' },
        { title: 'Rabais de 50 %', desc: "En décembre 2026, il vaut sur tous les produits, dans tous les restaurants McDonald's de Suisse." },
        { title: 'Cours et abonnements', desc: "L'accès à LinkedIn Learning est gratuit et les abonnements Sunrise coûtent moins cher (décembre 2026)." },
        { title: 'Salaire des apprentis', desc: "En décembre 2026, CHF 1'020 par mois la première année, 1'300 la deuxième et 1'550 la troisième." },
      ],
      faqs: [
        { q: "Peut-on travailler chez McDonald's au Tessin comme frontalier ?", a: "Oui, avec le permis G. Une personne qui habite en Italie et travaille dans un restaurant tessinois en a besoin, et c'est l'employeur qui le demande. Nous n'avons pas trouvé de chiffre officiel sur le nombre de frontaliers dans les restaurants McDonald's." },
        { q: "Quels salaires paie McDonald's en Suisse ?", a: "Les minimums de la convention de la restauration s'appliquent, treizième salaire compris : les chiffres 2026 et 2027 sont sur cette page, parmi les avantages. À titre de comparaison, dans l'enquête 2024 de l'Office fédéral de la statistique, la médiane brute mensuelle à plein temps au Tessin pour la restauration est de CHF 4'066, un douzième du treizième salaire compris. C'est un chiffre de branche, pas celui de McDonald's." },
        { q: "Faut-il de l'expérience ?", a: "Non, elle n'est pas demandée pour les postes de crew. La formation se fait au restaurant et sur une plateforme interne." },
        { q: "McDonald's propose-t-il des apprentissages au Tessin ?", a: "Oui, en restauration de système : 3 ans pour le CFC, 2 ans pour l'AFP. On peut commencer dès 14 ans, une fois l'école obligatoire terminée. Au Tessin, l'école professionnelle est la SPAI, au centre de Lugano-Trevano (décembre 2026)." },
        { q: 'Le temps partiel est-il possible ?', a: "Oui. McDonald's le propose aussi aux étudiants : dans la candidature, vous indiquez les jours et les heures où vous êtes disponible." },
        { q: "Combien de restaurants McDonald's au Tessin ?", a: "Il y en a 9 depuis fin avril 2026, avec l'ouverture de Lamone. Dans toute la Suisse, il y en avait 190 en mars 2026." },
      ],
      locationsIntro: 'Voici les adresses tessinoises qui figurent dans les annonces officielles. Le siège suisse est à Crissier.',
      emptyStateNote: "Nous n'avons pas d'annonce McDonald's pour le Tessin en ce moment. Consultez les postes ouverts sur le portail officiel jobs.mcdonalds.ch.",
      metaTitle: "Emplois McDonald's Suisse | Postes ouverts Canton du Tessin",
      metaDescription: "McDonald's au Tessin : restaurants, salaires minimaux 2026 et 2027, horaires, apprentissage et candidature de frontalier.",
    },
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// LIS — Lugano Istituti Sociali
// Sources: https://lugano-lis.ch, staff regulation ROCIS (verified 2026-12-29)
// Autonomous body of the City of Lugano (municipal law): 7 homes for the elderly
// and 4 nurseries. Careers: https://lavoraconnoi.lugano-lis.ch
// ─────────────────────────────────────────────────────────────────────────────

const LIS: EmployerBrand = {
  brandKey: 'lis-lugano-istituti-sociali',
  name: 'LIS – Lugano Istituti Sociali',
  shortName: 'LIS',
  fullName: 'Ente autonomo di diritto comunale Lugano Istituti Sociali',
  website: 'https://www.lugano-lis.ch',
  careersUrl: 'https://lavoraconnoi.lugano-lis.ch',
  locations: [
    'Sede amministrativa e Centro Polis, Via alla Bozzoreda 15, Pregassona',
    'Casa Serena, Via Marco da Carona 10, Lugano',
    'Centro La Piazzetta, Lugano',
    'Residenza Gemmo, Via Canevascini 30, Lugano-Besso',
    'Residenza alla Meridiana, Via Crocetta 8, Viganello',
    "Centro l'Orizzonte, Colla",
    'Residenza al Roccolo, Canobbio',
    "Nidi d'infanzia: Baroffio, Molino Nuovo, Ronchetto e Polis",
  ],
  headquarters: {
    streetAddress: 'Via alla Bozzoreda 15',
    postalCode: '6963',
    addressLocality: 'Pregassona',
    addressRegion: 'TI',
    addressCountry: 'CH',
  },
  sameAs: [
    'https://www.linkedin.com/company/lugano-istituti-sociali',
  ],
  copy: {
    it: {
      h1: 'Lavorare in LIS — Lugano Istituti Sociali',
      tagline: "Offerte di lavoro LIS Lugano: case per anziani, nidi d'infanzia, cucina e servizi. Concorsi, stipendi e come candidarsi.",
      paragraphs: [
        "Lugano Istituti Sociali (LIS) è l'ente autonomo con cui la Città di Lugano gestisce case per anziani e nidi d'infanzia. È un ente di diritto comunale: il Consiglio comunale ne ha approvato la costituzione il 26 giugno 2018 ed è operativo dal 1° gennaio 2020. Gestisce anche Casa Primavera, un istituto per minorenni, e il Centro diurno terapeutico. A settembre 2025 indicava 724 collaboratori, 64 apprendisti e 24 praticanti.",
        "A dicembre 2026 le residenze per anziani sono 7, con circa 700 posti letto. A Lugano ci sono Casa Serena, il Centro La Piazzetta e la Residenza Gemmo, nel quartiere di Besso, con 120 letti. A Pregassona c'è il Centro Polis, che è anche la sede dell'ente: ha 114 letti, 10 dei quali per le cure palliative, e un reparto per persone con disturbi cognitivi. A Viganello c'è la Residenza alla Meridiana, a Colla il Centro l'Orizzonte. La Residenza al Roccolo, a Canobbio, si è aggiunta a febbraio 2025 con 80 posti. I nidi d'infanzia sono 4, con 111 posti: Baroffio, Molino Nuovo, Ronchetto e Polis.",
        "In LIS si entra con un concorso pubblico. I settori sono quello sanitario, educativo, amministrativo, alberghiero e tecnico. I concorsi escono all'albo, sul Foglio ufficiale, sul sito dell'ente e sui quotidiani. Quello per infermieri del 2026 valeva per tutto l'anno, anche senza un posto da coprire subito. Decide la Direzione, con la ratifica del Consiglio di amministrazione.",
        "Le regole del lavoro sono nel ROCIS, il regolamento organico dell'ente, del 29 novembre 2021. Il primo anno di impiego è di prova. A parità di requisiti, il domicilio a Lugano può contare come titolo di preferenza: chi abita in Italia deve saperlo prima di candidarsi. La settimana di lavoro è di 40 ore (dato 2025).",
      ],
      sectionHeadings: {
        locations: 'Sedi LIS',
        benefits: 'Perché lavorare in LIS',
        openRoles: 'Posizioni aperte oggi',
        howToApply: 'Come candidarsi in LIS',
        faq: 'Domande frequenti',
        about: 'Chi è LIS',
      },
      howToApply: "Ci si candida solo online, sul portale lavoraconnoi.lugano-lis.ch. Per il concorso infermieri 2026 servivano lettera, curriculum, fotografia, certificati, un questionario sulla salute e un'autocertificazione; l'estratto del casellario giudiziale era chiesto solo in seguito. Se hai un diploma sanitario estero, il riconoscimento lo chiedi tu alla Croce Rossa Svizzera. Possono candidarsi cittadini svizzeri e stranieri con un permesso di lavoro, compresi i cittadini UE. Per lavorare da frontaliere serve il permesso G, che viene chiesto dal datore di lavoro.",
      benefits: [
        { title: 'Stipendi scritti nei concorsi', desc: "Il concorso infermieri 2026 indicava da CHF 77'526 a 102'575 all'anno." },
        { title: 'Tredicesima', desc: 'Il regolamento del 2021 prevede lo stipendio in 13 mensilità.' },
        { title: 'Vacanze', desc: 'Con il regolamento del 2021 sono 25 giorni fino a 20 anni di età, 20 giorni tra 21 e 47 anni, 25 tra 48 e 54, 30 dai 55 anni.' },
        { title: 'Maternità e paternità', desc: 'Nel 2025 LIS indicava 18 settimane di congedo maternità e 20 giorni lavorativi di congedo paternità.' },
        { title: 'Nidi a retta ridotta', desc: 'A dicembre 2026 LIS indica una retta ridotta nei propri nidi per i figli dei dipendenti da 0 a 3 anni.' },
        { title: 'Corsi interni', desc: 'La formazione continua passa dal Centro di competenze formazione LIS.' },
        { title: 'Tempo parziale', desc: "L'ente propone contratti a tempo parziale per conciliare lavoro e famiglia." },
      ],
      faqs: [
        { q: 'Un frontaliere può candidarsi in LIS?', a: 'Sì, con il permesso G, che viene chiesto dal datore di lavoro. Il regolamento LIS dice però che, a parità di requisiti, il domicilio a Lugano può essere un titolo di preferenza.' },
        { q: 'Quali sono gli stipendi in LIS?', a: "Seguono le classi del ROCIS, il regolamento dell'ente: nel concorso 2026 gli infermieri erano nelle classi 13-15. Come confronto, nella rilevazione UST 2024 la mediana lorda mensile a tempo pieno in Ticino per l'assistenza residenziale è di CHF 5'893, con un dodicesimo della tredicesima. È un dato di settore, non di LIS." },
        { q: 'Quali strutture gestisce LIS?', a: "A dicembre 2026 sono 7 residenze per anziani, 4 nidi d'infanzia, Casa Primavera e il Centro diurno terapeutico. Le residenze sono a Lugano, Besso, Pregassona, Viganello, Colla e Canobbio." },
        { q: 'Come funzionano i concorsi LIS?', a: "Ogni concorso ha una scadenza e un elenco di documenti. Ci si iscrive solo online. Alcuni concorsi valgono per tutto l'anno, come quello per infermieri del 2026." },
        { q: 'LIS offre apprendistati e stage?', a: "Sì. Nel 2026 cercava apprendisti operatori sociosanitari, addetti alle cure, operatori socioassistenziali per l'infanzia e apprendisti in cucina ed economia domestica; il termine era il 5 aprile. Ci sono anche stage di orientamento, stage prima della formazione e stage formativi, anche con SUPSI e SSPSS." },
        { q: 'Chi riconosce un diploma sanitario italiano?', a: 'Per infermieri, operatori sociosanitari, fisioterapisti ed ergoterapisti decide la Croce Rossa Svizzera. La domanda la fa la persona interessata.' },
      ],
      locationsIntro: 'Le sedi sono nei quartieri di Lugano, a Colla e a Canobbio. La sede amministrativa è al Centro Polis di Pregassona.',
      emptyStateNote: 'Ora non abbiamo annunci LIS in archivio. Controlla i concorsi aperti sul sito ufficiale lugano-lis.ch.',
      metaTitle: 'Lavorare in LIS Lugano Istituti Sociali | Offerte di lavoro',
      metaDescription: "LIS Lugano: case per anziani e nidi d'infanzia a Lugano, Pregassona, Viganello e Canobbio, concorsi, stipendi e come candidarsi da frontaliere.",
    },
    en: {
      h1: 'Careers at LIS — Lugano Istituti Sociali',
      tagline: 'LIS Lugano jobs: homes for the elderly, nurseries, kitchen and services. Public competitions, pay and how to apply.',
      paragraphs: [
        'Lugano Istituti Sociali (LIS) is the autonomous body through which the City of Lugano runs homes for the elderly and nurseries. It is a body under municipal law: the city council approved its creation on 26 June 2018 and it has been operating since 1 January 2020. It also runs Casa Primavera, an institution for minors, and the therapeutic day centre. In September 2025 it reported 724 employees, 64 apprentices and 24 trainees.',
        "As of December 2026 there are 7 homes for the elderly, with about 700 beds. In Lugano there are Casa Serena, Centro La Piazzetta and Residenza Gemmo, in the Besso district, with 120 beds. In Pregassona there is Centro Polis, which is also the head office: it has 114 beds, 10 of them for palliative care, and a unit for people with cognitive disorders. Viganello has Residenza alla Meridiana and Colla has Centro l'Orizzonte. Residenza al Roccolo, in Canobbio, joined in February 2025 with 80 places. There are 4 nurseries with 111 places: Baroffio, Molino Nuovo, Ronchetto and Polis.",
        'You join LIS through a public competition. The fields are healthcare, education, administration, hospitality and technical services. Competitions are published on the official notice board, in the cantonal gazette (Foglio ufficiale), on the LIS website and in newspapers. The 2026 competition for nurses was valid all year, even without a post to fill right away. The management decides, and the board of directors ratifies the decision.',
        'The rules on work are in the ROCIS, the staff regulation of LIS, dated 29 November 2021. The first year of employment is a probation year. When candidates have equal qualifications, living in Lugano can count as a preference: if you live in Italy, you should know this before applying. The working week is 40 hours (2025 figure).',
      ],
      sectionHeadings: {
        locations: 'LIS sites',
        benefits: 'Why work at LIS',
        openRoles: 'Open positions today',
        howToApply: 'How to apply at LIS',
        faq: 'Frequently asked questions',
        about: 'About LIS',
      },
      howToApply: 'You can only apply online, on the lavoraconnoi.lugano-lis.ch portal. The 2026 competition for nurses asked for a letter, a CV, a photo, certificates, a health questionnaire and a self-declaration; the criminal record extract was requested only later. If your healthcare diploma is from abroad, you request the recognition yourself from the Swiss Red Cross. Swiss citizens and foreigners with a work permit can apply, including EU citizens. To work as a cross-border commuter you need a G permit, which the employer applies for.',
      benefits: [
        { title: 'Pay stated in the competitions', desc: 'The 2026 competition for nurses stated CHF 77,526 to 102,575 a year.' },
        { title: 'Thirteenth salary', desc: 'The 2021 regulation provides for 13 monthly salaries.' },
        { title: 'Holidays', desc: 'Under the 2021 regulation you get 25 days up to the age of 20, 20 days between 21 and 47, 25 between 48 and 54, and 30 from the age of 55.' },
        { title: 'Maternity and paternity', desc: 'In 2025 LIS stated 18 weeks of maternity leave and 20 working days of paternity leave.' },
        { title: 'Lower nursery fees', desc: 'As of December 2026 LIS states a lower fee in its nurseries for children of staff aged 0 to 3.' },
        { title: 'In-house courses', desc: 'Continuing training is run by the LIS training competence centre.' },
        { title: 'Part-time work', desc: 'LIS offers part-time contracts to combine work and family.' },
      ],
      faqs: [
        { q: 'Can a cross-border commuter apply to LIS?', a: 'Yes, with a G permit, which the employer applies for. The LIS regulation does say that, when candidates have equal qualifications, living in Lugano can be a preference.' },
        { q: 'What are LIS salaries?', a: 'They follow the classes of the ROCIS, the LIS staff regulation: in the 2026 competition nurses were in classes 13-15. For comparison, in the 2024 Federal Statistical Office survey the full-time gross monthly median in Ticino for residential care is CHF 5,893, including one twelfth of the thirteenth salary. It is a sector figure, not an LIS one.' },
        { q: 'Which facilities does LIS run?', a: 'As of December 2026 it runs 7 homes for the elderly, 4 nurseries, Casa Primavera and the therapeutic day centre. The homes are in Lugano, Besso, Pregassona, Viganello, Colla and Canobbio.' },
        { q: 'How do LIS competitions work?', a: 'Each competition has a deadline and a list of documents. You register online only. Some competitions are valid all year, such as the 2026 one for nurses.' },
        { q: 'Does LIS offer apprenticeships and internships?', a: 'Yes. In 2026 it was looking for apprentices as healthcare assistants (OSS), care aides, childcare workers, and in kitchen and housekeeping; the deadline was 5 April. There are also taster placements, placements before training and training placements, including with SUPSI and SSPSS.' },
        { q: 'Who recognises an Italian healthcare diploma?', a: 'For nurses, healthcare assistants, physiotherapists and occupational therapists the Swiss Red Cross decides. The person concerned makes the request.' },
      ],
      locationsIntro: 'The sites are in the districts of Lugano, in Colla and in Canobbio. The head office is at Centro Polis in Pregassona.',
      emptyStateNote: 'We have no LIS ads on file right now. Check the open competitions on the official website lugano-lis.ch.',
      metaTitle: 'Jobs at LIS Lugano Istituti Sociali | Open positions',
      metaDescription: 'LIS Lugano: homes for the elderly and nurseries in Lugano, Pregassona, Viganello and Canobbio, competitions, pay and cross-border applications.',
    },
    de: {
      h1: 'Arbeiten bei LIS — Lugano Istituti Sociali',
      tagline: 'LIS Lugano Stellen: Altersheime, Kinderkrippen, Küche und Dienste. Ausschreibungen, Löhne und Bewerbung.',
      paragraphs: [
        'Lugano Istituti Sociali (LIS) ist die autonome Körperschaft, mit der die Stadt Lugano Altersheime und Kinderkrippen führt. Sie untersteht dem Gemeinderecht: Der Gemeinderat genehmigte ihre Gründung am 26. Juni 2018, tätig ist sie seit dem 1. Januar 2020. Sie führt auch Casa Primavera, eine Einrichtung für Minderjährige, und das therapeutische Tageszentrum. Im September 2025 nannte LIS 724 Mitarbeitende, 64 Lernende und 24 Praktikantinnen und Praktikanten.',
        "Im Dezember 2026 sind es 7 Altersheime mit rund 700 Betten. In Lugano liegen Casa Serena, das Centro La Piazzetta und die Residenza Gemmo im Quartier Besso mit 120 Betten. In Pregassona steht das Centro Polis, das auch Sitz der Verwaltung ist: Es hat 114 Betten, davon 10 für Palliativpflege, und eine Abteilung für Menschen mit kognitiven Störungen. In Viganello ist es die Residenza alla Meridiana, in Colla das Centro l'Orizzonte. Die Residenza al Roccolo in Canobbio kam im Februar 2025 mit 80 Plätzen dazu. Kinderkrippen gibt es 4, mit 111 Plätzen: Baroffio, Molino Nuovo, Ronchetto und Polis.",
        'Zu LIS kommt man über eine öffentliche Ausschreibung. Die Bereiche sind Gesundheit, Erziehung, Verwaltung, Hotellerie und Technik. Die Ausschreibungen erscheinen am Anschlagbrett, im Amtsblatt (Foglio ufficiale), auf der Website und in den Tageszeitungen. Jene für Pflegefachpersonen von 2026 galt das ganze Jahr, auch ohne sofort zu besetzende Stelle. Es entscheidet die Direktion, der Verwaltungsrat genehmigt den Entscheid.',
        'Die Regeln stehen im ROCIS, dem Personalreglement von LIS vom 29. November 2021. Das erste Anstellungsjahr ist Probezeit. Bei gleichen Voraussetzungen kann der Wohnsitz in Lugano als Vorteil zählen: Wer in Italien wohnt, sollte das vor der Bewerbung wissen. Die Arbeitswoche hat 40 Stunden (Stand 2025).',
      ],
      sectionHeadings: {
        locations: 'LIS-Standorte',
        benefits: 'Warum bei LIS arbeiten',
        openRoles: 'Offene Stellen heute',
        howToApply: 'Bewerbung bei LIS',
        faq: 'Häufige Fragen',
        about: 'Über LIS',
      },
      howToApply: 'Die Bewerbung ist nur online möglich, auf dem Portal lavoraconnoi.lugano-lis.ch. Für die Ausschreibung 2026 für Pflegefachpersonen brauchte es Brief, Lebenslauf, Foto, Zeugnisse, einen Gesundheitsfragebogen und eine Selbstdeklaration; der Strafregisterauszug wurde erst später verlangt. Wer ein ausländisches Diplom in einem Gesundheitsberuf hat, beantragt die Anerkennung selbst beim Schweizerischen Roten Kreuz. Bewerben können sich Schweizerinnen und Schweizer sowie Ausländerinnen und Ausländer mit Arbeitsbewilligung, auch aus der EU. Für die Arbeit als Grenzgängerin oder Grenzgänger braucht es die Bewilligung G, die der Arbeitgeber beantragt.',
      benefits: [
        { title: 'Löhne in den Ausschreibungen', desc: "Die Ausschreibung 2026 für Pflegefachpersonen nannte CHF 77'526 bis 102'575 pro Jahr." },
        { title: 'Dreizehnter', desc: 'Das Reglement von 2021 sieht 13 Monatslöhne vor.' },
        { title: 'Ferien', desc: 'Nach dem Reglement von 2021 sind es 25 Tage bis zum Alter von 20 Jahren, 20 Tage zwischen 21 und 47, 25 zwischen 48 und 54 und 30 ab 55 Jahren.' },
        { title: 'Mutterschaft und Vaterschaft', desc: '2025 nannte LIS 18 Wochen Mutterschaftsurlaub und 20 Arbeitstage Vaterschaftsurlaub.' },
        { title: 'Günstigere Krippenplätze', desc: 'Im Dezember 2026 nennt LIS einen tieferen Tarif in den eigenen Krippen für Kinder von Mitarbeitenden von 0 bis 3 Jahren.' },
        { title: 'Interne Kurse', desc: 'Die Weiterbildung läuft über das Kompetenzzentrum Bildung von LIS.' },
        { title: 'Teilzeit', desc: 'LIS bietet Teilzeitverträge an, um Beruf und Familie zu verbinden.' },
      ],
      faqs: [
        { q: 'Können sich Grenzgänger bei LIS bewerben?', a: 'Ja, mit der Bewilligung G, die der Arbeitgeber beantragt. Das Reglement von LIS sagt aber, dass bei gleichen Voraussetzungen der Wohnsitz in Lugano ein Vorteil sein kann.' },
        { q: 'Wie hoch sind die LIS-Löhne?', a: "Sie folgen den Klassen des ROCIS, des Personalreglements: In der Ausschreibung 2026 waren Pflegefachpersonen in den Klassen 13-15. Zum Vergleich: In der Erhebung 2024 des Bundesamts für Statistik beträgt der Bruttomedian pro Monat bei Vollzeit im Tessin für die Heimbetreuung CHF 5'893, inklusive eines Zwölftels des Dreizehnten. Das ist ein Branchenwert, keine Zahl von LIS." },
        { q: 'Welche Einrichtungen betreibt LIS?', a: 'Im Dezember 2026 sind es 7 Altersheime, 4 Kinderkrippen, Casa Primavera und das therapeutische Tageszentrum. Die Heime sind in Lugano, Besso, Pregassona, Viganello, Colla und Canobbio.' },
        { q: 'Wie funktionieren die Ausschreibungen von LIS?', a: 'Jede Ausschreibung hat eine Frist und eine Liste der Unterlagen. Man meldet sich nur online an. Einige gelten das ganze Jahr, wie jene für Pflegefachpersonen von 2026.' },
        { q: 'Bietet LIS Lehrstellen und Praktika an?', a: 'Ja. 2026 suchte LIS Lernende als Fachperson Gesundheit (OSS), in der Pflegeassistenz, in der Kinderbetreuung sowie in Küche und Hauswirtschaft; die Frist war der 5. April. Es gibt auch Schnupperpraktika, Praktika vor der Ausbildung und Ausbildungspraktika, auch mit SUPSI und SSPSS.' },
        { q: 'Wer anerkennt ein italienisches Diplom in einem Gesundheitsberuf?', a: 'Für Pflegefachpersonen, Fachpersonen Gesundheit, Physiotherapeuten und Ergotherapeuten entscheidet das Schweizerische Rote Kreuz. Den Antrag stellt die betroffene Person.' },
      ],
      locationsIntro: 'Die Standorte liegen in den Quartieren von Lugano, in Colla und in Canobbio. Die Verwaltung ist im Centro Polis in Pregassona.',
      emptyStateNote: 'Zurzeit haben wir keine LIS-Inserate im Archiv. Schauen Sie die offenen Ausschreibungen auf der offiziellen Website lugano-lis.ch an.',
      metaTitle: 'Jobs bei LIS Lugano Istituti Sociali | Offene Stellen',
      metaDescription: 'LIS Lugano: Altersheime und Krippen in Lugano, Pregassona, Viganello und Canobbio, Ausschreibungen, Löhne und Bewerbung als Grenzgänger.',
    },
    fr: {
      h1: 'Travailler à LIS — Lugano Istituti Sociali',
      tagline: 'Emplois LIS Lugano : établissements pour personnes âgées, crèches, cuisine et services. Concours, salaires et candidature.',
      paragraphs: [
        "Lugano Istituti Sociali (LIS) est l'entité autonome par laquelle la Ville de Lugano gère des établissements pour personnes âgées et des crèches. Elle relève du droit communal : le Conseil communal a approuvé sa création le 26 juin 2018 et elle est active depuis le 1er janvier 2020. Elle gère aussi Casa Primavera, une institution pour mineurs, et le centre de jour thérapeutique. En septembre 2025, elle indiquait 724 collaborateurs, 64 apprentis et 24 stagiaires.",
        "En décembre 2026, les établissements pour personnes âgées sont au nombre de 7, avec environ 700 lits. À Lugano, il y a Casa Serena, le Centro La Piazzetta et la Residenza Gemmo, dans le quartier de Besso, avec 120 lits. À Pregassona se trouve le Centro Polis, qui est aussi le siège : il a 114 lits, dont 10 de soins palliatifs, et une unité pour les personnes atteintes de troubles cognitifs. À Viganello, il y a la Residenza alla Meridiana, à Colla le Centro l'Orizzonte. La Residenza al Roccolo, à Canobbio, s'est ajoutée en février 2025 avec 80 places. Les crèches sont au nombre de 4, avec 111 places : Baroffio, Molino Nuovo, Ronchetto et Polis.",
        "On entre à LIS par un concours public. Les secteurs sont la santé, l'éducation, l'administration, l'hôtellerie et la technique. Les concours paraissent au tableau d'affichage officiel, dans la Feuille officielle (Foglio ufficiale), sur le site de LIS et dans les quotidiens. Celui de 2026 pour les infirmiers valait toute l'année, même sans poste à pourvoir tout de suite. La direction décide, et le conseil d'administration ratifie.",
        "Les règles du travail sont dans le ROCIS, le règlement du personnel de LIS, du 29 novembre 2021. La première année d'emploi est une année d'essai. À qualifications égales, le domicile à Lugano peut compter comme préférence : si vous habitez en Italie, mieux vaut le savoir avant de postuler. La semaine de travail est de 40 heures (donnée 2025).",
      ],
      sectionHeadings: {
        locations: 'Sites LIS',
        benefits: 'Pourquoi travailler à LIS',
        openRoles: 'Postes ouverts aujourd\'hui',
        howToApply: 'Comment postuler à LIS',
        faq: 'Questions fréquentes',
        about: 'À propos de LIS',
      },
      howToApply: "La candidature se fait uniquement en ligne, sur le portail lavoraconnoi.lugano-lis.ch. Pour le concours 2026 des infirmiers, il fallait une lettre, un CV, une photo, des certificats, un questionnaire de santé et une autodéclaration ; l'extrait du casier judiciaire n'était demandé que plus tard. Si votre diplôme de santé est étranger, c'est à vous d'en demander la reconnaissance à la Croix-Rouge suisse. Les Suisses et les étrangers avec un permis de travail peuvent postuler, y compris les citoyens de l'UE. Pour travailler comme frontalier, il faut le permis G, que l'employeur demande.",
      benefits: [
        { title: 'Salaires indiqués dans les concours', desc: "Le concours 2026 des infirmiers indiquait de CHF 77'526 à 102'575 par an." },
        { title: 'Treizième salaire', desc: 'Le règlement de 2021 prévoit 13 salaires mensuels.' },
        { title: 'Vacances', desc: "Selon le règlement de 2021, 25 jours jusqu'à 20 ans, 20 jours entre 21 et 47 ans, 25 entre 48 et 54 ans, 30 dès 55 ans." },
        { title: 'Maternité et paternité', desc: 'En 2025, LIS indiquait 18 semaines de congé maternité et 20 jours ouvrables de congé paternité.' },
        { title: 'Crèche à tarif réduit', desc: 'En décembre 2026, LIS indique un tarif réduit dans ses crèches pour les enfants du personnel de 0 à 3 ans.' },
        { title: 'Cours internes', desc: 'La formation continue passe par le centre de compétences en formation de LIS.' },
        { title: 'Temps partiel', desc: 'LIS propose des contrats à temps partiel pour concilier travail et famille.' },
      ],
      faqs: [
        { q: 'Un frontalier peut-il postuler à LIS ?', a: "Oui, avec le permis G, que l'employeur demande. Le règlement de LIS précise toutefois qu'à qualifications égales, le domicile à Lugano peut être un critère de préférence." },
        { q: 'Quels sont les salaires à LIS ?', a: "Ils suivent les classes du ROCIS, le règlement du personnel : dans le concours 2026, les infirmiers étaient dans les classes 13-15. À titre de comparaison, dans l'enquête 2024 de l'Office fédéral de la statistique, la médiane brute mensuelle à plein temps au Tessin pour l'hébergement médico-social est de CHF 5'893, un douzième du treizième salaire compris. C'est un chiffre de branche, pas celui de LIS." },
        { q: 'Quelles structures LIS gère-t-il ?', a: 'En décembre 2026, 7 établissements pour personnes âgées, 4 crèches, Casa Primavera et le centre de jour thérapeutique. Les établissements sont à Lugano, Besso, Pregassona, Viganello, Colla et Canobbio.' },
        { q: 'Comment fonctionnent les concours LIS ?', a: "Chaque concours a un délai et une liste de documents. On s'inscrit uniquement en ligne. Certains concours valent toute l'année, comme celui de 2026 pour les infirmiers." },
        { q: 'LIS propose-t-il des apprentissages et des stages ?', a: "Oui. En 2026, LIS cherchait des apprentis assistants en soins (OSS), aides en soins, assistants socio-éducatifs pour l'enfance, ainsi qu'en cuisine et en économie domestique ; le délai était le 5 avril. Il y a aussi des stages d'orientation, des stages avant la formation et des stages de formation, également avec la SUPSI et la SSPSS." },
        { q: 'Qui reconnaît un diplôme de santé italien ?', a: "Pour les infirmiers, les assistants en soins, les physiothérapeutes et les ergothérapeutes, c'est la Croix-Rouge suisse qui décide. La demande est faite par la personne concernée." },
      ],
      locationsIntro: "Les sites sont dans les quartiers de Lugano, à Colla et à Canobbio. L'administration est au Centro Polis, à Pregassona.",
      emptyStateNote: "Nous n'avons pas d'annonce LIS en ce moment. Consultez les concours ouverts sur le site officiel lugano-lis.ch.",
      metaTitle: 'Emplois LIS Lugano Istituti Sociali | Postes ouverts',
      metaDescription: 'LIS Lugano : établissements pour aînés et crèches à Lugano, Pregassona, Viganello et Canobbio, concours, salaires et candidature frontalière.',
    },
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// Manor AG — Swiss department-store chain
// Sources: https://careers.manor.ch, https://www.manor.ch (verified 2026-12-29)
// ─────────────────────────────────────────────────────────────────────────────

const MANOR: EmployerBrand = {
  brandKey: 'manor-ag',
  aliases: ['manor'],
  name: 'Manor AG',
  shortName: 'Manor',
  fullName: 'Manor AG',
  website: 'https://www.manor.ch',
  careersUrl: 'https://careers.manor.ch/it',
  locations: [
    'Sede centrale Basilea (BS)',
    'Ascona, Via Ferrera',
    'Bellinzona, Viale Stazione 5',
    'Biasca, Via Losanna 2',
    'Grancia (outlet), Via Cantonale 16',
    'Locarno, Piazza Grande 2',
    'Lugano, Salita Chiattone 10',
    'Vezia, Via San Gottardo 34',
    '56 grandi magazzini in Svizzera (dicembre 2026)',
  ],
  headquarters: {
    streetAddress: 'Rebgasse 34',
    postalCode: '4058',
    addressLocality: 'Basel',
    addressRegion: 'BS',
    addressCountry: 'CH',
  },
  sameAs: [
    'https://www.linkedin.com/company/manor-ag',
    'https://it.wikipedia.org/wiki/Manor_(azienda)',
  ],
  copy: {
    it: {
      h1: 'Lavorare in Manor — grandi magazzini e ristorazione in Ticino',
      tagline: 'Offerte di lavoro Manor in Ticino: vendita, Manor Food, ristoranti Manora, apprendistato. Salario minimo e come candidarsi.',
      paragraphs: [
        "Manor è una catena svizzera di grandi magazzini, nata a Lucerna nel 1902. Fa capo alla società Maus Frères di Ginevra. A dicembre 2026 indica in Svizzera 56 grandi magazzini, 21 supermercati Manor Food e 23 ristoranti Manora, con circa 6'800 collaboratori. Nel primo trimestre 2027 chiuderanno 3 grandi magazzini: Delémont, Sargans e Wohlen, nessuno in Ticino. La sede è a Basilea.",
        "A dicembre 2026 i punti vendita in Ticino sono 7: Ascona, Bellinzona, Biasca, Grancia (outlet), Locarno, Lugano e Vezia. Il supermercato Manor Food e il ristorante Manora ci sono solo a Lugano e a Vezia. Bellinzona, Biasca e Locarno hanno un Manora Fresh to Go. Nel Mendrisiotto Manor non c'è più: la chiusura di Balerna, come quella di Sant'Antonino, era annunciata per i primi mesi del 2025.",
        "In filiale si lavora nella vendita, nei supermercati Manor Food e nei ristoranti Manora. Manor cerca personale anche per la logistica. Le funzioni di sede sono a Basilea: acquisti, finanza, marketing, informatica, risorse umane e supply chain. C'è lavoro a tempo parziale, con orari flessibili.",
        "Un contratto collettivo svizzero per tutto il commercio al dettaglio non esiste. In Ticino c'è quello cantonale, obbligatorio fino al 30 giugno 2027 per il personale di vendita, tranne nelle aziende con un contratto equivalente. Prevede la tredicesima e il 50% in più per il lavoro di domenica e nei giorni festivi.",
      ],
      sectionHeadings: {
        locations: 'Sedi e filiali Manor in Ticino',
        benefits: 'Perché lavorare in Manor',
        openRoles: 'Posizioni aperte oggi',
        howToApply: 'Come candidarsi in Manor',
        faq: 'Domande frequenti',
        about: 'Chi è Manor',
      },
      howToApply: 'Ci si candida online sul portale careers.manor.ch, rispondendo a un posto pubblicato. Manor scrive che le candidature spontanee non vengono più accettate (dicembre 2026). Se non trovi il posto che cerchi, conviene ricontrollare il portale. Per lavorare da frontaliere serve il permesso G, che viene chiesto dal datore di lavoro.',
      benefits: [
        { title: 'Salario minimo', desc: "A dicembre 2026 Manor indica un minimo di CHF 4'200 per la Svizzera." },
        { title: 'Vacanze', desc: "Da 5 a 7 settimane all'anno (dicembre 2026)." },
        { title: 'Sconti per il personale', desc: 'A dicembre 2026: 10-25% sul non alimentare, 25% nei ristoranti Manora e 10% da Manor Food. Ci sono condizioni speciali anche per assicurazioni e tempo libero.' },
        { title: 'Congedo paternità', desc: '3 settimane pagate (dicembre 2026).' },
        { title: 'Bonus fedeltà', desc: 'Arriva ogni 5 anni di servizio (dicembre 2026).' },
        { title: 'Periodo sabbatico', desc: 'Dopo almeno 3 anni in azienda si può chiedere una pausa da 1 a 6 mesi e tornare alla propria funzione (dicembre 2026).' },
        { title: 'Condizioni per gli apprendisti', desc: 'A dicembre 2026: 6 settimane di vacanza, tredicesima, tasse e materiale scolastico pagati e CHF 400 per il computer.' },
      ],
      faqs: [
        { q: 'Si può lavorare in Manor da frontaliere?', a: 'Sì, con il permesso G. Chi abita in Italia e lavora in un negozio ticinese ne ha bisogno, e lo chiede il datore di lavoro. Non abbiamo trovato un dato ufficiale di Manor su quanti frontalieri impiega.' },
        { q: 'Quanto paga Manor in Svizzera?', a: "Il salario minimo indicato da Manor è in questa pagina, tra i vantaggi. Come confronto, nella rilevazione UST 2024 la mediana lorda mensile a tempo pieno in Ticino per il commercio al dettaglio è di CHF 4'736, con un dodicesimo della tredicesima. È un dato di settore, non di Manor." },
        { q: 'Dove sono i negozi Manor in Ticino?', a: "Ad Ascona, Bellinzona, Biasca, Grancia, Locarno, Lugano e Vezia (dicembre 2026). A Mendrisio, Balerna e Sant'Antonino non ce ne sono." },
        { q: 'Manor offre apprendistati?', a: 'Sì. A dicembre 2026 propone il commercio al dettaglio e la logistica, sia con AFC sia con CFP, più polydesigner 3D AFC e mediamatico AFC.' },
        { q: 'Si può mandare una candidatura spontanea a Manor?', a: 'No, Manor non le accetta più. Si risponde solo ai posti pubblicati sul portale careers.manor.ch.' },
        { q: 'Che contratto vale per chi lavora nella vendita in Ticino?', a: 'Il contratto collettivo cantonale del commercio al dettaglio, obbligatorio fino al 30 giugno 2027. Fanno eccezione le aziende con un contratto equivalente: chiedi al colloquio quale si applica al tuo posto.' },
      ],
      locationsIntro: "Questi sono i 7 punti vendita ticinesi a dicembre 2026. Il più vicino al Mendrisiotto è l'outlet di Grancia.",
      emptyStateNote: 'Ora non abbiamo annunci Manor in archivio per il Ticino. Controlla i posti aperti sul portale ufficiale careers.manor.ch.',
      metaTitle: 'Lavorare in Manor | Offerte di lavoro Ticino',
      metaDescription: 'Manor in Ticino: i 7 punti vendita, salario minimo, vacanze, sconti, apprendistato e come candidarsi da frontaliere sul portale ufficiale.',
    },
    en: {
      h1: 'Careers at Manor — department stores and restaurants in Ticino',
      tagline: 'Manor jobs in Ticino: sales, Manor Food, Manora restaurants, apprenticeships. Minimum pay and how to apply.',
      paragraphs: [
        'Manor is a Swiss department-store chain founded in Lucerne in 1902. It belongs to the Geneva company Maus Frères. As of December 2026 it reports 56 department stores, 21 Manor Food supermarkets and 23 Manora restaurants in Switzerland, with about 6,800 employees. In the first quarter of 2027, 3 department stores will close: Delémont, Sargans and Wohlen, none of them in Ticino. The head office is in Basel.',
        "As of December 2026 there are 7 stores in Ticino: Ascona, Bellinzona, Biasca, Grancia (outlet), Locarno, Lugano and Vezia. Only Lugano and Vezia have the Manor Food supermarket and the Manora restaurant. Bellinzona, Biasca and Locarno have a Manora Fresh to Go. Manor is no longer in the Mendrisio area: the closure of Balerna, like that of Sant'Antonino, had been announced for the first months of 2025.",
        'In the stores the work is in sales, in the Manor Food supermarkets and in the Manora restaurants. Manor also looks for logistics staff. The head-office functions are in Basel: purchasing, finance, marketing, IT, human resources and supply chain. Part-time work is available, with flexible hours.',
        'There is no Swiss collective agreement covering all retail. Ticino has a cantonal one, mandatory until 30 June 2027 for sales staff, except in companies with an equivalent agreement. It provides for a thirteenth monthly salary and 50% extra for work on Sundays and public holidays.',
      ],
      sectionHeadings: {
        locations: 'Manor sites and stores in Ticino',
        benefits: 'Why work at Manor',
        openRoles: 'Open positions today',
        howToApply: 'How to apply at Manor',
        faq: 'Frequently asked questions',
        about: 'About Manor',
      },
      howToApply: 'You apply online on the careers.manor.ch portal, in reply to a published job. Manor states that speculative applications are no longer accepted (December 2026). If you do not find the job you want, it is worth checking the portal again. To work as a cross-border commuter you need a G permit, which the employer applies for.',
      benefits: [
        { title: 'Minimum pay', desc: 'As of December 2026 Manor states a minimum of CHF 4,200 for Switzerland.' },
        { title: 'Holidays', desc: 'From 5 to 7 weeks a year (December 2026).' },
        { title: 'Staff discounts', desc: 'As of December 2026: 10-25% on non-food, 25% in Manora restaurants and 10% at Manor Food. There are also special terms for insurance and leisure.' },
        { title: 'Paternity leave', desc: '3 paid weeks (December 2026).' },
        { title: 'Loyalty bonus', desc: 'It comes every 5 years of service (December 2026).' },
        { title: 'Sabbatical', desc: 'After at least 3 years with the company you can ask for a break of 1 to 6 months and return to your job (December 2026).' },
        { title: 'Terms for apprentices', desc: 'As of December 2026: 6 weeks of holiday, a thirteenth salary, school fees and materials paid, and CHF 400 towards a computer.' },
      ],
      faqs: [
        { q: 'Can I work at Manor as a cross-border commuter?', a: 'Yes, with a G permit. If you live in Italy and work in a Ticino store you need one, and the employer applies for it. We found no official Manor figure on how many cross-border workers it employs.' },
        { q: 'What does Manor pay in Switzerland?', a: 'The minimum pay stated by Manor is on this page, among the benefits. For comparison, in the 2024 Federal Statistical Office survey the full-time gross monthly median in Ticino for retail is CHF 4,736, including one twelfth of the thirteenth salary. It is a sector figure, not a Manor one.' },
        { q: 'Where are the Manor stores in Ticino?', a: "In Ascona, Bellinzona, Biasca, Grancia, Locarno, Lugano and Vezia (December 2026). There are none in Mendrisio, Balerna or Sant'Antonino." },
        { q: 'Does Manor offer apprenticeships?', a: 'Yes. As of December 2026 it offers retail and logistics, both with an EFZ diploma and with an EBA certificate, plus 3D polydesigner EFZ and mediamatics specialist EFZ.' },
        { q: 'Can I send Manor a speculative application?', a: 'No, Manor no longer accepts them. You can only reply to jobs published on the careers.manor.ch portal.' },
        { q: 'Which agreement covers sales staff in Ticino?', a: 'The cantonal collective agreement for retail, mandatory until 30 June 2027. Companies with an equivalent agreement are exempt: ask at the interview which one applies to your job.' },
      ],
      locationsIntro: 'These are the 7 Ticino stores as of December 2026. The one closest to the Mendrisio area is the Grancia outlet.',
      emptyStateNote: 'We have no Manor ads for Ticino on file right now. Check the open jobs on the official portal careers.manor.ch.',
      metaTitle: 'Jobs at Manor | Open roles in Canton Ticino',
      metaDescription: 'Manor in Ticino: the 7 stores, minimum pay, holidays, discounts, apprenticeships and how to apply as a cross-border worker on the official portal.',
    },
    de: {
      h1: 'Arbeiten bei Manor — Warenhäuser und Restaurants im Tessin',
      tagline: 'Manor-Stellen im Tessin: Verkauf, Manor Food, Manora-Restaurants, Lehrstellen. Mindestlohn und Bewerbung.',
      paragraphs: [
        "Manor ist eine Schweizer Warenhauskette, die 1902 in Luzern gegründet wurde. Sie gehört zur Genfer Gesellschaft Maus Frères. Im Dezember 2026 nennt sie für die Schweiz 56 Warenhäuser, 21 Supermärkte Manor Food und 23 Manora-Restaurants mit rund 6'800 Mitarbeitenden. Im ersten Quartal 2027 schliessen 3 Warenhäuser: Delémont, Sargans und Wohlen, keines davon im Tessin. Der Hauptsitz ist in Basel.",
        "Im Dezember 2026 gibt es im Tessin 7 Verkaufsstellen: Ascona, Bellinzona, Biasca, Grancia (Outlet), Locarno, Lugano und Vezia. Den Supermarkt Manor Food und das Restaurant Manora gibt es nur in Lugano und Vezia. Bellinzona, Biasca und Locarno haben ein Manora Fresh to Go. Im Mendrisiotto ist Manor nicht mehr vertreten: Die Schliessung von Balerna war wie jene von Sant'Antonino für die ersten Monate 2025 angekündigt.",
        'In den Filialen arbeitet man im Verkauf, in den Supermärkten Manor Food und in den Manora-Restaurants. Manor sucht auch Personal für die Logistik. Die Funktionen am Hauptsitz sind in Basel: Einkauf, Finanzen, Marketing, Informatik, Personalwesen und Supply Chain. Teilzeit und flexible Arbeitszeiten sind möglich.',
        'Einen Schweizer Gesamtarbeitsvertrag (GAV) für den ganzen Detailhandel gibt es nicht. Im Tessin gilt der kantonale GAV, bis zum 30. Juni 2027 verbindlich für das Verkaufspersonal, ausser in Unternehmen mit einem gleichwertigen Vertrag. Er sieht den Dreizehnten und 50% Zuschlag für Arbeit an Sonn- und Feiertagen vor.',
      ],
      sectionHeadings: {
        locations: 'Manor-Standorte und Filialen im Tessin',
        benefits: 'Warum bei Manor arbeiten',
        openRoles: 'Offene Stellen heute',
        howToApply: 'Bewerbung bei Manor',
        faq: 'Häufige Fragen',
        about: 'Über Manor',
      },
      howToApply: 'Die Bewerbung läuft online über das Portal careers.manor.ch, auf eine publizierte Stelle. Manor schreibt, dass Spontanbewerbungen nicht mehr angenommen werden (Dezember 2026). Finden Sie die gesuchte Stelle nicht, lohnt es sich, später wieder nachzusehen. Für die Arbeit als Grenzgängerin oder Grenzgänger braucht es die Bewilligung G, die der Arbeitgeber beantragt.',
      benefits: [
        { title: 'Mindestlohn', desc: "Im Dezember 2026 nennt Manor für die Schweiz ein Minimum von CHF 4'200." },
        { title: 'Ferien', desc: '5 bis 7 Wochen pro Jahr (Dezember 2026).' },
        { title: 'Personalrabatte', desc: 'Im Dezember 2026: 10-25% auf Non-Food, 25% in den Manora-Restaurants und 10% bei Manor Food. Dazu kommen Sonderkonditionen bei Versicherungen und Freizeitangeboten.' },
        { title: 'Vaterschaftsurlaub', desc: '3 bezahlte Wochen (Dezember 2026).' },
        { title: 'Treueprämie', desc: 'Es gibt sie alle 5 Dienstjahre (Dezember 2026).' },
        { title: 'Sabbatical', desc: 'Nach mindestens 3 Jahren im Unternehmen kann man eine Pause von 1 bis 6 Monaten beantragen und in die eigene Funktion zurückkehren (Dezember 2026).' },
        { title: 'Bedingungen für Lernende', desc: 'Im Dezember 2026: 6 Wochen Ferien, Dreizehnter, bezahlte Schulgebühren und Schulmaterialien sowie CHF 400 für den Computer.' },
      ],
      faqs: [
        { q: 'Kann man als Grenzgänger bei Manor arbeiten?', a: 'Ja, mit der Bewilligung G. Wer in Italien wohnt und in einer Tessiner Filiale arbeitet, braucht sie, und der Arbeitgeber beantragt sie. Eine offizielle Zahl von Manor zu den Grenzgängerinnen und Grenzgängern haben wir nicht gefunden.' },
        { q: 'Wie hoch sind die Manor-Löhne in der Schweiz?', a: "Der von Manor genannte Mindestlohn steht auf dieser Seite bei den Vorteilen. Zum Vergleich: In der Erhebung 2024 des Bundesamts für Statistik beträgt der Bruttomedian pro Monat bei Vollzeit im Tessin für den Detailhandel CHF 4'736, inklusive eines Zwölftels des Dreizehnten. Das ist ein Branchenwert, keine Zahl von Manor." },
        { q: 'Wo sind die Manor-Filialen im Tessin?', a: "In Ascona, Bellinzona, Biasca, Grancia, Locarno, Lugano und Vezia (Dezember 2026). In Mendrisio, Balerna und Sant'Antonino gibt es keine." },
        { q: 'Bietet Manor Lehrstellen an?', a: 'Ja. Im Dezember 2026 sind es Detailhandel und Logistik, beide mit EFZ oder EBA, dazu Polydesigner 3D EFZ und Mediamatik EFZ.' },
        { q: 'Kann ich Manor eine Spontanbewerbung schicken?', a: 'Nein, Manor nimmt keine mehr an. Man bewirbt sich nur auf Stellen, die auf dem Portal careers.manor.ch publiziert sind.' },
        { q: 'Welcher Vertrag gilt für das Verkaufspersonal im Tessin?', a: 'Der kantonale GAV des Detailhandels, verbindlich bis zum 30. Juni 2027. Ausgenommen sind Unternehmen mit einem gleichwertigen Vertrag: Fragen Sie im Gespräch, welcher für Ihre Stelle gilt.' },
      ],
      locationsIntro: 'Das sind die 7 Tessiner Verkaufsstellen im Dezember 2026. Am nächsten beim Mendrisiotto liegt das Outlet in Grancia.',
      emptyStateNote: 'Zurzeit haben wir keine Manor-Inserate für das Tessin im Archiv. Schauen Sie die offenen Stellen auf dem offiziellen Portal careers.manor.ch an.',
      metaTitle: 'Jobs bei Manor | Offene Stellen Kanton Tessin',
      metaDescription: 'Manor im Tessin: die 7 Verkaufsstellen, Mindestlohn, Ferien, Rabatte, Lehrstellen und Bewerbung als Grenzgänger auf dem offiziellen Portal.',
    },
    fr: {
      h1: 'Travailler chez Manor — grands magasins et restaurants au Tessin',
      tagline: 'Emplois Manor au Tessin : vente, Manor Food, restaurants Manora, apprentissage. Salaire minimum et candidature.',
      paragraphs: [
        "Manor est une chaîne suisse de grands magasins, fondée à Lucerne en 1902. Elle appartient à la société genevoise Maus Frères. En décembre 2026, elle indique en Suisse 56 grands magasins, 21 supermarchés Manor Food et 23 restaurants Manora, avec environ 6'800 collaborateurs. Au premier trimestre 2027, 3 grands magasins fermeront : Delémont, Sargans et Wohlen, aucun au Tessin. Le siège est à Bâle.",
        "En décembre 2026, il y a 7 points de vente au Tessin : Ascona, Bellinzone, Biasca, Grancia (outlet), Locarno, Lugano et Vezia. Le supermarché Manor Food et le restaurant Manora n'existent qu'à Lugano et à Vezia. Bellinzone, Biasca et Locarno ont un Manora Fresh to Go. Manor n'est plus présent dans le Mendrisiotto : la fermeture de Balerna, comme celle de Sant'Antonino, était annoncée pour les premiers mois de 2025.",
        'En magasin, on travaille à la vente, dans les supermarchés Manor Food et dans les restaurants Manora. Manor cherche aussi du personnel de logistique. Les fonctions du siège sont à Bâle : achats, finance, marketing, informatique, ressources humaines et supply chain. Le temps partiel est possible, avec des horaires flexibles.',
        "Il n'existe pas de convention collective (CCT) suisse pour l'ensemble du commerce de détail. Le Tessin a une CCT cantonale, obligatoire jusqu'au 30 juin 2027 pour le personnel de vente, sauf dans les entreprises qui ont une convention équivalente. Elle prévoit le treizième salaire et 50 % de plus pour le travail du dimanche et des jours fériés.",
      ],
      sectionHeadings: {
        locations: 'Sites et magasins Manor au Tessin',
        benefits: 'Pourquoi travailler chez Manor',
        openRoles: 'Postes ouverts aujourd\'hui',
        howToApply: 'Comment postuler chez Manor',
        faq: 'Questions fréquentes',
        about: 'À propos de Manor',
      },
      howToApply: "La candidature se fait en ligne sur le portail careers.manor.ch, en réponse à un poste publié. Manor écrit que les candidatures spontanées ne sont plus acceptées (décembre 2026). Si vous ne trouvez pas le poste souhaité, mieux vaut revenir voir le portail plus tard. Pour travailler comme frontalier, il faut le permis G, que l'employeur demande.",
      benefits: [
        { title: 'Salaire minimum', desc: "En décembre 2026, Manor indique un minimum de CHF 4'200 pour la Suisse." },
        { title: 'Vacances', desc: 'De 5 à 7 semaines par an (décembre 2026).' },
        { title: 'Rabais pour le personnel', desc: 'En décembre 2026 : 10-25 % sur le non-alimentaire, 25 % dans les restaurants Manora et 10 % chez Manor Food. Il y a aussi des conditions spéciales pour les assurances et les loisirs.' },
        { title: 'Congé paternité', desc: '3 semaines payées (décembre 2026).' },
        { title: 'Prime de fidélité', desc: 'Elle est versée tous les 5 ans de service (décembre 2026).' },
        { title: 'Congé sabbatique', desc: "Après au moins 3 ans dans l'entreprise, on peut demander une pause de 1 à 6 mois et retrouver sa fonction (décembre 2026)." },
        { title: 'Conditions pour les apprentis', desc: "En décembre 2026 : 6 semaines de vacances, treizième salaire, frais et matériel scolaires payés et CHF 400 pour l'ordinateur." },
      ],
      faqs: [
        { q: 'Peut-on travailler chez Manor comme frontalier ?', a: "Oui, avec le permis G. Une personne qui habite en Italie et travaille dans un magasin tessinois en a besoin, et c'est l'employeur qui le demande. Nous n'avons pas trouvé de chiffre officiel de Manor sur le nombre de frontaliers." },
        { q: 'Quels salaires paie Manor en Suisse ?', a: "Le salaire minimum indiqué par Manor figure sur cette page, parmi les avantages. À titre de comparaison, dans l'enquête 2024 de l'Office fédéral de la statistique, la médiane brute mensuelle à plein temps au Tessin pour le commerce de détail est de CHF 4'736, un douzième du treizième salaire compris. C'est un chiffre de branche, pas celui de Manor." },
        { q: 'Où sont les magasins Manor au Tessin ?', a: "À Ascona, Bellinzone, Biasca, Grancia, Locarno, Lugano et Vezia (décembre 2026). Il n'y en a pas à Mendrisio, Balerna et Sant'Antonino." },
        { q: 'Manor propose-t-il des apprentissages ?', a: 'Oui. En décembre 2026, il propose le commerce de détail et la logistique, avec CFC ou AFP, ainsi que polydesigner 3D CFC et médiamaticien CFC.' },
        { q: 'Peut-on envoyer une candidature spontanée à Manor ?', a: "Non, Manor n'en accepte plus. On répond uniquement aux postes publiés sur le portail careers.manor.ch." },
        { q: 'Quelle convention vaut pour la vente au Tessin ?', a: "La CCT cantonale du commerce de détail, obligatoire jusqu'au 30 juin 2027. Les entreprises qui ont une convention équivalente font exception : demandez à l'entretien laquelle s'applique à votre poste." },
      ],
      locationsIntro: "Voici les 7 points de vente tessinois en décembre 2026. Le plus proche du Mendrisiotto est l'outlet de Grancia.",
      emptyStateNote: "Nous n'avons pas d'annonce Manor pour le Tessin en ce moment. Consultez les postes ouverts sur le portail officiel careers.manor.ch.",
      metaTitle: 'Emplois Manor | Postes ouverts Canton du Tessin',
      metaDescription: 'Manor au Tessin : les 7 points de vente, salaire minimum, vacances, rabais, apprentissage et candidature de frontalier sur le portail officiel.',
    },
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// MEDACTA — Medacta International SA (B.4)
// Castel San Pietro and Rancate. Orthopedic medical devices; the parent company
// is listed on the SIX Swiss Exchange. Sources: annual report 2025,
// https://www.medacta.com/IT/careers (verified 2026-12-29).
// ─────────────────────────────────────────────────────────────────────────────
const MEDACTA: EmployerBrand = {
  brandKey: 'medacta-international-sa',
  name: 'Medacta International SA',
  shortName: 'Medacta',
  fullName: 'Medacta International SA',
  website: 'https://www.medacta.com',
  careersUrl: 'https://www.medacta.com/IT/careers',
  locations: [
    'Sede centrale e produzione, Castel San Pietro (TI)',
    'Sede e produzione, Rancate (TI)',
    'Società del gruppo in 14 Paesi (fine 2025)',
  ],
  headquarters: {
    streetAddress: 'Strada Regina 34',
    postalCode: '6874',
    addressLocality: 'Castel San Pietro',
    addressRegion: 'TI',
    addressCountry: 'CH',
  },
  sameAs: [
    'https://www.linkedin.com/company/medacta-international-sa',
    'https://it.wikipedia.org/wiki/Medacta',
    'https://www.six-group.com/en/market-data/shares/share-explorer/share-details.CH0468525222CHF4.html',
  ],
  copy: {
    it: {
      h1: 'Lavorare in Medacta — medical device e ortopedia in Ticino',
      tagline: 'Lavoro in Medacta a Castel San Pietro e Rancate: produzione, qualità, ricerca e sviluppo. Vantaggi e come candidarsi da frontaliere.',
      paragraphs: [
        "Medacta produce protesi per anca, ginocchio, spalla e colonna vertebrale. È nata nel 1999. La società madre, Medacta Group, è quotata alla borsa svizzera SIX dal 2019 con il simbolo MOVE. A fine 2025 il gruppo aveva 2'165 dipendenti nel mondo, contro i 1'907 di un anno prima. Di questi, 1'085 lavoravano in Ticino, tra Castel San Pietro e Rancate. A metà 2026 il gruppo era arrivato a 2'273 dipendenti.",
        "Le sedi in Ticino sono 2 e si produce in entrambe: Castel San Pietro, dove c'è la sede centrale, e Rancate, nel comune di Mendrisio. Negli annunci di ottobre e novembre 2026 la ricerca e sviluppo, il software, il marketing e la comunicazione erano soprattutto a Rancate. La produzione e la qualità erano soprattutto a Castel San Pietro. Nel 2025 sono stati inaugurati nuovi edifici in tutte e due le sedi, con nuove mense. Il gruppo ha società in 14 Paesi, Svizzera compresa; altrove vende tramite distributori.",
        "I profili cercati nell'autunno 2026 erano operatori su macchine CNC, tecnici della qualità, addetti alla camera bianca, sviluppatori di software e robotica, progettisti, pianificatori e contabili. In azienda si usa anche la stampa 3D. Tra i prodotti ci sono NextAR, la piattaforma di realtà aumentata per la chirurgia, e le guide su misura MyKnee, MyHip, MyShoulder e MySpine.",
        "Medacta forma anche i chirurghi che usano i suoi prodotti. Lo fa con il M.O.R.E. Institute, attivo dal 2004: nel 2025 ha seguito oltre 3'400 chirurghi in tutto il mondo. Per i dipendenti c'è invece la Medacta Academy, con corsi tecnici, di lingua e di leadership.",
      ],
      sectionHeadings: {
        locations: 'Sedi Medacta in Ticino',
        benefits: 'Perché lavorare in Medacta',
        openRoles: 'Posizioni aperte oggi',
        howToApply: 'Come candidarsi in Medacta',
        faq: 'Domande frequenti',
        about: 'Chi è Medacta',
      },
      howToApply: 'Ci si candida online dalla pagina «Careers» del sito medacta.com, scegliendo un annuncio. Guarda bene la sede: Castel San Pietro e Rancate sono 2 luoghi diversi. Per lavorare da frontaliere serve il permesso G, che viene chiesto dal datore di lavoro. Nel rapporto 2025 Medacta cita le pratiche per i permessi di lavoro degli stranieri tra i servizi per chi lavora in Ticino.',
      benefits: [
        { title: 'Bonus aziendale', desc: 'Nel 2025 in sede è partito un bonus per tutti i dipendenti, legato ai risultati finanziari del gruppo.' },
        { title: 'Corsi interni', desc: 'Nel 2025, nel gruppo, chi ha seguito almeno un corso ha fatto in media quasi 28 ore di formazione.' },
        { title: 'Maternità e paternità', desc: 'I congedi sono pagati al 100%, oltre il minimo di legge (rapporto 2025).' },
        { title: 'Mezzi pubblici e auto condivisa', desc: "Medacta paga il 50% dell'abbonamento ai mezzi pubblici (2025) e dal 2014 organizza il carpooling tra dipendenti. Nel 2025 ha avviato in prova una navetta gratuita tra la stazione di Mendrisio e Rancate." },
        { title: 'Scuola per i figli', desc: 'I figli dei dipendenti hanno la precedenza e condizioni speciali a My School Ticino, la scuola aziendale da 0 a 10 anni (rapporto 2025).' },
        { title: 'Mensa', desc: 'Nel 2025 sono state aperte nuove mense a Castel San Pietro e a Rancate.' },
        { title: 'Previdenza integrativa', desc: "Tra i vantaggi per chi lavora in Ticino c'è una cassa pensione integrativa (rapporto 2025)." },
      ],
      faqs: [
        { q: 'Si può lavorare in Medacta da frontaliere?', a: 'Sì, con il permesso G. Chi abita in Italia e lavora a Castel San Pietro o a Rancate ne ha bisogno, e lo chiede il datore di lavoro. Non abbiamo trovato un dato ufficiale di Medacta su quanti frontalieri impiega.' },
        { q: 'Quanto paga Medacta in Svizzera?', a: "Non abbiamo trovato una fonte pubblica sugli stipendi di Medacta. Come confronto, nella rilevazione UST 2024 la mediana lorda mensile a tempo pieno in Ticino per l'insieme dell'economia è di CHF 5'708, con un dodicesimo della tredicesima. È un dato cantonale, non di Medacta." },
        { q: 'Dove si lavora in Medacta in Ticino?', a: "A Castel San Pietro e a Rancate. A fine 2025 nelle due sedi c'erano 1'085 dipendenti." },
        { q: 'Che tipo di contratti offre Medacta?', a: "Quasi tutti a tempo indeterminato: 2'118 dipendenti del gruppo su 2'165 a fine 2025. A tempo pieno erano 2'079." },
        { q: 'Si può fare la tesi in Medacta?', a: 'Sì, nel 2026 Medacta ha pubblicato un annuncio per una tesi in ricerca e sviluppo a Rancate. Le tesi compaiono tra gli annunci di lavoro.' },
        { q: "C'è una navetta per andare al lavoro?", a: "Nel 2025 Medacta ne ha avviata una in prova, gratuita, tra la stazione di Mendrisio e la sede di Rancate, all'inizio e alla fine della giornata. Non serve Castel San Pietro. Prima di contarci, chiedi se è ancora attiva." },
      ],
      locationsIntro: "Medacta ha 2 sedi in Ticino, tutte e due con la produzione. L'annuncio indica in quale si lavora.",
      emptyStateNote: 'Ora non abbiamo annunci Medacta in archivio. Controlla i posti aperti nella pagina «Careers» del sito medacta.com.',
      metaTitle: 'Lavorare in Medacta | Posizioni aperte Ticino',
      metaDescription: 'Medacta a Castel San Pietro e Rancate: lavoro in produzione, qualità, ricerca e sviluppo, vantaggi e come candidarsi da frontaliere.',
    },
    en: {
      h1: 'Careers at Medacta — orthopedic medical devices in Ticino',
      tagline: 'Medacta jobs in Castel San Pietro and Rancate: manufacturing, quality, research and development. Benefits and how to apply.',
      paragraphs: [
        'Medacta makes hip, knee, shoulder and spine implants. It was founded in 1999. The parent company, Medacta Group, has been listed on the Swiss stock exchange SIX since 2019 under the symbol MOVE. At the end of 2025 the group had 2,165 employees worldwide, up from 1,907 a year earlier. Of these, 1,085 worked in Ticino, in Castel San Pietro and Rancate. By mid-2026 the group had reached 2,273 employees.',
        'There are 2 sites in Ticino and both have production: Castel San Pietro, home of the head office, and Rancate, in the municipality of Mendrisio. In the job ads of October and November 2026, research and development, software, marketing and communication were mostly in Rancate. Production and quality were mostly in Castel San Pietro. In 2025 new buildings were opened at both sites, with new canteens. The group has companies in 14 countries, Switzerland included; elsewhere it sells through distributors.',
        'The profiles wanted in autumn 2026 were CNC machine operators, quality technicians, cleanroom staff, software and robotics developers, design engineers, planners and accountants. The company also uses 3D printing. Its products include NextAR, the augmented-reality platform for surgery, and the patient-matched guides MyKnee, MyHip, MyShoulder and MySpine.',
        'Medacta also trains the surgeons who use its products. It does so through the M.O.R.E. Institute, active since 2004: in 2025 it trained more than 3,400 surgeons worldwide. Employees have the Medacta Academy, with technical, language and leadership courses.',
      ],
      sectionHeadings: {
        locations: 'Medacta sites in Canton Ticino',
        benefits: 'Why work at Medacta',
        openRoles: 'Open positions today',
        howToApply: 'How to apply at Medacta',
        faq: 'Frequently asked questions',
        about: 'About Medacta',
      },
      howToApply: 'You apply online from the "Careers" page of medacta.com by choosing a job ad. Look closely at the workplace: Castel San Pietro and Rancate are 2 different places. To work as a cross-border commuter you need a G permit, which the employer applies for. In its 2025 report Medacta lists work permits for foreign staff among its services for people working in Ticino.',
      benefits: [
        { title: 'Company bonus', desc: "In 2025 a bonus for all head-office employees was launched, linked to the group's financial results." },
        { title: 'In-house courses', desc: 'In 2025, across the group, employees who took at least one course did almost 28 hours of training on average.' },
        { title: 'Maternity and paternity', desc: 'Leave is paid at 100%, above the legal minimum (2025 report).' },
        { title: 'Public transport and carpooling', desc: 'Medacta pays 50% of the public transport pass (2025) and has run employee carpooling since 2014. In 2025 it started a trial of a free shuttle between Mendrisio station and Rancate.' },
        { title: 'School for children', desc: "Employees' children get priority and special terms at My School Ticino, the company school for ages 0 to 10 (2025 report)." },
        { title: 'Canteen', desc: 'In 2025 new canteens opened in Castel San Pietro and Rancate.' },
        { title: 'Supplementary pension', desc: 'Benefits for people working in Ticino include a supplementary pension fund (2025 report).' },
      ],
      faqs: [
        { q: 'Can I work at Medacta as a cross-border commuter?', a: 'Yes, with a G permit. If you live in Italy and work in Castel San Pietro or Rancate you need one, and the employer applies for it. We found no official Medacta figure on how many cross-border workers it employs.' },
        { q: 'What does Medacta pay in Switzerland?', a: 'We found no public source on Medacta salaries. For comparison, in the 2024 Federal Statistical Office survey the full-time gross monthly median in Ticino for the whole economy is CHF 5,708, including one twelfth of the thirteenth salary. It is a cantonal figure, not a Medacta one.' },
        { q: 'Where in Ticino do Medacta employees work?', a: 'In Castel San Pietro and Rancate. At the end of 2025 there were 1,085 employees at the two sites.' },
        { q: 'What types of contracts does Medacta offer?', a: "Almost all are permanent: 2,118 of the group's 2,165 employees at the end of 2025. Full-time employees numbered 2,079." },
        { q: 'Can I write my thesis at Medacta?', a: 'Yes, in 2026 Medacta published an ad for a thesis in research and development in Rancate. Theses appear among the job ads.' },
        { q: 'Is there a shuttle to work?', a: 'In 2025 Medacta started a trial of a free one between Mendrisio station and the Rancate site, at the beginning and end of the working day. It does not serve Castel San Pietro. Before relying on it, ask whether it still runs.' },
      ],
      locationsIntro: 'Medacta has 2 sites in Ticino, both with production. The job ad states which one you would work at.',
      emptyStateNote: 'We have no Medacta ads on file right now. Check the open jobs on the "Careers" page of medacta.com.',
      metaTitle: 'Jobs at Medacta | Open roles in Canton Ticino',
      metaDescription: 'Medacta in Castel San Pietro and Rancate: jobs in manufacturing, quality, research and development, benefits and cross-border applications.',
    },
    de: {
      h1: 'Arbeiten bei Medacta — Medizintechnik und Orthopädie im Tessin',
      tagline: 'Medacta-Stellen in Castel San Pietro und Rancate: Produktion, Qualität, Forschung und Entwicklung. Vorteile und Bewerbung.',
      paragraphs: [
        "Medacta stellt Implantate für Hüfte, Knie, Schulter und Wirbelsäule her. Das Unternehmen wurde 1999 gegründet. Die Muttergesellschaft Medacta Group ist seit 2019 unter dem Kürzel MOVE an der Schweizer Börse SIX kotiert. Ende 2025 hatte die Gruppe weltweit 2'165 Mitarbeitende, ein Jahr zuvor waren es 1'907. Davon arbeiteten 1'085 im Tessin, in Castel San Pietro und Rancate. Mitte 2026 zählte die Gruppe 2'273 Mitarbeitende.",
        'Im Tessin gibt es 2 Standorte, und an beiden wird produziert: Castel San Pietro mit dem Hauptsitz und Rancate in der Gemeinde Mendrisio. In den Inseraten vom Oktober und November 2026 waren Forschung und Entwicklung, Software, Marketing und Kommunikation vor allem in Rancate. Produktion und Qualität waren vor allem in Castel San Pietro. 2025 wurden an beiden Standorten neue Gebäude mit neuen Kantinen eingeweiht. Die Gruppe hat Gesellschaften in 14 Ländern, die Schweiz eingeschlossen; anderswo verkauft sie über Vertriebspartner.',
        'Gesucht wurden im Herbst 2026 CNC-Fachleute, Qualitätstechniker, Personal für den Reinraum, Entwickler für Software und Robotik, Konstrukteure, Planer und Buchhalter. Im Betrieb kommt auch der 3D-Druck zum Einsatz. Zu den Produkten gehören NextAR, die Augmented-Reality-Plattform für die Chirurgie, und die massgefertigten Schablonen MyKnee, MyHip, MyShoulder und MySpine.',
        "Medacta bildet auch die Chirurginnen und Chirurgen aus, die ihre Produkte verwenden. Das läuft über das M.O.R.E. Institute, das seit 2004 besteht: 2025 waren es weltweit über 3'400. Für die Mitarbeitenden gibt es die Medacta Academy mit technischen Kursen, Sprachkursen und Führungskursen.",
      ],
      sectionHeadings: {
        locations: 'Medacta-Standorte im Tessin',
        benefits: 'Warum bei Medacta arbeiten',
        openRoles: 'Offene Stellen heute',
        howToApply: 'Bewerbung bei Medacta',
        faq: 'Häufige Fragen',
        about: 'Über Medacta',
      },
      howToApply: 'Die Bewerbung läuft online über die Seite «Careers» von medacta.com, auf ein bestimmtes Inserat. Achten Sie auf den Arbeitsort: Castel San Pietro und Rancate sind 2 verschiedene Orte. Für die Arbeit als Grenzgängerin oder Grenzgänger braucht es die Bewilligung G, die der Arbeitgeber beantragt. Im Bericht 2025 nennt Medacta die Arbeitsbewilligungen für ausländisches Personal unter den Dienstleistungen für Mitarbeitende im Tessin.',
      benefits: [
        { title: 'Firmenbonus', desc: '2025 wurde am Hauptsitz ein Bonus für alle Mitarbeitenden eingeführt, der an die Finanzergebnisse der Gruppe gebunden ist.' },
        { title: 'Interne Kurse', desc: '2025 kamen im Konzern Mitarbeitende mit mindestens einem Kurs im Schnitt auf fast 28 Stunden Weiterbildung.' },
        { title: 'Mutterschaft und Vaterschaft', desc: 'Der Urlaub wird zu 100% bezahlt, über dem gesetzlichen Minimum (Bericht 2025).' },
        { title: 'ÖV und Fahrgemeinschaften', desc: 'Medacta zahlt 50% des ÖV-Abos (2025) und organisiert seit 2014 Fahrgemeinschaften. 2025 begann der Test eines kostenlosen Shuttles zwischen dem Bahnhof Mendrisio und Rancate.' },
        { title: 'Schule für Kinder', desc: 'Kinder von Mitarbeitenden haben Vorrang und Sonderkonditionen bei My School Ticino, der Firmenschule für Kinder von 0 bis 10 Jahren (Bericht 2025).' },
        { title: 'Kantine', desc: '2025 gingen in Castel San Pietro und in Rancate neue Kantinen auf.' },
        { title: 'Zusatzvorsorge', desc: 'Zu den Vorteilen für Mitarbeitende im Tessin gehört eine ergänzende Pensionskasse (Bericht 2025).' },
      ],
      faqs: [
        { q: 'Kann man als Grenzgänger bei Medacta arbeiten?', a: 'Ja, mit der Bewilligung G. Wer in Italien wohnt und in Castel San Pietro oder Rancate arbeitet, braucht sie, und der Arbeitgeber beantragt sie. Eine offizielle Zahl von Medacta zu den Grenzgängerinnen und Grenzgängern haben wir nicht gefunden.' },
        { q: 'Wie hoch sind die Medacta-Löhne in der Schweiz?', a: "Eine öffentliche Quelle zu den Löhnen von Medacta haben wir nicht gefunden. Zum Vergleich: In der Erhebung 2024 des Bundesamts für Statistik beträgt der Bruttomedian pro Monat bei Vollzeit im Tessin für die gesamte Wirtschaft CHF 5'708, inklusive eines Zwölftels des Dreizehnten. Das ist ein kantonaler Wert, keine Zahl von Medacta." },
        { q: 'Wo im Tessin arbeitet man bei Medacta?', a: "In Castel San Pietro und in Rancate. Ende 2025 arbeiteten an den beiden Standorten 1'085 Personen." },
        { q: 'Welche Vertragsarten bietet Medacta?', a: "Fast alle Verträge sind unbefristet: Ende 2025 waren es 2'118 von 2'165 Mitarbeitenden der Gruppe. Vollzeit arbeiteten 2'079." },
        { q: 'Kann man bei Medacta die Abschlussarbeit schreiben?', a: 'Ja, 2026 hat Medacta ein Inserat für eine Abschlussarbeit in Forschung und Entwicklung in Rancate publiziert. Solche Arbeiten stehen bei den Stelleninseraten.' },
        { q: 'Gibt es einen Shuttle zur Arbeit?', a: '2025 hat Medacta einen kostenlosen Shuttle als Test gestartet, zwischen dem Bahnhof Mendrisio und Rancate, zu Beginn und am Ende des Arbeitstags. Castel San Pietro wird nicht bedient. Fragen Sie nach, ob es ihn noch gibt, bevor Sie damit rechnen.' },
      ],
      locationsIntro: 'Medacta hat 2 Standorte im Tessin, beide mit Produktion. Im Inserat steht, an welchem man arbeitet.',
      emptyStateNote: 'Zurzeit haben wir keine Medacta-Inserate im Archiv. Schauen Sie die offenen Stellen auf der Seite «Careers» von medacta.com an.',
      metaTitle: 'Jobs bei Medacta | Offene Stellen Kanton Tessin',
      metaDescription: 'Medacta in Castel San Pietro und Rancate: Stellen in Produktion, Qualität, Forschung und Entwicklung, Vorteile und Bewerbung als Grenzgänger.',
    },
    fr: {
      h1: 'Travailler chez Medacta — dispositifs médicaux orthopédiques au Tessin',
      tagline: 'Emplois Medacta à Castel San Pietro et Rancate : production, qualité, recherche et développement. Avantages et candidature.',
      paragraphs: [
        "Medacta fabrique des implants pour la hanche, le genou, l'épaule et la colonne vertébrale. L'entreprise a été fondée en 1999. La société mère, Medacta Group, est cotée à la bourse suisse SIX depuis 2019 sous le symbole MOVE. Fin 2025, le groupe avait 2'165 employés dans le monde, contre 1'907 un an plus tôt. Parmi eux, 1'085 travaillaient au Tessin, à Castel San Pietro et Rancate. À la mi-2026, le groupe en comptait 2'273.",
        "Les sites au Tessin sont au nombre de 2, et on produit dans les deux : Castel San Pietro, où se trouve le siège, et Rancate, dans la commune de Mendrisio. Dans les annonces d'octobre et novembre 2026, la recherche et développement, les logiciels, le marketing et la communication étaient surtout à Rancate. La production et la qualité étaient surtout à Castel San Pietro. En 2025, de nouveaux bâtiments ont été inaugurés sur les deux sites, avec de nouvelles cantines. Le groupe a des sociétés dans 14 pays, Suisse comprise ; ailleurs, il vend par des distributeurs.",
        "Les profils recherchés à l'automne 2026 étaient des opérateurs CNC, des techniciens qualité, du personnel de salle blanche, des développeurs en logiciels et robotique, des concepteurs, des planificateurs et des comptables. L'entreprise utilise aussi l'impression 3D. Parmi ses produits figurent NextAR, la plateforme de réalité augmentée pour la chirurgie, et les guides sur mesure MyKnee, MyHip, MyShoulder et MySpine.",
        "Medacta forme aussi les chirurgiens qui utilisent ses produits. Elle le fait avec le M.O.R.E. Institute, actif depuis 2004 : en 2025, il a formé plus de 3'400 chirurgiens dans le monde. Pour le personnel, il y a la Medacta Academy, avec des cours techniques, de langues et de leadership.",
      ],
      sectionHeadings: {
        locations: 'Sites Medacta au Tessin',
        benefits: 'Pourquoi travailler chez Medacta',
        openRoles: 'Postes ouverts aujourd\'hui',
        howToApply: 'Comment postuler chez Medacta',
        faq: 'Questions fréquentes',
        about: 'À propos de Medacta',
      },
      howToApply: "La candidature se fait en ligne depuis la page « Careers » du site medacta.com, en choisissant une annonce. Regardez bien le lieu de travail : Castel San Pietro et Rancate sont 2 endroits différents. Pour travailler comme frontalier, il faut le permis G, que l'employeur demande. Dans son rapport 2025, Medacta cite les permis de travail du personnel étranger parmi les services destinés aux personnes qui travaillent au Tessin.",
      benefits: [
        { title: "Bonus d'entreprise", desc: 'En 2025, un bonus pour tous les employés du siège a été lancé, lié aux résultats financiers du groupe.' },
        { title: 'Cours internes', desc: 'En 2025, dans le groupe, les employés ayant suivi au moins un cours ont eu en moyenne près de 28 heures de formation.' },
        { title: 'Maternité et paternité', desc: 'Les congés sont payés à 100 %, au-delà du minimum légal (rapport 2025).' },
        { title: 'Transports publics et covoiturage', desc: "Medacta paie 50 % de l'abonnement de transports publics (2025) et organise le covoiturage entre employés depuis 2014. En 2025, elle a lancé à l'essai une navette gratuite entre la gare de Mendrisio et Rancate." },
        { title: 'École pour les enfants', desc: "Les enfants du personnel ont la priorité et des conditions spéciales à My School Ticino, l'école d'entreprise de 0 à 10 ans (rapport 2025)." },
        { title: 'Cantine', desc: 'En 2025, de nouvelles cantines ont ouvert à Castel San Pietro et à Rancate.' },
        { title: 'Prévoyance complémentaire', desc: 'Les avantages pour les personnes qui travaillent au Tessin comprennent une caisse de pension complémentaire (rapport 2025).' },
      ],
      faqs: [
        { q: 'Peut-on travailler chez Medacta comme frontalier ?', a: "Oui, avec le permis G. Une personne qui habite en Italie et travaille à Castel San Pietro ou à Rancate en a besoin, et c'est l'employeur qui le demande. Nous n'avons pas trouvé de chiffre officiel de Medacta sur le nombre de frontaliers." },
        { q: 'Quels salaires paie Medacta en Suisse ?', a: "Nous n'avons pas trouvé de source publique sur les salaires de Medacta. À titre de comparaison, dans l'enquête 2024 de l'Office fédéral de la statistique, la médiane brute mensuelle à plein temps au Tessin pour l'ensemble de l'économie est de CHF 5'708, un douzième du treizième salaire compris. C'est un chiffre cantonal, pas celui de Medacta." },
        { q: 'Où travaille-t-on chez Medacta au Tessin ?', a: "À Castel San Pietro et à Rancate. Fin 2025, les deux sites comptaient 1'085 employés." },
        { q: 'Quels types de contrats propose Medacta ?', a: "Presque tous sont à durée indéterminée : 2'118 employés du groupe sur 2'165 fin 2025. À plein temps, ils étaient 2'079." },
        { q: 'Peut-on faire son mémoire chez Medacta ?', a: "Oui, en 2026, Medacta a publié une annonce pour un mémoire en recherche et développement à Rancate. Ces sujets figurent parmi les offres d'emploi." },
        { q: 'Y a-t-il une navette pour aller au travail ?', a: "En 2025, Medacta en a lancé une à l'essai, gratuite, entre la gare de Mendrisio et le site de Rancate, au début et à la fin de la journée. Elle ne dessert pas Castel San Pietro. Avant de compter dessus, demandez si elle circule encore." },
      ],
      locationsIntro: "Medacta a 2 sites au Tessin, tous deux avec de la production. L'annonce indique dans lequel on travaille.",
      emptyStateNote: "Nous n'avons pas d'annonce Medacta en ce moment. Consultez les postes ouverts sur la page « Careers » du site medacta.com.",
      metaTitle: 'Emplois Medacta | Postes ouverts Canton du Tessin',
      metaDescription: 'Medacta à Castel San Pietro et Rancate : postes en production, qualité, recherche et développement, avantages et candidature de frontalier.',
    },
  },
};

export const EMPLOYER_BRANDS: Readonly<Record<string, EmployerBrand>> = {
  [EOC.brandKey]: EOC,
  [LIDL.brandKey]: LIDL,
  [ALDI.brandKey]: ALDI,
  [MCDONALDS.brandKey]: MCDONALDS,
  [LIS.brandKey]: LIS,
  [MANOR.brandKey]: MANOR,
  [MEDACTA.brandKey]: MEDACTA,
} as const;

/**
 * Canonical slug helper — mirrors the logic in
 * `components/community/JobBoard.tsx::canonicalCompanyRouteSlug` and
 * `build-plugins/jobsSeoPagesPlugin.ts::canonicalCompanySlugBuild`.
 *
 * Kept here (rather than imported) to avoid a cycle with JobBoard while
 * keeping the registry usable from both client components and build plugins.
 */
export function canonicalEmployerBrandKey(company: string, companyKey?: string): string {
  // Delegates to the ONE shared implementation (#5012, Non-Negotiable #6) —
  // this was one of four byte-identical copies. No brand-alias fold here: the
  // brand registry keys on the raw slug.
  return baseCompanySlug(String(company || ''), String(companyKey || ''));
}

export function getEmployerBrandBySlug(slug: string): EmployerBrand | null {
  if (!slug) return null;
  return EMPLOYER_BRANDS[slug] ?? null;
}

export function getEmployerBrandForCompany(
  company: string | undefined,
  companyKey?: string | undefined,
): EmployerBrand | null {
  const slug = canonicalEmployerBrandKey(String(company || ''), companyKey);
  return getEmployerBrandBySlug(slug);
}

export function listEmployerBrandKeys(): readonly string[] {
  return Object.keys(EMPLOYER_BRANDS);
}

/**
 * Keyword→Feature URL mapping for blog contextual link injection (A6).
 *
 * The `blogContextualLinksPlugin` scans every generated blog article HTML file
 * in `dist/` and replaces the first occurrence of a matching keyword (outside
 * anchors/code/headings) with an internal link to the target feature URL.
 *
 * Per-locale mappings are colocated below so translators can maintain the
 * keyword wording alongside the other SEO copy. Every rule is constructed with
 * an explicit case-insensitive RegExp because the matched slice is re-used as
 * the anchor text, preserving the article's voice.
 *
 * Ordering notes:
 *   - `priority` is used to break ties when multiple rules match the same text
 *     window. Higher numbers win.
 *   - `targetUrl` MUST be an absolute path (leading `/`). A single article
 *     never gets two links to the same target (see plugin dedup logic).
 *   - `minArticleWords` is a safety floor — articles below this threshold are
 *     skipped entirely for this rule (empty or ultra-short articles should not
 *     be stuffed with links).
 */

export type BlogLinkLocale = 'it' | 'en' | 'de' | 'fr';

export interface BlogContextualLinkRule {
  /** Case-insensitive regex with word-boundary awareness. MUST use the `i` flag. */
  readonly keywordPattern: RegExp;
  /** Absolute target path, e.g. `/prezzi-diesel/oggi/`. */
  readonly targetUrl: string;
  /** Minimum word count before the rule applies (default = 500). */
  readonly minArticleWords?: number;
  /** Tiebreaker when multiple rules match the same region. Higher wins. */
  readonly priority: number;
  /** Human-readable identifier used in logs/telemetry. */
  readonly id: string;
}

const DEFAULT_MIN_WORDS = 500;

/**
 * IT rules — the primary locale (no URL prefix). Targets the five new feature
 * clusters: F6 (fuel), F2 (LAMal), F4 (job-market snapshot), F5 (weekly
 * employers), F3b (orphan landings → job listings) plus the geo/recency hubs
 * shipped in P1.
 */
const RULES_IT: readonly BlogContextualLinkRule[] = [
  // F6 — Fuel daily (diesel)
  {
    id: 'it.fuel.diesel.prices',
    keywordPattern: /\b(?:prezzo|prezzi|aumento|aumenti|costo|costi|rincaro|rincari)\s+(?:del\s+|della\s+|dei\s+)?diesel\b/i,
    targetUrl: '/prezzi-diesel/oggi/',
    priority: 12,
  },
  {
    id: 'it.fuel.diesel.generic',
    keywordPattern: /\b(?:diesel|gasolio)\s+(?:in\s+)?(?:ticino|svizzera|lugano|mendrisio|chiasso)\b/i,
    targetUrl: '/prezzi-diesel/oggi/',
    priority: 10,
  },
  {
    id: 'it.fuel.benzina.prices',
    keywordPattern: /\b(?:prezzo|prezzi|aumento|aumenti|costo|costi|rincaro|rincari)\s+(?:della\s+|delle\s+)?benzina\b/i,
    targetUrl: '/prezzi-benzina/oggi/',
    priority: 12,
  },
  {
    id: 'it.fuel.benzina.generic',
    keywordPattern: /\bbenzina\s+(?:in\s+)?(?:ticino|svizzera|lugano|mendrisio|chiasso)\b/i,
    targetUrl: '/prezzi-benzina/oggi/',
    priority: 10,
  },
  {
    id: 'it.fuel.carburante',
    keywordPattern: /\b(?:prezzi|costi|rincari)\s+(?:dei\s+|del\s+)?(?:carburante|carburanti)\b/i,
    targetUrl: '/prezzi-diesel/oggi/',
    priority: 9,
  },

  // F2 — LAMal / cassa malati
  {
    id: 'it.lamal.premium.ticino',
    keywordPattern: /\b(?:premi|premio)\s+(?:della\s+|delle\s+)?cass[ae]\s+malati(?:\s+(?:in\s+)?(?:ticino|canton\s+ticino))?\b/i,
    targetUrl: '/premi-cassa-malati/ticino/',
    priority: 12,
  },
  {
    id: 'it.lamal.cassa-malati',
    keywordPattern: /\b(?:cassa|casse)\s+malati\b/i,
    targetUrl: '/premi-cassa-malati/ticino/',
    priority: 9,
  },
  {
    id: 'it.lamal.assicurazione',
    keywordPattern: /\bassicurazione\s+malattia(?:\s+obbligatoria)?\b/i,
    targetUrl: '/premi-cassa-malati/ticino/',
    priority: 8,
  },
  {
    id: 'it.lamal.lamal',
    keywordPattern: /\bLAM[aA]l\b/,
    targetUrl: '/premi-cassa-malati/ticino/',
    priority: 8,
  },

  // F4 — Job-market snapshot (Ticino hub)
  {
    id: 'it.jobs.mercato-lavoro',
    keywordPattern: /\bmercato\s+del\s+lavoro(?:\s+(?:in\s+)?ticino)?\b/i,
    targetUrl: '/mercato-lavoro-ticino/',
    priority: 11,
  },
  // F3b — Job-search hub (`/cerca-lavoro-ticino/`).
  //
  // Queste tre regole portano l'intento TRANSAZIONALE ("voglio vedere gli
  // annunci") sulla bacheca, e non sul report statistico `/mercato-lavoro-ticino/`
  // che resta la destinazione dell'intento INFORMATIVO ("com'e' messo il
  // mercato"): sono due pagine diverse — «8917 Offerte di Lavoro Ticino» contro
  // «Mercato del lavoro in Ticino — report settimanale».
  //
  // `it.jobs.offerte-ticino` puntava al report: misurato sul corpus IT (3547
  // articoli) produceva 60 ancore che dicono letteralmente «offerte di lavoro in
  // Ticino» / «posti di lavoro in Ticino» verso la pagina sbagliata, mentre
  // l'hub di ricerca non riceveva NESSUN link contestuale.
  //
  // Le priorita' stanno sotto l'11 di `it.jobs.mercato-lavoro` di proposito:
  // «mercato del lavoro in Ticino» contiene «lavoro in Ticino», e l'injector
  // ammette un solo link per paragrafo (`usedSegments`), quindi nel paragrafo
  // condiviso vince il report e queste regole restano libere di agganciare un
  // paragrafo diverso. Il cap di 3 link per articolo e il dedup per targetUrl
  // impediscono la ripetizione della stessa keyword.
  {
    id: 'it.jobs.offerte-ticino',
    keywordPattern: /\b(?:offerte|posti|annunci|ricerca)\s+(?:di\s+)?lavoro\s+(?:in\s+)?(?:ticino|lugano|mendrisio|bellinzona|locarno)\b/i,
    targetUrl: '/cerca-lavoro-ticino/',
    priority: 10,
  },
  {
    id: 'it.jobs.lavoro-in-ticino',
    keywordPattern: /\blavoro\s+(?:in|a)\s+(?:canton\s+)?(?:ticino|lugano|mendrisio|bellinzona|locarno)\b/i,
    targetUrl: '/cerca-lavoro-ticino/',
    priority: 10,
  },
  {
    id: 'it.jobs.cercare-lavoro',
    keywordPattern: /\b(?:cercare|trovare)\s+(?:un\s+)?(?:nuovo\s+)?lavoro\b/i,
    targetUrl: '/cerca-lavoro-ticino/',
    priority: 8,
  },
  {
    id: 'it.jobs.occupazione',
    keywordPattern: /\b(?:tasso\s+di\s+)?occupazione(?:\s+(?:in\s+)?ticino)?\b/i,
    targetUrl: '/mercato-lavoro-ticino/',
    priority: 7,
  },

  // F5 — Weekly employers
  {
    id: 'it.employers.assumono',
    keywordPattern: /\baziende\s+(?:che\s+)?assumono(?:\s+(?:in\s+)?(?:ticino|lugano|mendrisio|bellinzona))?\b/i,
    targetUrl: '/aziende-che-assumono/ticino/settimana-corrente/',
    priority: 11,
  },
  {
    id: 'it.employers.datori',
    keywordPattern: /\b(?:principali|maggiori)\s+datori\s+di\s+lavoro\b/i,
    targetUrl: '/aziende-che-assumono/ticino/settimana-corrente/',
    priority: 9,
  },

  // P1 recency & geo hubs (link-equity boost to existing SEO clusters)
  {
    id: 'it.recency.3days',
    keywordPattern: /\b(?:ultim[ei]\s+(?:3|tre)\s+giorni|ultimi\s+giorni)\s+(?:per|di|in)\s+(?:offerte|lavoro|annunci)\b/i,
    targetUrl: '/cerca-lavoro-ticino/ultimi-3-giorni/',
    priority: 7,
  },

  // F4 — Events (issue #3646): reverse articoli→evento crosslink
  {
    id: 'it.events.ticino',
    keywordPattern: /\beventi\s+(?:in\s+)?(?:ticino|lugano|bellinzona|locarno|mendrisio|chiasso)\b/i,
    targetUrl: '/eventi/',
    priority: 8,
  },
  {
    id: 'it.events.cosa-fare',
    keywordPattern: /\bcosa\s+fare\s+(?:questo\s+)?weekend\s+(?:in\s+)?ticino\b/i,
    targetUrl: '/eventi/',
    priority: 7,
  },
  // Exchange vertical (epic #4452) — CHF/EUR hub
  {
    id: 'it.exchange.cambio-franco-euro',
    keywordPattern: /\bcambio\s+(?:del\s+)?franco(?:\s+svizzero)?(?:\s*[-\u2013/]\s*|\s+)euro\b/i,
    targetUrl: '/cambio-franco-euro/',
    priority: 12,
  },
  {
    id: 'it.exchange.franchi-in-euro',
    keywordPattern: /\bfranchi(?:\s+svizzeri)?\s+in\s+euro\b/i,
    targetUrl: '/cambio-franco-euro/',
    priority: 10,
  },
  {
    id: 'it.exchange.tasso-di-cambio',
    keywordPattern: /\btasso\s+di\s+cambio\s+(?:chf|franco)\b/i,
    targetUrl: '/cambio-franco-euro/',
    priority: 9,
  },
  // Search Console cannibalization (28 days to 2026-10-21): "dogana chiasso"
  // split across an article, the live wait-time page and a guide, none above
  // position 9. The intent is the current wait, so articles point there.
  {
    id: 'it.border.chiasso-wait',
    keywordPattern: /\b(?:tempi?\s+di\s+attesa\s+(?:alla|in)\s+dogana\s+(?:di|a)\s+chiasso|dogana\s+di\s+chiasso)\b/i,
    targetUrl: '/traffico-dogane/chiasso-strada/oggi/',
    priority: 9,
  },
  // Quick win: "concorsi ticino" (1.393 impressions, position 6.2) and its
  // variants rank /concorsi-pubblici-lugano/; articles that mention public
  // competitions link to it instead of leaving it to the job clusters.
  {
    id: 'it.jobs.concorsi-pubblici',
    keywordPattern: /\bconcorsi\s+pubblici\s+(?:(?:in|a|del|di)\s+)?(?:canton\s+)?(?:ticino|lugano)\b/i,
    targetUrl: '/concorsi-pubblici-lugano/',
    priority: 8,
  },
  // Pillar `/frontaliere/` (F11 C). Search Console 2026-11: for the query
  // `frontaliere` Google preferred the pillar to the home for two weeks
  // (09-22 Nov) and then went back to the home; neither the home nor any of
  // the sampled articles linked the pillar. These rules give the INFORMATIVE
  // intent ("come si lavora / si diventa frontaliere, che cos'e' il permesso
  // G") a clear destination and leave the home to the calculator.
  //
  // Only phrases with an explicit intent: the bare word «frontaliere» is in
  // nearly every article and must never be an anchor. Priority 6 sits below
  // every other IT rule (lowest is 7), and the injector picks by priority
  // under a cap of 3 links per article, so these rules only fill slots the
  // LAMal / job / hub rules left free: they cannot push one of them out.
  {
    id: 'it.pillar.lavorare-come-frontaliere',
    keywordPattern: /\b(?:lavorare|lavora|lavorano|lavoro)\s+(?:come|da)\s+(?:(?:un|una|il|la)\s+)?frontalier[aei]\b/i,
    targetUrl: '/frontaliere/',
    priority: 6,
  },
  {
    id: 'it.pillar.diventare-frontaliere',
    keywordPattern: /\b(?:diventare|diventa|diventi|diventato|diventata)\s+(?:(?:un|una|il|la)\s+)?frontalier[aei]\b|\bfare\s+(?:il\s+frontaliere|la\s+frontaliera)\b/i,
    targetUrl: '/frontaliere/',
    priority: 6,
  },
  {
    id: 'it.pillar.permesso-g',
    keywordPattern: /\bpermesso\s+G\b/i,
    targetUrl: '/frontaliere/',
    priority: 6,
  },
];

/**
 * EN rules — English UI + SEO targets (feature paths under /en/).
 */
const RULES_EN: readonly BlogContextualLinkRule[] = [
  // F6 — Fuel daily
  {
    id: 'en.fuel.diesel.prices',
    keywordPattern: /\b(?:price|prices|cost|costs|increase|increases)\s+(?:of\s+)?diesel\b/i,
    targetUrl: '/en/diesel-price-switzerland/today/',
    priority: 12,
  },
  {
    id: 'en.fuel.diesel.generic',
    keywordPattern: /\bdiesel\s+(?:price|prices)\b/i,
    targetUrl: '/en/diesel-price-switzerland/today/',
    priority: 10,
  },
  {
    id: 'en.fuel.gasoline',
    keywordPattern: /\b(?:gasoline|petrol)\s+(?:price|prices|cost|costs)\b/i,
    targetUrl: '/en/gasoline-price-switzerland/today/',
    priority: 11,
  },
  {
    id: 'en.fuel.fuel',
    keywordPattern: /\bfuel\s+(?:price|prices|cost|costs)(?:\s+(?:in\s+)?(?:ticino|switzerland))?\b/i,
    targetUrl: '/en/diesel-price-switzerland/today/',
    priority: 9,
  },

  // F2 — LAMal
  {
    id: 'en.lamal.premiums.ticino',
    keywordPattern: /\bhealth[- ]insurance\s+premiums?(?:\s+(?:in\s+)?ticino)?\b/i,
    targetUrl: '/en/health-insurance-premiums/ticino/',
    priority: 12,
  },
  {
    id: 'en.lamal.lamal',
    keywordPattern: /\bLAM[aA]l\b/,
    targetUrl: '/en/health-insurance-premiums/ticino/',
    priority: 9,
  },
  {
    id: 'en.lamal.sickness',
    keywordPattern: /\bhealth[- ]insurance(?:\s+(?:for\s+cross[- ]border\s+workers|frontalieri))?\b/i,
    targetUrl: '/en/health-insurance-premiums/ticino/',
    priority: 8,
  },

  // F4 — Job market
  {
    id: 'en.jobs.market',
    keywordPattern: /\bjob\s+market(?:\s+(?:in\s+)?ticino)?\b/i,
    targetUrl: '/en/ticino-job-market/',
    priority: 11,
  },
  // F3b — Job-search hub. Stessa correzione di intento delle regole IT:
  // il transazionale va alla bacheca, l'informativo resta sul report.
  {
    id: 'en.jobs.openings',
    keywordPattern: /\b(?:job\s+openings|job\s+offers|job\s+postings)\s+(?:in\s+)?(?:ticino|lugano|mendrisio|bellinzona|locarno)\b/i,
    targetUrl: '/en/find-jobs-ticino/',
    priority: 10,
  },
  {
    id: 'en.jobs.jobs-in-ticino',
    keywordPattern: /\bjobs\s+in\s+(?:ticino|lugano|mendrisio|bellinzona|locarno)\b/i,
    targetUrl: '/en/find-jobs-ticino/',
    priority: 10,
  },
  {
    id: 'en.jobs.find-a-job',
    keywordPattern: /\b(?:find|finding|look(?:ing)?\s+for)\s+(?:a\s+)?(?:new\s+)?job\b/i,
    targetUrl: '/en/find-jobs-ticino/',
    priority: 8,
  },

  // F5 — Employers
  {
    id: 'en.employers.hiring',
    keywordPattern: /\b(?:companies|employers)\s+(?:that\s+are\s+)?hiring(?:\s+(?:in\s+)?(?:ticino|lugano|mendrisio|bellinzona))?\b/i,
    targetUrl: '/en/companies-hiring/ticino/current-week/',
    priority: 11,
  },

  // P1 recency hub
  {
    id: 'en.recency.3days',
    keywordPattern: /\bjobs\s+posted\s+in\s+the\s+last\s+(?:3|three)\s+days\b/i,
    targetUrl: '/en/find-jobs-ticino/last-3-days/',
    priority: 7,
  },

  // F4 — Events (issue #3646): reverse articoli→evento crosslink
  {
    id: 'en.events.ticino',
    keywordPattern: /\bevents\s+(?:in\s+)?ticino\b/i,
    targetUrl: '/en/events/',
    priority: 8,
  },
  {
    id: 'en.events.whats-on',
    keywordPattern: /\bwhat['’]?s\s+on\s+(?:in\s+)?ticino\s+this\s+weekend\b/i,
    targetUrl: '/en/events/',
    priority: 7,
  },
  // Exchange vertical (epic #4452) — CHF/EUR hub
  {
    id: 'en.exchange.chf-eur',
    keywordPattern: /\b(?:chf[\s/\u2013-]?eur|swiss\s+franc\s+to\s+euro)\s+(?:exchange\s+)?rate\b/i,
    targetUrl: '/en/chf-eur-exchange/',
    priority: 12,
  },
  {
    id: 'en.exchange.francs-to-euro',
    keywordPattern: /\bfrancs?\s+(?:in|to|into)\s+euros?\b/i,
    targetUrl: '/en/chf-eur-exchange/',
    priority: 10,
  },

  // Pillar `/en/cross-border-worker/` (F11 C): explicit-intent phrases only,
  // never the bare words. Priority 6 < every other EN rule (lowest 7), so the
  // rules only use slots left free under the cap of 3 links per article.
  {
    id: 'en.pillar.work-as-cross-border-worker',
    keywordPattern: /\b(?:work|works|working)\s+as\s+(?:a\s+)?(?:cross[- ]border\s+worker|frontalier[ei]?)\b/i,
    targetUrl: '/en/cross-border-worker/',
    priority: 6,
  },
  {
    id: 'en.pillar.become-cross-border-worker',
    keywordPattern: /\b(?:become|becomes|becoming)\s+(?:a\s+)?(?:cross[- ]border\s+worker|frontalier[ei]?)\b/i,
    targetUrl: '/en/cross-border-worker/',
    priority: 6,
  },
  {
    id: 'en.pillar.g-permit',
    keywordPattern: /\b(?:G\s+permit|permit\s+G)\b/i,
    targetUrl: '/en/cross-border-worker/',
    priority: 6,
  },
];

/**
 * DE rules — Deutsch.
 */
const RULES_DE: readonly BlogContextualLinkRule[] = [
  // F6 — Fuel daily
  {
    id: 'de.fuel.diesel.prices',
    keywordPattern: /\b(?:Diesel|Dieselpreis(?:e)?|Dieselpreiserhöhung)\s*(?:preise|kosten|anstieg)?\b/i,
    targetUrl: '/de/dieselpreis-schweiz/heute/',
    priority: 12,
  },
  {
    id: 'de.fuel.benzin.prices',
    keywordPattern: /\b(?:Benzin|Benzinpreis(?:e)?)(?:\s+(?:in\s+)?(?:tessin|schweiz))?\b/i,
    targetUrl: '/de/benzinpreis-schweiz/heute/',
    priority: 11,
  },
  {
    id: 'de.fuel.treibstoff',
    keywordPattern: /\bTreibstoff(?:preise|kosten)\b/i,
    targetUrl: '/de/dieselpreis-schweiz/heute/',
    priority: 9,
  },

  // F2 — LAMal
  {
    id: 'de.lamal.krankenkasse.ticino',
    keywordPattern: /\bKrankenkassenprämien?(?:\s+(?:im\s+)?tessin)?\b/i,
    targetUrl: '/de/statistiken/krankenkassentraemien-nach-gemeinde/',
    priority: 12,
  },
  {
    id: 'de.lamal.krankenkasse',
    keywordPattern: /\bKrankenversicherung(?:\s+obligatorisch)?\b/i,
    targetUrl: '/de/statistiken/krankenkassentraemien-nach-gemeinde/',
    priority: 9,
  },

  // F4 — Job market
  {
    id: 'de.jobs.arbeitsmarkt',
    keywordPattern: /\bArbeitsmarkt(?:\s+(?:im\s+)?tessin)?\b/i,
    targetUrl: '/de/jobs-im-tessin/', // cathedral-allow: il file ha un gemello nel corpus, dove cantonSection non esiste
    priority: 11,
  },
  {
    id: 'de.jobs.stellen',
    keywordPattern: /\bStellenangebote\s+(?:im\s+)?(?:tessin|lugano|mendrisio|bellinzona)\b/i,
    targetUrl: '/de/jobs-im-tessin/',
    priority: 10,
  },
  // F3b — Job-search hub. `\bArbeit\s+` non matcha «Arbeitsmarkt» (parola
  // unica, niente spazio dopo «Arbeit»), quindi non ruba il paragrafo a
  // `de.jobs.arbeitsmarkt`.
  //
  // «Stellen» NON sta da solo nell'alternation: in tedesco amministrativo
  // significa anche «enti/uffici», non solo «posti di lavoro». Con un
  // `Stellen?` nudo questa regola agganciava «öffentliche Stellen im Tessin»
  // (enti pubblici) in `content/blog-body/de/sicurezza-lavoro-ticino-cfsl.ts`,
  // un articolo sulla certificazione EKAS: verificato con l'injector vero che
  // quel segmento vinceva davvero la selezione greedy ed era l'UNICO link
  // iniettato nell'articolo. Sarebbe stato un link fuorviante esattamente
  // della classe che questa modifica elimina, reintrodotto ex novo.
  // Il prefisso «offene/freie» e' obbligatorio proprio per disambiguare.
  {
    id: 'de.jobs.jobs-im-tessin',
    keywordPattern: /\b(?:Jobs?|Arbeit|(?:offene|freie)\s+Stellen?)\s+(?:im|in)\s+(?:Tessin|Lugano|Mendrisio|Bellinzona|Locarno)\b/i,
    targetUrl: '/de/jobs-im-tessin/',
    priority: 10,
  },
  {
    id: 'de.jobs.jobsuche',
    keywordPattern: /\b(?:Jobsuche|Stellensuche|Arbeitssuche)\b/i,
    targetUrl: '/de/jobs-im-tessin/',
    priority: 8,
  },

  // F5 — Employers
  {
    id: 'de.employers.arbeitgeber',
    keywordPattern: /\b(?:arbeitgeber|unternehmen)\s+(?:die|die\s+gerade)?\s*einstellen\b/i,
    targetUrl: '/de/unternehmen-einstellen/ticino/aktuelle-woche/',
    priority: 11,
  },

  // Recency
  {
    id: 'de.recency.3days',
    keywordPattern: /\bneue\s+Stellen\s+(?:der\s+)?letzten\s+(?:3|drei)\s+Tage\b/i,
    targetUrl: '/de/jobs-im-tessin/letzte-3-tage/',
    priority: 7,
  },

  // F4 — Events (issue #3646): reverse articoli→evento crosslink
  {
    id: 'de.events.tessin',
    keywordPattern: /\bVeranstaltungen\s+(?:im\s+)?Tessin\b/i,
    targetUrl: '/de/veranstaltungen/',
    priority: 8,
  },
  {
    id: 'de.events.was-los',
    keywordPattern: /\bwas\s+ist\s+los\s+im\s+Tessin\b/i,
    targetUrl: '/de/veranstaltungen/',
    priority: 7,
  },
  // Exchange vertical (epic #4452) — CHF/EUR hub
  {
    id: 'de.exchange.franken-euro-kurs',
    keywordPattern: /\b(?:franken[\s/\u2013-]?euro[\s-]?kurs|wechselkurs\s+(?:chf|franken))\b/i,
    targetUrl: '/de/franken-euro-kurs/',
    priority: 12,
  },
  {
    id: 'de.exchange.franken-in-euro',
    keywordPattern: /\bfranken\s+in\s+euro\b/i,
    targetUrl: '/de/franken-euro-kurs/',
    priority: 10,
  },

  // Pillar `/de/grenzgaenger/` (F11 C): explicit-intent phrases only, never
  // the bare word «Grenzgänger». Priority 6 < every other DE rule (lowest 7).
  // `\b` does not see umlauts, so the edges that touch one use Unicode
  // look-arounds (flag `u`).
  {
    id: 'de.pillar.als-grenzgaenger-arbeiten',
    keywordPattern: /(?<!\p{L})(?:als\s+Grenzg(?:ä|a\u0308)nger(?:in)?\s+arbeiten|arbeiten\s+als\s+Grenzg(?:ä|a\u0308)nger(?:in)?)(?!\p{L})/iu,
    targetUrl: '/de/grenzgaenger/',
    priority: 6,
  },
  {
    id: 'de.pillar.grenzgaenger-werden',
    keywordPattern: /(?<!\p{L})(?:(?:zum|zur)\s+)?Grenzg(?:ä|a\u0308)nger(?:in)?\s+werden(?!\p{L})/iu,
    targetUrl: '/de/grenzgaenger/',
    priority: 6,
  },
  {
    id: 'de.pillar.grenzgaengerbewilligung-g',
    keywordPattern: /(?<!\p{L})(?:Grenzg(?:ä|a\u0308)ngerbewilligung(?:\s+G)?|Bewilligung\s+G|G[- ]Bewilligung|Ausweis\s+G)(?!\p{L})/iu,
    targetUrl: '/de/grenzgaenger/',
    priority: 6,
  },
];

/**
 * FR rules — Français.
 */
const RULES_FR: readonly BlogContextualLinkRule[] = [
  // F6 — Fuel daily
  {
    id: 'fr.fuel.diesel.prices',
    keywordPattern: /\b(?:prix|coût|coûts|hausse|augmentation)s?\s+(?:du\s+|des\s+)?(?:diesel|gasoil)\b/i,
    targetUrl: '/fr/prix-gasoil-suisse/aujourd-hui/',
    priority: 12,
  },
  {
    id: 'fr.fuel.essence',
    keywordPattern: /\b(?:prix|coût|coûts|hausse)\s+(?:de\s+l'|des?\s+)?essence\b/i,
    targetUrl: '/fr/prix-essence-suisse/aujourd-hui/',
    priority: 11,
  },
  {
    id: 'fr.fuel.carburant',
    keywordPattern: /\b(?:prix|coûts)\s+(?:des\s+|du\s+)?carburants?\b/i,
    targetUrl: '/fr/prix-gasoil-suisse/aujourd-hui/',
    priority: 9,
  },

  // F2 — LAMal
  {
    id: 'fr.lamal.primes.ticino',
    keywordPattern: /\bprimes?\s+(?:d'|de\s+l')?assurance[- ]maladie(?:\s+(?:au\s+)?tessin)?\b/i,
    targetUrl: '/fr/statistiques/primes-assurance-maladie-communes/',
    priority: 12,
  },
  {
    id: 'fr.lamal.caisse-maladie',
    keywordPattern: /\bcaisse[- ]maladie\b/i,
    targetUrl: '/fr/statistiques/primes-assurance-maladie-communes/',
    priority: 9,
  },

  // F4 — Job market
  {
    id: 'fr.jobs.marche-travail',
    keywordPattern: /\bmarché\s+du\s+travail(?:\s+(?:au\s+)?tessin)?\b/i,
    targetUrl: '/fr/marche-travail-tessin/',
    priority: 11,
  },
  {
    id: 'fr.jobs.offres',
    keywordPattern: /\boffres\s+d['e]?\s*emploi\s+(?:au\s+|en\s+)?(?:tessin|lugano|mendrisio|bellinzona|locarno)\b/i,
    targetUrl: '/fr/trouver-emploi-tessin/',
    priority: 10,
  },
  // F3b — Job-search hub. «marche du travail au Tessin» contiene
  // «travail au Tessin»: la priorita' 10 lascia il paragrafo condiviso a
  // `fr.jobs.marche-travail` (11), come in IT.
  {
    id: 'fr.jobs.emploi-tessin',
    keywordPattern: /\b(?:emplois?|travail)\s+(?:au|en|dans\s+le)\s+(?:tessin|lugano|mendrisio|bellinzona|locarno)\b/i,
    targetUrl: '/fr/trouver-emploi-tessin/',
    priority: 10,
  },
  {
    id: 'fr.jobs.trouver-emploi',
    keywordPattern: /\b(?:trouver|chercher)\s+(?:un\s+)?(?:nouvel\s+)?emploi\b/i,
    targetUrl: '/fr/trouver-emploi-tessin/',
    priority: 8,
  },

  // F5 — Employers
  {
    id: 'fr.employers.recrutent',
    keywordPattern: /\b(?:entreprises|employeurs)\s+qui\s+recrutent(?:\s+(?:au\s+)?(?:tessin|lugano|mendrisio|bellinzona))?\b/i,
    targetUrl: '/fr/entreprises-recrutent/ticino/semaine-actuelle/',
    priority: 11,
  },

  // Recency
  {
    id: 'fr.recency.3days',
    keywordPattern: /\boffres\s+(?:d['e]?\s*emploi\s+)?(?:des\s+)?(?:3|trois)\s+derniers\s+jours\b/i,
    targetUrl: '/fr/trouver-emploi-tessin/derniers-3-jours/',
    priority: 7,
  },

  // F4 — Events (issue #3646): reverse articoli→evento crosslink
  {
    id: 'fr.events.tessin',
    keywordPattern: /\b[ée]v[ée]nements\s+(?:au\s+)?tessin\b/i,
    targetUrl: '/fr/evenements/',
    priority: 8,
  },
  {
    id: 'fr.events.quoi-faire',
    keywordPattern: /\bquoi\s+faire\s+ce\s+week-?end\s+(?:au\s+)?tessin\b/i,
    targetUrl: '/fr/evenements/',
    priority: 7,
  },
  // Exchange vertical (epic #4452) — CHF/EUR hub
  {
    id: 'fr.exchange.change-franc-euro',
    keywordPattern: /\b(?:taux\s+de\s+change\s+(?:chf|franc)|change\s+franc[\s/\u2013-]?euro)\b/i,
    targetUrl: '/fr/change-franc-euro/',
    priority: 12,
  },
  {
    id: 'fr.exchange.francs-en-euros',
    keywordPattern: /\bfrancs?\s+(?:suisses?\s+)?en\s+euros?\b/i,
    targetUrl: '/fr/change-franc-euro/',
    priority: 10,
  },

  // Pillar `/fr/frontalier/` (F11 C): explicit-intent phrases only, never the
  // bare word «frontalier». Priority 6 < every other FR rule (lowest 7).
  // `\b` does not see accents («frontalière»), so every edge uses Unicode
  // look-arounds (flag `u`). The accented letter is also accepted in its
  // decomposed form (e + U+0300), which some editors and feeds produce.
  {
    id: 'fr.pillar.travailler-comme-frontalier',
    keywordPattern: /(?<!\p{L})travailler\s+comme\s+(?:(?:un|une)\s+)?frontali(?:er|ère|e\u0300re|ere)s?(?!\p{L})/iu,
    targetUrl: '/fr/frontalier/',
    priority: 6,
  },
  {
    id: 'fr.pillar.devenir-frontalier',
    keywordPattern: /(?<!\p{L})devenir\s+(?:(?:un|une)\s+)?frontali(?:er|ère|e\u0300re|ere)s?(?!\p{L})/iu,
    targetUrl: '/fr/frontalier/',
    priority: 6,
  },
  {
    id: 'fr.pillar.permis-g',
    keywordPattern: /(?<!\p{L})permis\s+G(?!\p{L})/iu,
    targetUrl: '/fr/frontalier/',
    priority: 6,
  },
];

export const BLOG_CONTEXTUAL_LINKS: Record<BlogLinkLocale, readonly BlogContextualLinkRule[]> = {
  it: RULES_IT,
  en: RULES_EN,
  de: RULES_DE,
  fr: RULES_FR,
};

/** Default minimum word count for an article to be eligible for any rule. */
export const BLOG_LINKS_MIN_ARTICLE_WORDS = DEFAULT_MIN_WORDS;

/** Max number of contextual links inserted per article, regardless of locale. */
export const BLOG_LINKS_MAX_PER_ARTICLE = 3;

/**
 * Return the effective minimum word count for a rule — explicit `minArticleWords`
 * wins, otherwise falls back to the plugin-wide default.
 */
export function effectiveMinWords(rule: BlogContextualLinkRule): number {
  return rule.minArticleWords ?? BLOG_LINKS_MIN_ARTICLE_WORDS;
}

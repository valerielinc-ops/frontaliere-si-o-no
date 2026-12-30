/**
 * Tests for sector-based job hubs (Infermieri / Case Anziani / Educatori).
 *
 * Covers:
 *  - `jobSectorLanding` helper: paths, SEO copy, sector match regex, filtering.
 *  - Router integration: `parsePath` recognizes the clean sector URLs, and
 *    `buildPath` emits the clean canonical URL from `{ jobBoardSector }`.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { parsePath, buildPath } from '@/services/router';
import {
  SECTOR_HUB_KEYS,
  SECTOR_HUB_SLUG,
  SECTOR_HUB_DISPLAY,
  SECTOR_MATCHERS,
  allSectorHubPaths,
  buildSectorHubPath,
  buildSectorHubSeo,
  countSectorJobsByLocale,
  filterSectorJobs,
  jobMatchesSector,
  parseSectorHubPath,
  SECTOR_HUB_FIRE_THRESHOLD,
  isSectorHubSlug,
  assertSectorHubTablesComplete,
  findMissingSectorHubEntries,
  type SectorHubKey,
} from '../build-plugins/jobSectorLanding';

const YEAR = 2026;

describe('jobSectorLanding — paths', () => {
  it('preserves the original 10 keys and exposes ≥40 exhaustive funnel sectors', () => {
    // URL stability: the original indexed sector slugs must never disappear.
    for (const k of [
      'infermieri',
      'case-anziani',
      'educatori',
      'ingegneri',
      'autisti',
      'sviluppatori',
      'ristorazione',
      'oss',
      'logistica',
      'apprendistato',
    ] as const) {
      expect(SECTOR_HUB_KEYS, `original key ${k} must remain`).toContain(k);
    }
    // No duplicate keys.
    expect(new Set(SECTOR_HUB_KEYS).size).toBe(SECTOR_HUB_KEYS.length);
    // Funnel coverage gate (mirrors the live sectors-landing-live.spec.ts
    // ≥40-link contract). #2128 removed the ?q= fallbacks, so the catalogue
    // must surface ≥40 real crawlable sector-hub landings instead. Asserting
    // it here catches a shrink pre-merge, not just post-deploy.
    expect(SECTOR_HUB_KEYS.length).toBeGreaterThanOrEqual(40);
    // Every key must carry exhaustive slug + display (×4 locales) + matcher, and
    // slugs must be unique per locale (else routing/canonical collisions).
    for (const loc of ['it', 'en', 'de', 'fr'] as const) {
      const slugs = SECTOR_HUB_KEYS.map((k) => SECTOR_HUB_SLUG[loc][k]);
      for (const k of SECTOR_HUB_KEYS) {
        expect(SECTOR_HUB_SLUG[loc][k], `slug ${loc}/${k}`).toBeTruthy();
        expect(SECTOR_HUB_DISPLAY[loc][k], `display ${loc}/${k}`).toBeTruthy();
      }
      expect(new Set(slugs).size, `duplicate slug in locale ${loc}`).toBe(slugs.length);
    }
    for (const k of SECTOR_HUB_KEYS) {
      expect(SECTOR_MATCHERS[k], `matcher ${k}`).toBeInstanceOf(RegExp);
    }
  });

  it('builds canonical path per locale (IT)', () => {
    expect(buildSectorHubPath('it', 'infermieri')).toBe('/cerca-lavoro-ticino/infermieri/');
    expect(buildSectorHubPath('it', 'case-anziani')).toBe('/cerca-lavoro-ticino/case-anziani/');
    expect(buildSectorHubPath('it', 'educatori')).toBe('/cerca-lavoro-ticino/educatori/');
    expect(buildSectorHubPath('it', 'ingegneri')).toBe('/cerca-lavoro-ticino/ingegneri/');
    expect(buildSectorHubPath('it', 'autisti')).toBe('/cerca-lavoro-ticino/autisti/');
    expect(buildSectorHubPath('it', 'sviluppatori')).toBe('/cerca-lavoro-ticino/sviluppatori/');
    expect(buildSectorHubPath('it', 'ristorazione')).toBe('/cerca-lavoro-ticino/ristorazione/');
  });

  it('builds canonical path per locale (EN/DE/FR)', () => {
    expect(buildSectorHubPath('en', 'infermieri')).toBe('/en/find-jobs-ticino/nurses/');
    expect(buildSectorHubPath('en', 'case-anziani')).toBe('/en/find-jobs-ticino/elderly-care/');
    expect(buildSectorHubPath('en', 'educatori')).toBe('/en/find-jobs-ticino/educators/');
    expect(buildSectorHubPath('en', 'ingegneri')).toBe('/en/find-jobs-ticino/engineers/');
    expect(buildSectorHubPath('en', 'autisti')).toBe('/en/find-jobs-ticino/drivers/');
    expect(buildSectorHubPath('en', 'sviluppatori')).toBe('/en/find-jobs-ticino/developers/');
    expect(buildSectorHubPath('en', 'ristorazione')).toBe('/en/find-jobs-ticino/restaurants/');
    expect(buildSectorHubPath('de', 'infermieri')).toBe('/de/jobs-im-tessin/pflegepersonal/');
    expect(buildSectorHubPath('de', 'case-anziani')).toBe('/de/jobs-im-tessin/altenpflege/');
    expect(buildSectorHubPath('de', 'educatori')).toBe('/de/jobs-im-tessin/erzieher/');
    expect(buildSectorHubPath('de', 'ingegneri')).toBe('/de/jobs-im-tessin/ingenieure/');
    expect(buildSectorHubPath('fr', 'infermieri')).toBe('/fr/trouver-emploi-tessin/infirmiers/');
    expect(buildSectorHubPath('fr', 'case-anziani')).toBe('/fr/trouver-emploi-tessin/maisons-retraite/');
    expect(buildSectorHubPath('fr', 'educatori')).toBe('/fr/trouver-emploi-tessin/educateurs/');
    expect(buildSectorHubPath('fr', 'ristorazione')).toBe('/fr/trouver-emploi-tessin/restauration/');
  });

  it('produces SECTOR_HUB_KEYS.length × 4 unique paths', () => {
    const paths = allSectorHubPaths();
    const expected = SECTOR_HUB_KEYS.length * 4;
    expect(paths).toHaveLength(expected);
    const unique = new Set(paths.map((p) => p.path));
    expect(unique.size).toBe(expected);
    for (const p of paths) expect(p.path.endsWith('/')).toBe(true);
  });

  it('round-trips via parseSectorHubPath', () => {
    for (const p of allSectorHubPaths()) {
      const parsed = parseSectorHubPath(p.path);
      expect(parsed).not.toBeNull();
      expect(parsed?.locale).toBe(p.locale);
      expect(parsed?.sector).toBe(p.sector);
    }
  });

  it('returns null for unrelated paths', () => {
    expect(parseSectorHubPath('/cerca-lavoro-ticino/')).toBeNull();
    expect(parseSectorHubPath('/cerca-lavoro-ticino/lugano/')).toBeNull();
    expect(parseSectorHubPath('/')).toBeNull();
  });

  it('isSectorHubSlug reverse-maps per locale', () => {
    expect(isSectorHubSlug('it', 'infermieri')).toBe('infermieri');
    expect(isSectorHubSlug('en', 'nurses')).toBe('infermieri');
    expect(isSectorHubSlug('de', 'altenpflege')).toBe('case-anziani');
    expect(isSectorHubSlug('fr', 'educateurs')).toBe('educatori');
    expect(isSectorHubSlug('it', 'lugano')).toBeNull();
  });
});

describe('jobSectorLanding — SEO copy', () => {
  it('Italian title includes live count, noun, and year (Phase 3A: ≤70ch, no emoji)', () => {
    const seo = buildSectorHubSeo('it', 'infermieri', 42, YEAR);
    // Q4 SEO override: title leads with the verbatim phrase
    // "Infermieri Svizzera Canton Ticino" + count. Year is dropped from this
    // sector's title to keep the 70-char budget after the brand suffix.
    expect(seo.title).toContain('Infermieri');
    expect(seo.title).toContain('Svizzera Canton Ticino');
    expect(seo.title).toContain('42');
    expect(seo.title.length).toBeLessThanOrEqual(70);
    expect(seo.title.startsWith('🔥')).toBe(false);
    expect(seo.h1.toLowerCase()).toContain('infermieri');
    expect(seo.h1).toContain('Svizzera Canton Ticino');
    expect(seo.h1).toContain('42');
    expect(seo.h1).not.toBe(seo.title);
  });

  it('Phase 3A drops the legacy fire-emoji prefix entirely', () => {
    const below = buildSectorHubSeo('it', 'infermieri', SECTOR_HUB_FIRE_THRESHOLD - 1, YEAR);
    const at = buildSectorHubSeo('it', 'infermieri', SECTOR_HUB_FIRE_THRESHOLD, YEAR);
    expect(below.title.startsWith('🔥')).toBe(false);
    expect(at.title.startsWith('🔥')).toBe(false);
    expect(at.title.length).toBeLessThanOrEqual(70);
  });

  it('uses zero-count narrative for H1 when count = 0 (Phase 3A)', () => {
    const seo = buildSectorHubSeo('it', 'case-anziani', 0, YEAR);
    // Q2 SEO override: "case anziani ticino offerte di lavoro".
    // H1 still carries the verbatim phrase even when count is zero.
    expect(seo.title).not.toContain('🔥');
    expect(seo.title).not.toMatch(/^\d/);
    expect(seo.h1.toLowerCase()).toContain('case anziani');
    expect(seo.h1.toLowerCase()).toContain('ticino');
    expect(seo.h1.toLowerCase()).toContain('offerte di lavoro');
    expect(seo.h1).not.toBe(seo.title);
  });

  it('produces locale-appropriate copy for EN/DE/FR (Phase 3A formatter)', () => {
    const en = buildSectorHubSeo('en', 'infermieri', 10, YEAR);
    expect(en.title).toContain('Nurses Jobs');
    expect(en.title).toContain('Ticino');
    expect(en.title.length).toBeLessThanOrEqual(70);
    expect(en.h1).not.toBe(en.title);

    const de = buildSectorHubSeo('de', 'case-anziani', 10, YEAR);
    expect(de.title).toContain('Altenpflege');
    expect(de.title).toContain('Tessin');
    expect(de.title.length).toBeLessThanOrEqual(70);
    expect(de.h1).not.toBe(de.title);

    const fr = buildSectorHubSeo('fr', 'educatori', 10, YEAR);
    expect(fr.title).toContain('Éducateurs');
    expect(fr.title).toContain('Tessin');
    expect(fr.title.length).toBeLessThanOrEqual(70);
    expect(fr.h1).not.toBe(fr.title);
  });

  it('each locale emits a non-empty FAQ list', () => {
    for (const locale of ['it', 'en', 'de', 'fr'] as const) {
      for (const sector of SECTOR_HUB_KEYS) {
        const seo = buildSectorHubSeo(locale, sector, 5, YEAR);
        expect(seo.faq.length).toBeGreaterThanOrEqual(2);
        expect(seo.intro.length).toBeGreaterThan(20);
      }
    }
  });
});

describe('jobSectorLanding — sector match regex', () => {
  it('matches nurse-sector keywords (IT/EN/DE/FR)', () => {
    expect(jobMatchesSector({ title: 'Infermiere SSN Lugano' }, 'infermieri')).toBe(true);
    expect(jobMatchesSector({ title: 'Infermieri reparto emergenza' }, 'infermieri')).toBe(true);
    expect(jobMatchesSector({ title: 'Registered Nurse — EOC' }, 'infermieri')).toBe(true);
    expect(jobMatchesSector({ title: 'Pflegefachperson HF' }, 'infermieri')).toBe(true);
    expect(jobMatchesSector({ title: 'Infirmière diplômée' }, 'infermieri')).toBe(true);
    expect(jobMatchesSector({ title: 'Software Engineer' }, 'infermieri')).toBe(false);
  });

  it('matches elderly-care keywords and named homes', () => {
    expect(jobMatchesSector({ title: 'Operatore Casa Anziani Pregassona' }, 'case-anziani')).toBe(true);
    expect(jobMatchesSector({ description: 'Lavoro in casa anziani OSCAM' }, 'case-anziani')).toBe(true);
    expect(jobMatchesSector({ title: 'Pflegehelfer Altenpflege' }, 'case-anziani')).toBe(true);
    expect(jobMatchesSector({ title: 'Nursing home carer' }, 'case-anziani')).toBe(true);
    expect(jobMatchesSector({ title: 'Caissier supermarché' }, 'case-anziani')).toBe(false);
  });

  it('keeps LIS care roles in Pregassona and rejects unrelated jobs located there', () => {
    const relevantTitles = [
      'Infermieri LIS Lugano Istituti Sociali Pregassona',
      "Educatori dell'infanzia LIS Lugano Istituti Sociali Pregassona",
      'Educatori sociali LIS Lugano Istituti Sociali Pregassona',
      'Operatori settore animazione LIS Lugano Istituti Sociali Pregassona',
      'Dipl. Pflegefachperson HF/FH (m/w/d) – Alters- und Pflegeheim, Region Graubünden/Chur 10-100% | Bellini Personal AG | Zizers',
      'Fachperson Gesundheit FaGe EFZ (m/w/d) – Alters- und Pflegeheim, Region Graubünden/Chur 10-100% | Bellini Personal AG | Zizers',
      'Operatore sociosanitario | Casa Anziani Regionale San Donato | Intragna',
      'dipl. Pflegefachperson | Evang. Pflege- und Altersheim Thusis | Thusis',
      'Diplomierte Pflegefachperson mit Schwerpunkt Altenpflege (10% - 100%) | Clienia AG | Pfäffikon',
    ];
    for (const item of relevantTitles) {
      const [title, company, location] = item.split(' | ');
      expect(jobMatchesSector({ title, company, location }, 'case-anziani'), title).toBe(true);
    }

    const unrelatedJobs = [
      { title: 'IDRAULICO', company: 'PEMSA', location: 'Pregassona' },
      { title: 'Consulente Assicurativo - Agenzia principale', company: 'AXA Svizzera', location: 'Pregassona' },
      { title: 'Consulente previdenziale VBV Vita (zona Pregassona)', company: 'Convit Holding GmbH', location: 'Pregassona' },
      { title: 'Consulente previdenziale – con o senza VBV, formazione inclusa, ibrido con Homeoffice', company: 'Convit Holding GmbH', location: 'Pregassona' },
      { title: 'Responsabile del management della qualità', company: 'FFS Officine (Ferrovie Federali)', location: 'Bern' },
    ];
    for (const item of unrelatedJobs) {
      expect(jobMatchesSector(item, 'case-anziani'), item.title).toBe(false);
    }
  });

  // ── Lessico cybersecurity vs sicurezza fisica (issue #5321) ──────────────
  //
  // La landing `/cerca-lavoro-ticino/cybersecurity/` risultava a 0 match reali
  // non perche' mancassero gli annunci ma perche' il matcher enumerava DUE soli
  // suffissi di ruolo (`engineer`, `analyst`). I titoli qui sotto sono presi
  // verbatim dagli annunci vivi: se il lessico si restringe di nuovo, questo
  // test lo dice prima che la pagina torni vuota. I conteggi che hanno
  // motivato la modifica stanno nel body della PR, dove restano datati invece
  // di invecchiare in silenzio dentro il sorgente.
  it('classifica i ruoli cyber reali come cybersecurity, non come sicurezza fisica (#5321)', () => {
    for (const title of [
      'IT SECURITY ARCHITECT',
      'Cloud Security Architect',
      'Senior IT Security Architect',
      'Information Security Specialista  -  ref. 1108',
      'Information Security Officer',
      'Security Specialist Vulnerability Management (m/w/d)',
      'Cloud Security Consultant / Manager 80-100%',
    ]) {
      expect(jobMatchesSector({ title }, 'cybersecurity'), `cyber: ${title}`).toBe(true);
      expect(jobMatchesSector({ title }, 'sicurezza'), `non fisica: ${title}`).toBe(false);
    }
  });

  it('tiene la sicurezza FISICA fuori da cybersecurity, e viceversa (#5321)', () => {
    // Il verso opposto: allargare un lessico senza guardare l'altro produce lo
    // stesso job su due landing indicizzate diverse. `security officer` da solo
    // resta il guardiano; e' `information/it/cloud/network security officer` che
    // non lo e', e il lookbehind in SECTOR_MATCHERS.sicurezza li separa.
    for (const title of ['Security Guard notturno', 'Security Officer', 'Guardia giurata Lugano',
      'Agent de sécurité', 'Sicherheitsdienst Mitarbeiter']) {
      expect(jobMatchesSector({ title }, 'sicurezza'), `fisica: ${title}`).toBe(true);
      expect(jobMatchesSector({ title }, 'cybersecurity'), `non cyber: ${title}`).toBe(false);
    }
  });

  it('classifica il ruolo italiano di agente di sicurezza senza inglobare cyber o sicurezza sul lavoro (#19661)', () => {
    for (const title of [
      'Agente di sicurezza ausiliario - contratto orario',
      'Agente della sicurezza notturna',
      'Agenti di sicurezza per eventi',
    ]) {
      expect(jobMatchesSector({ title }, 'sicurezza'), `fisica: ${title}`).toBe(true);
      expect(jobMatchesSector({ title }, 'cybersecurity'), `non cyber: ${title}`).toBe(false);
    }

    for (const title of [
      'Agente di sicurezza informatica',
      'Agente della sicurezza sul lavoro',
      'Cyber Agente di sicurezza',
      'Agente di sicurezza cyber',
    ]) {
      expect(jobMatchesSector({ title }, 'sicurezza'), `non fisica: ${title}`).toBe(false);
    }
    expect(jobMatchesSector({ title: 'Agente di sicurezza informatica' }, 'cybersecurity')).toBe(true);

    // Come per Security Guard, un token IT in un campo distinto non qualifica
    // il ruolo fisico: il veto intra-field non attraversa il joiner ` \n `.
    for (const job of [
      { title: 'Supporto IT', tags: ['Agente di sicurezza'] },
      { title: 'IT', tags: ['Agente della sicurezza'] },
    ]) {
      expect(jobMatchesSector(job, 'sicurezza'), `fisica cross-field: ${JSON.stringify(job)}`).toBe(true);
      expect(jobMatchesSector(job, 'cybersecurity'), `non cyber cross-field: ${JSON.stringify(job)}`).toBe(false);
    }
  });

  it('include i sistemi di sicurezza fisica senza inglobare il lessico cyber (#9938)', () => {
    for (const title of [
      'Capo Progetto Sistemi di Sicurezza 80–100%',
      'Systemtechniker:in für Sicherheitstechnik und Zutrittskontrollsysteme',
      'Physical Security coordinator',
      'Chef de projet systèmes de sécurité',
    ]) {
      expect(jobMatchesSector({ title }, 'sicurezza'), `fisica: ${title}`).toBe(true);
      expect(jobMatchesSector({ title }, 'cybersecurity'), `non cyber: ${title}`).toBe(false);
    }

    for (const title of [
      'Cloud Security Architect',
      'IT Security Engineer - Cloud and Data Loss Prevention',
      'Network Security Systems Engineer',
    ]) {
      expect(jobMatchesSector({ title }, 'cybersecurity'), `cyber: ${title}`).toBe(true);
      expect(jobMatchesSector({ title }, 'sicurezza'), `non fisica: ${title}`).toBe(false);
    }
  });

  it('vieta i qualificatori cyber e di sicurezza sul lavoro nei sistemi fisici (#9954)', () => {
    for (const title of [
      'Sistemi di sicurezza informatica',
      'Sistemi di sicurezza sul lavoro',
      'IT-Sicherheitstechnik',
      'Arbeits-Sicherheitstechnik',
      'Sicherheitstechnik für Arbeitssicherheit',
      'systèmes de sécurité informatique',
      'Systèmes de sécurité au travail',
    ]) {
      expect(jobMatchesSector({ title }, 'sicurezza'), `non fisica: ${title}`).toBe(false);
    }

    expect(jobMatchesSector({ title: 'Sistemi di sicurezza informatica' }, 'cybersecurity')).toBe(true);
    expect(jobMatchesSector({ title: 'Sistemi di sicurezza fisica' }, 'sicurezza')).toBe(true);
  });

  // ── Il separatore non e' sempre uno spazio singolo (follow-up di #7496) ──
  //
  // Il lookbehind di `sicurezza` esiste per impedire che UNO stesso annuncio
  // compaia su DUE landing indicizzate. Scritto con un separatore fisso non
  // vede il doppio spazio di un copia-incolla, lo slash, o lo spazio
  // tipografico di un titolo tradotto — e in quei casi il doppio landing
  // torna, cioe' il difetto che il lookbehind doveva chiudere. `SEC_SEP`
  // generalizza il separatore su ENTRAMBI i lati, e questi casi lo pinnano.
  it('separa cyber e fisica su ogni forma di separatore, non solo lo spazio singolo', () => {
    const forme = [
      'Information Security Officer',        // spazio singolo
      'Information  Security Officer',       // doppio spazio (copia-incolla)
      'Information/Security Officer',        // slash
      'Information\u00a0Security Officer',   // NBSP: separatore non-ASCII
      'Information-Security Officer',        // trattino
      'IT  Security Officer',
      'Cloud/Security Officer',
    ];
    for (const title of forme) {
      expect(jobMatchesSector({ title }, 'cybersecurity'), `cyber: ${JSON.stringify(title)}`).toBe(true);
      expect(jobMatchesSector({ title }, 'sicurezza'), `NON doppio landing: ${JSON.stringify(title)}`).toBe(false);
    }
  });

  // ── `cyber` era nel lessico cyber ma non nel veto fisico (#7553) ──
  //
  // `Cyber Security Officer` cadeva su ENTRAMBE le landing: `cybersecurity` lo
  // prendeva con `cyber SEC_SEP security`, e il lookbehind di `sicurezza`
  // elencava information/it/cloud/network ma non `cyber`. Ora le due liste sono
  // la stessa costante (`CYBER_QUALIFIER_SRC`), quindi non possono divergere.
  it('un Cyber Security Officer cade su UNA sola landing (#7553)', () => {
    for (const title of [
      'Cyber Security Officer',
      'Cyber Security Guard',
      'Cybersecurity Officer',
      'Cyber-Security Officer',
      'Cyber  Security Officer',
      'Cyber/Security Officer',
      'Cyber\u00a0Security Officer',
    ]) {
      expect(jobMatchesSector({ title }, 'cybersecurity'), `cyber: ${JSON.stringify(title)}`).toBe(true);
      expect(jobMatchesSector({ title }, 'sicurezza'), `NON doppio landing: ${JSON.stringify(title)}`).toBe(false);
    }
  });

  // ── Il token corto `it` ancorato da un lato solo (#7553, round 2) ──
  //
  // `CYBER_QUALIFIER_SRC` non portava i propri `\b`: il veto di `sicurezza` li
  // aggiungeva al call site, l'alternativa positiva di `cybersecurity` no.
  // Quindi ogni parola che FINISCE in `it` davanti a `Security Guard/Officer`
  // matchava il lessico cyber senza far scattare il veto fisico — lo stesso
  // doppio-landing di #7553, per divergenza sull'ancoraggio invece che sul
  // lessico. Ora i `\b` stanno dentro la costante e i due lati non possono
  // divergere nemmeno li'.
  it('non scambia per cyber una parola che finisce in `it` (#7553)', () => {
    for (const title of [
      'Transit Security Officer', 'Unit Security Guard', 'Audit Security Officer',
      'Summit Security Guard', 'Deposit Security Officer', 'Sicherheit Security Guard',
    ]) {
      expect(jobMatchesSector({ title }, 'cybersecurity'), `non cyber: ${title}`).toBe(false);
      expect(jobMatchesSector({ title }, 'sicurezza'), `resta fisica: ${title}`).toBe(true);
    }
    // Il verso opposto dello stesso ancoraggio: `\bit\b` chiuso anche in coda
    // toglie dal veto un `it` che non e' una parola, e l'annuncio non sparisce
    // dalla sua landing fisica.
    expect(jobMatchesSector({ title: 'Italia Security Guard' }, 'sicurezza')).toBe(true);
    // Il qualificatore vero resta cyber, su tutte le forme.
    for (const title of ['IT Security Officer', 'IT/Security Guard', 'It  Security Officer']) {
      expect(jobMatchesSector({ title }, 'cybersecurity'), `cyber: ${title}`).toBe(true);
      expect(jobMatchesSector({ title }, 'sicurezza'), `NON doppio landing: ${title}`).toBe(false);
    }
  });

  // ── Il qualificatore in un campo, `Security Officer` in quello dopo (#7553) ──
  //
  // Terza dimensione della stessa divergenza: il SEPARATORE. L'alternativa
  // positiva di `cybersecurity` usava `SEC_SEP`, che matcha per intero il
  // joiner ` \n ` con cui `jobMatchesSectorCanonical` unisce title+
  // tags; il veto di `sicurezza` usa `INTRA_FIELD_SEP`, che il joiner non lo
  // attraversa. Quindi un `IT` a fine titolo e `Security Officer` nei tag
  // matchavano il lessico cyber senza far scattare il veto fisico: doppio
  // landing, come per il lessico (#7553) e per l'ancoraggio (round 2).
  it('non scavalca il confine di campo col qualificatore cyber (#7553)', () => {
    for (const job of [
      { title: 'Junior IT', tags: ['Security Officer'] },
      { title: 'Cloud', tags: ['Security Guard'] },
      { title: 'Network', tags: ['Security Officer'] },
      { title: 'Security Guard', tags: ['cyber'] },
    ]) {
      const label = JSON.stringify(job);
      expect(jobMatchesSector(job, 'cybersecurity'), `non cyber: ${label}`).toBe(false);
      expect(jobMatchesSector(job, 'sicurezza'), `resta fisica: ${label}`).toBe(true);
    }
    // Dentro il campo il qualificatore continua a valere, ed e' cyber.
    for (const job of [
      { title: 'IT Security Officer', category: 'Sicurezza' },
      { title: 'Cloud Security Guard', tags: ['ticino'] },
    ]) {
      const label = JSON.stringify(job);
      expect(jobMatchesSector(job, 'cybersecurity'), `cyber: ${label}`).toBe(true);
      expect(jobMatchesSector(job, 'sicurezza'), `NON doppio landing: ${label}`).toBe(false);
    }
    // Il salto di campo che NON dipende dal qualificatore condiviso resta
    // vivo: `Security` + suffisso di ruolo cyber attraversa il joiner.
    expect(jobMatchesSector({ title: 'Security', tags: ['Engineer'] }, 'cybersecurity')).toBe(true);
  });

  // ── Cross-campo cyber FUORI dalla forma vetata: una landing, non zero ──────
  //
  // Restringere il positivo a `INTRA_FIELD_SEP` chiudeva il doppio-landing ma
  // toglieva il salto di campo a TUTTO il cyber cross-campo, anche dove nessun
  // doppio-landing era possibile: `sicurezza` vuole `security (guard|officer)`,
  // quindi un `Security Manager` nei tag dopo un `IT` nel titolo non e'
  // fisico — e senza ramo cross-campo non era piu' nemmeno cyber, cioe' ZERO
  // landing indicizzate. Il ramo cross-campo esclude col lookahead la sola
  // forma che il veto presidia.
  it('tiene su cybersecurity il cyber cross-campo che nessun veto reclama (#7553)', () => {
    for (const job of [
      { title: 'IT', tags: ['Security Manager'] },
      { title: 'IT', tags: ['Security Lead'] },
      { title: 'Cloud', tags: ['Security Responsabile'] },
      // Il qualificatore deve PRECEDERE il sostantivo, e i campi si
      // concatenano nell'ordine title → tags: `cyber` in un tag
      // dopo `Security Manager` nel titolo non e' mai stato un match.
      { title: 'Information', tags: ['Security Specialist'] },
    ]) {
      const label = JSON.stringify(job);
      expect(jobMatchesSector(job, 'cybersecurity'), `cyber: ${label}`).toBe(true);
      expect(jobMatchesSector(job, 'sicurezza'), `NON doppio landing: ${label}`).toBe(false);
    }
    // Il ramo cross-campo non riapre la collisione: la forma vetata resta
    // fuori dal positivo e su una sola landing, quella fisica.
    for (const job of [
      { title: 'Junior IT', tags: ['Security Officer'] },
      { title: 'Cloud', tags: ['Security Guard'] },
    ]) {
      const label = JSON.stringify(job);
      expect(jobMatchesSector(job, 'cybersecurity'), `non cyber: ${label}`).toBe(false);
      expect(jobMatchesSector(job, 'sicurezza'), `resta fisica: ${label}`).toBe(true);
    }
  });

  it('nessun annuncio puo\' matchare cybersecurity E sicurezza insieme', () => {
    // L'invariante che i due casi sopra servono: qualunque titolo, se cade in
    // entrambi i settori finisce su due landing. Qui si esercita sull'unione
    // dei casi limite dei tre test precedenti.
    for (const title of [
      'Information Security Officer', 'Information  Security Officer',
      'Information/Security Officer', 'IT Security Officer', 'Cloud Security Officer',
      'Network Security Officer', 'Security Officer', 'Security Guard notturno',
      'IT SECURITY ARCHITECT', 'Guardia giurata Lugano', 'Sicherheitsdienst Mitarbeiter',
      'Cyber Security Officer', 'Cyber Security Guard', 'Cyber-Security Officer',
      'AI Security \u2013 Consultant / Manager 80-100%',
      'Transit Security Officer', 'Unit Security Guard', 'Audit Security Officer',
      'Summit Security Guard', 'Deposit Security Officer', 'Italia Security Guard',
    ]) {
      const both = jobMatchesSector({ title }, 'cybersecurity') && jobMatchesSector({ title }, 'sicurezza');
      expect(both, `doppio landing su ${JSON.stringify(title)}`).toBe(false);
    }
    // Su titolo singolo l'invariante non vede la divergenza di SEPARATORE: il
    // pattern gira su title+tags uniti da ` \n `, e il doppio landing
    // si apre proprio a cavallo del joiner. Quindi la si esercita anche su
    // annunci multi-campo.
    for (const job of [
      { title: 'Junior IT', tags: ['Security Officer'] },
      { title: 'Cloud', tags: ['Security Guard'] },
      { title: 'Network', tags: ['Security Officer'] },
      { title: 'Information', tags: ['Security Officer', 'ticino'] },
      { title: 'Cyber', tags: ['Security Guard'] },
      { title: 'Security Guard', tags: ['cyber'] },
      { title: 'Security Officer', category: 'Sorveglianza', tags: ['it'] },
    ]) {
      const both = jobMatchesSector(job, 'cybersecurity') && jobMatchesSector(job, 'sicurezza');
      expect(both, `doppio landing su ${JSON.stringify(job)}`).toBe(false);
    }
  });

  // ── L'hub di «Esplora annunci simili» cambia, ed e' voluto (#7496 punto 3) ──
  //
  // `jobsSeoPagesPlugin.ts` sceglie l'hub con `SECTOR_HUB_KEYS.find(...)`, cioe'
  // il PRIMO settore che matcha nell'ordine dell'array, e `cybersecurity`
  // precede sia `architetti` sia `consulenza`. Un `Cloud Security Architect`
  // prima finiva su `architetti` — che matcha `\barchitect\b` e intendeva
  // l'architetto edile — e un `Cyber Security Advisor` su `consulenza`. Ora
  // vanno sul settore giusto. Il test pinna la SCELTA, non l'ordine: se un
  // domani si riordina l'array, qui si vede subito.
  it('manda i security architect su cybersecurity, non su architetti (#7496)', () => {
    const hubFor = (title: string) =>
      SECTOR_HUB_KEYS.find((s) => jobMatchesSector({ title }, s));
    expect(hubFor('Cloud Security Architect')).toBe('cybersecurity');
    expect(hubFor('IT SECURITY ARCHITECT')).toBe('cybersecurity');
    expect(hubFor('Cyber Security Advisor')).toBe('cybersecurity');
    // Controllo negativo: l'architetto edile vero resta dov'era.
    expect(hubFor('Architetto progettista edile')).toBe('architetti');
    expect(hubFor('Bauzeichner/in Architektur')).toBe('architetti');
  });

  // ── L'architetto IT non e' l'architetto edile (#7547) ──
  //
  // `\barchitect\b`/`\barchitekt` sono omonimi: sul dataset riassemblato
  // pescavano 168 titoli, 136 dei quali software/solution/cloud/ICT. Solo la
  // fetta `security` era gia' altrove (cybersecurity precede architetti in
  // SECTOR_HUB_KEYS), tutto il resto finiva sulla landing dell'architetto
  // edile. Il veto e' ADIACENTE: guarda il token attaccato al sostantivo, non
  // l'intera stringa title+category+tags.
  it('tiene gli architetti IT fuori dal settore architetti (#7547)', () => {
    for (const title of [
      'Software Architect',
      'Solution Architect SAP PS & SD',
      'Data Architect – Artificial Intelligence & Data',
      'Enterprise Architect Business Applications',
      'ICT-Architekt/-in Senior (740)',
      'Systems Architect (80-100%)',
      'Software  Architekt:in im Steuerbereich 80-100 %',   // doppio spazio
      'Global IT/OT Network Architect (a), 100%',           // slash
      'Public Cloud Architekt/-in',
      'Integrations-Architekt/-in',
      'Senior GPU Networking Architect',                    // flessione del qualificatore
      'Architetto software',                                // qualificatore posposto (IT)
      'Architecte logiciel',                                // qualificatore posposto (FR)
    ]) {
      expect(jobMatchesSector({ title }, 'architetti'), `IT: ${title}`).toBe(false);
    }
  });

  it('non tocca gli architetti edili veri (#7547)', () => {
    for (const title of [
      'Architetto qualificato',
      'Architetto progettista edile',
      'Dipl. Architekt/In - GIM',
      'Architekt/-in als Bauberater/-in',
      'Bauzeichner/in Architektur',
      'Dessinateur en génie civil 80-100% (f/m/d)',
      'Disegnatore edile CFC',
      'Architecte EPF',
    ]) {
      expect(jobMatchesSector({ title }, 'architetti'), `edile: ${title}`).toBe(true);
    }
  });

  it('covers the observed TI legal and civil-drafting titles without broadening technical drafting (#9938)', () => {
    expect(jobMatchesSector(
      { title: 'Junior Legal – Banca del Sempione (Lugano)', category: 'legal' },
      'avvocati',
    )).toBe(true);
    expect(jobMatchesSector({ title: 'Legal Senior Specialist' }, 'avvocati')).toBe(true);
    expect(jobMatchesSector(
      { title: 'Disegnatore di ingegneria civile (M/F/X) - Ticino', category: 'drafting' },
      'architetti',
    )).toBe(true);
    expect(jobMatchesSector({ title: 'Disegnatore tecnico – settore elettrico' }, 'architetti')).toBe(false);
  });

  // Il veto NON puo' essere sull'intera stringa: `jobMatchesSectorCanonical`
  // concatena title + category + tags con `' \n '`, e una parola del lessico
  // tecnico in un altro campo scarterebbe un architetto edile vero.
  //
  // Il titolo e' SECCO di proposito: con `Architetto qualificato` la parola
  // `qualificato` interpone un token non-lessicale fra il sostantivo e il
  // joiner, e il test resta verde anche se il separatore del lookaround
  // attraversa il confine di campo (era il buco di questo stesso test).
  it('non scarta un architetto edile per un qualificatore in un altro campo (#7547)', () => {
    expect(jobMatchesSector({ title: 'Architetto', tags: ['test'] }, 'architetti')).toBe(true);
    expect(jobMatchesSector({ title: 'Architetto', category: 'Data entry' }, 'architetti')).toBe(true);
    expect(jobMatchesSector({ title: 'Architekt/-in', tags: ['IT'] }, 'architetti')).toBe(true);
    expect(jobMatchesSector(
      { title: 'Architetto qualificato', category: 'Edilizia', tags: ['test', 'AutoCAD', 'data entry'] },
      'architetti',
    )).toBe(true);
    // Intra-campo il veto deve continuare a scattare.
    expect(jobMatchesSector({ title: 'Software Architect' }, 'architetti')).toBe(false);
    expect(jobMatchesSector({ title: 'ICT-Architekt', category: 'Edilizia' }, 'architetti')).toBe(false);
  });

  // Stessa classe sul lookbehind gemello di `sicurezza`: il veto
  // `Information/IT/Cloud/Network Security Officer` non deve scavalcare il
  // joiner e scartare una guardia vera per un token in un campo adiacente.
  it('non scarta una guardia vera per un qualificatore cyber in un altro campo (#7547)', () => {
    expect(jobMatchesSector(
      { title: 'Supporto IT', tags: ['Security Guard'] },
      'sicurezza',
    )).toBe(true);
    expect(jobMatchesSector({ title: 'Security Officer' }, 'sicurezza')).toBe(true);
    // Intra-campo il veto resta.
    expect(jobMatchesSector({ title: 'IT Security Officer' }, 'sicurezza')).toBe(false);
    expect(jobMatchesSector({ title: 'Information/Security Officer' }, 'sicurezza')).toBe(false);
  });

  it('rejects three-letter false positives that previously inflated the count', () => {
    // The regex used to contain bare \bris\b|\blis\b which matched ~1,000+ unrelated
    // jobs (any English/Italian word containing standalone "ris" or "lis"). After
    // Apr 2026 fix these acronyms only match when followed by a Ticino town.
    expect(jobMatchesSector(
      { title: 'Linen Employee (part-time 50%) (m/w/d)', description: 'English speaking hotel' },
      'case-anziani',
    )).toBe(false);
    expect(jobMatchesSector(
      { title: 'Electronic Engineer R&D', description: 'English required, R&D team' },
      'case-anziani',
    )).toBe(false);
    expect(jobMatchesSector(
      { title: 'Wissenschaftliches Volontariat', description: 'Englisch erforderlich' },
      'case-anziani',
    )).toBe(false);
    expect(jobMatchesSector(
      { title: 'Metrology Technician', description: 'Office in Paris' },
      'case-anziani',
    )).toBe(false);
  });

  it('still matches institutional acronyms when anchored to a Ticino town', () => {
    expect(jobMatchesSector(
      { title: 'Operatore RIS Lugano cura anziani' },
      'case-anziani',
    )).toBe(true);
    expect(jobMatchesSector(
      { title: 'Infermiere LIS Pregassona' },
      'case-anziani',
    )).toBe(true);
  });

  it('matches educator keywords across locales', () => {
    expect(jobMatchesSector({ title: 'Educatore scuola infanzia' }, 'educatori')).toBe(true);
    expect(jobMatchesSector({ title: 'Educatrice asilo nido' }, 'educatori')).toBe(true);
    expect(jobMatchesSector({ title: 'Erzieher Kindergarten' }, 'educatori')).toBe(true);
    expect(jobMatchesSector({ title: 'Éducateur spécialisé' }, 'educatori')).toBe(true);
    expect(jobMatchesSector({ title: 'Truck driver' }, 'educatori')).toBe(false);
  });

  it('scans tags and accepts only complete category labels', () => {
    expect(jobMatchesSector({ title: 'Staff', tags: ['infermiere'] }, 'infermieri')).toBe(true);
    expect(jobMatchesSector({ title: 'Staff', category: ' Educatori sociali ' }, 'educatori')).toBe(true);
    expect(jobMatchesSector({ title: 'Staff', category: 'Agenzia / Educatori sociali' }, 'educatori')).toBe(false);
    expect(jobMatchesSector({ title: 'Falegname', category: 'engineering' }, 'ingegneri')).toBe(false);
    expect(jobMatchesSector({ title: 'Falegname', category: 'Risorse Umane' }, 'risorse-umane')).toBe(false);
    expect(jobMatchesSector({ title: 'Consulente previdenziale', category: 'marketing' }, 'marketing')).toBe(false);
    expect(jobMatchesSector({ title: 'Supporto IT', category: 'Security Engineer' }, 'cybersecurity')).toBe(false);
  });

  it('keeps pharmacy assistants and IT specialists out of unrelated hubs', () => {
    const pharmacy = { title: 'Pharma-Assistent/in EFZ', titleByLocale: { en: 'Pharmaceutical assistant' } };
    expect(jobMatchesSector(pharmacy, 'farmacisti')).toBe(true);
    expect(jobMatchesSector(pharmacy, 'farmaceutica', 'en')).toBe(false);
    expect(jobMatchesSector({ title: 'Responsabile produzione Pharma' }, 'farmaceutica')).toBe(true);
    for (const title of ['Pharma‑Assistentin', 'Pharma\u00a0Assistent', 'Pharma\u202fAssistent']) {
      const job = { title, titleByLocale: { en: 'Pharmaceutical assistant' } };
      expect(jobMatchesSector(job, 'farmaceutica', 'en')).toBe(false);
      expect(jobMatchesSector(job, 'farmacisti')).toBe(true);
    }

    const architect = { title: 'Architekt für verteilte IT-Systeme', titleByLocale: { it: 'Architetto' } };
    expect(jobMatchesSector(architect, 'architetti', 'it')).toBe(false);
    expect(jobMatchesSector({ title: 'Dessinateur en génie civil' }, 'architetti')).toBe(true);
    expect(jobMatchesSector({ title: 'Architetto con attestato' }, 'architetti')).toBe(true);
    expect(jobMatchesSector({ title: 'Architecte des systèmes distribués' }, 'architetti')).toBe(false);
    expect(jobMatchesSector({ title: 'Jardinier en architecture du paysage' }, 'architetti')).toBe(false);

    for (const sector of ['camerieri', 'ristorazione'] as const) {
      expect(jobMatchesSector({ title: 'Administrateur de serveurs' }, sector)).toBe(false);
      expect(jobMatchesSector({ title: 'Ingénieur systèmes serveurs' }, sector)).toBe(false);
      expect(jobMatchesSector({ title: 'Ingénieur systèmes et réseaux serveurs' }, sector)).toBe(false);
      expect(jobMatchesSector({ title: 'Serveur-web' }, sector)).toBe(false);
      expect(jobMatchesSector({ title: 'Spécialiste des systèmes TIC Senior Serveurs et stockage' }, sector)).toBe(false);
      expect(jobMatchesSector({ title: 'Serveuse en salle' }, sector)).toBe(true);
      expect(jobMatchesSector({ title: 'Systèmes', tags: ['Serveur en salle'] }, sector)).toBe(true);
    }
  });

  it('matches engineer keywords across locales', () => {
    expect(jobMatchesSector({ title: 'Ingegnere meccanico junior' }, 'ingegneri')).toBe(true);
    expect(jobMatchesSector({ title: 'Civil Engineer Ticino' }, 'ingegneri')).toBe(true);
    expect(jobMatchesSector({ title: 'Bauingenieur ETH' }, 'ingegneri')).toBe(true);
    expect(jobMatchesSector({ title: 'Ingénieur électricien' }, 'ingegneri')).toBe(true);
    expect(jobMatchesSector({ title: 'Cassiere supermercato' }, 'ingegneri')).toBe(false);
  });

  it('matches driver keywords across locales', () => {
    expect(jobMatchesSector({ title: 'Autista camion C+E' }, 'autisti')).toBe(true);
    expect(jobMatchesSector({ title: 'Truck driver Ticino' }, 'autisti')).toBe(true);
    expect(jobMatchesSector({ title: 'Berufsfahrer Kategorie C' }, 'autisti')).toBe(true);
    expect(jobMatchesSector({ title: 'Chauffeur poids lourd' }, 'autisti')).toBe(true);
    expect(jobMatchesSector({ title: 'LKW-Fahrer Logistik' }, 'autisti')).toBe(true);
    expect(jobMatchesSector({ title: 'Software developer' }, 'autisti')).toBe(false);
  });

  it('rejects autisti false positives from non-driver titles and description-only mentions', () => {
    // "autistico" should NOT match (medical adjective, not a driving role).
    expect(jobMatchesSector(
      { title: 'Educatore per bambini con disturbo autistico' },
      'autisti',
    )).toBe(false);
    // Hotel concierge desc mentions "chauffeur service" — title is a
    // receptionist, so the autisti hub must NOT include this job.
    expect(jobMatchesSector(
      {
        title: 'Reception Manager',
        company: 'Grand Hotel Kronenhof',
        description: 'Welcome guests at the front desk; chauffeur service available on request.',
      },
      'autisti',
    )).toBe(false);
    // Generic admin role with "Fahrer" mentioned only in description.
    expect(jobMatchesSector(
      {
        title: 'Sachbearbeiter Verwaltung',
        description: 'Koordination interner Fahrer-Anfragen.',
      },
      'autisti',
    )).toBe(false);
  });

  it('matches software-developer keywords across locales', () => {
    expect(jobMatchesSector({ title: 'Sviluppatore software full-stack' }, 'sviluppatori')).toBe(true);
    expect(jobMatchesSector({ title: 'Software Engineer Backend' }, 'sviluppatori')).toBe(true);
    expect(jobMatchesSector({ title: 'Softwareentwickler Java' }, 'sviluppatori')).toBe(true);
    expect(jobMatchesSector({ title: 'Développeur Python senior' }, 'sviluppatori')).toBe(true);
    expect(jobMatchesSector({ title: 'Cuoco di partita' }, 'sviluppatori')).toBe(false);
  });

  it('matches restaurant/hospitality keywords across locales', () => {
    expect(jobMatchesSector({ title: 'Cuoco partita pesce' }, 'ristorazione')).toBe(true);
    expect(jobMatchesSector({ title: 'Cameriera pizzeria' }, 'ristorazione')).toBe(true);
    expect(jobMatchesSector({ title: 'Sous chef restaurant' }, 'ristorazione')).toBe(true);
    expect(jobMatchesSector({ title: 'Koch / Köchin Hotel' }, 'ristorazione')).toBe(true);
    expect(jobMatchesSector({ title: 'Serveur cuisinier brasserie' }, 'ristorazione')).toBe(true);
    expect(jobMatchesSector({ title: 'Software developer' }, 'ristorazione')).toBe(false);
  });

  it('matches OSS (operatori socio-sanitari) keywords across locales', () => {
    expect(jobMatchesSector({ title: 'Operatore socio-sanitario AFC' }, 'oss')).toBe(true);
    expect(jobMatchesSector({ title: 'Healthcare assistant Ticino' }, 'oss')).toBe(true);
    expect(jobMatchesSector({ title: 'Pflegeassistent EOC' }, 'oss')).toBe(true);
    expect(jobMatchesSector({ title: 'Aide-soignant a domicile' }, 'oss')).toBe(true);
    expect(jobMatchesSector({ title: 'Software engineer' }, 'oss')).toBe(false);
  });

  it('matches logistics keywords across locales', () => {
    expect(jobMatchesSector({ title: 'Logistico AFC magazzino centrale' }, 'logistica')).toBe(true);
    expect(jobMatchesSector({ title: 'Magazziniere notturno' }, 'logistica')).toBe(true);
    expect(jobMatchesSector({ title: 'Warehouse operator forklift' }, 'logistica')).toBe(true);
    expect(jobMatchesSector({ title: 'Lagerist Schicht' }, 'logistica')).toBe(true);
    expect(jobMatchesSector({ title: 'Spediteur Hauptzollamt' }, 'logistica')).toBe(true);
    expect(jobMatchesSector({ title: 'Logisticien CFC' }, 'logistica')).toBe(true);
    expect(jobMatchesSector({ title: 'Cuoco partita pesce' }, 'logistica')).toBe(false);
  });

  it('matches magazzino (warehouse) keywords, including the Swiss "impiegato/a in logistica" vocational title', () => {
    expect(jobMatchesSector({ title: 'Magazziniere notturno' }, 'magazzino')).toBe(true);
    expect(jobMatchesSector({ title: 'Warehouse operator' }, 'magazzino')).toBe(true);
    expect(jobMatchesSector({ title: 'Lagerist Schicht' }, 'magazzino')).toBe(true);
    expect(jobMatchesSector({ title: 'Impiegato/a in logistica (100%)' }, 'magazzino')).toBe(true);
    expect(jobMatchesSector({ title: "Apprendistato: Impiegato/a in logistica" }, 'magazzino')).toBe(true);
    expect(jobMatchesSector({ title: 'Impiegato/a in logistica AFC' }, 'magazzino')).toBe(true);
    expect(jobMatchesSector({ title: 'Logistiker/in EFZ' }, 'magazzino')).toBe(true);
    // a bare "Logistica" department/category label on an unrelated job must NOT
    // count as a magazzino match — only title phrasing that actually names the
    // warehouse/logistics-operative role does.
    expect(
      jobMatchesSector(
        { title: 'Stage nel settore eventi e mediapartenariati', category: 'Logistica' },
        'magazzino',
      ),
    ).toBe(false);
    expect(jobMatchesSector({ title: 'Responsabile marketing digitale' }, 'magazzino')).toBe(false);
  });

  it('matches apprenticeships across locales, and sends internships to their own hub', () => {
    expect(jobMatchesSector({ title: 'Apprendista cuoco AFC' }, 'apprendistato')).toBe(true);
    // In Ticino a «tirocinio» that leads to an AFC or CFP is the apprenticeship itself.
    expect(jobMatchesSector({ title: 'Contratto di tirocinio cuoco AFC' }, 'apprendistato')).toBe(true);
    for (const title of ['Tirocinio formativo bancario', 'Software Engineering Intern']) {
      expect(jobMatchesSector({ title }, 'stage')).toBe(true);
      expect(jobMatchesSector({ title }, 'apprendistato')).toBe(false);
    }
    expect(jobMatchesSector({ title: 'Lehrstelle Informatiker EFZ' }, 'apprendistato')).toBe(true);
    expect(jobMatchesSector({ title: 'Lehrling Kaufmann' }, 'apprendistato')).toBe(true);
    expect(jobMatchesSector({ title: 'Apprenti boucher CFC' }, 'apprendistato')).toBe(true);
    expect(jobMatchesSector({ title: 'Apprentissage de commerce' }, 'apprendistato')).toBe(true);
    expect(jobMatchesSector({ title: 'Senior backend developer' }, 'apprendistato')).toBe(false);
  });

  it('media matcher is anchored to media-industry titles, not "scuola media" / "social media"', () => {
    expect(jobMatchesSector({ title: 'Media Manager azienda editoriale' }, 'media')).toBe(true);
    expect(jobMatchesSector({ title: 'Digital Media Specialist' }, 'media')).toBe(true);
    expect(jobMatchesSector({ title: 'Giornalista redazione Ticino' }, 'media')).toBe(true);
    // false positives the tightened regex must now reject:
    expect(jobMatchesSector({ title: 'Docente scuola media' }, 'media')).toBe(false);
    expect(jobMatchesSector({ title: 'Social Media Manager' }, 'media')).toBe(false);
  });

  it('industria matcher requires a production qualifier on "operaio", not generic labour', () => {
    expect(jobMatchesSector({ title: 'Operaio di produzione metalli' }, 'industria')).toBe(true);
    expect(jobMatchesSector({ title: 'Operaio metalmeccanico CNC' }, 'industria')).toBe(true);
    expect(jobMatchesSector({ title: 'Produktionsmitarbeiter Schicht' }, 'industria')).toBe(true);
    // generic / non-manufacturing operaio must no longer land on industria:
    expect(jobMatchesSector({ title: 'Operaio edile cantiere' }, 'industria')).toBe(false);
    expect(jobMatchesSector({ title: 'Operaio agricolo stagionale' }, 'industria')).toBe(false);
  });

  it('tecnici matcher keeps technician role nouns but drops the German adjective "technisch"', () => {
    expect(jobMatchesSector({ title: 'Tecnico di manutenzione' }, 'tecnici')).toBe(true);
    expect(jobMatchesSector({ title: 'Techniker Instandhaltung EFZ' }, 'tecnici')).toBe(true);
    expect(jobMatchesSector({ title: 'Service technician field' }, 'tecnici')).toBe(true);
    // "technisch" as an adjective (non-technician role) must no longer match:
    expect(jobMatchesSector({ title: 'Technischer Kaufmann Einkauf' }, 'tecnici')).toBe(false);
    expect(jobMatchesSector({ title: 'Technische Leitung Reinigung' }, 'tecnici')).toBe(false);
  });
});

describe('jobSectorLanding — counts and filtering', () => {
  const baseDesc = 'word '.repeat(60);

  it('counts only active, sector-matching jobs per locale', () => {
    const jobs = [
      { title: 'Infermiere Lugano', description: baseDesc, location: 'Lugano' },
      { title: 'Infermiere expired', description: baseDesc, expired: true, location: 'Lugano' },
      { title: 'Educatore', description: baseDesc, location: 'Bellinzona' },
      { title: 'Casa anziani assistente', description: baseDesc, location: 'Mendrisio' },
      { title: 'Software Engineer', description: baseDesc, location: 'Lugano' },
      { title: 'Infermiere thin', description: 'short', location: 'Lugano' },
    ];
    const counts = countSectorJobsByLocale(jobs);
    expect(counts.it.infermieri).toBe(1);
    expect(counts.it['case-anziani']).toBe(1);
    expect(counts.it.educatori).toBe(1);
  });

  it('keeps the observed TI zero-sector aliases visible to the coverage metric (#9938)', () => {
    const jobs = [
      {
        title: 'Junior Legal – Banca del Sempione (Lugano)',
        category: 'legal',
        description: baseDesc,
      },
      {
        title: 'Disegnatore di ingegneria civile (M/F/X) - Ticino',
        category: 'drafting',
        description: baseDesc,
      },
    ];
    const counts = countSectorJobsByLocale(jobs);
    expect(counts.it.avvocati).toBe(1);
    expect(counts.it.architetti).toBe(1);
  });

  it('uses source-backed sector metadata for generic roles at energy employers (#9938)', () => {
    const dxtJob = {
      title: 'Junior Accountant',
      category: 'general',
      sector: 'Energia / Trading materie prime',
      description: baseDesc,
    };

    expect(jobMatchesSector({ ...dxtJob, sector: undefined }, 'energia')).toBe(false);
    expect(jobMatchesSector(dxtJob, 'energia')).toBe(true);
    expect(countSectorJobsByLocale([dxtJob]).it.energia).toBe(1);

    expect(jobMatchesSector({
      title: 'Capo Progetto Sistemi di Sicurezza 80–100%',
      sector: 'Industria e tecnologia (automazione, energia, infrastrutture digitali)',
    }, 'energia')).toBe(false);

    // Body prose remains excluded: only the crawler's bounded metadata fixes
    // the gap, not a broad description scan that could create false matches.
    expect(jobMatchesSector({ title: 'Junior Accountant', description: 'energy '.repeat(60) }, 'energia')).toBe(false);
  });

  it('per-locale needsRetranslation excludes from that locale only', () => {
    const jobs = [
      {
        title: 'Infermiere Lugano',
        description: baseDesc,
        descriptionByLocale: { en: baseDesc },
        location: 'Lugano',
        needsRetranslation: { de: true, fr: true },
      },
    ];
    const counts = countSectorJobsByLocale(jobs);
    expect(counts.it.infermieri).toBe(1);
    expect(counts.en.infermieri).toBe(1);
    expect(counts.de.infermieri).toBe(0);
    expect(counts.fr.infermieri).toBe(0);
  });

  it('a mistranslated titleByLocale entry in ONE locale must not leak a false sector match into the OTHER locales (#4715)', () => {
    // Real-world case: an EOC "Levatrice / ostetrica" (midwife) job whose FR
    // machine translation was corrupted to "Serveur / sage-femme" — "serveur"
    // (waiter) false-matches the `camerieri` sector. Before locale-scoping,
    // jobMatchesSector joined every titleByLocale value into one haystack, so
    // this ONE bad FR translation polluted the IT/EN/DE counts and listings
    // too, even though none of those locales' own text mentions a waiter.
    const midwifeJob = {
      title: 'Levatrice / ostetrica',
      description: baseDesc,
      descriptionByLocale: { en: baseDesc, de: baseDesc, fr: baseDesc },
      titleByLocale: {
        it: 'Levatrice/ostetrica',
        en: 'Leverage / midwife',
        de: 'Hebelwirkung/Hebamme',
        fr: 'Serveur / sage-femme',
      },
    };
    const counts = countSectorJobsByLocale([midwifeJob]);
    expect(counts.it.camerieri).toBe(0);
    expect(counts.en.camerieri).toBe(0);
    expect(counts.de.camerieri).toBe(0);
    expect(counts.fr.camerieri).toBe(1);

    expect(filterSectorJobs([midwifeJob], 'camerieri', 'it')).toHaveLength(0);
    expect(filterSectorJobs([midwifeJob], 'camerieri', 'fr')).toHaveLength(1);

    // Two-arg jobMatchesSector (no locale) keeps its existing locale-agnostic
    // behavior — matches because the FR slot alone contains "serveur".
    expect(jobMatchesSector(midwifeJob, 'camerieri')).toBe(true);
    expect(jobMatchesSector(midwifeJob, 'camerieri', 'it')).toBe(false);
    expect(jobMatchesSector(midwifeJob, 'camerieri', 'fr')).toBe(true);
  });

  it('filterSectorJobs sorts by datePosted desc and caps at maxJobs', () => {
    const jobs = [
      { title: 'Infermiere A', description: baseDesc, postingDateSource: 'reported', datePosted: new Date(Date.now() - 4 * 86400000).toISOString() },
      { title: 'Infermiere B', description: baseDesc, postingDateSource: 'reported', datePosted: new Date(Date.now() - 86400000).toISOString() },
      { title: 'Infermiere C', description: baseDesc, postingDateSource: 'reported', datePosted: new Date(Date.now() - 9 * 86400000).toISOString() },
      { title: 'Software Engineer', description: baseDesc, postingDateSource: 'reported', datePosted: new Date().toISOString() },
    ];
    const filtered = filterSectorJobs(jobs, 'infermieri', 'it', 50);
    expect(filtered).toHaveLength(3);
    expect(filtered[0].title).toBe('Infermiere B');
    expect(filtered[2].title).toBe('Infermiere C');

    const capped = filterSectorJobs(jobs, 'infermieri', 'it', 2);
    expect(capped).toHaveLength(2);
  });

  it('handles missing/malformed jobs gracefully', () => {
    expect(countSectorJobsByLocale([] as never[]).it.infermieri).toBe(0);
    expect(countSectorJobsByLocale(null as unknown as never[]).it.infermieri).toBe(0);
    expect(filterSectorJobs([], 'infermieri', 'it')).toEqual([]);
  });
});

describe('router — sector hub URLs', () => {
  beforeEach(() => {
    vi.stubGlobal('history', {
      pushState: vi.fn(),
      replaceState: vi.fn(),
      state: null,
    });
    vi.stubGlobal('window', {
      ...(globalThis as any).window,
      location: { pathname: '/', search: '', hash: '' },
      history: (globalThis as any).history,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      scrollTo: vi.fn(),
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const cases = [
    { locale: 'it', sector: 'infermieri', path: '/cerca-lavoro-ticino/infermieri/' },
    { locale: 'it', sector: 'case-anziani', path: '/cerca-lavoro-ticino/case-anziani/' },
    { locale: 'it', sector: 'educatori', path: '/cerca-lavoro-ticino/educatori/' },
    { locale: 'it', sector: 'ingegneri', path: '/cerca-lavoro-ticino/ingegneri/' },
    { locale: 'it', sector: 'autisti', path: '/cerca-lavoro-ticino/autisti/' },
    { locale: 'it', sector: 'sviluppatori', path: '/cerca-lavoro-ticino/sviluppatori/' },
    { locale: 'it', sector: 'ristorazione', path: '/cerca-lavoro-ticino/ristorazione/' },
    { locale: 'en', sector: 'infermieri', path: '/en/find-jobs-ticino/nurses/' },
    { locale: 'en', sector: 'case-anziani', path: '/en/find-jobs-ticino/elderly-care/' },
    { locale: 'en', sector: 'educatori', path: '/en/find-jobs-ticino/educators/' },
    { locale: 'en', sector: 'ingegneri', path: '/en/find-jobs-ticino/engineers/' },
    { locale: 'en', sector: 'autisti', path: '/en/find-jobs-ticino/drivers/' },
    { locale: 'en', sector: 'sviluppatori', path: '/en/find-jobs-ticino/developers/' },
    { locale: 'en', sector: 'ristorazione', path: '/en/find-jobs-ticino/restaurants/' },
    { locale: 'de', sector: 'infermieri', path: '/de/jobs-im-tessin/pflegepersonal/' },
    { locale: 'de', sector: 'case-anziani', path: '/de/jobs-im-tessin/altenpflege/' },
    { locale: 'de', sector: 'educatori', path: '/de/jobs-im-tessin/erzieher/' },
    { locale: 'de', sector: 'ingegneri', path: '/de/jobs-im-tessin/ingenieure/' },
    { locale: 'de', sector: 'autisti', path: '/de/jobs-im-tessin/fahrer/' },
    { locale: 'de', sector: 'sviluppatori', path: '/de/jobs-im-tessin/entwickler/' },
    { locale: 'de', sector: 'ristorazione', path: '/de/jobs-im-tessin/gastronomie/' },
    { locale: 'fr', sector: 'infermieri', path: '/fr/trouver-emploi-tessin/infirmiers/' },
    { locale: 'fr', sector: 'case-anziani', path: '/fr/trouver-emploi-tessin/maisons-retraite/' },
    { locale: 'fr', sector: 'educatori', path: '/fr/trouver-emploi-tessin/educateurs/' },
    { locale: 'fr', sector: 'ingegneri', path: '/fr/trouver-emploi-tessin/ingenieurs/' },
    { locale: 'fr', sector: 'autisti', path: '/fr/trouver-emploi-tessin/chauffeurs/' },
    { locale: 'fr', sector: 'sviluppatori', path: '/fr/trouver-emploi-tessin/developpeurs/' },
    { locale: 'fr', sector: 'ristorazione', path: '/fr/trouver-emploi-tessin/restauration/' },
    { locale: 'it', sector: 'oss', path: '/cerca-lavoro-ticino/operatori-socio-sanitari/' },
    { locale: 'it', sector: 'logistica', path: '/cerca-lavoro-ticino/logistica/' },
    { locale: 'en', sector: 'oss', path: '/en/find-jobs-ticino/healthcare-assistants/' },
    { locale: 'en', sector: 'logistica', path: '/en/find-jobs-ticino/logistics/' },
    { locale: 'de', sector: 'oss', path: '/de/jobs-im-tessin/pflegeassistenten/' },
    { locale: 'de', sector: 'logistica', path: '/de/jobs-im-tessin/logistik/' },
    { locale: 'fr', sector: 'oss', path: '/fr/trouver-emploi-tessin/aides-soignants/' },
    { locale: 'fr', sector: 'logistica', path: '/fr/trouver-emploi-tessin/logistique/' },
    { locale: 'it', sector: 'apprendistato', path: '/cerca-lavoro-ticino/apprendistato/' },
    { locale: 'en', sector: 'apprendistato', path: '/en/find-jobs-ticino/apprenticeships/' },
    { locale: 'de', sector: 'apprendistato', path: '/de/jobs-im-tessin/lehrstellen/' },
    { locale: 'fr', sector: 'apprendistato', path: '/fr/trouver-emploi-tessin/apprentissages/' },
  ] as const;

  for (const c of cases) {
    it(`parsePath resolves ${c.path} → jobBoardSector=${c.sector}`, () => {
      const r = parsePath(c.path);
      expect(r.locale).toBe(c.locale);
      expect(r.route.activeTab).toBe('job-board');
      expect(r.route.jobBoardSector).toBe(c.sector);
      expect(r.notFoundPath).toBeUndefined();
    });

    it(`buildPath emits clean URL for ${c.locale}/${c.sector}`, () => {
      const out = buildPath(
        { activeTab: 'job-board', jobBoardSector: c.sector },
        c.locale,
      );
      expect(out).toBe(c.path);
    });
  }

  it('does not collide with city hubs', () => {
    const r = parsePath('/cerca-lavoro-ticino/lugano/');
    expect(r.route.jobBoardSector).toBeUndefined();
    expect(r.route.jobBoardCity).toBe('lugano');
  });

  it('non-hub slugs still resolve as legacy jobSlug', () => {
    const r = parsePath('/cerca-lavoro-ticino/some-random-job/');
    expect(r.route.activeTab).toBe('job-board');
    expect(r.route.jobBoardSector).toBeUndefined();
    expect(r.route.jobBoardCity).toBeUndefined();
    expect(r.route.jobSlug).toBe('some-random-job');
  });

  it('marks sector hub routes as staticOverlay so the SPA preserves the static SEO HTML', () => {
    // Regression: without staticOverlay the lite-shell relied on a runtime
    // DOM probe of `main.seo-static-content`. If the static file was ever
    // missing (build hiccup, deploy mid-rebuild), the SPA would silently
    // fall through to a generic JobBoard listing — losing sector filtering.
    const r = parsePath('/cerca-lavoro-ticino/infermieri/');
    expect(r.route.jobBoardSector).toBe('infermieri');
    expect(r.route.staticOverlay).toBe(true);
  });

  it('city hub routes do NOT set staticOverlay (different chrome path)', () => {
    // City hubs have their own editorial slug + redirect flow, no need
    // for the staticOverlay flag — keep this test as a guard against
    // accidental cross-contamination.
    const r = parsePath('/cerca-lavoro-ticino/lugano/');
    expect(r.route.jobBoardCity).toBe('lugano');
    expect(r.route.staticOverlay).toBeFalsy();
  });

  // Regression pinning the lavoro-part-time hydration bug (2026-04-30):
  // parsePath used to fall through to `jobSlug: 'lavoro-part-time'` because
  // the staticOverlay guard only covered today/recency landings. The SPA
  // then re-rendered the URL as a synthetic job-detail page (H1 derived
  // from the slug — "Lavoro Part Time"), clobbering the build-time hub
  // HTML. resolveEditorialJobLandingDescriptor now catches every editorial
  // landing kind, so each one resolves to staticOverlay.
  describe('editorial landing slugs all set staticOverlay (no jobSlug fallthrough)', () => {
    const cases: Array<{ path: string; label: string }> = [
      // part-time hubs (the original bug)
      { path: '/cerca-lavoro-ticino/lavoro-part-time/', label: 'IT part-time' },
      { path: '/en/find-jobs-ticino/part-time-jobs/', label: 'EN part-time' },
      { path: '/de/jobs-im-tessin/teilzeit-jobs/', label: 'DE part-time' },
      { path: '/fr/trouver-emploi-tessin/emploi-temps-partiel/', label: 'FR part-time' },
      // official-gazette
      { path: '/cerca-lavoro-ticino/foglio-ufficiale-offerte-di-lavoro-ticino/', label: 'IT official-gazette' },
      // location-only landing
      { path: '/cerca-lavoro-ticino/ricerca-lugano/', label: 'IT location landing' },
      // location-type combo
      { path: '/cerca-lavoro-ticino/ricerca-lugano-part-time/', label: 'IT location-type' },
    ];
    for (const c of cases) {
      it(c.label, () => {
        const r = parsePath(c.path);
        expect(r.route.activeTab).toBe('job-board');
        expect(r.route.staticOverlay).toBe(true);
        expect(r.route.jobSlug).toBeUndefined();
      });
    }
  });
});

describe('assertSectorHubTablesComplete / findMissingSectorHubEntries — follow-up #3608 item 2', () => {
  // `Record<JobBoardLocale, Record<SectorHubKey, string>>` is not enforced at
  // build time (`vite build` transpiles via esbuild, no `tsc` pass) — these
  // tests exercise the runtime completeness guard directly rather than
  // relying on the type annotation alone.
  type Table = Record<'it' | 'en' | 'de' | 'fr', Record<SectorHubKey, string>>;

  it('does not throw against the real production tables', () => {
    expect(() => assertSectorHubTablesComplete()).not.toThrow();
  });

  it('reports zero missing entries for a fully-populated synthetic table', () => {
    const complete = {
      it: { infermieri: 'infermieri' },
      en: { infermieri: 'nurses' },
    } as unknown as Table;
    const missing = findMissingSectorHubEntries(
      [['TEST_TABLE', complete]],
      ['it', 'en'],
      ['infermieri'] as SectorHubKey[],
    );
    expect(missing).toEqual([]);
  });

  it('flags a missing key, an undefined value, and an empty-string value by table.locale.sector label', () => {
    const incomplete = {
      it: { infermieri: 'infermieri', autisti: '' }, // empty string
      en: { infermieri: 'nurses' }, // 'autisti' key missing entirely
    } as unknown as Table;
    const missing = findMissingSectorHubEntries(
      [['TEST_TABLE', incomplete]],
      ['it', 'en'],
      ['infermieri', 'autisti'] as SectorHubKey[],
    );
    expect(missing.sort()).toEqual(
      ['TEST_TABLE.en.autisti', 'TEST_TABLE.it.autisti'].sort(),
    );
  });

  it('checks both SECTOR_HUB_SLUG and SECTOR_HUB_DISPLAY when a table is entirely absent for a locale', () => {
    const slugTable = { it: { infermieri: 'infermieri' } } as unknown as Table;
    const displayTable = { it: { infermieri: 'Infermieri' } } as unknown as Table;
    const missing = findMissingSectorHubEntries(
      [
        ['SECTOR_HUB_SLUG', slugTable],
        ['SECTOR_HUB_DISPLAY', displayTable],
      ],
      ['it', 'de'],
      ['infermieri'] as SectorHubKey[],
    );
    expect(missing.sort()).toEqual(
      ['SECTOR_HUB_DISPLAY.de.infermieri', 'SECTOR_HUB_SLUG.de.infermieri'].sort(),
    );
  });
});

describe('Swiss job titles from the sector audit', () => {
  const cases = [
    ['de', 'edilizia', 'Maler/in für Tapezierarbeiten', true],
    ['de', 'edilizia', 'Anlagen- und Apparatebauer/in', false],
    ['de', 'meccanici', 'Polymechaniker/in für CNC-Fräsen', true],
    ['de', 'meccanici', 'Montage-Elektriker', false],
    ['de', 'commercio', 'Detailhandelsfachfrau:mann', true],
    ['fr', 'commercio', 'Spécialiste de la vente au détail', true],
    ['fr', 'commercio', 'Policier·ère de la police des transports', false],
    ['de', 'idraulici', 'Mitarbeiter*in Unterhalt Lüftungsanlagen', true],
    ['fr', 'idraulici', 'Installateur sanitaire', true],
    ['fr', 'idraulici', 'Technicien en radiologie', false],
    ['fr', 'oss', 'CTR ASSC', true],
    ['de', 'oss', 'Fachfrau Gesundheit EFZ', true],
    ['de', 'oss', 'Fachfrau Betriebsunterhalt EFZ', false],
    ['de', 'educatori', 'Fachfrau Betreuung', true],
    ['de', 'educatori', 'Fachfrau Gesundheit EFZ', false],
    ['de', 'case-anziani', 'Pflegeassistent im Alterszentrum', true],
    ['fr', 'case-anziani', 'Infirmier en EMS', true],
    ['de', 'case-anziani', 'Lernende Fachperson Gesundheit EFZ Seniorenpark', true],
    ['de', 'case-anziani', 'Stationsleitung Langzeitbereich', true],
    ['it', 'case-anziani', 'Custode presso il Centro anziani', true],
    ['it', 'case-anziani', 'Concorso presso l’Istituto per anziani', true],
    ['fr', 'case-anziani', 'Laborantin chez EMS-Chemie', false],
    ['fr', 'case-anziani', 'Responsable des systèmes', false],
    ['de', 'camerieri', 'Servicefachperson', true],
    ['de', 'camerieri', 'Service-Mitarbeiter:in', true],
    ['de', 'camerieri', 'Systemgastronomiefachfrau:mann EFZ', true],
    ['de', 'camerieri', 'Koch / Köchin in der Systemgastronomie', false],
    ['de', 'camerieri', 'Mitarbeiter im Service Desk', false],
    ['de', 'camerieri', 'Servicemitarbeiter Kundenservice', false],
    ['fr', 'camerieri', 'Employée de restaurant', true],
    ['fr', 'camerieri', 'Employé de service civil', false],
    ['fr', 'camerieri', 'Serveurs et stockage', false],
    ['fr', 'camerieri', 'Serveurs et réseaux', false],
    ['fr', 'camerieri', 'Serveurs et networking', false],
    ['fr', 'camerieri', "Serveur d'applications", false],
    ['fr', 'camerieri', 'Serveur d’application', false],
    ['fr', 'ristorazione', 'Serveurs et stockage', false],
    ['fr', 'ristorazione', 'Serveurs et réseaux', false],
    ['fr', 'ristorazione', 'Serveurs et networking', false],
    ['fr', 'ristorazione', "Serveur d'applications", false],
    ['fr', 'ristorazione', 'Serveur d’application', false],
    ['it', 'camerieri', 'Addetta alla sala', true],
    ['it', 'camerieri', 'Addetta alla reception', false],
    ['de', 'contabili', 'Sachbearbeiter Finanzbuchhaltung', true],
    ['fr', 'contabili', 'Spécialiste en comptabilité', true],
    ['de', 'contabili', 'Sachbearbeiter Kundendienst', false],
    ['de', 'autisti', 'Lastwagenführer', true],
    ['fr', 'autisti', 'Chauffeuse', true],
    ['de', 'autisti', 'Polizist:in Transportpolizei', false],
    ['de', 'informatica', 'Applikationsbetreuer', true],
    ['en', 'informatica', 'Data Centre Technician', true],
    ['en', 'informatica', 'Department Manager', false],
    ['en', 'orologeria', 'Watch Services Specialist', true],
    ['en', 'orologeria', 'Night Watch', false],
    ['fr', 'farmacisti', 'Assistante en pharmacie', true],
    ['de', 'farmacisti', 'Fachfrau Gesundheit EFZ', false],
    ['de', 'media', 'Unternehmenskommunikation', true],
    ['de', 'media', 'Türkommunikationssysteme', false],
  ] as const;

  it.each(cases)('%s / %s / %s → %s', (locale, sector, title, expected) => {
    expect(jobMatchesSector({ title }, sector, locale)).toBe(expected);
    expect(jobMatchesSector({ titleByLocale: { [locale]: title } }, sector, locale)).toBe(expected);
  });

  it('scopes the new signals to titles and elderly-care organisations', () => {
    expect(jobMatchesSector({ category: 'Servicefachperson' }, 'camerieri', 'de')).toBe(false);
    expect(jobMatchesSector({ titleByLocale: { de: 'Servicefachperson' } }, 'camerieri', 'fr')).toBe(false);
    expect(jobMatchesSector({ company: 'EMS du Parc' }, 'case-anziani', 'fr')).toBe(true);
    expect(jobMatchesSector({ company: 'EMS-Chemie' }, 'case-anziani', 'fr')).toBe(false);
  });

  it.each([
    ['home with its residents', 'Pflegefachperson HF', 'Stiftung Lindenhalde', 'In unserem Alterszentrum betreust du 60 Bewohnerinnen und Bewohner.'],
    ['nursing home, residents as a verb form', 'Koch EFZ', 'Haus am Bach', 'Du kochst für die Bewohnenden unseres Pflegeheims.'],
    ['French acronym', 'Infirmier', 'Fondation du Parc', 'Au sein de notre EMS, vous accompagnez les résidents au quotidien.'],
    ['hospitality employer', 'Cuisinier', 'Esempio Hospitality Group', 'Dans cet EMS, les résidents mangent sur place.'],
    ['French workplace, residents in the next sentence', 'Gestionnaire en intendance', 'Réseau Santé Esempio', 'Pour le service de gériatrie de l’EMS du village. Veiller au confort des résidents.'],
    ['French inclusive plural', 'Aide-soignant-e', 'Fondation du Parc', "Vous travaillez en EMS auprès des résident·e·s."],
    ['English text', 'Registered nurse', 'Lakeside Care', 'You look after the residents of our nursing home.'],
    ['French home of the employer, no residents named', 'Infirmière', 'Résidence du Lac', 'Nous recrutons une infirmière pour notre maison de retraite.'],
    ['German home of the employer, no residents named', 'Koch EFZ', 'Haus am Bach', 'In unserem modernen Alters- und Pflegeheim kochst du täglich frisch.'],
    ['English home of the employer, no residents named', 'Chef', 'Lakeside Care', 'Join the kitchen of our private nursing home.'],
    ['Italian home named in the text', 'Cuoco', 'Comune di Montescuro', 'Assunzione presso la casa per anziani comunale.'],
    ['Italian home as employer', 'Manutentore', 'Istituto Centro anziani Montescuro', 'Lavori di manutenzione.'],
  ])('lists an elderly-care job read from the text: %s', (_case, title, company, description) => {
    expect(jobMatchesSector({ title, company, description }, 'case-anziani')).toBe(true);
    expect(jobMatchesSector({ title, company, descriptionByLocale: { de: description } }, 'case-anziani', 'de')).toBe(true);
  });

  it.each([
    ['electronics manufacturing', 'Supplier Quality Engineer', 'Elettronica Esempio SA', 'You manage our EMS suppliers for PCBA and cables.'],
    ['energy management system', 'Project Engineer', 'Batterie Esempio SA', 'Interfaces between PCS, EMS/SCADA and auxiliary systems. Open to residents of Switzerland.'],
    ['inspection of many institutions', 'Inspecteur en santé', 'Canton Esempio', 'Surveillance des institutions (soins à domicile, EMS, entreprises). Un système de santé pour les résidents du canton.'],
    ['energy system next to a sentence on residents', 'Électricien', 'Alpina', 'Nous accompagnons les résidents. Le système EMS gère l’énergie.'],
    ['village', 'Pizzaiolo', 'Kurier Esempio', 'Dein Arbeitsort ist Domat/Ems.'],
    ['caterer that serves homes', 'Kommissionierer', 'Menü Esempio AG', 'Wir beliefern Schulen und Pflegeheime.'],
    ['home-care service of a foundation', 'Pflegefachperson HF', 'Spitex Esempio', 'Die Spitex gehört zur Stiftung Alterszentrum.'],
    ['experience asked by an employer elsewhere', 'Infirmier référent', 'Soins à domicile Esempio', 'Expérience dans le domaine médico-social.'],
    ['physiotherapist who also visits homes', 'Physiotherapeut', 'Physio Esempio', 'Betreuung unserer Kunden im Altersheim möglich.'],
    ['family doctor who also visits homes', 'Hausärztin', 'Praxis Esempio', 'Hausbesuche und Visiten in Alters- und Pflegeheimen.'],
    ['supplier of homes', 'Sales manager', 'Medtech Esempio', 'You advise our nursing home customers.'],
    ['hospital group that owns a home', 'Infirmier', 'Hôpital Esempio', 'Le site comprend aussi notre maison de retraite.'],
    ['hospital with a nursing ward', 'Radiologiefachperson', 'Spital Esempio', '188 Betten im Akutbereich und 126 Betten in der Langzeitpflege für unsere Bewohner.'],
    ['hospital group with homes', 'Électricien', 'Ensemble hospitalier Esempio', "Le groupe compte deux EMS et leurs résidents."],
    ['hospitals, umlaut plural', 'Operationstechnik HF', 'Spitäler Esempio AG', 'Dazu gehören die Seniorenzentren mit ihren Bewohnern.'],
  ])('leaves out a job that only mentions a home: %s', (_case, title, company, description) => {
    expect(jobMatchesSector({ title, company, description }, 'case-anziani')).toBe(false);
    expect(jobMatchesSector({ title, company, descriptionByLocale: { de: description } }, 'case-anziani', 'de')).toBe(false);
  });

  it('leaves the assistant doctors of a hospital with a home out of the care homes', () => {
    const company = 'OSCAM – Ospedale e Casa Anziani Malcantonese';
    expect(jobMatchesSector({ title: 'Concorso generale 2026', company }, 'case-anziani')).toBe(true);
    for (const title of ['Concorso generale assunzione medico assistente 2025-2026', 'Medici assistenti', 'Assistenzärztin 80%', 'Médecin assistant']) {
      expect(jobMatchesSector({ title, company, titleByLocale: { en: 'Nursing home' } }, 'case-anziani', 'en')).toBe(false);
    }
  });

  it('still lists a hospital ad whose title names the home', () => {
    expect(jobMatchesSector({ title: 'Lernende Fachperson Gesundheit, Seniorenzentrum', company: 'Spitäler Esempio AG' }, 'case-anziani')).toBe(true);
  });
});

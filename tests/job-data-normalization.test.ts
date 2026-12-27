import { describe, expect, it } from 'vitest';
import {
  CRAWLED_COMPANY_LOGOS,
  formatJobLocation,
 hostFromExternalUrl,
  isMultiLocation,
  MAX_JOB_SLUG_LENGTH,
  normalizeJobCategory,
  declaredJobContract,
  normalizeJobContract,
  resolveCompanyLogoUrl,
  resolveCompanyWebsiteHost,
 PART_TIME_MAX_WORKLOAD,
  sameOrg,
  statedWorkloadPercent,
  truncateJobSlug,
} from '@/services/jobDataNormalization';
import { resolveBrandLogoUrl } from '@/build-plugins/shared/seoContentTokens';

describe('jobDataNormalization', () => {
 it('derives hosts only from web URLs', () => {
  expect(hostFromExternalUrl('https://jobs.example.com/offer/1')).toBe('example.com');
  expect(hostFromExternalUrl('HTTP://www.example.com/offer/1')).toBe('example.com');
  expect(hostFromExternalUrl('ftp://example.com/offer/1')).toBe('');
  expect(hostFromExternalUrl('mailto:jobs@example.com')).toBe('');
  expect(hostFromExternalUrl('data:text/plain,example.com')).toBe('');
  expect(hostFromExternalUrl('not a URL')).toBe('');
 });

  it('normalizes noisy category labels into canonical categories', () => {
    expect(normalizeJobCategory('General Services', 'Manutentore Elettromeccanico')).toBe('engineering');
    expect(normalizeJobCategory('general-services', '')).toBe('admin');
    expect(normalizeJobCategory('R&D', 'R&D Software Engineer Robotics')).toBe('tech');
  });

  it('normalizes non-canonical contracts into canonical contracts', () => {
    expect(normalizeJobContract('permanent')).toBe('full-time');
    expect(normalizeJobContract('80%')).toBe('part-time');
    expect(normalizeJobContract('', 'Thesis R&D Orthopedics')).toBe('internship');
  });

  it('keeps shared workload, location, and organisation helpers available to cached SPA chunks', () => {
    expect(PART_TIME_MAX_WORKLOAD).toBe(90);
    expect(statedWorkloadPercent('Pensum 60%')).toBe(60);
    expect(formatJobLocation('Lugano', 'TI')).toBe('Lugano (TI)');
    expect(sameOrg('jobs.example.ch', 'careers.example.ch')).toBe(true);
  });

  it('only resolves registrable hosts from HTTP and HTTPS job URLs', () => {
    for (const value of [
      'ftp://jobs.example.co.uk/opening',
      'file://jobs.example.co.uk/opening',
      'mailto:jobs@example.co.uk',
      'data:text/plain,jobs.example.co.uk',
      'not a URL',
    ]) {
      expect(hostFromExternalUrl(value), value).toBe('');
    }

    expect(hostFromExternalUrl('https://jobs.example.co.uk/opening')).toBe('example.co.uk');
    expect(hostFromExternalUrl('http://jobs.example.co.uk/opening')).toBe('example.co.uk');
  });

  it('does not misclassify full-time roles whose description merely contains "intern"/"stage" as a substring (issue: UBS M&A Business Strategist flagged as internship)', () => {
    expect(
      normalizeJobContract(
        'full-time',
        'Group M&A - Business Strategist',
        'prepare high-quality presentations and materials for internal and external stakeholders',
      ),
    ).toBe('full-time');
    expect(normalizeJobContract('full-time', 'International Sales Manager', '')).toBe('full-time');
    expect(normalizeJobContract('full-time', 'Backstage Crew Technician', '')).toBe('full-time');
  });

  it('still detects genuine internship/stage signals as standalone words or plurals', () => {
    expect(normalizeJobContract('', 'Stage de formation en informatique')).toBe('internship');
    expect(normalizeJobContract('', 'Plusieurs stages disponibles cet ete')).toBe('internship');
    expect(normalizeJobContract('', 'Summer Intern, Investment Banking')).toBe('internship');
    expect(normalizeJobContract('Internship', '')).toBe('internship');
    expect(normalizeJobContract('', 'Multiple Internships available')).toBe('internship');
  });

  // «temp» is inside «tempo pieno» and «temps plein», «befristet» inside «unbefristet».
  it.each([
    [undefined, 'Elettromeccanico a tempo pieno', 'full-time'],
    ['', 'Mécanicien à temps plein', 'full-time'],
    ['Unbefristet', 'Elektriker', 'permanent'],
    ['', 'Contratto a tempo indeterminato', 'permanent'],
    ['fixed-term', 'Contabile', 'fixed-term'],
    ['Befristet', 'Buchhalter', 'fixed-term'],
    ['temporary', 'Magazziniere', 'temporary'],
    ['full-time', 'Docente temporaneo', 'temporary'],
    ['FULL_TIME', 'Contabile', 'full-time'],
    ['', 'Consulente previdenziale', null],
    ['', 'Responsabile del progetto', null],
    ['', 'Elettromeccanico', null],
    ['other', 'Contract Manager', null],
    ['apprenticeship', 'Elettromeccanico', 'internship'],
    ['', 'Apprenticeship Manager', null],
  ] as const)('declares from source %s and title %s: %s', (source, title, expected) => {
    expect(declaredJobContract(source, title)).toBe(expected);
  });

  it('resolves Medacta website host even when the job URL is hosted on Allibo', () => {
    const host = resolveCompanyWebsiteHost({
      company: 'Medacta International SA',
      companyKey: 'medacta-international',
      companyDomain: 'joblink.allibo.com',
      url: 'https://joblink.allibo.com/ats3/job-offer.aspx?DM=1818&ID=89446&LN=IT&FT=465&SG=2',
    });

    expect(host).toBe('medacta.com');
  });

  it('returns Medacta official SVG logo override instead of low-quality ATS favicon', () => {
    const logo = resolveCompanyLogoUrl({
      company: 'Medacta International SA',
      companyKey: 'medacta-international',
      companyDomain: 'joblink.allibo.com',
      url: 'https://joblink.allibo.com/ats3/job-offer.aspx?DM=1818&ID=89446&LN=IT&FT=465&SG=2',
    });

    expect(logo).toBe(CRAWLED_COMPANY_LOGOS['medacta-international']);
  });

  it('uses stable CDN assets for the four #6504 residual companies', () => {
    const expected = {
      'edmond-de-rothschild': '/images/brands/edmond-de-rothschild.png',
      imerys: '/images/brands/imerys.png',
      'farmacia-internazionale-dr-merloni': '/images/brands/farmacia-internazionale-dr-merloni.jpg',
      mediamarkt: '/images/brands/mediamarkt.svg',
    } as const;

    for (const [key, path] of Object.entries(expected)) {
      expect(CRAWLED_COMPANY_LOGOS[key], `${key} must use its stable asset`).toBe(path);
      expect(resolveCompanyLogoUrl({
        company: key,
        companyKey: key,
        companyDomain: `${key}.example.com`,
        url: `https://${key}.example.com/jobs/1`,
      })).toBe(path);
    }

    expect(resolveBrandLogoUrl(process.cwd(), 'mediamarkt')).toBe(expected.mediamarkt);
  });

  it('prefers a mirrored publisher logo over its external source URL', () => {
    expect(resolveCompanyLogoUrl({
      company: 'Imerys',
      companyKey: 'imerys',
      companyLogo: 'https://publisher.example/logo.png',
    })).toBe('/images/brands/imerys.png');
  });

  it('keeps legacy Ticino Comune jobs scoped to their municipality logo key', () => {
    const familyKey = 'comuni-ticino';
    const firstMunicipalityKey = 'comune-di-logo-test';
    const secondMunicipalityKey = 'comune-di-logo-other';
    const previousFamilyLogo = CRAWLED_COMPANY_LOGOS[familyKey];
    const previousFirstLogo = CRAWLED_COMPANY_LOGOS[firstMunicipalityKey];
    CRAWLED_COMPANY_LOGOS[familyKey] = '/images/brands/shared-family.png';
    CRAWLED_COMPANY_LOGOS[firstMunicipalityKey] = '/images/brands/scoped-municipality.png';

    try {
      expect(resolveCompanyLogoUrl({
        company: 'Comune di Logo Test',
        companyKey: familyKey,
        municipalityKey: firstMunicipalityKey,
        companyDomain: 'logo-test.example',
      })).toBe('/images/brands/scoped-municipality.png');
      expect(resolveCompanyLogoUrl({
        company: 'Comune di Logo Other',
        companyKey: familyKey,
        municipalityKey: secondMunicipalityKey,
        companyDomain: 'logo-other.example',
      })).toBeNull();
    } finally {
      if (previousFamilyLogo) CRAWLED_COMPANY_LOGOS[familyKey] = previousFamilyLogo;
      else delete CRAWLED_COMPANY_LOGOS[familyKey];
      if (previousFirstLogo) CRAWLED_COMPANY_LOGOS[firstMunicipalityKey] = previousFirstLogo;
      else delete CRAWLED_COMPANY_LOGOS[firstMunicipalityKey];
    }
  });

  it('uses an employer-scoped logo key without consulting the shared SECO source key', () => {
    const scoped = resolveCompanyLogoUrl({
      company: 'Medacta International SA',
      companyKey: 'seco-jobroom',
      companyLogoKey: 'medacta-international',
    });
    const sharedOnly = resolveCompanyLogoUrl({
      company: 'An Employer Not In The Logo Registry',
      companyKey: 'seco-jobroom',
    });

    expect(scoped).toBe(CRAWLED_COMPANY_LOGOS['medacta-international']);
    expect(sharedOnly).toBeNull();
  });

  it('detects non-geographic multi-location strings', () => {
    expect(isMultiLocation('Schweiz und Ausland (abhängig von Funktion und Einsatzort)')).toBe(true);
    expect(isMultiLocation('Schweiz und Ausland')).toBe(true);
    expect(isMultiLocation('im In- und Ausland')).toBe(true);
    expect(isMultiLocation('Suisse et l\'étranger')).toBe(true);
    expect(isMultiLocation('verschiedene Standorte')).toBe(true);
    expect(isMultiLocation('Biel / Solothurn / Mittelland')).toBe(true);
  });

  it('does not flag concrete city/canton locations as multi-location', () => {
    expect(isMultiLocation('Lugano')).toBe(false);
    expect(isMultiLocation('Bellinzona')).toBe(false);
    expect(isMultiLocation('Chiasso, TI')).toBe(false);
    expect(isMultiLocation('Mendrisio (TI)')).toBe(false);
    expect(isMultiLocation('Biel/Bienne')).toBe(false);
    expect(isMultiLocation('')).toBe(false);
    expect(isMultiLocation(null)).toBe(false);
    expect(isMultiLocation(undefined)).toBe(false);
  });

  it('returns Wikimedia-based EFG logo override instead of low-quality favicon', () => {
    const logo = resolveCompanyLogoUrl({
      company: 'EFG International AG',
      companyKey: 'efg-international',
      companyDomain: 'efginternational.com',
      url: 'https://www.efginternational.com/careers',
    });

    expect(logo).toBe('/images/logos/efg-international.svg');
  });

  it('returns Boggi official logo override instead of the ATS favicon', () => {
    const logo = resolveCompanyLogoUrl({
      company: 'Boggi Milano',
      companyKey: 'boggi-milano',
      companyDomain: 'recruitee.com',
      url: 'https://boggimilano1.recruitee.com/l/it/o/retail-hr-specialist-2',
    });

    expect(logo).toBe(CRAWLED_COMPANY_LOGOS['boggi-milano']);
  });

  it('returns Boggi official logo even when the crawler record has no companyKey', () => {
    const logo = resolveCompanyLogoUrl({
      company: 'Boggi Milano',
      companyDomain: 'recruitee.com',
      url: 'https://boggimilano1.recruitee.com/l/it/o/retail-hr-specialist-2',
    });

    expect(logo).toBe(CRAWLED_COMPANY_LOGOS['boggi-milano']);
  });

  it('returns Convit official logo for Convit jobs instead of careers-page favicon', () => {
    const logo = resolveCompanyLogoUrl({
      company: 'Convit Holding GmbH',
      companyKey: 'convit-holding',
      companyDomain: 'careers-page.com',
      url: 'https://www.careers-page.com/convit-holding-gmbh/job/RY658X6X',
    });

    expect(logo).toBe(CRAWLED_COMPANY_LOGOS['convit-holding']);
  });

  it('returns Convit official logo even when the crawler record has no companyKey', () => {
    const logo = resolveCompanyLogoUrl({
      company: 'Convit Holding GmbH',
      companyDomain: 'careers-page.com',
      url: 'https://www.careers-page.com/convit-holding-gmbh/job/RY658X6X',
    });

    expect(logo).toBe(CRAWLED_COMPANY_LOGOS['convit-holding']);
  });

  it('no CRAWLED_COMPANY_LOGOS entry uses gFavicon on a known ATS domain', () => {
    const atsDomains = [
      'myworkdayjobs.com', 'myworkdaysite.com', 'umantis.com', 'zohorecruit.com', 'ncoreplat.com',
      'successfactors.com', 'recruitee.com', 'careers-page.com', 'joblink.allibo.com',
      'service-now.com', 'greenhouse.io', 'lever.co', 'smartrecruiters.com',
      'icims.com', 'jobs.sbb.ch',
    ];
    const gFaviconPrefix = 'https://www.google.com/s2/favicons?domain=';

    for (const [key, url] of Object.entries(CRAWLED_COMPANY_LOGOS)) {
      if (!url.startsWith(gFaviconPrefix)) continue;
      const domain = decodeURIComponent(url.replace(gFaviconPrefix, '').replace('&sz=128', ''));
      for (const ats of atsDomains) {
        expect(domain, `${key} uses gFavicon on ATS domain ${ats}`).not.toContain(ats);
      }
    }
  });

  it('every CRAWLED_COMPANY_LOGOS entry has a non-empty URL', () => {
    for (const [key, url] of Object.entries(CRAWLED_COMPANY_LOGOS)) {
      expect(url, `${key} has empty logo URL`).toBeTruthy();
      expect(typeof url, `${key} logo URL is not a string`).toBe('string');
    }
  });

  it('returns Hôpital du Valais direct logo instead of grey globe', () => {
    const logo = resolveCompanyLogoUrl({
      company: 'Hôpital du Valais',
      companyKey: 'hopital-du-valais',
      companyDomain: 'hopitalvs.ch',
      url: 'https://vs.service-now.com/x/hdvi2/hvs-ats-portal/annonce-details-page',
    });

    expect(logo).not.toContain('google.com/s2/favicons');
    expect(logo).toBeTruthy();
  });

  it('serves the mirrored Kanton Aargau logo instead of the retired external favicon', () => {
    const logo = resolveCompanyLogoUrl({
      company: 'Kanton Aargau',
      companyKey: 'kanton-aargau',
      companyDomain: 'ag.ch',
      url: 'https://www.ag.ch/de/stellenangebote',
    });

    expect(logo).toBe('/images/brands/kanton-aargau.png');
  });

  it('returns null (never a gFavicon grey globe) for an unknown company with a host', () => {
    // Non-curated, non-identity-matched company. The domain branch used to
    // return gFavicon(host); it now returns null so the SPA / static renderer
    // fall through to the coloured-initials badge instead of the grey globe.
    const logo = resolveCompanyLogoUrl({
      company: 'Totally Unknown Crawled GmbH',
      companyKey: 'totally-unknown-crawled-gmbh',
      companyDomain: 'totally-unknown-crawled-example.ch',
      url: 'https://totally-unknown-crawled-example.ch/jobs/123',
    });
    expect(logo).toBeNull();
  });

  it('returns the curated Duferco logo even though its companyDomain is the talentics.ai ATS host', () => {
    const logo = resolveCompanyLogoUrl({
      company: 'Duferco',
      companyKey: 'duferco',
      companyDomain: 'duferco.talentics.ai',
      url: 'https://duferco.talentics.ai/job/b77369d4',
    });
    expect(logo).not.toContain('google.com/s2/favicons');
    expect(logo).toBe(CRAWLED_COMPANY_LOGOS['duferco']);
  });

  it('treats talentics.ai as an ATS host (resolveCompanyWebsiteHost must not surface it as the company site)', () => {
    const host = resolveCompanyWebsiteHost({
      company: 'Some Company',
      companyKey: 'some-company-xyz',
      companyDomain: 'acme.talentics.ai',
      url: 'https://acme.talentics.ai/job/1',
    });
    // Only the ATS host is available, so it is returned as a last resort, but
    // it must never be preferred over a real company domain when one exists.
    const hostWithReal = resolveCompanyWebsiteHost({
      company: 'Some Company',
      companyKey: 'some-company-xyz',
      companyDomain: 'acme.talentics.ai',
      url: 'https://acme-real.ch/job/1',
    });
    expect(hostWithReal).toBe('acme-real.ch');
    expect(host).toBe('talentics.ai');
  });

  describe('truncateJobSlug (Semrush A9 / Issue 201 — URLs >200 chars)', () => {
    it('returns short slugs untouched', () => {
      expect(truncateJobSlug('senior-software-engineer-zurich-ubs')).toBe(
        'senior-software-engineer-zurich-ubs',
      );
    });

    it('returns the empty string for falsy / blank input', () => {
      expect(truncateJobSlug('')).toBe('');
      expect(truncateJobSlug('   ')).toBe('');
    });

    it('caps an over-long slug at MAX_JOB_SLUG_LENGTH (180) characters', () => {
      const overlong = 'a'.repeat(400);
      const truncated = truncateJobSlug(overlong);
      expect(truncated.length).toBeLessThanOrEqual(MAX_JOB_SLUG_LENGTH);
      expect(MAX_JOB_SLUG_LENGTH).toBe(180);
    });

    it('appends a 6-char deterministic hash suffix when truncation occurs', () => {
      const overlong = 'senior-software-engineer-' + 'x'.repeat(400);
      const truncated = truncateJobSlug(overlong);
      // Suffix shape: -[0-9a-f]{6} at the very end.
      expect(truncated).toMatch(/-[0-9a-f]{6}$/);
      // Same input yields same output (stable / deterministic).
      expect(truncateJobSlug(overlong)).toBe(truncated);
    });

    it('disambiguates two different over-long slugs that share a long common prefix', () => {
      const prefix = 'a'.repeat(MAX_JOB_SLUG_LENGTH + 50);
      const a = truncateJobSlug(`${prefix}-variant-one-foo-bar-baz-qux`);
      const b = truncateJobSlug(`${prefix}-variant-two-foo-bar-baz-qux`);
      expect(a).not.toBe(b);
      expect(a.length).toBeLessThanOrEqual(MAX_JOB_SLUG_LENGTH);
      expect(b.length).toBeLessThanOrEqual(MAX_JOB_SLUG_LENGTH);
    });

    it('does not leave a trailing partial-word hyphen before the hash suffix', () => {
      const head = 'senior-engineer-job-title-with-hyphens-';
      const overlong = head.repeat(20); // > 180 chars and ends with `-`
      const truncated = truncateJobSlug(overlong);
      // No `--` collision between trimmed head and suffix separator.
      expect(truncated).not.toMatch(/--[0-9a-f]{6}$/);
      expect(truncated).toMatch(/[a-z0-9]-[0-9a-f]{6}$/);
    });
  });
});

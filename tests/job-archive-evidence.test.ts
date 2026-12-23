import { buildArchivedJobPosting, resolveArchivedEmployer } from '../build-plugins/shared/archivedJobPosting';
import { renderJobDescriptionContent, renderJobPostingDescription } from '../build-plugins/shared/jobDescriptionContent';
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import ts from 'typescript';
import { hasRecordedJobIdentity, unverifiedJobCopy } from '../build-plugins/shared/jobArchiveEvidence';
import { resolveCantonSection, resolveJobCanton } from '../build-plugins/shared/cantonSection';
import { jobTitleLocaleQualifiers } from '../build-plugins/shared/jobTitleLocaleCollision';
import { resolveExpiredEmitPath } from '../build-plugins/shared/expiredEmitPath';
import { ExpiredSliceOverflow, HistoricalArchivePayloads } from '../build-plugins/shared/expiredSliceOverflow';
import { verifiedExpiredArchiveRoute } from '../build-plugins/shared/expiredArchiveOwner';
import { demandRouteSlug } from '../build-plugins/shared/expiredDemandRoutes';
import { hasOffensiveTerm, introducesOffensiveTerm, jobOffensiveSourceTitle, safeJobDisplayTitle } from '../scripts/lib/offensive-term-guard.mjs';
import { cantonAtPhrase, cantonPlacePhrase, frenchCantonNoun, frenchCantonOfPhrase } from '@/services/cantonList';
import { localeHomeUrl } from '../build-plugins/shared/breadcrumbHome';

describe('recorded versus URL-inferred job identity', () => {
  it('uses the original German alias key for archived identity while rendering at the canonical path', () => {
    const source = fs.readFileSync('build-plugins/jobsSeoPagesPlugin.ts', 'utf8');
    const selfHealingStart = source.indexOf('/* ── Self-healing: cover any tracking paths');
    const selfHealingEnd = source.indexOf('/* ── Flush all buffered writes', selfHealingStart);
    expect(selfHealingStart).toBeGreaterThan(-1);
    expect(selfHealingEnd).toBeGreaterThan(selfHealingStart);
    const selfHealing = source.slice(selfHealingStart, selfHealingEnd);
    const lookupStart = selfHealing.indexOf('const job = historicalArchivePayloads.take(');
    const lookupEnd = selfHealing.indexOf('const leaf = demandRouteSlug(relPath);', lookupStart);
    expect(lookupStart).toBeGreaterThan(-1);
    expect(lookupEnd).toBeGreaterThan(lookupStart);
    const lookup = selfHealing.slice(lookupStart, lookupEnd);

    const slug = 'archived-role-zurich';
    const trackedPath = `/de/jobs-im-zurich/${slug}/`;
    const resolution = resolveExpiredEmitPath({
      locale: 'de',
      trackedPath,
      slug,
      isActiveSlug: () => false,
      isTargetOccupied: () => false,
    });
    expect(resolution).toEqual({
      kind: 'emit',
      path: `/de/jobs-in-zurich/${slug}/`,
      canonicalizedLegacySection: true,
    });
    if (resolution.kind !== 'emit') throw new Error('expected a free canonical legacy-section target');
    const record = {
      slug,
      title: 'Verifizierter Archivberuf',
      company: 'Beispiel Arbeitgeber',
      location: 'Zürich',
      canton: 'ZH',
      descriptionByLocale: { de: 'Gespeicherte Beschreibung aus dem Archiv.' },
    };
    const retainStart = source.indexOf('const retainUnclaimedArchiveRoutes =');
    const retainEnd = source.indexOf('for (const slug of deferredArchiveSlugs)', retainStart);
    const retain = source.slice(retainStart, retainEnd);
    expect(retainStart).toBeGreaterThan(-1);
    expect(retainEnd).toBeGreaterThan(retainStart);
    const overflow = new ExpiredSliceOverflow<typeof record>();
    const historicalArchivePayloads = new HistoricalArchivePayloads(overflow);
    const transpile = (code: string) => ts.transpileModule(code, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
    }).outputText;
    const execute = (code: string, bindings: Record<string, unknown>) =>
      new Function(...Object.keys(bindings), transpile(code))(...Object.values(bindings));
    const localePathClaimKey = (value: string) => value.replace(/^\/+|\/+$/g, '');
    let archive: Record<string, unknown>;
    try {
      // Execute the producer against an unclaimed path without any active bridge.
      execute(`${retain}\nretainUnclaimedArchiveRoutes(slug, record);`, {
        tracking: { [slug]: { de: trackedPath } }, selfHealLocales: ['de'], slug, record,
        isSelfHealTrackingPathClaimed: () => false, localePathClaimKey, historicalArchivePayloads,
        recordWasVerifiedForRoute: (job: typeof record, pathname: string, locale: string, _slug: string, exactOnly: boolean) =>
          verifiedExpiredArchiveRoute(job, demandRouteSlug(pathname), locale, exactOnly),
        _expiredJobRecency: () => 0,
      });
      expect(historicalArchivePayloads.take(localePathClaimKey(resolution.path))).toBeUndefined();
      archive = execute(`${lookup}\nreturn archive;`, {
        historicalArchivePayloads, trackedPath, localePathClaimKey, locale: 'de',
        localizedJobDisplayTitle: (value: typeof record) => value.title,
        jobDisplayTitle: (value: typeof record) => value.title,
        sharedResolveJobCanton: resolveJobCanton, resolveRolloutPostingDate: () => '',
      });
      expect(archive).toMatchObject({ recordedIdentity: true, title: record.title, description: record.descriptionByLocale.de });
      expect(historicalArchivePayloads.take(localePathClaimKey(trackedPath))).toBeUndefined();
    } finally { overflow.close(); }

    const rendererStart = source.indexOf('const buildHistoricalArchiveHtml = (');
    const rendererEnd = source.indexOf('// Iterate the large registry directly', rendererStart);
    expect(rendererStart).toBeGreaterThan(-1);
    expect(rendererEnd).toBeGreaterThan(rendererStart);
    const rendererCode = ts.transpileModule(
      `${source.slice(rendererStart, rendererEnd)}\nreturn buildHistoricalArchiveHtml;`,
      { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } },
    ).outputText;
    const renderHistoricalArchive = new Function(
      'historicalArchiveCopy', 'unverifiedJobCopy', 'extractInfoFromSlug',
      'stripLiteralMarkdownFromTitle', 'sharedResolveJobCanton', 'DEFAULT_CANTON',
      'AGGREGATE_KEY', 'buildCantonAwareSection', 'localePrefix', 'BASE_URL',
      'withSlash', 'jobTitleLocaleQualifiers', 'composeSerpJobTitle', 'esc', 'finalizeJobBoardTitle',
      'UNVERIFIED_JOB_SOCIAL_PREVIEW', 'stripLeadingSectionLabel',
      'renderJobDescriptionContent', 'renderJobPostingDescription',
      'historicalArchiveHeading', 'inlineScriptJson', 'cantonSectionName',
      'getCantonDisplayLabel', 'buildArchivedJobPosting', 'resolveArchivedEmployer', 'knownEmployerProfileSlugs',
      'countHtmlBodyWords', 'MIN_INDEXABLE_WORDS', 'ROBOTS_INDEX_ENHANCED',
      'ROBOTS_NOINDEX_FOLLOW', 'buildSoftLandingHtml', 'hasOffensiveTerm', 'introducesOffensiveTerm',
      'jobOffensiveSourceTitle', 'safeJobDisplayTitle', 'localeHomeUrl', rendererCode,
    )(
      { de: { notice: 'Archiviert', original: 'Originalanzeige', next: 'Weitere Angebote', cta: 'Alle Angebote', details: 'Details', headingQualifier: '', noDescription: 'Keine Beschreibung', nextBody: 'Weitere Anzeigen.' } },
      unverifiedJobCopy,
      () => ({ company: '', location: '' }),
      String,
      resolveJobCanton,
      'TI',
      '_AGGREGATE_',
      resolveCantonSection,
      { it: '', en: '/en', de: '/de', fr: '/fr' },
      'https://frontaliereticino.ch',
      (value: string) => value.replace(/\/+$/, '') + '/',
      jobTitleLocaleQualifiers,
      (title: string) => title,
      String,
      String,
      {},
      String,
      (description: string) => description,
      (description: string) => description,
      (title: string) => title,
      JSON.stringify,
      (_locale: string, label: string) => `Jobs in ${label}`,
      () => 'Zürich',
      () => null,
      resolveArchivedEmployer,
      new Set(),
      () => 100,
      50,
      'index,follow',
      'noindex,follow',
      (...parts: unknown[]) => parts.join('\n'),
      hasOffensiveTerm, introducesOffensiveTerm, jobOffensiveSourceTitle, safeJobDisplayTitle, localeHomeUrl,
    );
    const html = renderHistoricalArchive(slug, resolution.path, 'de', archive);

    expect(html).toContain(resolution.path);
    expect(html).toContain(record.title);
    expect(html).toContain(record.descriptionByLocale.de);
    expect(html).not.toContain(trackedPath);
    expect(html).not.toContain(unverifiedJobCopy.de.title);
  });

  it.each(['it', 'en', 'de', 'fr'] as const)('does not assign a partial archive canton to unknown %s navigation', (locale) => {
    const source = fs.readFileSync('build-plugins/jobsSeoPagesPlugin.ts', 'utf8');
    const normal = source.slice(source.indexOf('const hasRealTitle = hasRecordedJobIdentity(ejData)'));
    const safetyStart = source.indexOf('const buildHistoricalArchiveHtml =');
    const safety = source.slice(safetyStart, source.indexOf('for (const slug in tracking)', safetyStart));
    const socialPreviewStart = source.indexOf('const UNVERIFIED_JOB_SOCIAL_PREVIEW:');
    const socialPreviewEnd = source.indexOf('};', socialPreviewStart) + '};'.length;
    expect(socialPreviewStart).toBeGreaterThan(-1);
    expect(socialPreviewEnd).toBeGreaterThan(socialPreviewStart);
    const execute = (code: string, bindings: Record<string, unknown>) => {
      const js = ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText;
      return new Function(...Object.keys(bindings), js)(...Object.values(bindings));
    };
    const socialPreview = execute(`${source.slice(socialPreviewStart, socialPreviewEnd)}\nreturn UNVERIFIED_JOB_SOCIAL_PREVIEW;`, {});
    // Execute the actual normal-writer route and emitted breadcrumb, not a
    // second implementation of its identity decision or canton routing.
    const declarations = ['jobCanton', 'listingPath', 'displayCanton'].map((name) => {
      const statement = normal.match(new RegExp(`const ${name} = [^\\n]+;`))?.[0];
      expect(statement).toBeTruthy();
      return statement;
    }).join('\n');
    const breadcrumbStart = normal.indexOf('const breadcrumbLd =');
    const breadcrumbEnd = normal.indexOf('</script>`;', breadcrumbStart) + '</script>`;'.length;
    expect(breadcrumbStart).toBeGreaterThan(-1);
    expect(breadcrumbEnd).toBeGreaterThan(breadcrumbStart);
    const labelHelpers = source.slice(source.indexOf('function getCantonDisplayLabel('), source.indexOf('const CANTON_FALLBACK_POSTAL'))
      + source.slice(source.indexOf('const frenchCantonPrep ='), source.indexOf('// Canton-aware breadcrumb label.'));
    const labels = execute(`${labelHelpers}\nreturn { getCantonDisplayLabel, cantonSectionName };`, { AGGREGATE_KEY: '_AGGREGATE_', cantonAtPhrase, cantonPlacePhrase, frenchCantonNoun, frenchCantonOfPhrase });
    const search = normal.slice(normal.indexOf('// --- Search suggestions ---'), normal.indexOf('// --- Frontalier info section:'));
    const nationalLabel = { it: 'Cerca lavoro in Svizzera', en: 'Find jobs in Switzerland', de: 'Jobs in der Schweiz', fr: 'Trouver un emploi en Suisse' }[locale];
    const bindings = {
      locale, AGGREGATE_KEY: '_AGGREGATE_', DEFAULT_CANTON: 'TI',
      localePrefix: { it: '', en: '/en', de: '/de', fr: '/fr' },
      BASE_URL: 'https://frontaliereticino.ch',
      sharedResolveJobCanton: resolveJobCanton, buildCantonAwareSection: resolveCantonSection,
      ...labels, localeHomeUrl, cantonAtPhrase, cantonPlacePhrase, frenchCantonNoun,
      inlineScriptJson: JSON.stringify, esc: String, jobLocation: '', jobCompany: '', jobTitle: 'Reference',
    };
    for (const recordedIdentity of [false, true]) {
      const archive = { canton: 'ZH', recordedIdentity, ...(recordedIdentity ? { title: 'Original title' } : {}) };
      const section = resolveCantonSection(locale, recordedIdentity ? 'ZH' : '_AGGREGATE_');
      const path = `${bindings.localePrefix[locale]}/${section}/`.replace(/\/+/g, '/');
      const normalHtml = execute(`${declarations}\n${normal.slice(breadcrumbStart, breadcrumbEnd)}\n${search}\nreturn listingPath + breadcrumbLd + staticBodyParts.join('');`, { ...bindings, staticBodyParts: [], hasRealTitle: recordedIdentity, ejData: archive });
      const expectedLabel = recordedIdentity ? labels.cantonSectionName(locale, labels.getCantonDisplayLabel('ZH', locale)) : nationalLabel;
      expect.soft(normalHtml).toContain(path);
      expect.soft(normalHtml).toContain(expectedLabel);
      const historicalHtml = execute(`${safety}\nreturn buildHistoricalArchiveHtml('url-reference', '/historical-reference/', locale, archive);`, {
        ...bindings, archive, hasOffensiveTerm, introducesOffensiveTerm, jobOffensiveSourceTitle, safeJobDisplayTitle,
        UNVERIFIED_JOB_SOCIAL_PREVIEW: socialPreview, unverifiedJobCopy, buildArchivedJobPosting, resolveArchivedEmployer, renderJobDescriptionContent, renderJobPostingDescription, jobTitleLocaleQualifiers, knownEmployerProfileSlugs: new Set(),
        finalizeJobBoardTitle: String, jobDisplayTitle: (job: { title?: string } | null | undefined) => job?.title || '',
        expiredDemandIndexable: true,
        historicalArchiveCopy: { [locale]: { notice: 'Archived', original: 'Original', next: 'Browse', cta: 'Browse', details: 'Details' } },
        extractInfoFromSlug: () => ({}), stripLiteralMarkdownFromTitle: String,
        composeSerpJobTitle: String, esc: String, stripLeadingSectionLabel: String,
        historicalArchiveHeading: String, withSlash: (value: string) => value.replace(/\/+$/, '') + '/',
        countHtmlBodyWords: () => 100, MIN_INDEXABLE_WORDS: 50,
        ROBOTS_INDEX_ENHANCED: 'index', ROBOTS_NOINDEX_FOLLOW: 'noindex',
        buildSoftLandingHtml: (...parts: string[]) => parts.join('\n'),
      });
      expect.soft(historicalHtml).toContain(`href="${path}"`);
      expect.soft(historicalHtml).toContain(expectedLabel);
      if (!recordedIdentity) {
        expect.soft(normalHtml).not.toContain(resolveCantonSection(locale, 'ZH'));
        expect.soft(historicalHtml).not.toContain(resolveCantonSection(locale, 'ZH'));
        expect.soft(historicalHtml).not.toContain('"name":"ZH"');
        expect.soft(normalHtml).not.toMatch(/im Schweiz|au Suisse|canton de Suisse/);
        expect.soft(historicalHtml).not.toContain('canton de Suisse');
      }
    }
  });
  it('retains the whole verified record when a stronger same-slug GSC-only row follows', () => {
    const source = fs.readFileSync('build-plugins/jobsSeoPagesPlugin.ts', 'utf8');
    const start = source.indexOf('for (const entry of enrichedArr)');
    const end = source.indexOf('if (orphanGscData.size > 0)', start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const code = ts.transpileModule(`const orphanGscData = new Map(); let withQueries = 0; let withContent = 0; ${source.slice(start, end)} return orphanGscData;`, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText;
    const run = new Function('enrichedArr', 'hasRecordedJobIdentity', code);
    const original = { slug: 'same-slug', title: 'Original title', titleByLocale: { en: 'Original title' }, descriptionByLocale: { en: 'Original description' }, company: 'Original employer', source: ['translation-cache:exact'] };
    const signalOnly = { slug: original.slug, title: 'Inferred title', titleByLocale: { en: 'Inferred locale title' }, descriptionByLocale: { en: 'Unverified description' }, company: 'Inferred employer', source: ['slug-parsing'], queries: ['original query'], totalImpressions: 12, totalClicks: 2 };
    const saved = run([original, signalOnly], hasRecordedJobIdentity).get(original.slug);
    expect(saved.recordedIdentity).toBe(true);
    expect(saved.title).toBe(original.title);
    expect(saved.titleByLocale).toEqual(original.titleByLocale);
    expect(saved.descriptionByLocale).toEqual(original.descriptionByLocale);
    expect(saved.company).toBe(original.company);
    expect(saved.queries).toEqual(signalOnly.queries);
    expect(saved.totalImpressions).toBe(12);
  });
  it.each([false, true])('gates localized hydration fields on recorded identity (%s)', (hasRealTitle) => {
    const source = fs.readFileSync('build-plugins/jobsSeoPagesPlugin.ts', 'utf8');
    const start = source.indexOf('const pickLocaleEntry =');
    const end = source.indexOf('const expiredWindowData =', start);
    const employerStart = source.indexOf('const employerAttribution = ejData?.employerAttribution;');
    const employerEnd = source.indexOf('const jobLocation =', employerStart);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    expect(employerStart).toBeGreaterThan(-1);
    expect(employerEnd).toBeGreaterThan(employerStart);
    const code = ts.transpileModule(`${source.slice(employerStart, employerEnd)}\n${source.slice(start, end)} return expiredDataObj;`, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText;
    const run = new Function('hasRealTitle', 'ejData', 'gscInfo', 'slugInfo', 'locale', 'relPath', 'slug', 'resolveArchivedEmployer', 'jobLocation', 'jobTitle', 'jobOffensiveSourceTitle', 'introducesOffensiveTerm', 'jobContract', 'jobDatePosted', 'jobSalaryMin', 'jobSalaryMax', 'jobSalaryCurrency', 'jobSalarySource', code);
    const info = { title: 'Locale role', titleByLocale: { en: 'Locale role' }, descriptionByLocale: { en: 'Locale description' }, slugByLocale: { fr: 'another-reference' }, sector: 'Unverified sector' };
    const seedFor = (archive: Parameters<typeof resolveArchivedEmployer>[0]) => run(
      hasRealTitle, archive, info, { company: 'URL employer', companyKey: 'url-employer' },
      'en', '/en/find-jobs-zurich/own-route/', 'tracking-key',
      resolveArchivedEmployer, 'URL place', info.title, jobOffensiveSourceTitle, introducesOffensiveTerm,
    );
    const seed = seedFor(undefined);
    expect(seed).toMatchObject({ company: 'URL employer', companyKey: 'url-employer' });
    const unverifiedSeed = seedFor({ employerAttribution: 'unverified', company: 'Talent.com', companyKey: 'talent-com' });
    expect(unverifiedSeed.employerAttribution).toBe('unverified');
    expect(unverifiedSeed).not.toHaveProperty('company');
    expect(unverifiedSeed).not.toHaveProperty('companyKey');
    expect(seedFor({ employerAttribution: 'verified', company: 'Recorded employer', companyKey: 'recorded-employer' }))
      .toMatchObject({ employerAttribution: 'verified', company: 'Recorded employer', companyKey: 'recorded-employer' });
    if (hasRealTitle) {
      expect(seed.titleByLocale).toEqual(info.titleByLocale);
      expect(seed.descriptionByLocale).toEqual(info.descriptionByLocale);
    } else {
      expect(seed).not.toHaveProperty('titleByLocale');
      expect(seed).not.toHaveProperty('descriptionByLocale');
      expect(seed).not.toHaveProperty('slugByLocale');
      expect(seed).not.toHaveProperty('sector');
      expect(seed.slug).toBe('own-route');
    }
  });
  it('uses the generic unverified title in every safety-writer title output', () => {
    const source = fs.readFileSync('build-plugins/jobsSeoPagesPlugin.ts', 'utf8');
    const start = source.indexOf('const buildHistoricalArchiveHtml =');
    const end = source.indexOf('for (const slug in tracking)', start);
    const safety = source.slice(start, end);
    const titleExpression = safety.match(/const titleRaw = ([^;]+);/)?.[1];
    expect(titleExpression).toBeTruthy();
    const title = new Function('recordedIdentity', 'archive', 'slugInfo', 'copy', 'unknownCopy', 'stripLiteralMarkdownFromTitle', 'safeJobDisplayTitle', 'locale', `return ${titleExpression};`)(false, { title: 'Unverified record title' }, { title: 'Nurse' }, { original: 'Original details' }, unverifiedJobCopy.en, String, safeJobDisplayTitle, 'en');
    expect(title).toBe(unverifiedJobCopy.en.title);
    for (const binding of ['composeSerpJobTitle(titleRaw,', 'historicalArchiveHeading(titleRaw,', '${esc(titleRaw)}', '${titleRaw}', 'name: titleRaw']) expect(safety).toContain(binding);
  });
  it('uses only the literal URL reference for the normal unverified heading', () => {
    const source = fs.readFileSync('build-plugins/jobsSeoPagesPlugin.ts', 'utf8');
    const block = source.slice(source.indexOf('const unknownCopy = unverifiedJobCopy[locale as'));
    const declarations = block.match(/const candidateTitle = [^;]+;\s*const jobTitle = [^;]+;/)?.[0];
    expect(declarations).toBeTruthy();
    const renderTitle = new Function(
      'hasRealTitle', 'ejData', 'gscInfo', 'slugInfo', 'locale', 'copy', 'stripLiteralMarkdownFromTitle',
      'safeJobDisplayTitle', `${declarations} return jobTitle;`,
    );
    const title = (reference: string) => renderTitle(
      false, { title: 'Partial record title' }, { title: 'Unverified GSC title' }, { title: reference }, 'en', unverifiedJobCopy.en, String, safeJobDisplayTitle,
    );
    expect(title('URL reference')).toBe('URL reference');
    expect(title('Pedophile')).toBe(unverifiedJobCopy.en.title);
  });
  it('accepts exact archive records without inventing an id or source URL requirement', () => {
    expect(hasRecordedJobIdentity({ title: 'Hotelfachassistentin 60-100%' })).toBe(true);
    expect(hasRecordedJobIdentity({ titleByLocale: { en: 'Head physician oncology' } })).toBe(true);
  });
  it.each(['translation-cache', 'translation-cache:exact', 'wayback'])('preserves documented localized titles from %s', (source) => {
    expect(hasRecordedJobIdentity(null, { titleByLocale: { en: 'Original title' }, source: [source] })).toBe(true);
  });
  it.each(['slug-parsing', 'slug-registry', 'all-known-slugs', 'url-inspection', 'translation-cache:prefix', 'translation-cache:unknown', 'translation-cache-dubious'])('does not treat %s as original listing content', (source) => {
    expect(hasRecordedJobIdentity(null, { title: 'Title derived from URL', source: [source] })).toBe(false);
    expect(hasRecordedJobIdentity(null, { titleByLocale: { en: 'Inferred' }, source: [source] })).toBe(false);
  });
  it('requires actual localized title content even when a cache source is named', () => {
    expect(hasRecordedJobIdentity(null, { title: 'Derived fallback', titleByLocale: { en: ' ' }, source: ['translation-cache'] })).toBe(false);
    expect(hasRecordedJobIdentity(null, { titleByLocale: { en: 'Unknown provenance' } })).toBe(false);
    expect(hasRecordedJobIdentity()).toBe(false);
  });
  it('uses the same evidence guard in normal and safety writers, without promoting inferred payload titles', () => {
    const source = fs.readFileSync('build-plugins/jobsSeoPagesPlugin.ts', 'utf8');
    expect(source).toContain('if (hasRecordedJobIdentity(null, entry)) data.recordedIdentity = true');
    expect(source).toContain('const hasRealTitle = hasRecordedJobIdentity(ejData) || gscInfo?.recordedIdentity === true');
    expect(source).toContain('recordWasVerifiedForRoute(job, path, locale, slug, true)');
    expect(source).toContain('const archive: HistoricalArchiveFallback | undefined = job && {');
    expect(source).toContain('const recordedIdentity = archive?.recordedIdentity === true');
    expect(source).toContain('title: recordedIdentity ? titleRaw : undefined');
    expect(source).toContain('slug: hasRealTitle ? slug : routeSlug');
    expect(source).toContain('recordedIdentity && countHtmlBodyWords(staticBody) >= MIN_INDEXABLE_WORDS ? ROBOTS_INDEX_ENHANCED : ROBOTS_NOINDEX_FOLLOW');
  });
  it.each(['it', 'en', 'de', 'fr'])('forces unverified %s pages out of the index regardless of generic word count', (locale) => {
    const source = fs.readFileSync('build-plugins/jobsSeoPagesPlugin.ts', 'utf8');
    const bodyStart = source.indexOf('let expiredRobotsTag: string;');
    const start = source.indexOf('if (!hasRealTitle) {', bodyStart);
    const end = source.indexOf("recordPhase('ejp:wc-robots'", start);
    expect(bodyStart).toBeGreaterThan(-1);
    expect(start).toBeGreaterThan(bodyStart);
    expect(end).toBeGreaterThan(start);
    const code = ts.transpileModule(`let expiredRobotsTag: string;\n${source.slice(start, end)}\nreturn { tag: expiredRobotsTag, words: itBodyWordCount };`, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
    }).outputText;
    const execute = new Function('hasRealTitle', 'expiredDemandIndexable', 'locale', 'countHtmlBodyWords', 'robotsMetaForContent', 'staticBody', 'MIN_INDEXABLE_WORDS', 'ROBOTS_INDEX_ENHANCED', 'ROBOTS_NOINDEX_FOLLOW', 'itBodyWordCount', code);
    const run = (known: boolean) => execute(known, known, locale, () => 500, () => 'index', 'generic text', 50, 'index', 'noindex', 0);
    expect(run(false)).toEqual({ tag: 'noindex', words: 0 });
    expect(run(true).tag).toBe('index');
  });
  it('provides the explicit unknown state in all four locales', () => {
    expect(Object.keys(unverifiedJobCopy)).toEqual(['it', 'en', 'de', 'fr']);
    for (const copy of Object.values(unverifiedJobCopy)) {
      expect(copy.banner).toContain('URL');
      expect(copy.title).not.toBe('');
      expect(copy.details).not.toBe('');
    }
  });
  it('keeps unverified facts out of the schema while retaining the closed archive contract', () => {
    const source = fs.readFileSync('build-plugins/jobsSeoPagesPlugin.ts', 'utf8');
    expect(source).toContain("const expiredAt = hasRealTitle ? ejData?.expiredAt || '' : ''");
    const composer = fs.readFileSync('build-plugins/shared/expiredJobCoreHtml.ts', 'utf8');
    expect(composer).toContain('if (hasRealTitle && input.jobDatePosted) item(labels.posted, ');
    expect(composer).toContain('if (hasRealTitle && input.jobExpiredAt) item(labels.expired, ');
    const start = source.indexOf('const getCurrentJobPostingLd = ');
    const end = source.indexOf('const jobPostingLd = getCurrentJobPostingLd();', start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const schemaBlock = source.slice(start, end);
    expect(schemaBlock).not.toMatch(/if \(!hasRealTitle\) \{\s+currentJobPostingLd = '';/);
    expect(schemaBlock).toContain("postingDateSource: hasRealTitle ? ejData?.postingDateSource : 'unknown'");
    expect(schemaBlock).toContain('companyKey: recordedEmployer ? expiredCompanyKey : hasRealTitle ?');
    expect(schemaBlock).toContain('buildArchivedJobPosting(expiredInput');
    // P1 noindex pages and archives with unverified attribution omit JobPosting.
    expect(schemaBlock).toMatch(/if \(!expiredDemandIndexable \|\| unverifiedEmployer\) \{\s+currentJobPostingLd = '';/);
    const search = source.slice(source.indexOf('// --- Search suggestions ---'), source.indexOf('// --- Frontalier info section:'));
    expect(search.match(/hasRealTitle && jobLocation/g)).toHaveLength(4);
    expect(source).toContain("${recordedIdentity ? `${copy.nextBody} ` : ''}");
  });
});

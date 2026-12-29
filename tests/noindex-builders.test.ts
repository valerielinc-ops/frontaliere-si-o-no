import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { buildCanonicalBridgePage, buildFlatRedirect, ROBOTS_INDEX_ENHANCED_CONTENT } from '@/build-plugins/constants';
import { isActiveJobLocaleIndexable } from '@/build-plugins/shared/activeJobSitemapEligibility';
import { META_DESCRIPTION_MAX_CHARS } from '@/build-plugins/shared/titleSuffix';
import { STANDALONE_REDIRECT_STUB_MARKER } from '@/build-plugins/shared/standaloneRedirectStubMarker.mjs';

// A 240-char description well past the SERP snippet budget.
const OVER_BUDGET_DESC =
  'Guida completa al frontaliere in Ticino nel 2026: permesso G, tassazione alla fonte, calcolo del netto in busta paga, assicurazione malattia, assegni familiari e tutte le differenze rispetto al lavoro in Italia che devi conoscere prima di iniziare.';

function metaDescriptionContent(html: string): string {
  const m = html.match(/<meta name="description" content="([^"]*)">/);
  return m ? m[1] : '';
}

describe('SEO builder noindex guards', () => {
  it('flat alias pages use a canonical bridge without JS redirect or meta refresh', () => {
    const html = buildFlatRedirect('https://frontaliereticino.ch/articoli-frontaliere/test/', '/articoli-frontaliere/test/');
    expect(html).not.toContain('location.replace(');
    expect(html).toContain('rel="canonical"');
    expect(html).not.toContain('http-equiv="refresh"');
    expect(html).toContain('Versione canonica disponibile');
  });

  describe('buildCanonicalBridgePage noindex parameter', () => {
    it('defaults to the enhanced indexable directive when noindex is not set', () => {
      const html = buildCanonicalBridgePage({
        canonicalUrl: 'https://frontaliereticino.ch/test/',
        pathLabel: '/test/',
      });
      // An indexable bridge is a real SERP entry point, so it carries the same
      // Discover-eligibility qualifiers as any other indexable page.
      expect(html).toContain(`content="${ROBOTS_INDEX_ENHANCED_CONTENT}"`);
      expect(html).toContain('max-image-preview:large');
      expect(html).not.toContain('noindex');
    });

    it('outputs noindex,follow when noindex is true', () => {
      const html = buildCanonicalBridgePage({
        canonicalUrl: 'https://frontaliereticino.ch/test/',
        pathLabel: '/test/',
        noindex: true,
      });
      expect(html).toContain('content="noindex,follow"');
      expect(html).not.toContain('content="index,follow"');
    });

    it('outputs the enhanced indexable directive when noindex is explicitly false', () => {
      const html = buildCanonicalBridgePage({
        canonicalUrl: 'https://frontaliereticino.ch/test/',
        pathLabel: '/test/',
        noindex: false,
      });
      expect(html).toContain(`content="${ROBOTS_INDEX_ENHANCED_CONTENT}"`);
    });

    it('declares canonical-less bridges separately from generic redirect stubs', () => {
      const standalone = buildCanonicalBridgePage({
        canonicalUrl: 'https://frontaliereticino.ch/test-target/',
        pathLabel: '/test-target/',
        noindex: true,
        crossPageSignals: false,
      });
      const canonical = buildCanonicalBridgePage({
        canonicalUrl: 'https://frontaliereticino.ch/test-target/',
        pathLabel: '/test-target/',
        noindex: true,
      });
      expect(standalone).toContain(STANDALONE_REDIRECT_STUB_MARKER);
      expect(canonical).not.toContain(STANDALONE_REDIRECT_STUB_MARKER);
    });
  });

  describe('meta description is clamped to the SERP budget (#2230)', () => {
    it('buildCanonicalBridgePage clamps an over-budget description', () => {
      expect(OVER_BUDGET_DESC.length).toBeGreaterThan(META_DESCRIPTION_MAX_CHARS);
      const html = buildCanonicalBridgePage({
        canonicalUrl: 'https://frontaliereticino.ch/test/',
        pathLabel: '/test/',
        description: OVER_BUDGET_DESC,
        // default noindex=false → indexable: the latent offender from #2230.
      });
      const desc = metaDescriptionContent(html);
      expect(desc.length).toBeLessThanOrEqual(META_DESCRIPTION_MAX_CHARS);
      expect(desc.endsWith('…')).toBe(true);
    });

    it('buildFlatRedirect clamps an over-budget og description', () => {
      const html = buildFlatRedirect(
        'https://frontaliereticino.ch/articoli-frontaliere/test/',
        '/articoli-frontaliere/test/',
        { title: 'Test', description: OVER_BUDGET_DESC, image: 'https://frontaliereticino.ch/og.png' },
      );
      const desc = metaDescriptionContent(html);
      expect(desc.length).toBeLessThanOrEqual(META_DESCRIPTION_MAX_CHARS);
      expect(desc.endsWith('…')).toBe(true);
    });
  });

  describe('tombstone template does not carry component-level ids (#3093)', () => {
    it('/comparatori/cambio-valuta/ tombstone is free of #exchange-amount', () => {
      // seo-visual-regression.spec.ts uses '#exchange-amount' as the readySelector
      // for /comparatori/cambio-valuta/ to gate on full SPA hydration before the
      // screenshot fires. That selector is only safe if the static tombstone HTML
      // does NOT carry the id — otherwise the selector resolves pre-hydration and
      // re-introduces the baseline race (reviewer ❓ in PR #3084, follow-up #3093).
      // This guard catches any future change that accidentally injects the id into
      // the tombstone template at build time.
      const html = buildCanonicalBridgePage({
        canonicalUrl: 'https://frontaliereticino.ch/compara-servizi/cambio-franco-euro/',
        pathLabel: '/compara-servizi/cambio-franco-euro/',
        title: 'Pagina spostata',
        noindex: true,
      });
      expect(html).not.toContain('exchange-amount');
    });
  });

  describe('bridge page call sites pass noindex: true', () => {
    const source = readFileSync(
      path.resolve(__dirname, '..', 'build-plugins', 'jobsSeoPagesPlugin.ts'),
      'utf-8',
    );
    const bridgeSource = readFileSync(
      path.resolve(__dirname, '..', 'build-plugins', 'shared', 'expiredCrossLocaleBridge.ts'),
      'utf-8',
    );

    it('expired job soft-landing pages use self-canonical and conditional noindex for thin content', () => {
      const start = source.indexOf('// 3. Generate soft-landing pages for expired slugs');
      const end = source.indexOf('if (expiredCount > 0)', start);
      const block = source.slice(start, end);
      // Soft-landing pages use self-referencing canonical
      expect(block).toContain('rel="canonical"');
      expect(block).not.toContain('http-equiv="refresh"');
      // Robots directive is conditional on content quality via robotsMetaForContent()
      // Pages with >= MIN_INDEXABLE_WORDS get index,follow; below threshold get noindex,follow
      expect(block).toContain('robotsMetaForContent');
      expect(block).toContain('expiredRobotsTag');
    });

    it('reserves removable aliases and validates retained bridges as noindex/canonical', () => {
      // PR-B lets an exact Worker destination retire its static alias. The
      // reservation suppresses any earlier queued bridge write; uncertain
      // paths stay in retainedBridgePaths and must pass the final HTML checks.
      const classifyStart = source.indexOf('if (classification.removable.has(bridge.path))');
      const classifyEnd = source.indexOf('bridgePlan.bridgePaths.length = 0', classifyStart);
      const classifyBlock = source.slice(classifyStart, classifyEnd);
      expect(classifyStart).toBeGreaterThan(-1);
      expect(classifyEnd).toBeGreaterThan(classifyStart);
      expect(classifyBlock).toContain('getSafeDistPageTargets(distDir, bridge.path, { includeFlat: false });');
      expect(classifyBlock).toContain('if (!targets) {');
      expect(classifyBlock).toContain('skipped unsafe removable bridge path');
      expect(classifyBlock).not.toContain(
        "throw new Error('[job-alias-redirect-gate] removable bridge path is not a safe dist target')",
      );
      const unsafeTargetStart = classifyBlock.indexOf('if (!targets) {');
      const reservationStart = classifyBlock.indexOf('reserveJobAliasRedirectDir(targets.directoryPath);');
      expect(unsafeTargetStart).toBeGreaterThan(-1);
      expect(reservationStart).toBeGreaterThan(unsafeTargetStart);
      expect(classifyBlock.slice(unsafeTargetStart, reservationStart)).toContain('continue;');
      expect(classifyBlock).toContain('reserveJobAliasRedirectDir(targets.directoryPath);');
      expect(classifyBlock).toContain('reserveRetainedJobBridgeDir(safeTargets.directoryPath);');
      expect(classifyBlock).toContain('continue;');
      expect(classifyBlock).not.toMatch(/\b(?:_qw|_qwFlat|_qwFlatFull|writeFileSync)\s*\(/);
      expect(classifyBlock).toContain('retainedBridgePaths.set(bridgePathKey(bridge.locale, bridge.path), { bridge, reason });');

      const retainedGuardStart = source.indexOf('const isRetainedActiveBridgePath = (');
      const retainedGuardEnd = source.indexOf('\n };', retainedGuardStart);
      const retainedGuardBlock = source.slice(retainedGuardStart, retainedGuardEnd);
      expect(retainedGuardStart).toBeGreaterThan(-1);
      expect(retainedGuardEnd).toBeGreaterThan(retainedGuardStart);
      expect(retainedGuardBlock).toContain('isRetainedBridgePathSafeToEmit(');
      expect(retainedGuardBlock).toContain('isJobAliasRedirectPath,');
      expect(retainedGuardBlock).toContain('retainedBridgePaths.get(bridgePathKey(locale, candidatePath))');
      expect(retainedGuardBlock).toContain('isPlannedJobCanonBridgeOwner(plannedBridge, candidate)');
      expect(retainedGuardBlock).toContain('const isRetainedActiveBridgePath = (candidate: JobCanonBridgePath)');
      expect(retainedGuardBlock).toContain('candidatePath === canonicalPath && isPlannedOwner');
      expect(retainedGuardBlock).toContain('activeBridgePathsOwnedBeforePlan.has(bridgePathKey(locale, canonicalPath))');

      // Planning and each active bridge writer must use the shared canonical
      // path builder and the same index-only path ownership preflight.
      expect(source).toContain('canEmitBridgePath: (locale, bridgePath) =>');
      expect(source).toContain('pathIsClaimedOrReserved(safeTargets.indexPath)');
      const activeBridgePlanStart = source.indexOf('const bridgePlan = buildActiveJobBridgePathPlan(activeBridgeJobs, {');
      const activeBridgePlanEnd = source.indexOf('\n  });', activeBridgePlanStart);
      const activeBridgePlanBlock = source.slice(activeBridgePlanStart, activeBridgePlanEnd);
      expect(activeBridgePlanStart).toBeGreaterThan(-1);
      expect(activeBridgePlanEnd).toBeGreaterThan(activeBridgePlanStart);
      expect(activeBridgePlanBlock).toContain(
        'getSafeDistPageTargets(distDir, bridgePath, { includeFlat: false });',
      );
      expect(activeBridgePlanBlock).toContain('canEmitBridgePath: (locale, bridgePath) =>');
      expect(activeBridgePlanBlock).toContain('isActivePageEmitted: (locale, canton, slug) =>');
      expect(activeBridgePlanBlock).toContain('emittedActiveJobPaths.has(activeJobPathOwnerKey(canton, locale, slug))');
      expect(activeBridgePlanBlock).toContain('isActivePageOwner:');
      expect(activeBridgePlanBlock).toContain('pathIsClaimedOrReserved(safeTargets.indexPath)');
      expect(source).toContain('const oldPath = buildCanonicalJobDetailPath(locale, job, oldSlug, jobCantonForBridge)');
      expect(source).toContain("const legacyTIPath = buildCanonicalJobDetailPath(locale, 'TI', oldSlug)");
      expect(source).toContain("const candidatePath = buildCanonicalJobDetailPath(baseLocale, 'TI', foreignSlug)");
      expect(source).toContain('const plannedBridge = retainedBridgePaths.get(bridgePathKey(baseLocale, candidatePath))?.bridge;');
      expect(source).toContain('if (!isPlannedJobCanonBridgeOwner(plannedBridge, candidate))');
      expect(source).toContain('const crossLocaleBridge: JobCanonBridgePath = {');
      expect(source).toContain('if (!isRetainedActiveBridgePath(crossLocaleBridge)) continue;');
      expect(source).toContain('jobsSeoHtmlCacheKey(locale, canonicalPathForReuse)');
      expect(source).toContain("const crossLocaleBridgePath = buildCanonicalJobDetailPath(baseLocale, 'TI', foreignSlug)");
      // The same-section and cross-canton legacy writers build the path once
      // (shared builder), derive the dist-relative key from it, and consult the
      // active-owner admission with that exact path before writing.
      expect(source).toMatch(/const legacySlugBridge = activeJobEmittedRouteSlugsForLocale\(job, locale\)\s*\.find\(\(route\) => route\.kind === 'master-slug-bridge'\)/);
      expect(source).toContain('const legacyPath = buildCanonicalJobDetailPath(locale, job, legacySlugBridge, jobCanton);');
      expect(source).toContain(String.raw`const legacyRel = legacyPath.replace(/^\/+|\/+$/g, '');`);
      expect(source).toContain('sourceOwners?.admitsPhysicalBridge(legacyPath, job) !== false');
      expect(source).toContain("const legacyTIPath = buildCanonicalJobDetailPath(locale, 'TI', job.slug);");
      expect(source).toContain(String.raw`const legacyTIRel = legacyTIPath.replace(/^\/+|\/+$/g, '');`);
      expect(source).toContain('const admitsLegacyTI = sourceOwners?.admitsPhysicalBridge(legacyTIPath, job) !== false;');

      const previousSlugPlanStart = source.indexOf('const PREVIOUS_SLUG_BRIDGE_YIELD_INTERVAL');
      const previousSlugLocaleGate = source.indexOf('if (!shouldEmitLocale(locale)) continue;', previousSlugPlanStart);
      expect(previousSlugLocaleGate).toBeGreaterThan(previousSlugPlanStart);
      const crossLocalePlanStart = source.indexOf('/* ── Cross-locale reconciliation bridge pages');
      const crossLocaleGate = source.indexOf('if (!shouldEmitLocale(baseLocale)) continue;', crossLocalePlanStart);
      expect(crossLocaleGate).toBeGreaterThan(crossLocalePlanStart);

      const retainedOutputStart = source.indexOf('const retainedBridgeOutputs: Array<{');
      const retainedOutputEnd = source.indexOf('const bridgeDistCoverage = assertBridgePathDistCoverage(', retainedOutputStart);
      const retainedOutputBlock = source.slice(retainedOutputStart, retainedOutputEnd);
      expect(retainedOutputStart).toBeGreaterThan(-1);
      expect(retainedOutputEnd).toBeGreaterThan(retainedOutputStart);
      expect(retainedOutputBlock).toContain('getSafeDistPageTargets(distDir, bridge.path, { includeFlat: false });');
      expect(retainedOutputBlock).toContain('if (!shouldEmitLocale(bridge.locale)) continue;');
      expect(retainedOutputBlock).toContain('sourceJobIdentifier: bridge.sourceJobIdentifier');
      expect(retainedOutputBlock.indexOf('retainedBridgeOutputs.push({')).toBeLessThan(
        retainedOutputBlock.indexOf('if (emittedRetainedBridgeKeys.has('),
      );
      expect(source).not.toContain('assertRetainedBridgeMissingBudget');

      const coverageStart = source.indexOf('const bridgeDistCoverage = assertBridgePathDistCoverage(');
      const coverageEnd = source.indexOf('console.log(', coverageStart);
      const coverageBlock = source.slice(coverageStart, coverageEnd);
      expect(coverageStart).toBeGreaterThan(-1);
      expect(coverageEnd).toBeGreaterThan(coverageStart);
      expect(coverageBlock).toContain('removableBridgeOutputs');
      expect(coverageBlock).toContain('retainedBridgeOutputs');
      expect(coverageBlock).toContain('noindex: hasNoindexRobotsMeta(html)');
      expect(coverageBlock).toContain('canonical: hasExactCanonicalHref(html, targetPath)');
      expect(coverageBlock).toContain('if (!checks.noindex || !checks.targetSlug || !checks.canonical)');
      expect(coverageBlock).toContain('bridgeDiagnosticValue(output.locale)');
    });

    // en/de/fr legacy TI URLs of non-TI jobs (and localized-slug aliases) are
    // left to the shard origin's 404 → locale-router Worker 301 via /job-canon.
    // The expired copy was index,follow with a canonical to another URL (911k
    // canonicalMismatch advisories on the full-corpus replay); it must not come
    // back, and noindex is not the fix: any 200 there blocks the 301.
    it('expired soft-landings write no legacy-TI copy in non-IT locales', () => {
      const start = source.indexOf('// 3. Generate soft-landing pages for expired slugs');
      const end = source.indexOf('if (expiredCount > 0)', start);
      const block = source.slice(start, end);
      expect(start).toBeGreaterThan(-1);
      expect(end).toBeGreaterThan(start);
      expect(block).not.toContain("'expired-soft-landing-legacy-locale'");
      expect(block).not.toContain('writeSoftLandingPage(legacyRel');
      expect(block).not.toContain("registerIncrementalPage(locale, legacyRel, 'legacy-slug-bridge'");
      // Exactly one soft-landing WRITE per (slug, locale): the canonical relPath.
      // The only other call is the check-only probe (empty html, trailing
      // `true`) that sibling-locale builds use to run the writer's collision
      // checks for offensive-alias targets; the writer returns before queuing
      // anything when `checkOnly` is set.
      const calls = [...block.matchAll(/writeSoftLandingPage\(relPath\.slice\(1\), ([^,]*), [^,]*, locale(?:, (true))?\)/g)];
      // Every call targets the canonical relPath, none a legacy path. The two
      // other targets are registry routes, not expired slugs: `route` is a
      // held vacancy's noindex page, `source` a proven historical bridge.
      const targets = [...block.matchAll(/writeSoftLandingPage\(([^,]+),/g)].map((call) => call[1]);
      expect(targets).toHaveLength(block.match(/writeSoftLandingPage\(/g)!.length);
      expect(new Set(targets)).toEqual(new Set(['relPath.slice(1)', 'route.slice(1)', 'source.slice(1)']));
      expect(calls).toHaveLength(targets.filter((target) => target === 'relPath.slice(1)').length);
      expect(calls.filter((call) => !call[2])).toHaveLength(1);
      expect(calls.filter((call) => call[2]).every((call) => call[1] === "''")).toBe(true);
      const writerStart = block.indexOf('const writeSoftLandingPage = ');
      const writerEnd = block.indexOf('\n };', writerStart);
      const writer = block.slice(writerStart, writerEnd);
      expect(writerStart).toBeGreaterThan(-1);
      expect(writerEnd).toBeGreaterThan(writerStart);
      expect(writer).toContain('checkOnly = false');
      expect(writer.indexOf('if (checkOnly) return true;')).toBeGreaterThan(-1);
      expect(writer.indexOf('if (checkOnly) return true;')).toBeLessThan(writer.indexOf('_qw(safeTargets.indexPath'));
      // Worker-recovered legacy paths are skipped before any write.
      expect(block).toContain('if (expiredPathRecoveredByWorker(locale, slug, relPath, __slArchiveRoute(locale, relPath))) continue;');
    });

    it('non-IT cross-canton legacy-TI paths stay absent and claimed against stale mirrors', () => {
      const start = source.indexOf("if (!options.fastLane && jobCanton !== 'TI' && !isCompanyHubNamespaceSlug(job.slug, locale)) {");
      const end = source.indexOf("recordEmit('active-job-cross-canton-legacy'", start);
      const block = source.slice(start, end);
      expect(start).toBeGreaterThan(-1);
      expect(end).toBeGreaterThan(start);
      // The branches are gated by the active-owner admission: a path another
      // owner claims is neither written nor marked by this job.
      expect(block).toContain('const admitsLegacyTI = sourceOwners?.admitsPhysicalBridge(legacyTIPath, job) !== false;');
      const nonItStart = block.indexOf("if (admitsLegacyTI && locale !== 'it' && !activeJobDirs.has(legacyTIKey)) {");
      const itBranchStart = block.indexOf('} else if (admitsLegacyTI && !activeJobDirs.has(legacyTIKey))', nonItStart);
      const nonItBranch = block.slice(nonItStart, itBranchStart);
      expect(nonItStart).toBeGreaterThan(-1);
      expect(itBranchStart).toBeGreaterThan(nonItStart);
      expect(nonItBranch).toContain('legacyTiBridgeDirs.add(legacyTIKey);');
      expect(nonItBranch).not.toMatch(/\b(?:_md|_qw|_qwFlat|_qwFlatFull)\s*\(/);
      expect(block.slice(itBranchStart)).toContain('noindexJobAliasHtml');
    });

    it('cross-locale mirrors skip legacy-TI paths the Worker recovers', () => {
      const helperStart = source.indexOf('const legacyTiPathRecoveredByWorker');
      const helper = source.slice(helperStart, source.indexOf('\n };', helperStart));
      expect(helperStart).toBeGreaterThan(-1);
      // Same decision function, now also given the active-owner admission so a
      // Worker recovery is only assumed when the redirect is provably admitted.
      expect(helper).toMatch(
        /return nativeJobPathRecoveredByWorker\(\s*locale, slug, relPath, tracking, nativeJobPrefixByLocaleAndSlug, activeOwnerAdmission \?\? undefined,\s*\);/,
      );
      expect(source.match(/legacyTiPathRecoveredByWorker\(baseLocale, foreignSlug, relPath\)/g)).toHaveLength(2);
      // Explicit previousSlugs are durable producer ownership claims. They
      // deliberately override the generic Worker-recovery guard below, while
      // expired/self-healing and cross-locale reconciliation paths keep it.
      const previousSlugStart = source.indexOf('/* ── Retained full-content pages for previousSlugs');
      const previousSlugEnd = source.indexOf('if (bridgeCount > 0)', previousSlugStart);
      const previousSlugBlock = source.slice(previousSlugStart, previousSlugEnd);
      expect(previousSlugBlock).not.toContain('legacyTiPathRecoveredByWorker(locale, oldSlug, legacyTIRelPath)');
      expect(previousSlugBlock).toContain('const legacyTIBridge: JobCanonBridgePath = {');
      expect(previousSlugBlock).toContain('retained plan own this URL');
    });

    it('retained previous-slug bridges force noindex after fresh render or cache reuse', () => {
      const start = source.indexOf('/* ── Retained full-content pages for previousSlugs');
      const end = source.indexOf('if (bridgeCount > 0)', start);
      const block = source.slice(start, end);
      expect(start).toBeGreaterThan(-1);
      expect(end).toBeGreaterThan(start);
      expect(block).toContain('indexHtml = ensureRetainedActiveBridgeMetadata(');
      expect(block).toContain('const noindexLegacyTIHtml = ensureRetainedActiveBridgeMetadata(');
    });

    it('does not clone an already-marked noindex alias', () => {
      const start = bridgeSource.indexOf('export function noindexJobAliasHtml');
      const end = bridgeSource.indexOf('export function writeExpiredCrossLocaleBridgeHtml', start);
      const helper = bridgeSource.slice(start, end);
      expect(start).toBeGreaterThan(-1);
      expect(end).toBeGreaterThan(start);
      expect(helper).toContain('if (existingRobotsTag === noindexTag) return markJobBoardNoindexTargetHtml(html);');
    });

    it('cross-locale reconciliation bridges force noindex after fresh render or cache reuse', () => {
      const expiredStart = source.indexOf('/* ── Cross-locale reconciliation for expired jobs');
      const expiredEnd = source.indexOf('if (crossLocaleExpiredCount > 0)', expiredStart);
      const expiredBlock = source.slice(expiredStart, expiredEnd);
      expect(expiredStart).toBeGreaterThan(-1);
      expect(expiredEnd).toBeGreaterThan(expiredStart);
      expect(expiredBlock).toContain('const noindexCrossLocaleExpiredHtml = writeExpiredCrossLocaleBridgeHtml({');
      expect(expiredBlock).toContain('targetSlug: baseSlug,');
      expect(expiredBlock).toContain('jobsSeoReuse?.finish(crossLocaleExpiredReuse, html);');
      expect(expiredBlock).toContain('_qw(indexFile, html);');
      expect(bridgeSource).toContain('const noindexHtml = noindexJobAliasHtml(bridgeHtml);');
      expect(bridgeSource).toContain('input.write(input.path, noindexHtml);');

      const activeStart = source.indexOf('/* ── Cross-locale reconciliation bridge pages');
      const activeEnd = source.indexOf('if (crossLocaleCount > 0)', activeStart);
      const activeBlock = source.slice(activeStart, activeEnd);
      expect(activeStart).toBeGreaterThan(-1);
      expect(activeEnd).toBeGreaterThan(activeStart);
      expect(activeBlock).toContain('const noindexCrossLocaleActiveHtml = ensureRetainedActiveBridgeMetadata(');
      expect(activeBlock).toContain('jobsSeoReuse?.finish(crossLocaleActiveReuse, noindexCrossLocaleActiveHtml);');
      expect(activeBlock).toContain('_qwRetainedJobBridge(indexFile, noindexCrossLocaleActiveHtml);');
    });

    it('recovers only complete self-canonical job details from the noindex quality gate', () => {
      const canonicalUrl = 'https://frontaliereticino.ch/cerca-lavoro-ticino/example/';
      const job = {};
      const sourceDetailWordCount = 50;

      expect(isActiveJobLocaleIndexable(job, 'it', {
        canonicalUrl,
        effectiveCanonicalUrl: 'https://frontaliereticino.ch/azienda/example/',
        hasIndexableRenderedBody: true,
        sourceDetailWordCount,
      })).toBe(false);

      expect(isActiveJobLocaleIndexable(job, 'it', {
        canonicalUrl,
        effectiveCanonicalUrl: canonicalUrl,
        hasIndexableRenderedBody: true,
        sourceDetailWordCount: 0,
      })).toBe(true);

      expect(isActiveJobLocaleIndexable(job, 'it', {
        canonicalUrl,
        effectiveCanonicalUrl: canonicalUrl,
        hasIndexableRenderedBody: false,
        sourceDetailWordCount: sourceDetailWordCount - 1,
      })).toBe(false);

      expect(isActiveJobLocaleIndexable(job, 'it', {
        canonicalUrl,
        effectiveCanonicalUrl: canonicalUrl,
        hasIndexableRenderedBody: false,
        sourceDetailWordCount,
      })).toBe(true);
    });

    it('company slug alias pages serve full canonical content (no thin stub, no noindex)', () => {
      const start = source.indexOf('// Redirect pages for raw slugs that differ from canonical');
      const end = source.indexOf('const rawFlat', start);
      const block = source.slice(start, end);
      // Mirrors the previousSlugs bridge pattern: alias URLs (e.g.
      // /azienda-lidl-svizzera/ vs canonical /azienda-lidl/) serve the SAME
      // rich companyHtml so Google sees substantive content instead of a thin
      // ~200-byte "go to canonical" stub. The embedded `<link rel="canonical">`
      // already points to the canonical hub URL — that single signal
      // consolidates authority on the canonical without de-indexing the alias.
      // No `buildCanonicalBridgePage`, no `noindex` here by design.
      expect(block).not.toContain('buildCanonicalBridgePage');
      expect(block).not.toContain('noindex: true');
      expect(block).toContain('companyHtml');
    });

    it('legacy redirect pages use noindex,follow (archived, not canonical)', () => {
      const legacySource = readFileSync(
        path.resolve(__dirname, '..', 'build-plugins', 'legacyRedirectsPlugin.ts'),
        'utf-8',
      );
      const start = legacySource.indexOf('buildCompatHtml');
      const end = legacySource.indexOf('for (const [fromRaw', start);
      const block = legacySource.slice(start, end);
      expect(block).toContain('buildCanonicalBridgePage');
      expect(block).toContain('noindex: true');
    });
  });
});

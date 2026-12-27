import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(__dirname, '..');
const JOB_BOARD_SOURCE = fs.readFileSync(path.join(ROOT, 'components/community/JobBoard.tsx'), 'utf8');

describe('job-board catalog loading after the first listing paint', () => {
  it('schedules the authoritative shard after the first-page paint, independently of interaction', () => {
    // Except the national one on a phone under the static listing: see below.
    const runStart = JOB_BOARD_SOURCE.indexOf('const run = async (): Promise<void> => {');
    const runEnd = JOB_BOARD_SOURCE.indexOf('// On a seeded detail page', runStart);
    const run = JOB_BOARD_SOURCE.slice(runStart, runEnd);
    const firstPagePaint = run.indexOf('await finalize(scopeJobsToCanton(firstPage, targetCanton))');
    const backgroundWait = run.indexOf('await waitForCatalogBackground()');
    const cantonFetch = run.indexOf('await fetchJobsForCanton(targetCanton, locale)');

    expect(runStart).toBeGreaterThanOrEqual(0);
    expect(runEnd).toBeGreaterThan(runStart);
    expect(run).toContain('if (firstPage && !cancelled)');
    expect(firstPagePaint).toBeGreaterThanOrEqual(0);
    expect(run).not.toContain('waitForInitialPaintOpportunity');
    expect(backgroundWait).toBeGreaterThan(firstPagePaint);
    expect(cantonFetch).toBeGreaterThan(backgroundWait);
    expect(JOB_BOARD_SOURCE).not.toContain('waitForCatalogInteraction');
    expect(JOB_BOARD_SOURCE).toContain('scheduleAfterPaintOpportunity');
    expect(JOB_BOARD_SOURCE).toContain('if (options.deferCommit) startTransition(commit)');
    expect(JOB_BOARD_SOURCE).toContain('if (options.clearFullLoadPending) setFullLoadPending(false)');
    expect(JOB_BOARD_SOURCE).toContain('deferJobBoardCatalogUntilInteraction = typeof window === \'undefined\'');
    expect(JOB_BOARD_SOURCE).toContain('jobBoardInteractionSeenRef.current = true');
    expect(JOB_BOARD_SOURCE).toContain('if (!event.isTrusted) return;');
    expect(JOB_BOARD_SOURCE).toContain("'pointerdown', 'touchstart', 'keydown', 'wheel', 'touchmove', 'scroll', 'focusin'");
    expect(JOB_BOARD_SOURCE).toContain('catalogInteractionGestureRef.current');
    expect(JOB_BOARD_SOURCE).toContain('&& (targetElement?.closest(interactionSurface) || pageScroll)');
    expect(JOB_BOARD_SOURCE).toContain("input, select, textarea, nav button, [role=\"group\"] button, [data-job-board-filter-control]");
    expect(JOB_BOARD_SOURCE).toContain('data-job-board-filter-control');
    expect(JOB_BOARD_SOURCE).not.toContain('navigator.userActivation?.hasBeenActive');
    expect(JOB_BOARD_SOURCE).not.toContain("'pointerdown', 'keydown', 'wheel', 'touchstart', 'focusin'");
    expect(JOB_BOARD_SOURCE).toContain('if (jobBoardInteractionSeenRef.current)');
  });

  it('holds only the national catalog, and only while the static listing owns the page', () => {
    const app = fs.readFileSync(path.join(ROOT, 'App.tsx'), 'utf8');
    expect(app).toContain('snapshotOwnsBody={jobBoardStaticFallback}');
    expect(JOB_BOARD_SOURCE).toContain('const catalogAwaitsReader = snapshotOwnsBody && deferJobBoardCatalogUntilInteraction && !jobBoardInteractionObserved;');
    expect(JOB_BOARD_SOURCE).toContain('if (targetCanton === AGGREGATE_CANTON_CODE && catalogAwaitsReaderRef.current) await waitForCatalogDemand();');
    // A dependency of the load effect would restart the whole load.
    expect(JOB_BOARD_SOURCE).toContain('}, [locale, initialFilterCanton, catalogAttempt]);');
  });

  it('releases the catalog after the triggering input has a paint opportunity', () => {
    const noteStart = JOB_BOARD_SOURCE.indexOf('const noteJobBoardInteraction = useCallback');
    const noteEnd = JOB_BOARD_SOURCE.indexOf('useEffect(() => {', noteStart);
    const note = JOB_BOARD_SOURCE.slice(noteStart, noteEnd);

    expect(noteStart).toBeGreaterThanOrEqual(0);
    expect(noteEnd).toBeGreaterThan(noteStart);
    expect(note).toContain('scheduleAfterPaintOpportunity');
    expect(note).toContain('setJobBoardInteractionObserved(true)');
    expect(note.indexOf('scheduleAfterPaintOpportunity')).toBeLessThan(
      note.indexOf('setJobBoardInteractionObserved(true)'),
    );
    expect(JOB_BOARD_SOURCE).toContain('requestIdleCallback(run, { timeout: idleTimeoutMs })');
    expect(JOB_BOARD_SOURCE).toContain('scheduleAfterPaintOpportunity(finish, INITIAL_LARGEST_CONTENTFUL_PAINT_TIMEOUT_MS)');
    expect(JOB_BOARD_SOURCE).not.toContain('catalogInteractionReadyRef.current');
  });

  it('shows a resolving state when a filter needs the full catalog', () => {
    expect(JOB_BOARD_SOURCE).toMatch(/fullLoadPending && \(activeFilterCount > 0 \|\| salaryRangeFilter\.min !== null\)/);
  });

  it('keeps the external static page until non-empty listing results are renderable', () => {
    const readinessStart = JOB_BOARD_SOURCE.indexOf('const initialContentReadyRef = useRef(false)');
    const readinessEnd = JOB_BOARD_SOURCE.indexOf('// The canonical unfiltered TI/aggregate listing', readinessStart);
    const readiness = JOB_BOARD_SOURCE.slice(readinessStart, readinessEnd);

    expect(JOB_BOARD_SOURCE).toContain('onInitialContentReady?: () => void');
    expect(readiness).toContain('(deferJobBoardCatalogUntilInteraction && !jobBoardInteractionObserved)');
    expect(readiness).toContain('|| fullLoadPending');
    expect(readiness).toContain('[deferJobBoardCatalogUntilInteraction, fullLoadPending, jobBoardInteractionObserved, jobs.length, jobsLoading, onInitialContentReady, resultsResolving]');
    expect(readiness).toContain('onInitialContentReady?.()');
  });

  it('leaves the static listing alone when the reader only scrolls or taps it', () => {
    // Its events are not board intent: App releases it from its own controls.
    expect(JOB_BOARD_SOURCE).toContain("const interactionSurface = '#main-content';");
    expect(JOB_BOARD_SOURCE).not.toContain('JOB_BOARD_STATIC_CONTENT_SELECTOR');
    expect(JOB_BOARD_SOURCE).toContain('if (snapshotReleased) noteJobBoardInteraction();');
    expect(JOB_BOARD_SOURCE).toContain("if (targetElement?.closest('[data-bottom-prompt]')) return;");
  });

  it('keeps the mobile handoff footprint aligned with the static latest-jobs block', () => {
    expect(JOB_BOARD_SOURCE).toContain("import { TI_HUB_LATEST_JOBS_LIMIT } from '@/build-plugins/shared/tiHubLatestJobs';");
    expect(JOB_BOARD_SOURCE).toContain('const firstPageCardCount = isCanonicalFirstPageListing ? TI_HUB_LATEST_JOBS_LIMIT : pageSize;');
    expect(JOB_BOARD_SOURCE).toContain('const [mobileJobLimit, setMobileJobLimit] = useState(firstPageCardCount);');
    expect(JOB_BOARD_SOURCE).toContain('setMobileJobLimit(firstPageCardCount);');
    expect(JOB_BOARD_SOURCE).toContain('? firstPageCardCount');
    expect(JOB_BOARD_SOURCE).toContain(': Math.min(firstPageCardCount, filteredJobs.length)');
  });

  it('releases the catalog when a filter is already active, without any board interaction', () => {
    expect(JOB_BOARD_SOURCE).toContain('const filterAwaitsCatalog = fullLoadPending && (activeFilterCount > 0 || salaryRangeFilter.min !== null);');
    expect(JOB_BOARD_SOURCE).toContain('if (filterAwaitsCatalog) noteJobBoardInteraction();');
    expect(JOB_BOARD_SOURCE).toMatch(/\|\| filterAwaitsCatalog\)\s+&& !clusterSeedApplies/);
  });
});

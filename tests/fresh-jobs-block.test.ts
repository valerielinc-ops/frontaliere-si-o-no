import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  HIGH_COVERAGE_CANTON_FRESH_ROWS_LIMIT,
  ROTATION_LINKS_MIN_AGE_MS,
  ROTATION_LINKS_PER_DAY,
  S1_START_ISO,
  selectFreshJobLinks,
  selectRotationJobLinks,
  renderFreshJobsBlock,
} from '../build-plugins/shared/freshJobsBlock';
import { freshLinksPercent, rotationLinksPercent } from '../build-plugins/shared/freshLinksExperiment.mjs';

const FRESH_NOW_MS = Date.parse('2026-12-28T12:00:00.000Z');
const ROTATION_NOW_MS = Date.parse('2027-01-15T12:00:00.000Z');

function seenHoursAgo(hours: number, nowMs = FRESH_NOW_MS): string {
  return new Date(nowMs - hours * 60 * 60 * 1000).toISOString();
}

function makeJob(
  id: string,
  firstSeenAt: string,
  sourceLang = 'it',
  title = `Ruolo ${id}`,
) {
  return {
    id,
    slug: id,
    title,
    titleByLocale: { it: title, en: title, de: title, fr: title },
    company: 'Datore di lavoro',
    location: 'Lugano',
    sourceLang,
    firstSeenAt,
  };
}

function hrefFor(job: { slug?: string }): string | null {
  return job.slug ? `https://frontaliereticino.ch/cerca-lavoro-ticino/${job.slug}/` : null;
}

function ids(rows: ReadonlyArray<{ id: string }>): string[] {
  return rows.map(({ id }) => id);
}

describe('fresh canton hub rows', () => {
  it('keeps the Italian Ticino rows outside the rollout group and skips other Italian pages', () => {
    const jobs = [makeJob('ti-fresh', seenHoursAgo(1))];
    const input = {
      jobs,
      percent: 0 as const,
      nowMs: FRESH_NOW_MS,
      hrefFor,
    };

    expect(selectFreshJobLinks({ ...input, locale: 'it', canton: 'TI' })).toHaveLength(1);
    expect(selectFreshJobLinks({ ...input, locale: 'it', canton: 'GE' })).toEqual([]);
  });

  it('leaves the de, en and fr pages unchanged when both rollouts are off', () => {
    const job = makeJob('fresh-job', seenHoursAgo(1));
    expect(freshLinksPercent({ JOB_FRESH_LINKS_PERCENT: undefined })).toBe(0);
    expect(rotationLinksPercent({ JOB_ROTATION_LINKS_PERCENT: undefined })).toBe(0);

    for (const locale of ['de', 'en', 'fr'] as const) {
      const freshJobs = selectFreshJobLinks({
        jobs: [job], locale, canton: 'ZH', percent: 0, nowMs: FRESH_NOW_MS, hrefFor,
      });
      const openJobs = selectRotationJobLinks({
        jobs: [job], locale, canton: 'TI', percent: 0, nowMs: ROTATION_NOW_MS, hrefFor,
      });
      expect(renderFreshJobsBlock({ locale, baseUrl: 'https://frontaliereticino.ch', freshJobs, openJobs })).toBe('');
    }
  });

  it('uses the 150-row cap on other cantons and puts non-German sources first', () => {
    const jobs = Array.from({ length: 500 }, (_, index) => makeJob(
      `zh-${String(index).padStart(3, '0')}`,
      seenHoursAgo(1),
      index < 250 ? 'de' : 'fr',
    ));
    const selected = selectFreshJobLinks({
      jobs,
      locale: 'de',
      canton: 'ZH',
      percent: 100,
      nowMs: FRESH_NOW_MS,
      hrefFor,
    });

    expect(selected).toHaveLength(150);
    expect(selected.every(({ job }) => job.sourceLang !== 'de')).toBe(true);
  });

  it('keeps all 298 Grisons rows under the 400-row high-coverage cap at 100 percent', () => {
    const jobs = Array.from({ length: 298 }, (_, index) => makeJob(
      `gr-${String(index).padStart(3, '0')}`,
      seenHoursAgo(index % 72),
      index % 2 ? 'de' : 'it',
    ));
    const selected = selectFreshJobLinks({
      jobs,
      locale: 'fr',
      canton: 'GR',
      percent: 100,
      nowMs: FRESH_NOW_MS,
      hrefFor,
    });

    expect(HIGH_COVERAGE_CANTON_FRESH_ROWS_LIMIT).toBe(400);
    expect(selected).toHaveLength(298);
  });

  it('sorts by first observation and excludes card ids and duplicate canonical hrefs', () => {
    const old = makeJob('old-fresh', seenHoursAgo(20));
    const latest = makeJob('latest-fresh', seenHoursAgo(1));
    const featured = makeJob('featured-card', seenHoursAgo(2));
    const alias = { ...makeJob('alias-card', seenHoursAgo(2)), slug: 'featured-card' };
    const selected = selectFreshJobLinks({
      jobs: [old, featured, alias, latest],
      locale: 'it',
      canton: 'TI',
      percent: 0,
      nowMs: FRESH_NOW_MS,
      excludeIds: new Set(['featured-card']),
      excludeHrefs: new Set([hrefFor(featured)!]),
      hrefFor,
    });

    expect(ids(selected)).toEqual(['latest-fresh', 'old-fresh']);
  });
});

describe('daily rotation rows', () => {
  it('loads the 80 percent rollout from a Firebase template and selects only the inside job', () => {
    const loader = fileURLToPath(new URL('../scripts/load-rc-env.mjs', import.meta.url));
    const preload = `data:text/javascript,${encodeURIComponent(`
      globalThis.fetch = async () => Response.json({
        parameters: { JOB_ROTATION_LINKS_PERCENT: { defaultValue: { value: '80' } } },
      });
    `)}`;
    const result = spawnSync(process.execPath, ['--import', preload, loader, '--only-env=JOB_ROTATION_LINKS_PERCENT'], {
      env: {
        REMOTE_CONFIG_ACCESS_TOKEN: 'synthetic-token',
        REMOTE_CONFIG_PROJECT_ID: 'test-project',
      },
      encoding: 'utf8',
      timeout: 10_000,
    });

    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr).toBe(0);
    const exported = result.stdout.trim().match(/^export JOB_ROTATION_LINKS_PERCENT='(80)'$/u);
    expect(exported).not.toBeNull();
    const percent = rotationLinksPercent({ JOB_ROTATION_LINKS_PERCENT: exported?.[1] });

    // With the production rotation salt these IDs have buckets 80 and 79.
    const firstSeenAt = seenHoursAgo(24 * 20, ROTATION_NOW_MS);
    const outside = makeJob('rotation-fixture-24', firstSeenAt);
    const inside = makeJob('rotation-fixture-376', firstSeenAt);
    const openJobs = selectRotationJobLinks({
      jobs: [outside, inside], locale: 'it', canton: 'TI', percent, nowMs: ROTATION_NOW_MS, hrefFor,
    });
    expect(ids(openJobs)).toEqual([inside.id]);
  });

  it('requires an allowed page, an old first observation and a pre-launch date', () => {
    const beforeStart = makeJob('before-start', '2026-12-26T00:00:00.000Z', 'it');
    const onStart = makeJob('on-start', `${S1_START_ISO}T00:00:00.000Z`, 'it');
    const exactlyFourteenDays = makeJob(
      'exactly-fourteen',
      new Date(Date.parse('2027-01-10T00:00:00.000Z') - ROTATION_LINKS_MIN_AGE_MS).toISOString(),
      'it',
    );
    const germanSource = makeJob('german-source', '2026-12-26T00:00:00.000Z', 'de');
    const eligible = (jobs: ReturnType<typeof makeJob>[], locale: 'it' | 'en' | 'de' | 'fr', canton: string, nowMs = ROTATION_NOW_MS) =>
      selectRotationJobLinks({ jobs, locale, canton, percent: 100, nowMs, hrefFor });

    expect(ids(eligible([beforeStart], 'it', 'TI'))).toEqual(['before-start']);
    expect(eligible([onStart], 'it', 'TI')).toEqual([]);
    expect(eligible([exactlyFourteenDays], 'it', 'TI', Date.parse('2027-01-10T00:00:00.000Z'))).toEqual([]);
    expect(eligible([beforeStart], 'en', 'ZH')).toEqual([]);
    expect(eligible([germanSource], 'de', 'GR')).toEqual([]);
    expect(eligible([beforeStart], 'en', 'GE')).toEqual([]);
    expect(ids(eligible([beforeStart], 'fr', 'GE'))).toEqual(['before-start']);
  });

  it('keeps a daily slice identical within UTC day, advances it the next day, and covers 840 rows in 14 days', () => {
    const jobs = Array.from({ length: 840 }, (_, index) => makeJob(
      `rotation-${String(index).padStart(4, '0')}`,
      '2026-12-26T12:00:00.000Z',
    ));
    const selectAt = (nowMs: number) => selectRotationJobLinks({
      jobs,
      locale: 'it',
      canton: 'TI',
      percent: 100,
      nowMs,
      hrefFor,
    });
    const firstMorning = selectAt(Date.parse('2027-01-15T00:05:00.000Z'));
    const firstEvening = selectAt(Date.parse('2027-01-15T23:55:00.000Z'));
    const nextDay = selectAt(Date.parse('2027-01-16T00:05:00.000Z'));
    const fourteenDays = Array.from({ length: 14 }, (_, day) => selectAt(Date.UTC(2027, 0, 15 + day, 12)));

    expect(ROTATION_LINKS_PER_DAY).toBe(60);
    expect(ids(firstMorning)).toEqual(ids(firstEvening));
    expect(ids(nextDay)).not.toEqual(ids(firstMorning));
    expect(new Set(fourteenDays.flatMap(ids)).size).toBe(840);
  });

  it('escapes embedded script text and emits a translated div-only block with an ItemList', () => {
    const featured = { job: makeJob('featured', '2026-12-26T00:00:00.000Z'), href: hrefFor(makeJob('featured', '2026-12-26T00:00:00.000Z'))!, id: 'featured' };
    const freshJob = makeJob('fresh', '2026-12-28T11:00:00.000Z', 'it', 'Ruolo </script><img src=x>');
    const fresh = { job: freshJob, href: hrefFor(freshJob)!, id: 'fresh' };
    const openJob = makeJob('open', '2026-12-26T00:00:00.000Z');
    const open = { job: openJob, href: hrefFor(openJob)!, id: 'open' };
    const html = renderFreshJobsBlock({
      locale: 'it',
      baseUrl: 'https://frontaliereticino.ch',
      freshJobs: [fresh],
      openJobs: [open],
      featuredJobs: [featured],
      includeItemList: true,
    });
    const json = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)?.[1];

    expect(html).toContain('data-fresh-jobs');
    expect(html).toContain('data-open-jobs');
    expect(html).toContain('Annunci aggiunti al sito nelle ultime 72 ore');
    expect(html).toContain('Annunci ancora aperti');
    expect(html).not.toContain('<section');
    expect(json).toBeDefined();
    expect(json).not.toContain('<');
    const schema = JSON.parse(json!);
    expect(schema['@type']).toBe('ItemList');
    expect(schema.itemListElement.map((item: { position: number }) => item.position)).toEqual([1, 2]);
    expect(schema.itemListElement[1].name).toBe('Ruolo </script><img src=x>');
  });
});

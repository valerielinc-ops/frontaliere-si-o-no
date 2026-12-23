import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  preserveSlugHistory,
  reachableSlugs,
  isGuardedSlicePath,
  GUARD_PER_LOCALE_CAP,
  GUARD_LEGACY_CAP,
  GUARD_LEGACY_HARD_CAP,
  flatHardCapEvictions,
  _resetFlatHardCapEvictions,
  loadGuardDenylist,
  _resetDenylistCache,
  _resetGscIndexedSlugsCache,
} from '../scripts/lib/slug-preservation-guard.mjs';
import { clear, getEvents } from '../scripts/lib/slug-history-journal.mjs';
import { restoreLocaleSlug, mergePreserveLocaleData, getPreviousSlugsForLocale } from '../scripts/lib/dedicated-crawler-common.mjs';
import { writeJsonAtomic } from '../scripts/lib/atomic-write-json.mjs';
import { DEFAULT_JOB_LOCALES } from '../scripts/lib/job-locale-core.mjs';

/**
 * Regression tests for issue #5157 — "previousSlugs writer regression detected".
 *
 * The recovery workflow's 24h tripwire fired at 79 lost previousSlugs against a
 * threshold of 10, spread across 21 commits and a dozen different crawlers.
 * That distribution — many commits, few losses each — is the signature of a
 * rule that many authors independently forget, not of a single broken commit.
 * The rule was: "call addPreviousSlugForLocale / captureLostSlugs before you
 * overwrite a slug". It was enforced by convention across ~40 call sites.
 *
 * These tests pin the structural replacement: a write that would drop a slug
 * is impossible at the boundary where slices become durable, so forgetting to
 * journal degrades into a logged `restore` instead of a silent 404 on an
 * already-indexed URL.
 */

const IT_SLUG = 'consulente-alla-clientela-privata-individuale-lugano-m-w-d-80-100-banca-cler-8440-iva-che-sbman6';

/** The real production loss, verbatim from banca-cler.json @ commit 8b8b68208b. */
function bancaClerBefore() {
  return {
    jobs: [{
      id: 'company-sbman6',
      sourceLang: 'it',
      slug: IT_SLUG,
      slugByLocale: {
        it: IT_SLUG,
        en: 'individual-customer-advisor-lugano-f-m-80-100-banca-cler-8440-iva-che',
        de: 'individueller-kundenberater-lugano-w-m-80-100-banca-cler-8440-iva-che',
        fr: 'conseiller-client-individuel-lugano-f-m-80-100-banca-cler-8440-iva-che',
      },
      previousSlugsByLocale: {
        it: [
          'consulente-alla-clientela-privata-individuale-lugano-m-w-d-80-100-banca-cler-8440-iva-che',
          'consulente-alla-clientela-privata-individuale-lugano-f-m-banca-cler',
          'consulente-alla-clientela-privata-individuale-lugano-m-w-d-80-100-bank-cler-8440-mwst-che',
        ],
      },
    }],
  };
}

/**
 * What the crawler actually wrote: the fresh (untranslated) record replaced the
 * old one wholesale, so every translated per-locale slug collapsed onto the IT
 * slug and two thirds of the IT history vanished. `previousSlugs` was never
 * touched — the loss was entirely in the ACTIVE slug fields, which is why the
 * previousSlugs-focused tooling could not see it.
 */
function bancaClerAfterUnguarded() {
  return {
    jobs: [{
      id: 'company-sbman6',
      sourceLang: 'it',
      slug: IT_SLUG,
      slugByLocale: { it: IT_SLUG, en: IT_SLUG, de: IT_SLUG, fr: IT_SLUG },
      previousSlugsByLocale: {
        it: ['consulente-alla-clientela-privata-individuale-lugano-m-w-d-80-100-banca-cler-8440-iva-che'],
      },
    }],
  };
}

const SLICE = path.join('data', 'jobs', 'by-crawler', 'banca-cler.json');

describe('slug-preservation-guard (issue #5157)', () => {
  beforeEach(() => {
    clear();
    _resetDenylistCache();
    _resetGscIndexedSlugsCache();
    delete process.env.SLUG_PRESERVATION_GUARD;
  });

  it('rescues every active per-locale slug a wholesale job replacement would drop', () => {
    const next = bancaClerAfterUnguarded();
    const result = preserveSlugHistory(SLICE, next, {
      previousValue: bancaClerBefore(),
      denylist: new Set(),
    });

    const job = next.jobs[0];
    // The three translated URLs Google had already indexed must still resolve.
    expect(job.previousSlugsByLocale.en).toContain('individual-customer-advisor-lugano-f-m-80-100-banca-cler-8440-iva-che');
    expect(job.previousSlugsByLocale.de).toContain('individueller-kundenberater-lugano-w-m-80-100-banca-cler-8440-iva-che');
    expect(job.previousSlugsByLocale.fr).toContain('conseiller-client-individuel-lugano-f-m-80-100-banca-cler-8440-iva-che');

    // ...and the two IT history entries the replacement discarded.
    expect(job.previousSlugsByLocale.it).toContain('consulente-alla-clientela-privata-individuale-lugano-f-m-banca-cler');
    expect(job.previousSlugsByLocale.it).toContain('consulente-alla-clientela-privata-individuale-lugano-m-w-d-80-100-bank-cler-8440-mwst-che');

    expect(result.restored).toBe(5);
    expect(result.jobsTouched).toBe(1);
  });

  it('journals every rescue with an attributable source instead of losing it silently', () => {
    preserveSlugHistory(SLICE, bancaClerAfterUnguarded(), {
      previousValue: bancaClerBefore(),
      denylist: new Set(),
    });

    const restores = getEvents().filter(e => e.action === 'restore');
    expect(restores).toHaveLength(5);
    expect(restores.every(e => e.source === 'slug-preservation-guard')).toBe(true);
    expect(restores.every(e => e.reason?.includes('banca-cler.json'))).toBe(true);
    // Locale attribution is preserved so the bridge page is emitted under the
    // right locale prefix rather than blindly across all four.
    expect(restores.filter(e => e.locale === 'en')).toHaveLength(1);
    expect(restores.filter(e => e.locale === 'de')).toHaveLength(1);
    expect(restores.filter(e => e.locale === 'fr')).toHaveLength(1);
    expect(restores.filter(e => e.locale === 'it')).toHaveLength(2);
  });

  it('mirrors rescued slugs onto the flat legacy previousSlugs array', () => {
    const next = bancaClerAfterUnguarded();
    preserveSlugHistory(SLICE, next, { previousValue: bancaClerBefore(), denylist: new Set() });
    // Consumers that never migrated off the flat array still emit the redirect.
    expect(next.jobs[0].previousSlugs).toContain('individual-customer-advisor-lugano-f-m-80-100-banca-cler-8440-iva-che');
  });

  it('is a no-op when the write drops nothing (no churn on healthy writes)', () => {
    const before = bancaClerBefore();
    const next = bancaClerBefore();
    const result = preserveSlugHistory(SLICE, next, { previousValue: before, denylist: new Set() });
    expect(result.restored).toBe(0);
    expect(getEvents()).toHaveLength(0);
    expect(next).toEqual(before);
  });

  it('is idempotent — re-running over its own output rescues nothing new', () => {
    const next = bancaClerAfterUnguarded();
    preserveSlugHistory(SLICE, next, { previousValue: bancaClerBefore(), denylist: new Set() });
    clear();
    const second = preserveSlugHistory(SLICE, next, { previousValue: bancaClerBefore(), denylist: new Set() });
    expect(second.restored).toBe(0);
    expect(getEvents()).toHaveLength(0);
  });

  it('treats a renamed active slug as history rather than a loss', () => {
    const previousValue = {
      jobs: [{ id: 'j1', slug: 'old-master', slugByLocale: { it: 'old-master', en: 'old-en' } }],
    };
    const next = {
      jobs: [{ id: 'j1', slug: 'new-master', slugByLocale: { it: 'new-master', en: 'new-en' } }],
    };
    preserveSlugHistory(SLICE, next, { previousValue, denylist: new Set() });
    expect(next.jobs[0].previousSlugsByLocale.it).toContain('old-master');
    expect(next.jobs[0].previousSlugsByLocale.en).toContain('old-en');
  });

  it('preserves EN bridge and blank or missing DE/FR fallback routes when the master changes', () => {
    const previousValue = {
      jobs: [{
        id: 'j1',
        slug: 'old-master',
        slugByLocale: { it: 'stable-it', en: 'english-canonical', de: '' },
      }],
    };
    const next = {
      jobs: [{
        id: 'j1',
        slug: 'new-master',
        slugByLocale: { it: 'stable-it', en: 'english-canonical', de: '' },
      }],
    };

    const result = preserveSlugHistory(SLICE, next, { previousValue, denylist: new Set() });

    expect(next.jobs[0].previousSlugsByLocale.en).toContain('old-master');
    expect(next.jobs[0].previousSlugsByLocale.de).toContain('old-master');
    expect(next.jobs[0].previousSlugsByLocale.fr).toContain('old-master');
    expect(result.restored).toBe(4);
  });

  it('recaptures an active slug when the same text moves to another locale', () => {
    const previousValue = {
      jobs: [{ id: 'j1', slugByLocale: { en: 'shared-slug' } }],
    };
    const next = {
      jobs: [{
        id: 'j1',
        slugByLocale: { it: 'shared-slug' },
        previousSlugsByLocale: { en: [] as string[] },
      }],
    };

    const result = preserveSlugHistory(SLICE, next, {
      previousValue,
      denylist: new Set(),
    });

    expect(next.jobs[0].previousSlugsByLocale.en).toContain('shared-slug');
    expect(result.restored).toBe(1);
    expect(result.capTrimmed).toBe(0);
  });

  it('never resurrects slugs on the decontamination denylist (#4055/#4056)', () => {
    const poison = 'individual-customer-advisor-lugano-f-m-80-100-banca-cler-8440-iva-che';
    const next = bancaClerAfterUnguarded();
    const denylist = new Set([`banca-cler.json\u0000${poison}`]);

    const result = preserveSlugHistory(SLICE, next, { previousValue: bancaClerBefore(), denylist });

    expect(next.jobs[0].previousSlugsByLocale.en ?? []).not.toContain(poison);
    // The other four are still rescued — the denylist is surgical, not a mute.
    expect(result.restored).toBe(4);
  });

  it('fails closed when the restore denylist is missing', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'slug-preservation-denylist-missing-'));
    try {
      expect(() => loadGuardDenylist(root)).toThrow(/Missing previous-slug restore denylist/);
    } finally {
      _resetDenylistCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it.each([
    ['malformed JSON', '{ not json'],
    ['invalid shape', '{"entries":[{"file":"banca-cler.json"}]}'],
  ])('fails closed when the restore denylist is %s', (_label, contents) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'slug-preservation-denylist-invalid-'));
    const dataDir = path.join(root, 'data');
    fs.mkdirSync(dataDir, { recursive: true });
    const file = path.join(dataDir, 'prev-slug-restore-denylist.json');
    fs.writeFileSync(file, contents, 'utf8');
    try {
      expect(() => loadGuardDenylist(root)).toThrow(/previous-slug restore denylist/);
      expect(fs.readFileSync(file, 'utf8')).toBe(contents);
    } finally {
      _resetDenylistCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('respects the per-locale cap instead of fighting documented LRU eviction', () => {
    const full = ['historical-to-drop', ...Array.from({ length: GUARD_PER_LOCALE_CAP - 1 }, (_, i) => `banked-${i}`)];
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'slug-preservation-empty-gsc-'));
    fs.mkdirSync(path.join(root, 'data'), { recursive: true });
    fs.writeFileSync(path.join(root, 'data', 'gsc-job-urls.json'), '[]');
    fs.writeFileSync(path.join(root, 'data', 'gsc-orphan-job-slugs.json'), '[]');
    const previousValue = {
      jobs: [{ id: 'j1', slugByLocale: { en: 'still-active' }, previousSlugsByLocale: { en: [...full] } }],
    };
    const next = {
      jobs: [{
        id: 'j1',
        slugByLocale: { en: 'still-active' },
        previousSlugsByLocale: { en: [...full.slice(1), 'new-unindexed'] },
      }],
    };

    try {
      const result = preserveSlugHistory(SLICE, next, { previousValue, denylist: new Set(), root });

      // With complete evidence showing no GSC presence, an old historical
      // alias remains an ordinary LRU eviction. Do not exceed the cap to "win".
      expect(next.jobs[0].previousSlugsByLocale.en).not.toContain('historical-to-drop');
      expect(next.jobs[0].previousSlugsByLocale.en).toHaveLength(GUARD_PER_LOCALE_CAP);
      expect(result.restored).toBe(0);
      expect(result.capTrimmed).toBe(1);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
      _resetGscIndexedSlugsCache();
    }
  });

  it('preserves a previously active route when history is full, even without current GSC evidence', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'slug-preservation-active-full-history-'));
    const dataDir = path.join(root, 'data');
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(path.join(dataDir, 'gsc-job-urls.json'), '[]');
    fs.writeFileSync(path.join(dataDir, 'gsc-orphan-job-slugs.json'), '[]');
    const history = Array.from({ length: GUARD_PER_LOCALE_CAP }, (_, i) => `history-${i}`);
    const previousValue = {
      jobs: [{
        id: 'j1',
        slugByLocale: { en: 'active-before-write' },
        previousSlugsByLocale: { en: history },
      }],
    };
    const next = {
      jobs: [{
        id: 'j1',
        slugByLocale: { en: 'active-after-write' },
        previousSlugsByLocale: { en: [...history] },
      }],
    };

    try {
      const result = preserveSlugHistory(SLICE, next, {
        previousValue,
        denylist: new Set(),
        root,
      });

      expect(next.jobs[0].previousSlugsByLocale.en).toContain('active-before-write');
      expect(next.jobs[0].previousSlugsByLocale.en).not.toContain('history-0');
      expect(next.jobs[0].previousSlugsByLocale.en).toHaveLength(GUARD_PER_LOCALE_CAP);
      expect(next.jobs[0].previousSlugs).toContain('active-before-write');
      expect(result.restored).toBe(1);
      expect(result.capTrimmed).toBe(0);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
      _resetGscIndexedSlugsCache();
    }
  });

  it('does not evict a restored active route while recapturing later GSC history', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'slug-preservation-active-before-gsc-history-'));
    const dataDir = path.join(root, 'data');
    fs.mkdirSync(dataDir, { recursive: true });
    const activeSlug = 'active-before-later-gsc-history';
    const indexedHistorySlug = 'indexed-history-captured-later';
    const priorHistory = [indexedHistorySlug, ...Array.from(
      { length: GUARD_PER_LOCALE_CAP - 1 }, (_, i) => `prior-history-${i}`,
    )];
    const nextHistory = [...priorHistory.slice(1), 'new-history-entry'];
    fs.writeFileSync(path.join(dataDir, 'gsc-job-urls.json'), '[]');
    fs.writeFileSync(path.join(dataDir, 'gsc-orphan-job-slugs.json'), JSON.stringify([indexedHistorySlug]));
    const previousValue = {
      jobs: [{
        id: 'j1',
        slugByLocale: { en: activeSlug },
        previousSlugsByLocale: { en: priorHistory },
      }],
    };
    const next = {
      jobs: [{
        id: 'j1',
        slugByLocale: { en: 'replacement-route' },
        previousSlugsByLocale: { en: nextHistory },
      }],
    };

    try {
      const result = preserveSlugHistory(SLICE, next, {
        previousValue,
        denylist: new Set(),
        root,
      });

      expect(next.jobs[0].previousSlugsByLocale.en).toContain(activeSlug);
      expect(next.jobs[0].previousSlugsByLocale.en).toContain(indexedHistorySlug);
      expect(next.jobs[0].previousSlugsByLocale.en).toHaveLength(GUARD_PER_LOCALE_CAP);
      expect(result.restored).toBe(2);
      expect(result.capTrimmed).toBe(0);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
      _resetGscIndexedSlugsCache();
    }
  });

  it('does not evict an active route already moved into history while recapturing GSC history', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'slug-preservation-historic-active-before-gsc-'));
    const dataDir = path.join(root, 'data');
    fs.mkdirSync(dataDir, { recursive: true });
    const activeSlug = 'active-route-moved-to-history';
    const indexedHistory = Array.from({ length: GUARD_PER_LOCALE_CAP - 1 }, (_, i) => `indexed-history-${i}`);
    const missingIndexedSlug = 'indexed-history-to-recapture';
    const previousHistory = [missingIndexedSlug, ...indexedHistory];
    const nextHistory = [activeSlug, ...indexedHistory];
    fs.writeFileSync(path.join(dataDir, 'gsc-job-urls.json'), '[]');
    fs.writeFileSync(
      path.join(dataDir, 'gsc-orphan-job-slugs.json'),
      JSON.stringify([missingIndexedSlug, ...indexedHistory]),
    );
    const previousValue = {
      jobs: [{
        id: 'j1',
        slugByLocale: { en: activeSlug },
        previousSlugsByLocale: { en: previousHistory },
      }],
    };
    const next = {
      jobs: [{
        id: 'j1',
        slugByLocale: { en: 'replacement-route' },
        previousSlugsByLocale: { en: nextHistory },
      }],
    };

    try {
      const result = preserveSlugHistory(SLICE, next, {
        previousValue,
        denylist: new Set(),
        root,
      });

      expect(next.jobs[0].previousSlugsByLocale.en).toContain(activeSlug);
      expect(next.jobs[0].previousSlugsByLocale.en).toContain(missingIndexedSlug);
      expect(next.jobs[0].previousSlugsByLocale.en).toHaveLength(GUARD_PER_LOCALE_CAP + 1);
      expect(result.restored).toBe(1);
      expect(result.capTrimmed).toBe(0);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
      _resetGscIndexedSlugsCache();
    }
  });

  it('overflows rather than dropping an active route when every history slot is GSC-protected', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'slug-preservation-active-protected-history-'));
    const dataDir = path.join(root, 'data');
    fs.mkdirSync(dataDir, { recursive: true });
    const protectedHistory = Array.from({ length: GUARD_PER_LOCALE_CAP }, (_, i) => `indexed-history-${i}`);
    fs.writeFileSync(path.join(dataDir, 'gsc-job-urls.json'), '[]');
    fs.writeFileSync(path.join(dataDir, 'gsc-orphan-job-slugs.json'), JSON.stringify(protectedHistory));
    const previousValue = {
      jobs: [{
        id: 'j1',
        slugByLocale: { en: 'active-before-write' },
        previousSlugsByLocale: { en: protectedHistory },
      }],
    };
    const next = {
      jobs: [{
        id: 'j1',
        slugByLocale: { en: 'active-after-write' },
        previousSlugsByLocale: { en: [...protectedHistory] },
      }],
    };

    try {
      const result = preserveSlugHistory(SLICE, next, {
        previousValue,
        denylist: new Set(),
        root,
      });

      expect(next.jobs[0].previousSlugsByLocale.en).toContain('active-before-write');
      expect(next.jobs[0].previousSlugsByLocale.en).toHaveLength(GUARD_PER_LOCALE_CAP + 1);
      expect(result.restored).toBe(1);
      expect(result.capTrimmed).toBe(0);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
      _resetGscIndexedSlugsCache();
    }
  });

  it('keeps a GSC-indexed alias when the full history cap would otherwise prune it', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'slug-preservation-gsc-'));
    const dataDir = path.join(root, 'data');
    fs.mkdirSync(dataDir, { recursive: true });
    const indexedSlug = 'conseiller-protégé';
    const orphanSlug = 'assistant-orphan-gsc';
    fs.writeFileSync(
      path.join(dataDir, 'gsc-job-urls.json'),
      JSON.stringify([`https://frontaliereticino.ch/fr/trouver-emploi-tessin/${encodeURIComponent(indexedSlug)}/`]),
    );
    fs.writeFileSync(path.join(dataDir, 'gsc-orphan-job-slugs.json'), JSON.stringify([orphanSlug]));

    try {
      const full = [indexedSlug, orphanSlug, ...Array.from({ length: GUARD_PER_LOCALE_CAP - 2 }, (_, i) => `banked-${i}`)];
      const previousValue = {
        jobs: [{
          id: 'j1',
          slugByLocale: { fr: 'active-fr' },
          previousSlugs: [...full],
          previousSlugsByLocale: { fr: [...full] },
        }],
      };
      const next = {
        jobs: [{
          id: 'j1',
          slugByLocale: { fr: 'active-fr' },
          previousSlugs: [...full.slice(2), 'new-unindexed-1', 'new-unindexed-2'],
          previousSlugsByLocale: { fr: [...full.slice(2), 'new-unindexed-1', 'new-unindexed-2'] },
        }],
      };

      const result = preserveSlugHistory(SLICE, next, {
        previousValue,
        denylist: new Set(),
        root,
      });

      expect(next.jobs[0].previousSlugsByLocale.fr).toContain(indexedSlug);
      expect(next.jobs[0].previousSlugsByLocale.fr).toContain(orphanSlug);
      expect(next.jobs[0].previousSlugsByLocale.fr).not.toContain('banked-0');
      expect(next.jobs[0].previousSlugsByLocale.fr).not.toContain('banked-1');
      expect(next.jobs[0].previousSlugsByLocale.fr).toHaveLength(GUARD_PER_LOCALE_CAP);
      expect(next.jobs[0].previousSlugs).toContain(indexedSlug);
      expect(next.jobs[0].previousSlugs).toContain(orphanSlug);
      expect(result.restored).toBe(2);
      expect(result.capTrimmed).toBe(0);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
      _resetGscIndexedSlugsCache();
    }
  });

  it('overflows the soft cap when every existing alias and the rescued URL are GSC-protected', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'slug-preservation-all-gsc-'));
    const dataDir = path.join(root, 'data');
    fs.mkdirSync(dataDir, { recursive: true });
    const indexedActiveSlug = 'indexed-active-route';
    const protectedHistory = Array.from({ length: GUARD_PER_LOCALE_CAP }, (_, i) => `indexed-history-${i}`);
    fs.writeFileSync(
      path.join(dataDir, 'gsc-job-urls.json'),
      JSON.stringify([`https://frontaliereticino.ch/en/trouver-emploi-tessin/${indexedActiveSlug}/`]),
    );
    fs.writeFileSync(path.join(dataDir, 'gsc-orphan-job-slugs.json'), JSON.stringify(protectedHistory));

    try {
      const previousValue = {
        jobs: [{
          id: 'j1',
          slugByLocale: { en: indexedActiveSlug },
          previousSlugsByLocale: { en: protectedHistory },
        }],
      };
      const next = {
        jobs: [{
          id: 'j1',
          slugByLocale: { en: 'replacement-route' },
          previousSlugsByLocale: { en: [...protectedHistory] },
        }],
      };

      const result = preserveSlugHistory(SLICE, next, {
        previousValue,
        denylist: new Set(),
        root,
      });

      expect(next.jobs[0].previousSlugsByLocale.en).toContain(indexedActiveSlug);
      expect(next.jobs[0].previousSlugsByLocale.en).toHaveLength(GUARD_PER_LOCALE_CAP + 1);
      expect(result.restored).toBe(1);
      expect(result.capTrimmed).toBe(0);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
      _resetGscIndexedSlugsCache();
    }
  });

  it('fails closed and does not prune history when GSC snapshots are unavailable', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'slug-preservation-missing-gsc-'));
    try {
      const full = Array.from({ length: GUARD_PER_LOCALE_CAP }, (_, i) => `banked-${i}`);
      const previousValue = {
        jobs: [{
          id: 'j1',
          slugByLocale: { en: 'active-en' },
          previousSlugsByLocale: { en: ['possibly-indexed', ...full.slice(1)] },
        }],
      };
      const next = {
        jobs: [{
          id: 'j1',
          slugByLocale: { en: 'active-en' },
          previousSlugsByLocale: { en: [...full.slice(1), 'new-unindexed'] },
        }],
      };

      const result = preserveSlugHistory(SLICE, next, {
        previousValue,
        denylist: new Set(),
        root,
      });

      expect(next.jobs[0].previousSlugsByLocale.en).toContain('possibly-indexed');
      expect(next.jobs[0].previousSlugsByLocale.en.length).toBeGreaterThan(GUARD_PER_LOCALE_CAP);
      expect(result.restored).toBe(1);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
      _resetGscIndexedSlugsCache();
    }
  });

  it('ignores brand-new jobs, non-slice paths, and first writes', () => {
    const fresh = { jobs: [{ id: 'brand-new', slug: 's', slugByLocale: { it: 's' } }] };
    expect(preserveSlugHistory(SLICE, fresh, { previousValue: { jobs: [] }, denylist: new Set() }).restored).toBe(0);

    expect(isGuardedSlicePath(SLICE)).toBe(true);
    expect(isGuardedSlicePath(path.join('data', 'jobs.json'))).toBe(false);
    expect(isGuardedSlicePath(path.join('data', 'slug-registry.json'))).toBe(false);

    // A non-slice path is left completely alone even with a lossy payload.
    const lossy = bancaClerAfterUnguarded();
    const untouched = JSON.parse(JSON.stringify(lossy));
    preserveSlugHistory(path.join('data', 'jobs.json'), lossy, {
      previousValue: bancaClerBefore(), denylist: new Set(),
    });
    expect(lossy).toEqual(untouched);
  });

  it('can be switched off for scripts that delete slug history on purpose', () => {
    process.env.SLUG_PRESERVATION_GUARD = 'off';
    const next = bancaClerAfterUnguarded();
    const result = preserveSlugHistory(SLICE, next, {
      previousValue: bancaClerBefore(), denylist: new Set(),
    });
    expect(result.restored).toBe(0);
    expect(next.jobs[0].previousSlugsByLocale.en).toBeUndefined();
  });

  it('reachableSlugs attributes the master slug to IT and keeps locale buckets distinct', () => {
    const map = reachableSlugs({
      slug: 'master', slugByLocale: { en: 'en-active' }, previousSlugsByLocale: { fr: ['fr-old'] },
      previousSlugs: ['unattributed'],
    });
    expect(map.get('master')).toBe('it');
    expect(map.get('en-active')).toBe('en');
    expect(map.get('fr-old')).toBe('fr');
    expect(map.get('unattributed')).toBe(null);
  });
});

describe('restoreLocaleSlug — the authorized way to un-blank an active slug (#5157)', () => {
  beforeEach(() => clear());

  it('re-instates the slug and journals it as a restore', () => {
    const job = { id: 'j1', slugByLocale: { it: 'it-slug' } };
    expect(restoreLocaleSlug(job, 'en', 'en-slug', 'test-source')).toBe(true);
    expect(job.slugByLocale.en).toBe('en-slug');

    const [event] = getEvents();
    expect(event).toMatchObject({ action: 'restore', locale: 'en', slug: 'en-slug' });
    expect(event.source).toContain('test-source');
  });

  it('is a no-op when the slug is already active (no journal noise)', () => {
    const job = { id: 'j1', slugByLocale: { en: 'en-slug' } };
    expect(restoreLocaleSlug(job, 'en', 'en-slug')).toBe(false);
    expect(getEvents()).toHaveLength(0);
  });

  it('refuses empty input rather than blanking the field it exists to protect', () => {
    const job = { id: 'j1', slugByLocale: { en: 'en-slug' } };
    expect(restoreLocaleSlug(job, 'en', '')).toBe(false);
    expect(restoreLocaleSlug(job, 'en', '   ')).toBe(false);
    expect(job.slugByLocale.en).toBe('en-slug');
    expect(getEvents()).toHaveLength(0);
  });

  it('creates slugByLocale when the job has none', () => {
    const job: any = { id: 'j1' };
    expect(restoreLocaleSlug(job, 'fr', 'fr-slug')).toBe(true);
    expect(job.slugByLocale).toEqual({ fr: 'fr-slug' });
  });
});

describe('mergePreserveLocaleData no longer blanks a live locale slug (#5157)', () => {
  beforeEach(() => clear());

  it('keeps the existing slug when the fresh crawl has none for that locale', () => {
    const existing = [{
      id: 'company-1',
      url: 'https://example.com/jobs/1',
      sourceLang: 'it',
      title: 'Consulente alla clientela',
      titleByLocale: { it: 'Consulente alla clientela', en: 'Customer advisor' },
      slug: 'consulente-alla-clientela',
      slugByLocale: { it: 'consulente-alla-clientela', en: 'customer-advisor' },
    }];
    // Fresh crawl produced no EN slug at all — the shape that used to drop it.
    const fresh = [{
      id: 'company-1',
      url: 'https://example.com/jobs/1',
      sourceLang: 'it',
      title: 'Consulente alla clientela',
      titleByLocale: { it: 'Consulente alla clientela' },
      slug: 'consulente-alla-clientela',
      slugByLocale: { it: 'consulente-alla-clientela' },
    }];

    const merged = mergePreserveLocaleData(existing, fresh);
    const job = merged.find((j: any) => j.id === 'company-1');

    // The indexed EN URL must still be served by SOMETHING: either still
    // active, or banked as a redirect bridge. Never simply gone.
    const stillReachable = job.slugByLocale?.en === 'customer-advisor'
      || (job.previousSlugsByLocale?.en || []).includes('customer-advisor')
      || (job.previousSlugs || []).includes('customer-advisor');
    expect(stillReachable).toBe(true);
  });
});

describe('writeJsonAtomic wiring (the guard cannot be bypassed by forgetting it)', () => {
  let tmpRoot: string;

  beforeEach(() => {
    clear();
    _resetDenylistCache();
    delete process.env.SLUG_PRESERVATION_GUARD;
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'slug-guard-'));
  });

  afterEach(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it('rescues dropped slugs on a real slice write without the caller doing anything', () => {
    const slicePath = path.join(tmpRoot, 'data', 'jobs', 'by-crawler', 'banca-cler.json');
    fs.mkdirSync(path.dirname(slicePath), { recursive: true });
    fs.mkdirSync(path.join(tmpRoot, 'data'), { recursive: true });
    fs.writeFileSync(
      path.join(tmpRoot, 'data', 'prev-slug-restore-denylist.json'),
      JSON.stringify({ entries: [] }),
    );
    fs.writeFileSync(slicePath, JSON.stringify(bancaClerBefore(), null, 2));

    // A caller that never heard of addPreviousSlugForLocale — the exact
    // scenario that produced the 79 losses.
    writeJsonAtomic(slicePath, bancaClerAfterUnguarded());

    const written = JSON.parse(fs.readFileSync(slicePath, 'utf8'));
    expect(written.jobs[0].previousSlugsByLocale.en)
      .toContain('individual-customer-advisor-lugano-f-m-80-100-banca-cler-8440-iva-che');
    expect(getEvents().filter(e => e.action === 'restore')).toHaveLength(5);
  });

  it('leaves non-slice writes byte-identical', () => {
    const target = path.join(tmpRoot, 'data', 'slug-registry.json');
    const payload = { jobs: [{ id: 'x', slug: 'y' }] };
    writeJsonAtomic(target, payload);
    // large-dataset-read-ok: `target` is a tiny file this test just wrote under its tmp root
    expect(JSON.parse(fs.readFileSync(target, 'utf8'))).toEqual(payload);
    expect(getEvents()).toHaveLength(0);
  });
});

describe('slug-preservation-guard never narrows a flat-only route', () => {
  const OLD = 'addetto-magazzino-serale-acme-lugano';
  const GONE = 'magazziniere-notte-acme-lugano';
  const record = (history: Record<string, unknown>) => ({
    jobs: [{
      id: 'company-flat1',
      slug: 'magazziniere-turno-serale-acme-lugano',
      slugByLocale: { it: 'magazziniere-turno-serale-acme-lugano' },
      ...history,
    }],
  });
  const guard = (previousValue: unknown, next: unknown) => preserveSlugHistory(
    path.join('data', 'jobs', 'by-crawler', 'acme.json'),
    next,
    { previousValue, denylist: new Set<string>() },
  );

  beforeEach(() => {
    clear();
    _resetGscIndexedSlugsCache();
    delete process.env.SLUG_PRESERVATION_GUARD;
  });

  it('does not bucket a slug the payload already serves flat-only', () => {
    const next = record({ previousSlugs: [OLD], previousSlugsByLocale: {} });
    const result = guard(record({ previousSlugs: [OLD], previousSlugsByLocale: { it: [OLD] } }), next);

    expect(next.jobs[0].previousSlugsByLocale).toEqual({});
    expect(next.jobs[0].previousSlugs).toEqual([OLD]);
    expect(result.restored).toBe(0);
  });

  it('does not count a bucket for an unsupported locale as attribution', () => {
    const next = record({ previousSlugs: [OLD], previousSlugsByLocale: { es: [OLD] } });
    guard(record({ previousSlugs: [OLD], previousSlugsByLocale: { en: [OLD] } }), next);

    expect(next.jobs[0].previousSlugsByLocale).toEqual({ es: [OLD] });
    for (const locale of ['it', 'en', 'de', 'fr']) {
      expect(getPreviousSlugsForLocale(next.jobs[0], locale)).toContain(OLD);
    }
  });

  it('keeps that flat entry when another recapture pressures the full mirror', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-flat-only-'));
    try {
      fs.mkdirSync(path.join(root, 'data'));
      fs.writeFileSync(path.join(root, 'data', 'gsc-job-urls.json'), '[]');
      fs.writeFileSync(path.join(root, 'data', 'gsc-orphan-job-slugs.json'), '[]');
      const filler = Array.from({ length: GUARD_LEGACY_CAP - 1 }, (_, i) => `vecchio-ruolo-${i}`);
      const flat = [OLD, ...filler];
      const next = record({ previousSlugs: [...flat], previousSlugsByLocale: {} });
      const before = record({ previousSlugs: [...flat], previousSlugsByLocale: { it: [OLD] } });
      (before.jobs[0].slugByLocale as Record<string, string>).en = GONE;

      preserveSlugHistory(
        path.join('data', 'jobs', 'by-crawler', 'acme.json'),
        next,
        { previousValue: before, denylist: new Set<string>(), root },
      );

      expect(next.jobs[0].previousSlugs).toContain(OLD);
      expect(next.jobs[0].previousSlugs).toContain(GONE);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  // #20768, manor-544554fc0556: the Italian master moved, the guard banked its
  // en/de/fr master bridge, and the full mirror paid with its oldest entry: a
  // route no bucket held. Every translation run then failed its post-run proof.
  it('never evicts from the full mirror a route that only the mirror holds', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-flat-sole-holder-'));
    try {
      fs.mkdirSync(path.join(root, 'data'));
      fs.writeFileSync(path.join(root, 'data', 'gsc-job-urls.json'), '[]');
      fs.writeFileSync(path.join(root, 'data', 'gsc-orphan-job-slugs.json'), '[]');
      const mirrored = 'rotta-con-bucket-acme-lugano';
      const filler = Array.from({ length: GUARD_LEGACY_CAP - 1 }, (_, i) => `vecchio-ruolo-${i}`);
      const guardWith = (flat: string[], buckets: Record<string, string[]>) => {
        const build = (master: string) => ({
          jobs: [{
            id: 'company-flat3',
            slug: master,
            slugByLocale: { it: master, en: 'ruolo-en', de: 'ruolo-de', fr: 'ruolo-fr' },
            previousSlugs: [...flat],
            previousSlugsByLocale: structuredClone(buckets) as Record<string, string[]>,
          }],
        });
        const next = build('master-nuovo-acme-lugano');
        next.jobs[0].previousSlugsByLocale.it = [...(buckets.it ?? []), GONE];
        preserveSlugHistory(
          path.join('data', 'jobs', 'by-crawler', 'acme.json'),
          next,
          { previousValue: build(GONE), denylist: new Set<string>(), root },
        );
        return next.jobs[0];
      };

      // Only flat-only entries: the mirror overflows its soft cap.
      const overflowed = guardWith([OLD, ...filler], {});
      expect(overflowed.previousSlugs).toEqual(expect.arrayContaining([OLD, GONE, ...filler]));

      // An entry a bucket also holds is the one that leaves the mirror.
      const swapped = guardWith([OLD, mirrored, ...filler.slice(1)], { it: [mirrored] });
      expect(swapped.previousSlugs).toEqual(expect.arrayContaining([OLD, GONE, ...filler.slice(1)]));
      expect(swapped.previousSlugs).not.toContain(mirrored);
      expect(swapped.previousSlugs).toHaveLength(GUARD_LEGACY_CAP);
      expect(getPreviousSlugsForLocale(swapped, 'it')).toContain(mirrored);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
      _resetGscIndexedSlugsCache();
    }
  });

  it('lets the flat list grow to the hard cap and evicts the oldest route, with a warning, only past it', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    _resetFlatHardCapEvictions();
    try {
      const mirrored = 'rotta-con-bucket-acme-lugano';
      const flat = Array.from({ length: GUARD_LEGACY_HARD_CAP }, (_, i) => `vecchio-ruolo-${i}`);
      const atCap = record({ previousSlugs: [...flat] });
      guard(record({ previousSlugs: [...flat] }), atCap);
      expect((atCap.jobs[0] as any).previousSlugs).toEqual(flat);
      expect(warn).not.toHaveBeenCalled();

      // A copy a bucket also holds leaves first: its route stays served.
      const withCopy = record({ previousSlugs: [...flat, mirrored], previousSlugsByLocale: { it: [mirrored] } });
      guard(structuredClone(withCopy), withCopy);
      expect((withCopy.jobs[0] as any).previousSlugs).toEqual(flat);
      expect(flatHardCapEvictions()).toEqual([]);

      const past = record({ previousSlugs: [...flat, 'ultimo-ruolo'] });
      guard(record({ previousSlugs: [...flat] }), past);
      expect((past.jobs[0] as any).previousSlugs).toEqual([...flat.slice(1), 'ultimo-ruolo']);
      expect(flatHardCapEvictions()).toEqual([{ jobId: 'company-flat1', file: 'acme.json', slug: 'vecchio-ruolo-0' }]);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0][0]).toMatch(/^::warning .*acme\.json company-flat1: evicted vecchio-ruolo-0 /);
    } finally {
      warn.mockRestore();
      _resetFlatHardCapEvictions();
    }
  });

  it('still restores into the bucket a slug the payload dropped', () => {
    const next = record({ previousSlugs: [OLD], previousSlugsByLocale: {} });
    guard(record({ previousSlugs: [OLD, GONE], previousSlugsByLocale: { it: [OLD], en: [GONE] } }), next);

    expect((next.jobs[0].previousSlugsByLocale as Record<string, string[]>).en).toEqual([GONE]);
    expect((next.jobs[0].previousSlugsByLocale as Record<string, string[]>).it ?? []).toEqual([]);
    expect(next.jobs[0].previousSlugs).toContain(OLD);
  });
});

describe('slug-preservation-guard completes a flat-only route the payload bucketed in part', () => {
  const OLD = 'addetto-magazzino-serale-acme-lugano';
  const record = (history: Record<string, unknown>) => ({
    jobs: [{
      id: 'company-flat2',
      slug: 'magazziniere-turno-serale-acme-lugano',
      slugByLocale: { it: 'magazziniere-turno-serale-acme-lugano' },
      ...history,
    }],
  });
  const guard = (previousValue: unknown, next: unknown) => preserveSlugHistory(
    path.join('data', 'jobs', 'by-crawler', 'acme.json'),
    next,
    { previousValue, denylist: new Set<string>() },
  );

  beforeEach(() => {
    clear();
    delete process.env.SLUG_PRESERVATION_GUARD;
  });

  it('keeps the route on every locale, keeping the attribution the payload added', () => {
    const next = record({ previousSlugs: [OLD], previousSlugsByLocale: { it: [OLD] } });

    const result = guard(record({ previousSlugs: [OLD] }), next);

    // The guard is a leaf module with its own locale list: iterating the
    // shared one makes this fail if the two ever diverge.
    for (const locale of DEFAULT_JOB_LOCALES) {
      expect(getPreviousSlugsForLocale(next.jobs[0], locale)).toContain(OLD);
      expect((next.jobs[0].previousSlugsByLocale as Record<string, string[]>)[locale]).toEqual([OLD]);
    }
    expect(result.restored).toBe(DEFAULT_JOB_LOCALES.length - 1);
    expect(guard(structuredClone(next), structuredClone(next)).restored).toBe(0);
  });

  it('adds past a full bucket instead of evicting another served route', () => {
    const full = Array.from({ length: GUARD_PER_LOCALE_CAP }, (_, i) => `ruolo-en-${i}`);
    const next = record({ previousSlugs: [OLD, ...full], previousSlugsByLocale: { it: [OLD], en: [...full] } });

    guard(record({ previousSlugs: [OLD, ...full], previousSlugsByLocale: { en: [...full] } }), next);

    expect((next.jobs[0].previousSlugsByLocale as Record<string, string[]>).en).toEqual([OLD, ...full]);
  });

  it('leaves out the locale where the slug is the active route', () => {
    const next = record({ previousSlugs: [OLD], previousSlugsByLocale: { it: [OLD] } });
    (next.jobs[0].slugByLocale as Record<string, string>).en = OLD;

    guard(record({ previousSlugs: [OLD] }), next);

    expect((next.jobs[0].previousSlugsByLocale as Record<string, string[]>).en).toBeUndefined();
    expect((next.jobs[0].previousSlugsByLocale as Record<string, string[]>).de).toEqual([OLD]);
  });
});

/**
 * Expired ad, logged out: three live alternatives, then the gate.
 * Similar jobs: same trade first, never an expired or unrelated one. «All jobs»
 * stays in the ad's canton.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import JobBridgeView from '@/components/community/JobBridgeView';
import JobExpiredView from '@/components/community/JobExpiredView';
import JobOrphanView from '@/components/community/JobOrphanView';
import {
  computeExpiredSimilarJobs,
  computeSimilarJobs,
  describeSimilarJobMatchReason,
  type JobListing,
} from '@/components/community/JobBoard';
import { ALL_CANTON_CODES, AGGREGATE_KEY, resolveCantonSection } from '@/build-plugins/shared/cantonSection';
import { jobCantonListing } from '@/services/jobCantonListing';
import { setLocale, getCantonI18nParams, type Locale } from '@/services/i18n';
import { JOB_BOARD_CANTON_AGGREGATE } from '@/services/jobBoardSlugs';
import type { ExpiredJob } from '@/hooks/useExpiredJob';

vi.mock(import('@/services/authService'), async (importOriginal) => ({
  ...(await importOriginal()),
  renderGoogleButton: vi.fn().mockResolvedValue(undefined),
  isLinkedInSignInAvailable: vi.fn().mockResolvedValue(false),
  signInWithLinkedIn: vi.fn().mockResolvedValue(undefined),
  saveAuthJobContext: vi.fn(),
}));

const DAY = 86_400_000;
const daysAgo = (n: number) => new Date(Date.now() - n * DAY).toISOString();

const zurichJob: ExpiredJob = {
  slug: 'infermiera-acme-zurich',
  title: 'Infermiera diplomata',
  company: 'Acme Spital',
  canton: 'ZH',
  location: 'Zürich',
  addressLocality: 'Zürich',
  sector: 'Sanità / Ospedali',
  previousSlugs: ['infermiera-acme-zurich-old'],
};

function job(slug: string, overrides: Partial<JobListing> = {}): JobListing {
  return {
    id: slug,
    slug,
    title: 'Posizione aperta',
    company: 'Altra SA',
    location: 'Winterthur',
    canton: 'ZH',
    category: 'other',
    crawledAt: daysAgo(3),
    url: `https://example.com/${slug}`,
    source: 'test',
    ...overrides,
  } as unknown as JobListing;
}

afterEach(() => {
  cleanup();
  setLocale('it');
  localStorage.clear();
});

describe('similar jobs ranking', () => {
  const source = job('source', { title: 'Infermiera', company: 'Acme Spital', location: 'Zürich' });

  it('puts the same trade above the same place and employer', () => {
    const colleague = job('cook-same-employer', { title: 'Cuoco', company: 'Acme Spital', location: 'Zürich' });
    const nurse = job('nurse-elsewhere', { title: 'Pflegefachfrau HF' });
    expect(computeSimilarJobs(source, [colleague, nurse]).map((j) => j.slug))
      .toEqual(['nurse-elsewhere', 'cook-same-employer']);
    expect(describeSimilarJobMatchReason(source, nurse)).toBe('category');
  });

  it('puts the same place above the same employer, ignoring accents', () => {
    const employer = job('employer', { company: 'Acme Spital', crawledAt: daysAgo(1) });
    const place = job('place', { location: 'Zurich, Zürich', crawledAt: daysAgo(9) });
    expect(computeSimilarJobs(source, [employer, place]).map((j) => j.slug)).toEqual(['place', 'employer']);
  });

  it('does not fill the list with unrelated jobs', () => {
    // `other` on both sides is not a shared trade.
    const unrelated = Array.from({ length: 5 }, (_, i) => job(`unrelated-${i}`));
    expect(computeSimilarJobs(source, unrelated)).toEqual([]);
  });

  it('never offers an expired ad or the ad itself', () => {
    const expired = job('expired', { title: 'Infermiere', validThrough: daysAgo(1) });
    const sameSlug = job('source', { id: 'another-id', title: 'Infermiere' });
    const open = job('open', { title: 'Infermiere', validThrough: daysAgo(-10) });
    expect(computeSimilarJobs(source, [expired, sameSlug, open]).map((j) => j.slug)).toEqual(['open']);
  });

  it('derives the trade of an archive record and links the page of each job canton', () => {
    const pool = [
      job('infermiera-acme-zurich-old', { title: 'Infermiera diplomata', company: 'Acme Spital' }),
      job('infermiere-altrove', { title: 'Infermiere', canton: 'zh' }),
      job('impiegato-senza-legami', { title: 'Impiegato', category: 'admin' }),
    ];
    const result = computeExpiredSimilarJobs(zurichJob, pool, 'it');
    expect(result.map((j) => [j.slug, j.canton, j.href]))
      .toEqual([['infermiere-altrove', 'ZH', '/cerca-lavoro-zurigo/infermiere-altrove/']]);
  });
});

describe('«all jobs» of the ad canton', () => {
  const locales = ['it', 'en', 'de', 'fr'] as const;
  // The phrase follows the current locale, as it does on the page.
  const listing = (job: { canton?: string; location?: string }, locale: Locale) => {
    setLocale(locale);
    return jobCantonListing(job, locale);
  };

  it('links the emitted listing of every canton group and of Switzerland', () => {
    for (const locale of locales) {
      const prefix = locale === 'it' ? '' : `/${locale}`;
      for (const code of ALL_CANTON_CODES) {
        expect(listing({ canton: code }, locale).href)
          .toBe(`${prefix}/${resolveCantonSection(locale, code)}/`);
      }
      expect(listing({}, locale).href)
        .toBe(`${prefix}/${resolveCantonSection(locale, AGGREGATE_KEY)}/`);
    }
  });

  it('never turns an unknown canton into Ticino', () => {
    for (const unknown of [{}, { canton: 'XX', location: 'Lugano' }, { location: 'Nowhere-on-earth' }]) {
      expect(listing(unknown, 'it').href).toBe('/cerca-lavoro-svizzera/');
    }
  });

  it('words the canton like the rest of the site, in the four languages', () => {
    expect(AGGREGATE_KEY).toBe(JOB_BOARD_CANTON_AGGREGATE);
    const label = (canton: string) => locales.map((l) => listing({ canton }, l).label);
    expect(label('TI')).toEqual([
      'Tutte le offerte di lavoro in Ticino', 'All job openings in Ticino',
      'Alle offenen Stellen im Tessin', "Toutes les offres d'emploi au Tessin",
    ]);
    expect(label('ZH')).toEqual([
      'Tutte le offerte di lavoro in Zurigo', 'All job openings in Zürich',
      'Alle offenen Stellen im Kanton Zürich', "Toutes les offres d'emploi dans le canton de Zurich",
    ]);
    expect(listing({}, 'de').label).toBe('Alle offenen Stellen in der Schweiz');
    expect(listing({ canton: 'BS' }, 'it').href).toBe('/cerca-lavoro-basilea/');
  });

  it('elides the French article before a vowel', () => {
    setLocale('fr');
    expect(getCantonI18nParams('AG').cantonPrep).toBe("dans le canton d'Argovie");
    expect(getCantonI18nParams('UR').cantonPrep).toBe("dans le canton d'Uri");
    expect(getCantonI18nParams('GE').cantonPrep).toBe('dans le canton de Genève');
    expect(getCantonI18nParams('JU').cantonPrep).toBe('dans le canton du Jura');
  });
});

describe('expired ad, logged out', () => {
  const related = Array.from({ length: 9 }, (_, i) => ({
    slug: `simile-${i}`,
    href: `/cerca-lavoro-zurigo/simile-${i}/`,
    title: `Ruolo simile ${i}`,
    company: 'Altra SA',
    location: 'Zürich',
    canton: 'ZH',
  }));

  it('shows three linked jobs above the gate, without revealing that the offer is closed', () => {
    const { container } = render(<JobExpiredView job={zurichJob} relatedJobs={related} />);
    expect(screen.queryByText(/non è più attiva/i)).toBeNull();
    const top = container.querySelector('[data-expired-similar-top]') as HTMLElement;
    const gate = container.querySelector('#job-auth-gate') as HTMLElement;
    expect([...top.querySelectorAll('a')].map((a) => a.getAttribute('href')))
      .toEqual(related.slice(0, 3).map((r) => r.href));
    expect(top.compareDocumentPosition(gate) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(top.querySelector('ins, [data-job-related-ad]')).toBeNull();
    // The lower grid does not repeat them and keeps its in-feed ad.
    const grid = container.querySelector('[data-job-related-grid]') as HTMLElement;
    expect(grid.querySelectorAll('article')).toHaveLength(6);
    expect(grid.textContent).not.toContain('Ruolo simile 2');
    expect(grid.querySelectorAll('[data-job-related-ad]')).toHaveLength(1);
  });

  it('keeps the same reserved block while the pool loads and whatever arrives', () => {
    const block = (props: { relatedJobs?: typeof related; relatedJobsPending?: boolean }) => {
      const { container, unmount } = render(<JobExpiredView job={zurichJob} {...props} />);
      const top = container.querySelector('[data-expired-similar-top]') as HTMLElement;
      const seen = {
        reserved: top.className,
        rows: top.querySelectorAll('li').length,
        links: [...top.querySelectorAll('a')].map((a) => a.getAttribute('href')),
        heading: top.querySelector('h2') !== null,
      };
      unmount();
      return seen;
    };
    const pending = block({ relatedJobsPending: true });
    expect(pending).toMatchObject({ rows: 3, links: [], heading: true });
    expect(pending.reserved).toContain('min-h-60');

    const listing = '/cerca-lavoro-zurigo/';
    const [first, second, third] = related.map((r) => r.href);
    expect(block({ relatedJobs: [] })).toEqual({ ...pending, rows: 1, links: [listing], heading: false });
    expect(block({ relatedJobs: related.slice(0, 1) })).toEqual({ ...pending, rows: 2, links: [first, listing] });
    expect(block({ relatedJobs: related.slice(0, 2) })).toEqual({ ...pending, links: [first, second, listing] });
    expect(block({ relatedJobs: related })).toEqual({ ...pending, links: [first, second, third] });
  });

  it('keeps «all jobs» and the similar jobs in the canton of the ad', () => {
    const onNavigateToJob = vi.fn();
    const { container } = render(
      <JobExpiredView job={zurichJob} relatedJobs={related} onNavigateToJob={onNavigateToJob} />,
    );
    const all = screen.getByRole('link', { name: 'Tutte le offerte di lavoro in Zurigo' });
    expect(all).toHaveAttribute('href', '/cerca-lavoro-zurigo/');
    fireEvent.click(all);
    expect(onNavigateToJob).toHaveBeenLastCalledWith('', 'ZH');
    fireEvent.click(container.querySelector('[data-expired-similar-top] a') as HTMLElement);
    expect(onNavigateToJob).toHaveBeenLastCalledWith('simile-0', 'ZH');
  });

  it('does not add the block for signed-in visitors', () => {
    const { container } = render(<JobExpiredView job={zurichJob} relatedJobs={related} hasAccess />);
    expect(container.querySelector('[data-expired-similar-top]')).toBeNull();
    expect(container.querySelectorAll('[data-job-related-grid] article')).toHaveLength(6);
    expect(container.querySelector('[data-job-related-grid]')?.textContent).toContain('Ruolo simile 0');
    expect(container.querySelector('[data-job-detail-mobile-sidebar] a'))
      .toHaveAttribute('href', '/cerca-lavoro-zurigo/');
  });
});

describe('wiring', () => {
  it('offers jobs only from the complete pool and navigates with the job canton', () => {
    const board = readFileSync(resolve(__dirname, '..', 'components/community/JobBoard.tsx'), 'utf8');
    expect(board).toContain('relatedJobs={fullLoadPending ? [] : relatedJobsForNotFound}');
    expect(board).toContain('relatedJobsPending={fullLoadPending}');
    expect(board).toContain('canton || getJobMetaForSlug(slug)?.canton');
  });

  it('keeps «all jobs» of a vanished ad in the canton of its URL', () => {
    const onNavigateToJob = vi.fn();
    render(<JobOrphanView slug="infermiera-acme-zurich" canton="ZH" onNavigateToJob={onNavigateToJob} />);
    const [all] = screen.getAllByRole('link', { name: 'Tutte le offerte di lavoro in Zurigo' });
    expect(all).toHaveAttribute('href', '/cerca-lavoro-zurigo/');
    fireEvent.click(all);
    expect(onNavigateToJob).toHaveBeenLastCalledWith('', 'ZH');
    const board = readFileSync(resolve(__dirname, '..', 'components/community/JobBoard.tsx'), 'utf8');
    expect(board).toContain('canton={initialFilterCanton}');
  });

  it('keeps «all jobs» of the bridge page in the canton of the job', () => {
    render(<JobBridgeView targetSlug="current-job" jobData={{ title: 'Infermiere', canton: 'ZH' }} />);
    expect(screen.getByRole('link', { name: 'Tutte le offerte di lavoro in Zurigo' }))
      .toHaveAttribute('href', '/cerca-lavoro-zurigo/');
  });
});

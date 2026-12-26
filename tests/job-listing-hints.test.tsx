import { act, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import JobListingHints from '../components/community/JobListingHints';
import { isOutsideOldRegimeCantons, jobComparatorHref } from '../services/jobFiscalLinks';
import { extractJobPostingFacts } from '../services/jobPostingFacts';

const getConfigValue = vi.hoisted(() => vi.fn(async () => 'false'));
vi.mock('@/services/firebase', () => ({ getConfigValue }));

const ticino = { canton: 'TI', company: 'Acme SA', currency: 'CHF', salaryMin: 70000, salaryMax: 80001 };

describe('comparator link', () => {
  it('carries the yearly middle of the band, the canton and the company', () => {
    const href = jobComparatorHref({ ...ticino, company: 'A'.repeat(200) }, 'it')!;
    const [path, query] = href.split('?');
    expect(path).toBe('/compara-servizi/confronta-offerte-lavoro/');
    const params = new URLSearchParams(query);
    expect([params.get('salary'), params.get('canton'), params.get('company')!.length]).toEqual(['75001', 'TI', 120]);
  });

  it.each([
    ['outside Ticino', { canton: 'ZH' }],
    ['in euro', { currency: 'EUR' }],
    ['with no salary', { salaryMin: undefined, salaryMax: undefined }],
    ['paid by the month', { salaryMin: 4500, salaryMax: 5200 }],
  ])('is absent for a job %s', (_case, extra) => {
    expect(jobComparatorHref({ ...ticino, ...extra }, 'it')).toBeNull();
  });
});

describe('old cross-border regime', () => {
  it('changes only outside Ticino, Graubünden and Valais', () => {
    expect(['ZH', 'GE', 'bs'].every(isOutsideOldRegimeCantons)).toBe(true);
    expect(['TI', 'GR', 'VS', 'LI', '', undefined].some(isOutsideOldRegimeCantons)).toBe(false);
  });
});

describe('posting facts', () => {
  it('reads workload, language levels and years of experience', () => {
    expect(extractJobPostingFacts({
      title: 'Infermiere 60 - 100%',
      description: 'Requisiti:\n- Tedesco: livello B2\n- Französisch C1\n- almeno 3 anni di esperienza in reparto',
    })).toEqual({ workload: '60-100%', languages: [{ code: 'de', level: 'B2' }, { code: 'fr', level: 'C1' }], experienceYears: 3 });
  });

  it.each([
    ['a language that is only a plus', 'Tedesco B2 gradito'],
    ['a language with no level', 'Buone conoscenze di tedesco'],
    ['two different experience figures', 'Mindestens 2 Jahre Erfahrung. At least 5 years of experience.'],
    ['a company age', 'Da 25 anni di esperienza nel settore'],
  ])('leaves out %s', (_case, description) => {
    expect(extractJobPostingFacts({ title: 'Cuoco', description })).toEqual({ workload: null, languages: [], experienceYears: null });
  });
});

describe('JobListingHints', () => {
  const job = { ...ticino, title: 'Cuoco 80%', description: 'Italiano C1' };

  it('keeps the posting facts hidden while the switch is off', async () => {
    render(<JobListingHints job={job} locale="it" />);
    await vi.waitFor(() => expect(getConfigValue).toHaveBeenCalledWith('JOB_GATE_FACTS'));
    expect(screen.queryByTestId('job-listing-facts')).toBeNull();
    expect(screen.getByRole('link').getAttribute('rel')).toBe('nofollow');
  });

  it('shows them when the switch is on', async () => {
    getConfigValue.mockResolvedValueOnce('true');
    render(<JobListingHints job={job} locale="it" />);
    expect((await screen.findByTestId('job-listing-facts')).textContent).toContain('80%');
  });

  it.each(['TI', 'ZH'])('renders nothing above the sign-in form of a %s job while the switch is off', async (canton) => {
    getConfigValue.mockClear();
    const { container } = render(<JobListingHints job={{ ...job, canton }} locale="it" beforeSignIn />);
    await vi.waitFor(() => expect(getConfigValue).toHaveBeenCalledWith('JOB_GATE_FACTS'));
    await act(async () => {});
    expect(container.innerHTML).toBe('');
  });

  it('shows the whole block above the sign-in form when the switch is on', async () => {
    getConfigValue.mockResolvedValueOnce('true');
    render(<JobListingHints job={job} locale="it" beforeSignIn />);
    expect((await screen.findByTestId('job-listing-facts')).textContent).toContain('80%');
    expect(screen.getByRole('link').getAttribute('rel')).toBe('nofollow');
  });

  it('shows the old-regime notice at once after sign-in', () => {
    render(<JobListingHints job={{ ...job, canton: 'ZH' }} locale="it" />);
    expect(screen.getByTestId('job-old-regime-notice')).toBeTruthy();
  });
});

import { act, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import JobListingHints from '../components/community/JobListingHints';
import { isOutsideOldRegimeCantons, jobComparatorHref } from '../services/jobFiscalLinks';
import { extractAskedLanguages, extractJobPostingFacts } from '../services/jobPostingFacts';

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

describe('languages a posting asks for', () => {
  it.each([
    ['- ottima conoscenza dell’italiano e buona dell’inglese', 'it en'],
    ['È richiesta una perfetta padronanza della lingua tedesca', 'de'],
    ['Capacità di comunicare con il team in italiano e inglese.', 'it en'],
    ['Lingue: tedesco C1, francese', 'de:C1 fr'],
    ['- Sehr gute Deutsch- und Englischkenntnisse (C2), idealerweise auch Französischkenntnisse', 'de en:C2'],
    ['Kenntnisse der italienischen Sprache', 'it'],
    ['- Maîtrise de la langue française. La connaissance de l’allemand est un atout.', 'fr'],
    ['Fluent in English, knowledge of French is a plus', 'en'],
  ])('reads %s', (description, expected) => {
    expect(extractAskedLanguages(description).map(({ code, level }) => (level ? `${code}:${level}` : code)).join(' ')).toBe(expected);
  });

  it.each([
    ['one that is only a plus', 'La conoscenza del tedesco costituisce titolo preferenziale'],
    ['a list that is only a plus', 'Kenntnisse in Englisch, Französisch und Italienisch von Vorteil'],
    ['one or the other', 'Lingua: italiano (B2+) o tedesco (B2+)'],
    ['one or the other, in German', 'gute Deutsch- oder Englischkenntnisse'],
    ['a region', 'Knowledge of the German-speaking Switzerland'],
    ['a kitchen', 'Conoscenza della cucina italiana'],
    ['a company', 'Siamo un gruppo di lusso italiano'],
    ['no text', ''],
  ])('leaves out %s', (_case, description) => {
    expect(extractAskedLanguages(description)).toEqual([]);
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

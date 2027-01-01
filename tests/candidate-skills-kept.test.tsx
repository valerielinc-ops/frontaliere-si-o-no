// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { itReady, setLocale } from '@/services/i18n';
import { candidateSkillsProblem, distinctSkills, MAX_CANDIDATE_SKILL_CHARS, MAX_CANDIDATE_SKILLS } from '@/functions/src/lib/candidateSkills.js';

// Owner rule of 2027-01-01: what a person writes is never cut or lost in silence. Until then the 41st skill and
// the 1001st character of this list went missing, on the page and again on the server.
const mocks = vi.hoisted(() => ({ load: vi.fn(), save: vi.fn(), loadProfile: vi.fn() }));
vi.mock('@/services/candidateJobProfile', async (original) => ({
  ...await original<typeof import('@/services/candidateJobProfile')>(),
  loadCandidateJobSkills: mocks.load, saveCandidateJobSkills: mocks.save,
}));
vi.mock('@/services/profileFirestore', () => ({ loadUserCvProfile: mocks.loadProfile }));
const { JobCvFitMatcher } = await import('@/components/community/JobCvFitMatcher');
const { cvSkillsFromProfile } = await import('@/services/candidateJobProfile');

const USER = 'candidate-test';
const list = (count: number) => Array.from({ length: count }, (_, index) => `competenza ${index + 1}`);
const field = () => screen.getByLabelText('Le competenze che vuoi confrontare') as HTMLTextAreaElement;
const write = (value: string) => {
  const closed = screen.queryByRole('button', { name: /^(?:Aggiungi competenze|Modifica elenco)$/ });
  if (closed) fireEvent.click(closed);
  fireEvent.change(field(), { target: { value } });
};
const open = async (userId: string | null = USER) => {
  const view = render(<JobCvFitMatcher userId={userId} />);
  if (userId) await waitFor(() => expect(mocks.load).toHaveBeenCalled());
  await waitFor(() => expect(screen.queryByText('Caricamento elenco dal profilo…')).toBeNull());
  return view;
};

beforeAll(async () => { await itReady; });
beforeEach(() => {
  setLocale('it');
  localStorage.clear();
  mocks.load.mockReset().mockResolvedValue(['contabilità']);
  mocks.save.mockReset().mockResolvedValue(undefined);
  mocks.loadProfile.mockReset().mockResolvedValue(null);
});
afterEach(cleanup);

it('saves a long list whole', async () => {
  await open();
  const skills = list(120);
  write(skills.join(', '));
  await waitFor(() => expect(mocks.save).toHaveBeenCalledWith(USER, skills), { timeout: 3_000 });
  expect(field().value).toBe(skills.join(', '));
  expect(field().hasAttribute('maxlength')).toBe(false);
  expect(await screen.findByText(/Elenco salvato nel tuo profilo/)).toBeTruthy();
});

it.each([
  ['too many entries', list(MAX_CANDIDATE_SKILLS + 3).join(', '), `Sono ${MAX_CANDIDATE_SKILLS + 3} competenze`],
  ['one entry without commas', 'x'.repeat(MAX_CANDIDATE_SKILL_CHARS + 1), `Una voce ha ${MAX_CANDIDATE_SKILL_CHARS + 1} caratteri`],
])('says why a list cannot be saved and keeps it, also after a reload: %s', async (_, text, message) => {
  const first = await open();
  write(text);
  expect((await screen.findByRole('alert')).textContent).toContain(message);
  expect(screen.queryByText(/Elenco salvato nel tuo profilo/)).toBeNull();
  expect(mocks.save).not.toHaveBeenCalledWith(USER, distinctSkills(text.split(',')));
  first.unmount();
  await open();
  await waitFor(() => expect(field().value).toBe(text));
  // In view without opening anything.
  expect((await screen.findByRole('alert')).textContent).toContain(message);
});

it('keeps a list the connection did not let through, and saves it with one tap', async () => {
  const first = await open();
  mocks.save.mockRejectedValue(new Error('offline'));
  write('contabilità, paghe');
  const retry = await screen.findByRole('button', { name: 'Riprova' }, { timeout: 3_000 });
  mocks.save.mockResolvedValue(undefined);
  const before = mocks.save.mock.calls.length;
  fireEvent.click(retry);
  await waitFor(() => expect(mocks.save.mock.calls.length).toBeGreaterThan(before), { timeout: 3_000 });
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  first.unmount();
  // Saved: from here on the profile is what counts again.
  mocks.load.mockResolvedValue(['paghe']);
  await open();
  await waitFor(() => expect(field().value).toBe('paghe'));
});

it('puts no limit on a list that stays in this browser', async () => {
  await open(null);
  const text = list(MAX_CANDIDATE_SKILLS + 3).join(', ');
  write(text);
  expect(screen.queryByRole('alert')).toBeNull();
  expect(localStorage.getItem('frontaliere_job_affinity_skills:anonymous')).toBe(text);
});

describe('the shared rules', () => {
  it('keep every entry of a CV, once', () => {
    const skills = list(70);
    expect(cvSkillsFromProfile({ userId: USER, status: 'ready', profile: { skills: [...skills, ' Competenza  1 '], languages: ['Tedesco'] } } as any)).toEqual([...skills, 'Tedesco']);
  });

  it('refuse a list over a limit and accept one at it', () => {
    expect(candidateSkillsProblem(list(MAX_CANDIDATE_SKILLS))).toBeNull();
    expect(candidateSkillsProblem(list(MAX_CANDIDATE_SKILLS + 1))).toEqual({ reason: 'too_many', count: MAX_CANDIDATE_SKILLS + 1, max: MAX_CANDIDATE_SKILLS });
    expect(candidateSkillsProblem(['x'.repeat(MAX_CANDIDATE_SKILL_CHARS)])).toBeNull();
    expect(candidateSkillsProblem([])).toBeNull();
  });

  it('are the ones the server stores by, without a cut of its own', () => {
    const source = readFileSync(path.resolve(__dirname, '../functions/index.js'), 'utf8');
    const handler = source.slice(source.indexOf('export const saveCandidateJobProfileSkills'), source.indexOf('export const importAssistedApplicationCv'));
    expect(handler).toContain('distinctSkills(input)');
    expect(handler).toContain("if (candidateSkillsProblem(skills)) throw new HttpsError('invalid-argument'");
    expect(handler).not.toContain('slice(');
  });
});

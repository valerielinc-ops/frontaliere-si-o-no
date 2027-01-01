import { describe, expect, it } from 'vitest';
import { languageLevelCode } from '../functions/src/applicationConciergePlatformAnswers.js';
import { conciergeProposalEligibility } from '../functions/src/assistedApplicationFitNotice.js';
import { platformCandidateFacts, platformDefaultAnswer, platformQuestionTopic } from '../functions/src/assistedApplicationPlatformDefaults.js';
import { askedLanguageCodes, excludedLanguageCodes, languageExplicitlyAbsent, otherLanguagesAsked } from '../functions/src/lib/languageFacts.js';
import { candidateAnswerForField } from '../scripts/assisted-application/lib/portal/plan.mjs';

// Invented people: only the languages matter here.
const profileOf = (languages: Array<[string, string]>, extra = {}) => ({
  languagesExplicitList: true, languages: languages.map(([language, level]) => ({ language, level })), ...extra,
});
const ITALIAN_ENGLISH = profileOf([['Italiano', 'madrelingua'], ['Inglese', 'B2']]);
const ITALIAN_GERMAN = profileOf([['Italiano', 'madrelingua'], ['Inglese', 'B2'], ['Tedesco', 'B1']]);
const OTHER_NATIONAL = {
  it: 'Hai padronanza di un’altra lingua nazionale svizzera oltre all’italiano? Indica quale e il livello, oppure scrivi «Nessuna».',
  en: 'Do you speak another national language besides Italian? Which one and at what level?',
  de: 'Sprechen Sie neben Italienisch eine weitere Landessprache? Welche und auf welchem Niveau?',
  fr: 'Maîtrisez-vous une autre langue nationale en plus de l’italien ? Laquelle et à quel niveau ?',
} as const;
const answer = (question: string, profile: object, locale = 'it', extra = {}) => platformDefaultAnswer(
  { id: 'q', question, type: 'text', required: true, ...extra },
  platformCandidateFacts({ order: {}, profile, locale, nowMs: Date.UTC(2027, 0, 1), seed: 'invented' }), { locale })?.value ?? null;

describe('a language a question names only to leave it out is not the one it asks', () => {
  it.each(Object.entries(OTHER_NATIONAL))('reads the other national languages, never the level of Italian (%s)', (locale, question) => {
    expect(excludedLanguageCodes(question)).toEqual(['it']);
    expect(askedLanguageCodes(question)).toEqual([]);
    expect(platformQuestionTopic({ id: 'q', question, type: 'text' })).toBe('other_languages');
    expect(answer(question, ITALIAN_ENGLISH, locale)).toBe({ it: 'Nessuna', en: 'None', de: 'Keine', fr: 'Aucune' }[locale]);
    expect(answer(question, ITALIAN_GERMAN, locale)).toBe({ it: 'Tedesco (B1)', en: 'German (B1)', de: 'Deutsch (B1)', fr: 'Allemand (B1)' }[locale]);
  });

  it('keeps every language when the question is not limited to the national ones', () => {
    expect(answer('Parli altre lingue oltre all’italiano? Indica il livello.', ITALIAN_GERMAN)).toBe('Inglese (B2), Tedesco (B1)');
    expect(answer('Do you speak any other languages besides Italian and English?', ITALIAN_GERMAN, 'en')).toBe('German (B1)');
  });

  it('answers yes or no to a yes/no question', () => {
    const yesNo = { type: 'yes_no' };
    expect(answer('Parli un’altra lingua nazionale oltre all’italiano?', ITALIAN_GERMAN, 'it', yesNo)).toMatch(/^s[iì]$/i);
    expect(answer('Parli un’altra lingua nazionale oltre all’italiano?', ITALIAN_ENGLISH, 'it', yesNo)).toMatch(/^no$/i);
  });

  it('never says «none» when the CV has no complete list of its own', () => {
    const question = OTHER_NATIONAL.it;
    expect(answer(question, { ...ITALIAN_ENGLISH, languagesExplicitList: false })).toBeNull();
    expect(answer(question, { ...ITALIAN_ENGLISH, languagesListTruncated: true })).toBeNull();
    expect(answer(question, profileOf([['Italiano', 'madrelingua'], ['Xhosa', 'B2']]))).toBeNull();
    expect(answer(question, {})).toBeNull();
  });

  it('leaves alone a group of languages the list cannot tell apart, and what is not a spoken language', () => {
    expect(otherLanguagesAsked('Parli un’altra lingua ufficiale dell’UE oltre all’italiano?')).toBeNull();
    expect(otherLanguagesAsked('What other programming languages do you know besides English?')).toBeNull();
    expect(otherLanguagesAsked('Parli altre lingue?')).toBeNull();
  });

  it('still reads the level of the language a question asks', () => {
    expect(answer('Qual è il tuo livello di italiano?', ITALIAN_ENGLISH)).toMatch(/^madrelingua$/i);
    expect(answer('Livello di inglese', ITALIAN_ENGLISH)).toBe('B2');
    expect(askedLanguageCodes('What level of German do you speak besides Italian?')).toEqual(['de']);
    expect(answer('Che livello di tedesco hai oltre all’italiano?', ITALIAN_GERMAN)).toBe('B1');
    expect(languageLevelCode('Welches Niveau haben Sie in Deutsch neben Italienisch?')).toBe('de');
    expect(askedLanguageCodes('Do you speak German in addition to English?')).toEqual(['de']);
    expect(askedLanguageCodes('Il tuo inglese è oltre il livello B2?')).toEqual(['en']);
  });

  it('holds in the other readers of the same question', () => {
    expect(languageLevelCode(OTHER_NATIONAL.de)).toBe('');
    expect(languageLevelCode('Welches Niveau haben Sie in Italienisch?')).toBe('it');
    expect(languageExplicitlyAbsent(ITALIAN_ENGLISH, 'Parli un’altra lingua oltre al tedesco?')).toBe(false);
    expect(languageExplicitlyAbsent(ITALIAN_ENGLISH, 'Parli tedesco?')).toBe(true);
    const field = { kind: 'select', label: 'Do you speak another language besides Italian?', options: ['Yes', 'No'] };
    expect(candidateAnswerForField({ profile: ITALIAN_ENGLISH }, field)).toBeNull();
    expect(candidateAnswerForField({ profile: ITALIAN_ENGLISH }, { ...field, label: 'Do you speak Italian?' })?.value).toBe('Yes');
  });

  it('does not judge a requirement on the language it leaves out', () => {
    const quote = 'Conoscenza di un’altra lingua nazionale oltre all’italiano, livello C1';
    const requirements = { requirements: [{ requirement: 'Altra lingua nazionale', importance: 'critical', basis: 'stated', quote }], languageRequirements: [] };
    const match = { verdict: 'good', matches: [{ index: 0, status: 'met', evidence: 'Tedesco C1' }], questions: [] };
    const result = conciergeProposalEligibility(requirements, match, { profile: profileOf([['Tedesco', 'C1'], ['Italiano', 'B1']]) });
    expect(result.gaps).toEqual([]);
    // Both are wanted here: German alone does not settle it.
    const both = [{ ...requirements.requirements[0], quote: 'Conoscenza del tedesco oltre all’italiano, livello C1' }];
    expect(conciergeProposalEligibility({ requirements: both, languageRequirements: [] }, match, { profile: profileOf([['Tedesco', 'C1'], ['Italiano', 'B1']]) }).status).not.toBe('compatible');
  });
});

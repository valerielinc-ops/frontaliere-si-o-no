import { describe, expect, it } from 'vitest';
import { INBOUND_MAIL_QUESTIONS, PORTAL_PAGE_QUESTIONS } from '../functions/src/lib/decisionQuestions.js';
import { INBOUND_CATEGORIES } from '../functions/src/assistedApplicationInbound.js';

// The wording is part of what was measured on 2026-12-17 (decision bench): a change needs a new measure.
describe('the questions asked to the decision model', () => {
  it('fixes the text and the order of the e-mail question', () => {
    expect(INBOUND_MAIL_QUESTIONS).toEqual([
      {
        name: 'category',
        type: 'choice',
        instructions: 'An employer or a recruiting system sent this e-mail to a job candidate. What is its main point?',
        options: [
          { value: 'interview_invite', description: 'An interview, call or meeting is proposed or scheduled' },
          { value: 'rejection', description: 'The candidate is not chosen, or the job is no longer available' },
          { value: 'documents_request', description: 'Documents or information are requested from the candidate' },
          { value: 'question', description: 'The employer asks the candidate a question' },
          { value: 'assessment', description: 'A test, case study or video interview to complete' },
          { value: 'auto_acknowledgement', description: 'The application was received and will be looked at' },
          { value: 'verification', description: 'An account, password or e-mail address: a code, a link, or the notice that an account was created' },
          { value: 'offer', description: 'A job offer or contract' },
          { value: 'other', description: 'None of the above, for example a reminder, a news or a progress update' },
        ],
      },
    ]);
  });

  it('answers with exactly the categories the inbound classifier knows', () => {
    expect(INBOUND_MAIL_QUESTIONS[0].options.map((option: any) => option.value)).toEqual(INBOUND_CATEGORIES);
  });

  it('fixes the two questions of the portal page', () => {
    expect(PORTAL_PAGE_QUESTIONS.map((question: any) => [question.name, question.type, question.instructions])).toEqual([
      ['state', 'choice', 'What does this page show about the job application? For submitted, copy the visible confirmation sentence into an evidence string on this answer. For error, copy the visible error message into evidence. Use form for correctable validation errors and unknown when the page is ambiguous.'],
      ['sent', 'predicate', 'Does the visible text explicitly confirm that the employer already received this application?'],
    ]);
    expect((PORTAL_PAGE_QUESTIONS[0] as any).options.map((option: any) => option.value))
      .toEqual(['submitted', 'form', 'review', 'error', 'login', 'captcha', 'closed', 'unknown']);
  });
});

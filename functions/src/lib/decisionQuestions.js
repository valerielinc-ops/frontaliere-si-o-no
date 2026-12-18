/**
 * decisionQuestions.js — the questions asked to the decision model (decisionModel.js), one set per use.
 *
 * The wording and the order of the options are part of what was measured (decision bench of 2026-12-17):
 * change them only with a new measure, and change tests/decision-questions.test.ts with them.
 */

const PORTAL_STATES = [
  ['submitted', 'The page explicitly confirms that this application was received or sent'],
  ['form', 'An application form to fill in or correct, including missing or invalid fields'],
  ['review', 'A last check before sending; the application is not sent yet'],
  ['error', 'The page explicitly says the application failed or was refused, excluding form validation'],
  ['login', 'A sign-in, account or e-mail code step'],
  ['captcha', 'A check that the visitor is human'],
  ['closed', 'The job is closed or no longer available'],
  ['unknown', 'The page does not establish any of the other states'],
];

/** Use `portal_page`: what a portal page shows, and whether the employer already has the application. */
export const PORTAL_PAGE_QUESTIONS = Object.freeze([
  {
    name: 'state',
    type: 'choice',
    instructions: 'What does this page show about the job application? For submitted, copy the visible confirmation sentence into an evidence string on this answer. For error, copy the visible error message into evidence. Use form for correctable validation errors and unknown when the page is ambiguous.',
    options: PORTAL_STATES.map(([value, description]) => ({ value, description })),
  },
  { name: 'sent', type: 'predicate', instructions: 'Does the visible text explicitly confirm that the employer already received this application?' },
]);

/** Use `inbox`: the main point of an employer's e-mail; the values are those of INBOUND_CATEGORIES. */
export const INBOUND_MAIL_QUESTIONS = Object.freeze([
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

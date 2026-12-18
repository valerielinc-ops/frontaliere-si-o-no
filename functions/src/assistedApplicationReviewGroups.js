/**
 * The three groups of the questions on the candidate's review page (piano 5.1):
 *
 * - `only_you`: nothing to propose, only the candidate knows it;
 * - `all`: a proposal is already filled in and the answer is kept in the candidate's profile for every
 *   application (the save the page already does: assistedApplicationCvCommit.js, scope `candidate` of
 *   assistedApplicationAnswerEvidence.js);
 *   Also the candidate's own earlier answer to the same general question (assistedApplicationAnswerMemory.js):
 *   they wrote it, it is theirs for every application.
 * - `prepared`: already filled in by the platform for this posting (the CV, a rule, a decision), editable,
 *   with its origin shown beside it.
 *
 * Pure: it asks nothing new of the candidate. A group never changes while they type: it is decided from
 * what the server holds.
 */
export const REVIEW_GROUPS = Object.freeze(['only_you', 'all', 'prepared']);

const hasValue = (value) => Array.isArray(value)
  ? value.some((item) => String(item ?? '').trim())
  : typeof value === 'boolean' || typeof value === 'number' || Boolean(String(value ?? '').trim());

/**
 * @param {{value?: unknown, portable?: boolean, byPlatform?: boolean, remembered?: boolean}} input `value`: the answer or the
 *   proposal shown in the field; `portable`: the answer is kept in the profile
 *   (candidateAnswerScope(...) === 'candidate'); `byPlatform`: the proposal comes from the platform (the CV,
 *    a rule, a decision), not from the candidate's own words; `remembered`: the proposal is the candidate's own
 *   earlier answer (never a platform one, whatever else says so).
 * @returns {'only_you'|'all'|'prepared'}
 */
export function reviewQuestionGroup({ value, portable = false, byPlatform = false, remembered = false } = {}) {
  if (!hasValue(value)) return 'only_you';
  if (remembered) return 'all';
  if (portable) return 'all';
  // The candidate's own answer to a question about this posting stays with the questions only they answer.
  return byPlatform ? 'prepared' : 'only_you';
}

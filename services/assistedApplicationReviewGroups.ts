import type { ReviewQuestion } from '@/services/assistedApplicationReviewService';

/** The groups of the review page's questions, in the order the candidate meets them (piano 5.1). */
export const REVIEW_GROUP_ORDER = ['only_you', 'all', 'prepared'] as const;
export type ReviewQuestionGroup = (typeof REVIEW_GROUP_ORDER)[number];

/**
 * The group the server decided; for an older server that sends none, the one its fields tell: a proposal
 * from the platform is already filled in, anything else only the candidate can answer.
 */
export function questionGroupOf(question: ReviewQuestion): ReviewQuestionGroup {
  // The candidate's own earlier answer, proposed again: theirs for every application, never «filled in by us».
  if (question.answerFromMemory) return 'all';
  if (question.group && REVIEW_GROUP_ORDER.includes(question.group)) return question.group;
  return question.answeredByPlatform || question.suggestedAnswer || question.suggested ? 'prepared' : 'only_you';
}

/** The non-empty groups in order, each keeping the order of its questions. */
export function groupReviewQuestions(questions: ReviewQuestion[]): Array<{ group: ReviewQuestionGroup; questions: ReviewQuestion[] }> {
  return REVIEW_GROUP_ORDER
    .map((group) => ({ group, questions: questions.filter((question) => questionGroupOf(question) === group) }))
    .filter((entry) => entry.questions.length > 0);
}

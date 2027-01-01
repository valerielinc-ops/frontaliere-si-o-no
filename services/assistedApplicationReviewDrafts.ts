import type { ReviewFormField, ReviewKeptAnswer, ReviewPayload, ReviewQuestion } from './assistedApplicationReviewService';
import { textDraftScope, type TextDraft } from './textDrafts';

/**
 * What the candidate is writing on the review page, against what the server sends.
 *
 * The page reads its payload again after every action and every 30 seconds while the agent works. Until 1 January
 * 2027 each reading replaced the answers being written, and a save refused because something else had changed threw
 * the letter being edited away. Here: a text the candidate wrote stays in its field as long as the page still asks
 * for it, and when it does not the text is listed apart (UnsavedTexts), never dropped.
 */

/** One answer the candidate typed in and has not saved. */
export interface WrittenAnswer {
  /** The question as read, and everything that makes it that question: a changed one does not get the old answer. */
  question: string;
  asked: string;
  /** The saved answer the candidate started from. */
  base: string;
  /** Saved meanwhile elsewhere with another text: shown beside the field. */
  savedElsewhere?: string;
  /** Health, criminal record, document numbers…: kept in the page, never in the browser's storage. */
  sensitive?: boolean;
}
export type WrittenAnswers = Record<string, WrittenAnswer>;

/** A text with no field: `label` the question it answered, or `labelKey` the page's name of the field. */
export interface LeftoverText {
  key: string;
  text: string;
  label?: string;
  labelKey?: string;
  /** Held by the server too: it stays listed. */
  fixed?: boolean;
}

/** The letter, the e-mail and the form fields being edited, by key, with the values they started from. */
export interface ReviewEdits {
  values: Record<string, string>;
  base: Record<string, string>;
  snapshot: string;
}

/** The candidate's own words for a line of the tailored CV, whatever version is selected now. */
export interface CvLineDraft { use: 'adapted' | 'original' | 'own'; text: string; adapted: string }

const same = (left: unknown, right: unknown) => String(left ?? '').trim() === String(right ?? '').trim();

/** One draft per application: a link of a newer round finds what was being written under the older one. */
export function reviewDraftScope(token: string): string {
  const order = /^[a-z]+\d+\.([^.]+)\./.exec(token)?.[1];
  return textDraftScope('review', order || token);
}

/** What the candidate reads of a question. Its technical contract (earliest date, CV version) may change under it. */
export function askedAs(question: ReviewQuestion): string {
  return JSON.stringify([question.question, question.applicationQuestion || '', question.type, question.options || []]);
}

export function writtenAnswer(question: ReviewQuestion, review: ReviewPayload): WrittenAnswer {
  return {
    question: question.applicationQuestion && question.localizationStatus === 'fallback' ? question.applicationQuestion : question.question,
    asked: askedAs(question),
    base: String(review.answers?.[question.id] || ''),
    ...(question.sensitive ? { sensitive: true } : {}),
  };
}

/** The saved answers with our proposals in the empty fields: what a page nobody wrote in shows. */
export function shownAnswers(review: ReviewPayload): Record<string, string> {
  const dismissed = new Set(review.dismissedAnswerSuggestionIds || []);
  return {
    ...(review.answers || {}),
    ...Object.fromEntries((review.questions || [])
      .filter((question) => (question.suggestedAnswer || question.suggested) && !dismissed.has(question.id)
        && !String(review.answers?.[question.id] || '').trim())
      .map((question) => [question.id, String(question.suggestedAnswer || question.suggested || '')])),
  };
}

const answerLeftover = (id: string, mark: WrittenAnswer, text: string): LeftoverText[] => (
  text.trim() && !same(text, mark.base) ? [{ key: `old:${id}:${textDraftScope('q', mark.asked, text)}`, label: mark.question, text }] : []
);

/** The fields after a new payload: what the server holds, under what the candidate is writing. */
export function answersAfterLoad({ review, answers, written }: { review: ReviewPayload; answers: Record<string, string>; written: WrittenAnswers }) {
  const next = shownAnswers(review);
  const marks: WrittenAnswers = {};
  const leftovers: LeftoverText[] = [];
  const questions = new Map((review.questions || []).map((question) => [question.id, question]));
  for (const kept of review.keptAnswers || []) {
    const question = questions.get(kept.id);
    // Written in an earlier visit and refused then: back in its field, still to be saved.
    if (!kept.matched || !question || written[kept.id]) continue;
    next[kept.id] = kept.text;
    marks[kept.id] = writtenAnswer(question, review);
  }
  for (const [id, mark] of Object.entries(written)) {
    const text = answers[id] ?? '';
    const question = questions.get(id);
    const saved = String(review.answers?.[id] || '');
    if (question && askedAs(question) === mark.asked) {
      // Put back as saved while the server still holds a refused text: the mark stays, or the next reading would bring it back.
      if (same(text, saved) && !keptAnswerFor(review, id)) continue;
      next[id] = text;
      marks[id] = { ...mark, base: saved, ...(same(saved, mark.base) ? {} : { savedElsewhere: saved }) };
    } else {
      leftovers.push(...answerLeftover(id, mark, text));
    }
  }
  return { answers: next, written: marks, leftovers };
}

/** The ids whose field differs from what is saved: what an approval now would leave out. */
export function unsavedAnswerIds(review: ReviewPayload | null, answers: Record<string, string>, written: WrittenAnswers): string[] {
  return Object.keys(written).filter((id) => !same(answers[id], review?.answers?.[id]));
}

export const keptAnswerFor = (review: ReviewPayload | null, id: string): ReviewKeptAnswer | undefined => (
  review?.keptAnswers?.find((kept) => kept.id === id && kept.matched)
);

const LETTER_KEYS = ['coverLetterText', 'emailSubject', 'emailBody'] as const;
// The texts kept in the browser: a birth date, a phone number or a permit is quick to type again and stays out.
const LONG_EDITS = new Set<string>([...LETTER_KEYS, 'motivationShort', 'whyCompany']);
const EDIT_LABEL_KEYS: Record<string, string> = {
  coverLetterText: 'jobBoard.assisted.review.letterLabel',
  emailSubject: 'jobBoard.assisted.review.emailSubjectLabel',
  emailBody: 'jobBoard.assisted.review.emailBodyLabel',
};

export function editValuesOf(review: ReviewPayload, fields: ReviewFormField[]): Record<string, string> {
  return {
    coverLetterText: review.coverLetter?.text || '',
    ...(review.applicationEmail ? { emailSubject: review.applicationEmail.subject || '', emailBody: review.applicationEmail.body || '' } : {}),
    ...Object.fromEntries(fields.filter((field) => field.editable).map((field) => [field.key, field.value])),
  };
}

export const editedKeys = (edits: ReviewEdits | null): string[] => (
  edits ? Object.keys(edits.values).filter((key) => !same(edits.values[key], edits.base[key])) : []
);

export function editLeftovers(edits: ReviewEdits | null, keys = editedKeys(edits)): LeftoverText[] {
  return keys.filter((key) => edits?.values[key]?.trim()).map((key) => ({
    key: `old:edit:${key}:${textDraftScope('t', edits?.values[key])}`,
    labelKey: EDIT_LABEL_KEYS[key] || `jobBoard.assisted.review.field.${key}`,
    text: edits?.values[key] || '',
  }));
}

/**
 * An edit in progress on top of a new payload: untouched fields take the new value, edited ones keep the candidate's.
 * One that both sides changed takes the saved value and the candidate's goes to the leftovers: saving again must not
 * send an old version over a newer one.
 */
export function rebaseEdits(edits: ReviewEdits, review: ReviewPayload, fields: ReviewFormField[]): { edits: ReviewEdits; leftovers: LeftoverText[] } {
  const fresh = editValuesOf(review, fields);
  const values: Record<string, string> = { ...fresh };
  const lost: string[] = [];
  for (const key of editedKeys(edits)) {
    if (key in fresh && (same(fresh[key], edits.base[key]) || same(fresh[key], edits.values[key]))) values[key] = edits.values[key];
    else lost.push(key);
  }
  return { edits: { values, base: fresh, snapshot: review.editSnapshot || '' }, leftovers: editLeftovers(edits, lost) };
}

export interface ReviewDraftState {
  answers: Record<string, string>;
  written: WrittenAnswers;
  edits: ReviewEdits | null;
  cvLines: Record<string, CvLineDraft>;
  feedback: string;
  withdrawalReason: string;
  leftovers: LeftoverText[];
}

/** What of the page is kept in the browser (services/textDrafts.ts), one entry per text. */
export function reviewDraftFields({ answers, written, edits, cvLines, feedback, withdrawalReason, leftovers }: ReviewDraftState): TextDraft {
  const fields: TextDraft = {};
  for (const [id, { sensitive, savedElsewhere: _shown, ...mark }] of Object.entries(written)) {
    if (!sensitive && !same(answers[id], mark.base)) fields[`answer:${id}`] = { ...mark, text: answers[id] ?? '' };
  }
  for (const key of editedKeys(edits)) {
    if (LONG_EDITS.has(key)) fields[`edit:${key}`] = { text: edits?.values[key] ?? '', base: edits?.base[key] ?? '' };
  }
  for (const [id, line] of Object.entries(cvLines)) if (line.text.trim()) fields[`cv:${id}`] = line;
  if (feedback.trim()) fields.feedback = feedback;
  if (withdrawalReason.trim()) fields.withdrawalReason = withdrawalReason;
  for (const item of leftovers) if (!item.fixed) fields[item.key] = item;
  return fields;
}

const record = (value: unknown): Record<string, unknown> | null => (value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null);
const text = (value: unknown) => (typeof value === 'string' ? value : '');

/**
 * The page's state from a stored draft. A text whose saved version changed since (from a phone, in another tab, in
 * a newer round) is listed apart and the field keeps the newer one. Without a payload (an expired link) everything
 * is given back as it was: no form is on screen and the page lists it.
 */
export function restoreReviewDraft(stored: TextDraft, review: ReviewPayload | null, fields: ReviewFormField[], current: Pick<ReviewDraftState, 'answers' | 'written'>): ReviewDraftState {
  const answers = { ...current.answers };
  const written = { ...current.written };
  const leftovers: LeftoverText[] = [];
  const cvLines: Record<string, CvLineDraft> = {};
  const editValues: Record<string, string> = {};
  const editBase: Record<string, string> = {};
  const questions = new Map((review?.questions || []).map((question) => [question.id, question]));
  for (const [key, value] of Object.entries(stored)) {
    const entry = record(value);
    const own = text(entry?.text);
    if (key.startsWith('answer:')) {
      const id = key.slice('answer:'.length);
      const mark: WrittenAnswer = { question: text(entry?.question), asked: text(entry?.asked), base: text(entry?.base) };
      const question = questions.get(id);
      const fits = !review || (question && !question.sensitive && askedAs(question) === mark.asked && same(review.answers?.[id], mark.base));
      if (fits) { answers[id] = own; written[id] = mark; }
      else if (!same(own, review?.answers?.[id])) leftovers.push(...answerLeftover(id, mark, own));
    } else if (key.startsWith('edit:')) {
      editValues[key.slice('edit:'.length)] = own;
      editBase[key.slice('edit:'.length)] = text(entry?.base);
    } else if (key.startsWith('cv:') && entry) {
      const use = text(entry.use);
      cvLines[key.slice('cv:'.length)] = { use: use === 'own' || use === 'original' ? use : 'adapted', text: own, adapted: text(entry.adapted) };
    } else if (key.startsWith('old:') && own.trim()) {
      leftovers.push({ key, text: own, ...(text(entry?.label) ? { label: text(entry?.label) } : {}), ...(text(entry?.labelKey) ? { labelKey: text(entry?.labelKey) } : {}) });
    }
  }
  let edits: ReviewEdits | null = Object.keys(editValues).length ? { values: editValues, base: editBase, snapshot: '' } : null;
  if (edits && review) {
    const rebased = rebaseEdits(edits, review, fields);
    leftovers.push(...rebased.leftovers);
    edits = editedKeys(rebased.edits).length ? rebased.edits : null;
  }
  return { answers, written, edits, cvLines, feedback: text(stored.feedback), withdrawalReason: text(stored.withdrawalReason), leftovers };
}

/** The lines still on the page as the candidate left them; the words for a line that is gone or was rewritten, apart. */
export function splitCvLines(review: ReviewPayload | null, drafts: Record<string, CvLineDraft>) {
  const changes = review?.can.reviewCvLines ? review.tailoredCv?.changes : null;
  const lines = new Map([...(changes?.summary ? [changes.summary] : []), ...(changes?.roles || []).flatMap((role) => role.lines)].map((line) => [line.id, line]));
  const current: Record<string, CvLineDraft> = {};
  const leftovers: LeftoverText[] = [];
  for (const [id, draft] of Object.entries(drafts)) {
    if (lines.get(id)?.adapted === draft.adapted) current[id] = draft;
    else if (draft.text.trim()) leftovers.push({ key: `cv:${id}`, label: draft.adapted, text: draft.text });
  }
  return { current, leftovers };
}

import type { ReactNode } from 'react';
import { useTranslation } from '@/services/i18n';
import type { ReviewFormField, ReviewQuestion } from '@/services/assistedApplicationReviewService';
import { groupReviewQuestions, type ReviewQuestionGroup } from '@/services/assistedApplicationReviewGroups';

const GROUP_KEYS: Record<ReviewQuestionGroup, { title: string; hint: string }> = {
  only_you: { title: 'jobBoard.assisted.review.groups.onlyYou.title', hint: 'jobBoard.assisted.review.groups.onlyYou.hint' },
  all: { title: 'jobBoard.assisted.review.groups.all.title', hint: 'jobBoard.assisted.review.groups.all.hint' },
  prepared: { title: 'jobBoard.assisted.review.groups.prepared.title', hint: 'jobBoard.assisted.review.groups.prepared.hint' },
};

/** A group's title with how many items it holds: the same heading for the questions and for the portal steps. */
export function AssistedApplicationGroupHeading({ id, title, count, hint }: { id: string; title: string; count: number; hint?: string }) {
  return (
    <div>
      <h3 id={id} className="flex items-center gap-2 text-sm font-bold text-heading">
        {title}
        <span className="inline-flex min-w-[1.5rem] items-center justify-center rounded-full bg-accent-subtle px-2 py-0.5 text-xs font-semibold text-accent" aria-label={String(count)}>{count}</span>
      </h3>
      {hint && <p className="mt-0.5 text-xs leading-relaxed text-subtle">{hint}</p>}
    </div>
  );
}

/**
 * The questions of the review page in three groups (piano 5.1): what only the candidate can answer,
 * what is already filled in and valid for every application, what the platform filled in for this one.
 * It shows the questions the server sent, in the order it sent them: no question is added or hidden.
 */
export function AssistedApplicationQuestionGroups({ questions, renderQuestion }: {
  questions: ReviewQuestion[];
  renderQuestion: (question: ReviewQuestion) => ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <>
      {groupReviewQuestions(questions).map(({ group, questions: items }, index) => (
        <section
          key={group}
          aria-labelledby={`assisted-review-group-${group}`}
          data-review-group={group}
          className={`space-y-4 ${index > 0 ? 'border-t border-edge pt-4' : ''}`}
        >
          <AssistedApplicationGroupHeading id={`assisted-review-group-${group}`} title={t(GROUP_KEYS[group].title)} count={items.length} hint={t(GROUP_KEYS[group].hint)} />
          {items.map((question) => <div key={question.id}>{renderQuestion(question)}</div>)}
        </section>
      ))}
    </>
  );
}

/** The value of a form field or question answer worth showing in the preview: not empty, not a placeholder dash. */
const shown = (value: string | undefined) => String(value ?? '').trim();

/**
 * The form as it is filled in now, from the fields and answers the page already holds (no screenshot of the
 * portal exists to show). Closed by default: it is for checking, nothing in it is asked of the candidate.
 */
export function AssistedApplicationFormPreview({ fields, questions, answers }: {
  fields: ReviewFormField[];
  questions: ReviewQuestion[];
  answers: Record<string, string>;
}) {
  const { t } = useTranslation();
  const rows = [
    ...fields.filter((field) => shown(field.value)).map((field) => ({ key: `f-${field.key}`, label: t(`jobBoard.assisted.review.field.${field.key}`, field.label), value: shown(field.value) })),
    ...questions.filter((question) => shown(answers[question.id])).map((question) => ({ key: `q-${question.id}`, label: question.question, value: shown(answers[question.id]) })),
  ];
  if (!rows.length) return null;
  return (
    <details className="rounded-xl border border-edge p-4 text-sm" data-review-form-preview>
      <summary className="min-h-[44px] cursor-pointer py-2 font-semibold text-heading">{t('jobBoard.assisted.review.groups.previewTitle')}</summary>
      <p className="mt-1 text-xs text-subtle">{t('jobBoard.assisted.review.groups.previewHint')}</p>
      <dl className="mt-3 space-y-2">
        {rows.map((row) => (
          <div key={row.key}>
            <dt className="text-xs font-semibold uppercase tracking-wide text-muted">{row.label}</dt>
            <dd className="mt-0.5 whitespace-pre-line break-words text-body">{row.value}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}

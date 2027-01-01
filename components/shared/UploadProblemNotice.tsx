import type { ReactNode } from 'react';
import { RotateCcw } from 'lucide-react';
import { useTranslation } from '@/services/i18n';
import { RETRYABLE_PROBLEMS, uploadProblemText, type UploadProblem } from '@/services/uploadedFile';

/** The file the person chose and that is not with us: kept here, so trying again needs no new choice. */
export interface FailedUpload {
  file: File;
  problem: UploadProblem;
}

interface UploadProblemNoticeProps {
  failed: FailedUpload | null;
  onRetry: (file: File) => void;
  disabled?: boolean;
  /** What else the person should know, for example that the previous file is still there. */
  children?: ReactNode;
}

/** Which file is not saved, why, and what to do; a button tries again with the same file when that can help. */
export default function UploadProblemNotice({ failed, onRetry, disabled = false, children }: UploadProblemNoticeProps) {
  const { t } = useTranslation();
  if (!failed) return null;
  return (
    <div role="alert" className="mt-3 rounded-lg border border-danger-border bg-danger-subtle/40 p-3 text-sm leading-relaxed text-body">
      <p className="break-words">{uploadProblemText(t, failed.problem, failed.file.name)}</p>
      {children}
      {RETRYABLE_PROBLEMS.includes(failed.problem) && (
        <button
          type="button"
          onClick={() => onRetry(failed.file)}
          disabled={disabled}
          aria-label={t('upload.retryFile', { name: failed.file.name })}
          className="mt-2 inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-edge bg-surface px-4 py-2 text-sm font-semibold text-body hover:border-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-60"
        >
          <RotateCcw className="h-4 w-4" aria-hidden="true" />
          {t('upload.retry')}
        </button>
      )}
    </div>
  );
}

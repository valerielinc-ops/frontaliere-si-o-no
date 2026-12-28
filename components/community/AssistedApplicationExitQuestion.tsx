import { useEffect, useId, useRef, useState } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { useTranslation } from '@/services/i18n';
import { fetchAndActivate, getPublicConfigValue } from '@/services/firebase';
import { trackAssistedApplicationExitQuestion } from '@/services/assistedApplicationExperiment';

const SEEN_KEY = 'assisted_application_exit_question_seen';
const REASONS = ['price', 'trust', 'self', 'unclear', 'skip'] as const;

/** Shared by the board and paste-link. Claim the impression only for a mounted question. */
export function AssistedApplicationExitQuestion() {
  const { t } = useTranslation();
  const titleId = useId();
  const [visible, setVisible] = useState(false);
  const answered = useRef(false);
  const questionRef = useRef<HTMLElement>(null);
  useEffect(() => {
    let cancelled = false;
    const checkAndShow = async () => {
      if (!await fetchAndActivate() || cancelled) return;
      const value = await getPublicConfigValue('ASSISTED_APPLICATION_EXIT_QUESTION');
      if (cancelled || value?.trim().toLowerCase() !== 'on') return;
      const show = () => {
        if (cancelled || window.localStorage.getItem(SEEN_KEY)) return;
        // Commit before releasing the cross-tab lock. If the host vanished during
        // activation, release the claim and leave the next real exit eligible.
        window.localStorage.setItem(SEEN_KEY, '1');
        flushSync(() => setVisible(true));
        if (questionRef.current) trackAssistedApplicationExitQuestion();
        else window.localStorage.removeItem(SEEN_KEY);
      };
      // Serialize simultaneous closes on different tabs where browser locks are available.
      if (navigator.locks) return navigator.locks.request(SEEN_KEY, show);
      show();
    };
    void checkAndShow().catch(() => {
      // With unavailable config or storage we cannot safely show a one-time question.
    });
    return () => { cancelled = true; };
  }, []);

  if (!visible) return null;
  return createPortal(
    <section
      ref={questionRef}
      aria-labelledby={titleId}
      className="pointer-events-none fixed inset-x-3 bottom-[calc(env(safe-area-inset-bottom)+0.75rem)] z-[1001] flex justify-end"
    >
      <div className="pointer-events-auto w-full max-w-xs rounded-stripe border border-edge bg-surface p-3 shadow-lg">
        <h2 id={titleId} className="text-sm font-semibold text-heading">{t('jobBoard.assisted.exitQuestion.title')}</h2>
        <div className="mt-1 flex flex-wrap gap-x-2">
          {REASONS.map((reason) => (
            <button
              key={reason}
              type="button"
              className="min-h-[44px] rounded px-2 text-sm font-semibold text-link hover:underline focus-visible:ring-2 focus-visible:ring-accent"
              onClick={() => {
                if (answered.current) return;
                answered.current = true;
                setVisible(false);
                trackAssistedApplicationExitQuestion(reason);
              }}
            >
              {t(`jobBoard.assisted.exitQuestion.${reason}`)}
            </button>
          ))}
        </div>
      </div>
    </section>,
    document.body,
  );
}

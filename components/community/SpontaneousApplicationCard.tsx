import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { ArrowUpRight, Building2, MapPin } from 'lucide-react';
import TextLimitHint from '@/components/shared/TextLimitHint';
import { DESIRED_AREA_MAX_LENGTH, DESIRED_ROLE_MAX_LENGTH } from '@/functions/src/lib/spontaneousApplication.js';
import { useTranslation } from '@/services/i18n';
import {
  isSpontaneousChannelListing,
  normalizeDesiredArea,
  normalizeDesiredRole,
  storeSpontaneousBoardDraft,
  type SpontaneousChannel,
  type SpontaneousChoice,
} from '@/services/spontaneousApplications';

interface SpontaneousApplicationCardProps {
  channel: SpontaneousChannel;
  /** The paid offer can open; otherwise only the employer's own page is offered. */
  offerAvailable: boolean;
  onApply: (channel: SpontaneousChannel, choice: SpontaneousChoice) => void;
  /** Open the form at once (the company page), instead of behind a button. */
  startOpen?: boolean;
  initialChoice?: SpontaneousChoice;
  boardPath?: string;
}

/**
 * «Candidatura spontanea»: not a vacancy. It carries its own label, says plainly that the employer is not looking
 * for a specific person, and emits no structured data: nothing here is a `JobPosting`.
 */
export default function SpontaneousApplicationCard({ channel, offerAvailable: boardOffer, onApply, startOpen = false, initialChoice, boardPath }: SpontaneousApplicationCardProps) {
  const { t } = useTranslation();
  // The assisted application starts from one form: a list of roles gets the employer's link alone.
  const offerAvailable = boardOffer && !isSpontaneousChannelListing(channel);
  const [open, setOpen] = useState(startOpen);
  const [role, setRole] = useState(initialChoice?.desiredRole ?? '');
  const [area, setArea] = useState(initialChoice?.desiredArea ?? '');
  const [showError, setShowError] = useState(false);
  const [showAreaError, setShowAreaError] = useState(false);
  const roleId = useId();
  const areaId = useId();
  const errorId = useId();

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const desiredRole = normalizeDesiredRole(role);
    if (!desiredRole) {
      setShowError(true);
      return;
    }
    setShowError(false);
    const desiredArea = normalizeDesiredArea(area);
    // Written but not usable (a link, an address): said, never left out of the application in silence.
    if (area.trim() && !desiredArea) {
      setShowAreaError(true);
      return;
    }
    if (role.trim().length > DESIRED_ROLE_MAX_LENGTH || area.trim().length > DESIRED_AREA_MAX_LENGTH) return;
    const choice = { desiredRole, ...(desiredArea ? { desiredArea } : {}) };
    if (boardPath) {
      storeSpontaneousBoardDraft(channel.id, choice);
      window.location.assign(`${boardPath}?${new URLSearchParams({ spontanea: channel.id })}`);
      return;
    }
    onApply(channel, choice);
  };

  const cardRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (initialChoice) cardRef.current?.scrollIntoView?.({ block: 'center' });
  }, [initialChoice]);

  const inputClass = 'w-full min-h-11 rounded-stripe border border-edge bg-surface px-3 py-2 text-base text-heading placeholder:text-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-accent';

  return (
    <article
      ref={cardRef}
      className="rounded-stripe border border-dashed border-accent-border bg-surface p-4 sm:p-5"
      data-testid="spontaneous-application-card"
      data-channel-id={channel.id}
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="inline-flex items-center rounded-full bg-accent-subtle px-2.5 py-1 text-xs font-semibold text-accent" data-testid="spontaneous-application-badge">
          {t('jobBoard.spontaneous.badge')}
        </span>
      </div>
      <h3 className="mt-2 flex items-start gap-2 font-display text-base font-semibold text-heading sm:text-lg">
        <Building2 className="mt-1 h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
        <span className="min-w-0 break-words">{channel.company}</span>
      </h3>
      {channel.location && (
        <p className="mt-1 flex items-center gap-1.5 text-sm text-subtle">
          <MapPin className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>{channel.location}</span>
        </p>
      )}
      <p className="mt-2 text-sm leading-6 text-body">{t('jobBoard.spontaneous.honest')}</p>

      {offerAvailable && open && (
        <form className="mt-4 space-y-3" onSubmit={submit} noValidate>
          <div>
            <label htmlFor={roleId} className="block text-sm font-semibold text-heading">{t('jobBoard.spontaneous.roleLabel')}</label>
            <input
              id={roleId}
              type="text"
              value={role}
              required
              autoComplete="off"
              placeholder={t('jobBoard.spontaneous.rolePlaceholder')}
              aria-invalid={showError}
              aria-describedby={showError ? errorId : undefined}
              onChange={(event) => { setRole(event.target.value); if (showError) setShowError(false); }}
              className={`mt-1 ${inputClass}`}
            />
            <TextLimitHint length={role.trim().length} max={DESIRED_ROLE_MAX_LENGTH} />
            {showError && <p id={errorId} role="alert" className="mt-1 text-sm text-danger">{t('jobBoard.spontaneous.roleRequired')}</p>}
          </div>
          <div>
            <label htmlFor={areaId} className="block text-sm font-semibold text-heading">{t('jobBoard.spontaneous.areaLabel')}</label>
            <input
              id={areaId}
              type="text"
              value={area}
              autoComplete="off"
              aria-invalid={showAreaError || undefined}
              aria-describedby={showAreaError ? `${errorId}-area` : undefined}
              onChange={(event) => { setArea(event.target.value); setShowAreaError(false); }}
              className={`mt-1 ${inputClass}`}
            />
            <TextLimitHint length={area.trim().length} max={DESIRED_AREA_MAX_LENGTH} />
            {showAreaError && <p id={`${errorId}-area`} role="alert" className="mt-1 text-sm text-danger">{t('jobBoard.spontaneous.areaInvalid')}</p>}
          </div>
          <button
            type="submit"
            className="inline-flex min-h-11 w-full items-center justify-center rounded-stripe bg-accent px-4 py-2.5 text-sm font-semibold text-on-accent shadow-stripe-sm transition-colors hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 sm:w-auto"
          >
            {t('jobBoard.spontaneous.cta')}
          </button>
        </form>
      )}

      <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
        {offerAvailable && !open && (
          <button
            type="button"
            onClick={() => setOpen(true)}
            aria-expanded={false}
            className="inline-flex min-h-11 items-center justify-center rounded-stripe bg-accent px-4 py-2.5 text-sm font-semibold text-on-accent shadow-stripe-sm transition-colors hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2"
          >
            {t('jobBoard.spontaneous.open')}
          </button>
        )}
        <a
          href={channel.url}
          target="_blank"
          rel="noopener noreferrer nofollow"
          className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-stripe px-3 text-sm font-semibold text-accent hover:bg-accent-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
        >
          {t('jobBoard.spontaneous.employerPage')}
          <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
        </a>
      </div>
    </article>
  );
}

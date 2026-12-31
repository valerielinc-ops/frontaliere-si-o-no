import { formatCandidateProposalReasons } from '../../functions/src/candidateProposalReasons.js';
import { CANDIDATE_PROPOSAL_ANCHOR } from '../../functions/src/candidateProposalLink.js';
import { lazy, Suspense, useState } from 'react';
import { Analytics } from '@/services/analytics';
import { useTranslation } from '@/services/i18n';
import { buildPath } from '@/services/router';
import { declineCandidateProposal } from '@/services/candidateJobProfile';
import { createAssistedApplicationCheckout, getAssistedApplicationCheckoutErrorCode } from '@/services/assistedApplicationCheckout';
import type { UserCvProfileRecord } from '@/services/profileFirestore';
import { preloadSumUpPaymentWidget } from '@/components/community/preloadSumUpPaymentWidget';
import { AssistedPostingClosedLink, POSTING_CLOSED_CODE, POSTING_CLOSED_MESSAGE_KEY } from '@/components/community/AssistedPostingClosedLink';

const SumUpPaymentWidget = lazy(() => import('@/components/community/SumUpPaymentWidget'));

export default function CandidateApplicationProposal({ proposal, user, onListing = false }: {
  proposal: NonNullable<UserCvProfileRecord['currentApplicationProposal']>;
  user: { uid: string; getIdToken: () => Promise<string> };
  onListing?: boolean;
}) {
  const { t, locale } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [declined, setDeclined] = useState(false);
  const [failed, setFailed] = useState(false);
  const [postingClosed, setPostingClosed] = useState(false);
  const [payment, setPayment] = useState<{ checkoutId: string; orderId: string; amountCents?: number } | null>(null);
  const successUrl = () => new URL(buildPath({ activeTab: 'job-board' }, locale), window.location.origin);

  const checkout = async () => {
    preloadSumUpPaymentWidget();
    setBusy(true);
    setFailed(false);
    setPostingClosed(false);
    Analytics.trackEvent('candidate_proposal_checkout_started');
    try {
      const result = await createAssistedApplicationCheckout({
        proposalId: proposal.proposalId, requestKey: proposal.proposalId,
        jobId: proposal.jobId, jobUrl: proposal.jobUrl, jobTitle: proposal.title,
        companyId: proposal.company, companyName: proposal.company, experimentVariant: 'control', checkoutInitiation: 'explicit',
        successUrl: successUrl().href, cancelUrl: window.location.href,
      }, user);
      if (result.paymentProvider === 'sumup') setPayment(result);
      else window.location.assign(result.url);
    } catch (error) {
      const closed = getAssistedApplicationCheckoutErrorCode(error) === POSTING_CLOSED_CODE;
      Analytics.trackEvent('candidate_proposal_checkout_failed', closed ? { reason: POSTING_CLOSED_CODE } : undefined);
      setPostingClosed(closed);
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  const decline = async () => {
    setBusy(true);
    setFailed(false);
    setPostingClosed(false);
    try {
      await declineCandidateProposal(user.uid, proposal.proposalId);
      setDeclined(true);
      Analytics.trackEvent('candidate_proposal_declined');
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  if (declined) return <p role="status" className="p-4 text-sm text-body">{t('profile.cv.proposal.declined')}</p>;

  const failure = t(postingClosed ? POSTING_CLOSED_MESSAGE_KEY : 'jobBoard.assisted.checkoutError');
  const reasons: string[] = proposal.reasonDetails?.length ? formatCandidateProposalReasons(proposal.reasonDetails, locale) : proposal.reasons;

  return (
    <section className="space-y-3 border-b border-edge p-4 sm:p-6" id={onListing ? undefined : CANDIDATE_PROPOSAL_ANCHOR}>
      <h3 className="text-sm font-bold text-heading">{t('profile.cv.proposal.title')}</h3>
      {!onListing && <>
        <p className="font-semibold text-heading">{proposal.title}</p>
        <p className="text-sm text-body">{[proposal.company, proposal.location].filter(Boolean).join(' · ')}</p>
      </>}
      <p className="text-xs text-subtle">{t('profile.cv.proposal.verified')} {new Date(proposal.verifiedAt).toLocaleDateString(locale)}</p>
      <ul className="list-disc space-y-1 pl-5 text-sm text-body">
        {reasons.map(reason => <li key={reason}>{reason}</li>)}
      </ul>
      {proposal.gaps.length > 0 && (
        <div className="text-sm text-body">
          <p>{t('profile.cv.import.reconfirm')}</p>
          <ul className="list-disc pl-5">{proposal.gaps.map((gap, index) => <li key={index}>{gap.requirement}</li>)}</ul>
        </div>
      )}
      <button type="button" disabled={busy || Boolean(payment)} onClick={() => void checkout()}
        className="min-h-[44px] rounded-lg bg-accent px-4 text-sm font-semibold text-on-accent hover:bg-accent-hover disabled:opacity-60">
        {t(onListing ? 'profile.cv.proposal.assistedApply' : 'profile.cv.proposal.apply')}
      </button>
      <button type="button" disabled={busy || Boolean(payment)} onClick={() => void decline()}
        className="min-h-[44px] rounded-md px-3 text-sm text-body">
        {t('profile.cv.proposal.decline')}
      </button>
      {failed && <p role="alert" className="text-sm">{failure}<AssistedPostingClosedLink message={failure} /></p>}
      {payment && (
        <Suspense fallback={null}>
          <SumUpPaymentWidget checkoutId={payment.checkoutId} amountCents={payment.amountCents} locale={locale} busy={busy}
            error={failed ? t('jobBoard.assisted.checkoutError') : null}
            onClose={() => setPayment(null)} onError={() => setFailed(true)}
            onResponse={type => {
              if (type === 'success') {
                setBusy(true);
                const url = successUrl();
                url.searchParams.set('assisted_application_order_id', payment.orderId);
                window.location.assign(url.href);
              } else if (type === 'fail' || type === 'error') setFailed(true);
            }} />
        </Suspense>
      )}
    </section>
  );
}

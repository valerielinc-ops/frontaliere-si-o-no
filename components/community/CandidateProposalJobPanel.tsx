import { useEffect, useState } from 'react';
import CandidateApplicationProposal from './CandidateApplicationProposal';
import { useTranslation } from '@/services/i18n';
import type { UserCvProfileRecord } from '@/services/profileFirestore';
import { CANDIDATE_PROPOSAL_ANCHOR, candidateJobIdentityUrl } from '../../functions/src/candidateProposalLink.js';

type Proposal = NonNullable<UserCvProfileRecord['currentApplicationProposal']>;
type User = { uid: string; isAnonymous?: boolean; getIdToken: () => Promise<string> };

function selectOwnedJobProposal(record: UserCvProfileRecord | null, uid: string, jobId: string, jobUrl: string, proposalId: string): Proposal | null {
  if (record?.userId !== uid || record.declinedApplicationProposals?.[proposalId]) return null;
  const proposal = record.currentApplicationProposal?.proposalId === proposalId
    ? record.currentApplicationProposal : record.emailedApplicationProposals?.[proposalId];
  const identity = candidateJobIdentityUrl(jobUrl);
  return identity && proposal?.proposalId === proposalId && proposal.jobId === jobId
    && candidateJobIdentityUrl(proposal.jobUrl) === identity ? proposal : null;
}

export default function CandidateProposalJobPanel({ jobId, jobUrl, proposalId, user, authLoading, onSignIn }: {
  jobId: string;
  jobUrl: string;
  proposalId: string;
  user?: User | null;
  authLoading?: boolean;
  onSignIn?: () => Promise<unknown>;
}) {
  const { t } = useTranslation();
  const owner = user && !user.isAnonymous && typeof user.getIdToken === 'function' ? user : null;
  const uid = owner?.uid;
  const key = uid ? JSON.stringify([uid, jobId, jobUrl, proposalId]) : null;
  const [result, setResult] = useState<{ key: string; proposal: Proposal | null }>();
  const [signingIn, setSigningIn] = useState(false);
  const [signInError, setSignInError] = useState(false);
  useEffect(() => {
    if (!uid || !key) return;
    let cancelled = false;
    void import('@/services/profileFirestore').then(({ loadUserCvProfile }) => loadUserCvProfile(uid))
      .then(record => {
        if (!cancelled) setResult({ key, proposal: selectOwnedJobProposal(record, uid, jobId, jobUrl, proposalId) });
      })
      .catch(() => { if (!cancelled) setResult({ key, proposal: null }); });
    return () => { cancelled = true; };
  }, [uid, key, jobId, jobUrl, proposalId]);

  return (
    <section id={CANDIDATE_PROPOSAL_ANCHOR} tabIndex={-1} className="my-4 scroll-mt-24 rounded-xl border border-edge bg-surface">
      {authLoading || (owner && result?.key !== key) ? (
        <p role="status" className="p-4 text-sm text-body">{t('profile.cv.proposal.loading')}</p>
      ) : !owner ? (
        <div className="space-y-3 p-4">
          <p className="text-sm text-body">{t('profile.cv.proposal.signIn')}</p>
          {onSignIn && <button type="button" disabled={signingIn} onClick={() => {
            setSigningIn(true);
            setSignInError(false);
            void onSignIn().catch(() => setSignInError(true)).finally(() => setSigningIn(false));
          }} className="min-h-[44px] rounded-lg bg-accent px-4 text-sm font-semibold text-on-accent hover:bg-accent-hover disabled:opacity-60">
            {t('profile.signInWithGoogle')}
          </button>}
          {signInError && <p role="alert" className="text-sm text-body">{t('jobBoard.authFailed')}</p>}
        </div>
      ) : result?.proposal ? (
        <CandidateApplicationProposal key={key} proposal={result.proposal} user={owner} onListing />
      ) : (
        <p role="status" className="p-4 text-sm text-body">{t('profile.cv.proposal.unavailable')}</p>
      )}
    </section>
  );
}

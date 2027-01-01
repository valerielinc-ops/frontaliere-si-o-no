import React, { useEffect, useRef, useState } from 'react';
import { FileCheck, Loader2, UploadCloud } from 'lucide-react';
import { useTranslation } from '@/services/i18n';
import { loadUserCvProfile, type UserCvProfileRecord } from '@/services/profileFirestore';
import { uploadCandidateProfileCv } from '@/services/candidateJobProfile';
import UploadProblemNotice, { type FailedUpload } from '@/components/shared/UploadProblemNotice';
import { MAX_UPLOAD_BYTES, problemOfError } from '@/services/uploadedFile';

interface UserProfileCvSectionProps {
  userId: string;
  profile: UserCvProfileRecord;
  fileOnly?: boolean;
  children?: React.ReactNode;
  onProfileChange: (profile: UserCvProfileRecord) => void;
}

const UserProfileCvSection: React.FC<UserProfileCvSectionProps> = ({ userId, profile, onProfileChange, fileOnly = false, children }) => {
  const { t } = useTranslation();
  const fileInput = useRef<HTMLInputElement>(null);
  const activeUserId = useRef(userId);
  const [uploading, setUploading] = useState(false);
  const [problem, setProblem] = useState<FailedUpload | null>(null);
  const [feedback, setFeedback] = useState('');

  useEffect(() => {
    activeUserId.current = userId;
    setUploading(false);
    setProblem(null);
    setFeedback('');
  }, [userId]);

  const handleFileChange = async (file: File | undefined) => {
    if (!file) return;

    setProblem(null);
    setFeedback('');
    setUploading(true);
    try {
      const result = fileOnly ? await uploadCandidateProfileCv(userId, file, true) : await uploadCandidateProfileCv(userId, file);
      if (activeUserId.current !== userId) return;

      const refreshed = await loadUserCvProfile(userId);
      if (activeUserId.current !== userId) return;
      if (fileOnly) {
        if (refreshed?.userId !== userId || !refreshed.savedCv) throw new Error('candidate_cv_profile_unavailable');
        onProfileChange(refreshed);
        setFeedback(t('profile.cv.upload.success'));
        return;
      }
      const savedName = result.fileName || file.name;
      const nextProfile = refreshed?.userId === userId
        && refreshed.cvDocument?.fileName === savedName
        && refreshed.cvDocument?.sourceType === 'candidate_profile'
        ? refreshed
        : {
          ...profile,
          userId,
          status: result.status || 'needs_review',
          cvDocument: {
            ...profile.cvDocument,
            fileName: savedName,
            sourceType: 'candidate_profile',
            sourceId: userId,
            uploadedAt: new Date(),
          },
          profile: undefined,
        };
      onProfileChange(nextProfile);
      setFeedback(t(result.status === 'ready' ? 'profile.cv.upload.success' : 'profile.cv.upload.needsReview'));
    } catch (uploadError) {
      if (activeUserId.current === userId) setProblem({ file, problem: problemOfError(uploadError) });
    } finally {
      if (activeUserId.current === userId) setUploading(false);
    }
  };

  return (
    <section className="border-b border-edge bg-info-subtle/40 p-4 sm:p-6" aria-labelledby="profile-cv-title">
      <div className="flex items-start gap-3">
        <div className="rounded-xl bg-surface p-2 text-info"><FileCheck size={18} aria-hidden="true" /></div>
        <div className="min-w-0 flex-1">
          <h3 id="profile-cv-title" className="text-sm font-bold text-heading">{t('profile.cv.title')}</h3>
          <p className="mt-1 text-xs leading-5 text-subtle">{t('profile.cv.subtitle')}</p>
          <p className="mt-3 flex items-center gap-2 text-sm font-semibold text-body"><FileCheck size={15} className="text-success" aria-hidden="true" /><span>{t('profile.cv.file')}:</span><span className="min-w-0 break-all">{profile.savedCv?.fileName || (profile.savedCv !== null ? profile.cvDocument?.fileName : '') || t('profile.cv.fileUnavailable')}</span></p>
          <p className="mt-2 text-xs leading-5 text-subtle">
            {profile.status === 'processing'
              ? t('profile.cv.status.processing')
              : profile.status === 'needs_review' || profile.cvDocument?.extractedTextAvailable === false
                ? t('profile.cv.status.review')
                : t('profile.cv.status.ready')}
          </p>
          {fileOnly ? children : <>
          {profile.profile?.workPosition && <p className="mt-2 text-xs text-body"><span className="font-semibold">{t('profile.workPosition')}:</span> {profile.profile.workPosition}</p>}
          {profile.profile?.skills?.length ? <p className="mt-1 text-xs leading-5 text-body"><span className="font-semibold">{t('profile.cv.skills')}:</span> {profile.profile.skills.slice(0, 8).join(', ')}</p> : null}
          {profile.profile?.experienceSummary?.length ? <p className="mt-1 text-xs leading-5 text-body"><span className="font-semibold">{t('profile.cv.experience')}:</span> {profile.profile.experienceSummary.slice(0, 2).join(' · ')}</p> : null}
          {profile.status !== 'processing' && !profile.profile?.workPosition && !profile.profile?.skills?.length && !profile.profile?.experienceSummary?.length && <p className="mt-2 text-xs leading-5 text-subtle">{t('profile.cv.noData')}</p>}
          </>}


          <div className="mt-4 flex flex-wrap items-center gap-3">
            <input
              ref={fileInput}
              type="file"
              aria-label={t('profile.cv.upload.inputLabel')}
              className="sr-only"
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = '';
                void handleFileChange(file);
              }}
              disabled={uploading}
            />
            <button
              type="button"
              onClick={() => fileInput.current?.click()}
              disabled={uploading}
              aria-busy={uploading}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-edge bg-surface px-3 py-2 text-sm font-semibold text-body hover:bg-surface-raised focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-wait disabled:opacity-60"
            >
              {uploading
                ? <Loader2 size={16} className="animate-spin" aria-hidden="true" />
                : <UploadCloud size={16} aria-hidden="true" />}
              {t(uploading ? 'profile.cv.upload.busy' : 'profile.cv.upload.button')}
            </button>
            <span className="text-xs text-subtle">{t('upload.anyFormat', { mb: MAX_UPLOAD_BYTES / (1024 * 1024) })}</span>
          </div>
          <UploadProblemNotice failed={problem} onRetry={(file) => { void handleFileChange(file); }} disabled={uploading}>
            <p className="mt-1">{t('profile.cv.upload.failed')}</p>
          </UploadProblemNotice>
          {feedback && <p className="mt-2 text-sm text-success" role="status">{feedback}</p>}
        </div>
      </div>
    </section>
  );
};

export default UserProfileCvSection;

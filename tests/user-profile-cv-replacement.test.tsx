import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useEffect, useState } from 'react';
import itVita from '@/services/locales/it-vita';
import type { UserCvProfileRecord } from '@/services/profileFirestore';
import UserProfileCvSection from '@/components/pages/UserProfileCvSection';

const mocks = vi.hoisted(() => ({
  getApp: vi.fn(),
  getAuth: vi.fn(),
  getStorage: vi.fn(),
  ref: vi.fn(),
  uploadBytes: vi.fn(),
  getFunctions: vi.fn(),
  httpsCallable: vi.fn(),
  loadUserCvProfile: vi.fn(),
}));

vi.mock('@/services/firebase', () => ({ getApp: mocks.getApp }));
vi.mock('firebase/auth', () => ({ getAuth: mocks.getAuth }));
vi.mock('firebase/storage', () => ({
  getStorage: mocks.getStorage,
  ref: mocks.ref,
  uploadBytes: mocks.uploadBytes,
}));
vi.mock('firebase/functions', () => ({
  getFunctions: mocks.getFunctions,
  httpsCallable: mocks.httpsCallable,
}));
vi.mock('@/services/profileFirestore', () => ({ loadUserCvProfile: mocks.loadUserCvProfile }));
vi.mock('@/services/i18n', async () => {
  const { default: strings } = await import('@/services/locales/it-vita');
  return {
    useTranslation: () => ({
      locale: 'it',
      t: (key: string) => strings[key] || key,
    }),
  };
});

const TEST_USER_ID = 'candidate-test-user';

const makeProfile = (fileName: string, sourceType: string): UserCvProfileRecord => ({
  userId: TEST_USER_ID,
  status: 'ready',
  cvDocument: { fileName, sourceType, sourceId: 'old-source' },
  profile: { workPosition: fileName === 'CV_precedente.pdf' ? 'Ruolo precedente' : 'Ruolo aggiornato' },
});

let persistedProfile: UserCvProfileRecord;
let processError: Error | null;

function TestProfilePage() {
  const [profile, setProfile] = useState<UserCvProfileRecord | null>(null);

  useEffect(() => {
    let active = true;
    void mocks.loadUserCvProfile(TEST_USER_ID).then((loaded: UserCvProfileRecord | null) => {
      if (active) setProfile(loaded);
    });
    return () => { active = false; };
  }, []);

  if (!profile) return <p>Caricamento profilo di prova</p>;
  return <UserProfileCvSection userId={TEST_USER_ID} profile={profile} onProfileChange={setProfile} />;
}

function syntheticPdf(name = 'CV_aggiornato.pdf') {
  return new File(['%PDF-1.4\nSynthetic candidate CV\n%%EOF'], name, { type: 'application/pdf' });
}

describe('replacement of the CV from Profile', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    persistedProfile = makeProfile('CV_precedente.pdf', 'assisted_application');
    processError = null;
    mocks.getApp.mockResolvedValue({ app: 'test' });
    mocks.getAuth.mockReturnValue({ currentUser: { uid: TEST_USER_ID } });
    mocks.getStorage.mockReturnValue({ storage: 'test' });
    mocks.ref.mockImplementation((_storage: unknown, path: string) => ({ path }));
    mocks.uploadBytes.mockResolvedValue({});
    mocks.getFunctions.mockReturnValue({ functions: 'test' });
    mocks.loadUserCvProfile.mockImplementation(async (uid: string) => uid === TEST_USER_ID ? persistedProfile : null);
    mocks.httpsCallable.mockImplementation((_functions: unknown, name: string) => async (data: Record<string, unknown>) => {
      if (name === 'processCandidateCvProfileUpload') {
        if (processError) throw processError;
        persistedProfile = {
          ...persistedProfile,
          status: 'ready',
          cvDocument: {
            ...persistedProfile.cvDocument,
            fileName: String(data.fileName),
            sourceType: 'candidate_profile',
            sourceId: TEST_USER_ID,
          },
          profile: { workPosition: 'Ruolo aggiornato', skills: ['Competenze sintetiche'] },
        };
        return { data: { status: 'ready' } };
      }
      if (name === 'discardCandidateCvProfileUpload') return { data: { deleted: true } };
      throw new Error(`Unexpected callable ${name}`);
    });
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('uploads a synthetic PDF for the signed-in test account and shows it again after reload', async () => {
    const user = userEvent.setup();
    const view = render(<TestProfilePage />);
    await screen.findByText('CV_precedente.pdf');
    expect(screen.getByRole('button', { name: itVita['profile.cv.upload.button'] })).toBeTruthy();

    await user.upload(screen.getByLabelText(itVita['profile.cv.upload.inputLabel']), syntheticPdf());

    await screen.findByText('CV_aggiornato.pdf');
    expect(screen.getByText('Ruolo aggiornato')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toBe(itVita['profile.cv.upload.success']);
    expect(mocks.uploadBytes).toHaveBeenCalledOnce();
    expect(String(mocks.ref.mock.calls[0]?.[1])).toMatch(new RegExp(`^candidate-cv-profiles/${TEST_USER_ID}/[0-9a-f-]{36}$`, 'i'));
    expect(persistedProfile.cvDocument?.fileName).toBe('CV_aggiornato.pdf');

    view.unmount();
    render(<TestProfilePage />);
    await screen.findByText('CV_aggiornato.pdf');
  });

  it('rejects an unsupported file without uploading or replacing the existing CV', async () => {
    render(<TestProfilePage />);
    await screen.findByText('CV_precedente.pdf');

    fireEvent.change(screen.getByLabelText(itVita['profile.cv.upload.inputLabel']), {
      target: { files: [new File(['not a CV'], 'note.txt', { type: 'text/plain' })] },
    });

    expect((await screen.findByRole('alert')).textContent).toBe(itVita['profile.cv.upload.invalidType']);
    expect(screen.getByText('CV_precedente.pdf')).toBeTruthy();
    expect(mocks.uploadBytes).not.toHaveBeenCalled();
    expect(persistedProfile.cvDocument?.fileName).toBe('CV_precedente.pdf');
  });

  it('keeps the previous CV visible when the server cannot save the replacement', async () => {
    processError = new Error('candidate_cv_profile_save_failed');
    const user = userEvent.setup();
    render(<TestProfilePage />);
    await screen.findByText('CV_precedente.pdf');

    await user.upload(screen.getByLabelText(itVita['profile.cv.upload.inputLabel']), syntheticPdf());

    expect((await screen.findByRole('alert')).textContent).toBe(itVita['profile.cv.upload.failed']);
    expect(screen.getByText('CV_precedente.pdf')).toBeTruthy();
    expect(persistedProfile.cvDocument?.fileName).toBe('CV_precedente.pdf');
    expect(mocks.httpsCallable.mock.calls.map((call) => call[1])).toEqual([
      'processCandidateCvProfileUpload',
      'discardCandidateCvProfileUpload',
    ]);
    expect(mocks.loadUserCvProfile).toHaveBeenCalledOnce();
  });
});

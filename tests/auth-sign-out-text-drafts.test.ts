// @vitest-environment jsdom
/** Logging out removes what was being written from the browser: the next person does not find it. */
import { expect, it, vi } from 'vitest';
import { patchTextDraft, readTextDraft } from '@/services/textDrafts';

vi.unmock('@/services/authService');
const sdkSignOut = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('firebase/auth', () => ({
  getAuth: () => ({ config: { apiKey: 'test' }, currentUser: null, authStateReady: async () => {} }),
  setPersistence: async () => {}, browserLocalPersistence: {}, signOut: sdkSignOut, onAuthStateChanged: () => () => {},
}));

it('clears the drafts on logout, not when the logout fails', async () => {
  const { signOut } = await import('@/services/authService');
  patchTextDraft('contact', { message: 'Testo non finito' });
  sdkSignOut.mockRejectedValueOnce(new Error('offline'));
  await signOut();
  expect(readTextDraft('contact')).toEqual({ message: 'Testo non finito' });
  await signOut();
  expect(sdkSignOut).toHaveBeenCalledTimes(2);
  expect(readTextDraft('contact')).toEqual({});
});

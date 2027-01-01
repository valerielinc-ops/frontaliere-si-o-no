/** An answer already published is not reported as failed because its question's count was not updated.
 * (createAnswer loads the SDK once at a time: of two requests at once vitest gives the second the real module.) */
import { expect, it, vi } from 'vitest';

const sdk = vi.hoisted(() => ({ addDoc: vi.fn(), updateDoc: vi.fn() }));
vi.mock('firebase/firestore', () => ({
  getFirestore: () => ({}), collection: () => ({}), doc: () => ({}), increment: (by: number) => by, serverTimestamp: () => 0, ...sdk,
}));

it('resolves with the answer when only the count fails, and rejects when the answer itself does', async () => {
  const { createAnswer } = await import('@/services/firestoreService');
  const answer = { questionId: 'uno', body: 'Testo', authorId: 'persona', authorName: 'Bruna', authorPhoto: null };
  sdk.addDoc.mockResolvedValueOnce({ id: 'risposta' });
  sdk.updateDoc.mockRejectedValueOnce(new Error('unavailable'));
  await expect(createAnswer(answer)).resolves.toBe('risposta');
  sdk.addDoc.mockRejectedValueOnce(new Error('permission-denied'));
  await expect(createAnswer(answer)).rejects.toThrow('permission-denied');
  expect(sdk.updateDoc).toHaveBeenCalledTimes(1);
});

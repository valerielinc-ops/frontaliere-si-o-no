import { afterEach, describe, expect, it, vi } from 'vitest';
import { getFirestoreDb } from '../scripts/lib/firestore-admin.mjs';

const firebaseAdminApp = vi.hoisted(() => ({
  initializeApp: vi.fn(),
  cert: vi.fn(),
  getApps: vi.fn(() => []),
  applicationDefault: vi.fn(() => ({ kind: 'adc' })),
}));
const firebaseAdminFirestore = vi.hoisted(() => ({
  getFirestore: vi.fn(() => ({ collection: vi.fn() })),
}));

vi.mock('firebase-admin/app', () => firebaseAdminApp);
vi.mock('firebase-admin/firestore', () => firebaseAdminFirestore);

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe('Firestore in un Cloud Run Job (credenziali ambientali)', () => {
  it('senza chiavi ma con CLOUD_RUN_JOB usa applicationDefault() e il progetto', async () => {
    vi.stubEnv('GOOGLE_APPLICATION_CREDENTIALS', '');
    vi.stubEnv('FIREBASE_SERVICE_ACCOUNT_JSON', '');
    vi.stubEnv('CLOUD_RUN_JOB', 'crawler-wave');

    await getFirestoreDb();

    expect(firebaseAdminApp.applicationDefault).toHaveBeenCalledTimes(1);
    expect(firebaseAdminApp.initializeApp).toHaveBeenCalledWith({
      credential: { kind: 'adc' },
      projectId: 'frontaliere-ticino',
    });
    expect(firebaseAdminApp.cert).not.toHaveBeenCalled();
  });
});

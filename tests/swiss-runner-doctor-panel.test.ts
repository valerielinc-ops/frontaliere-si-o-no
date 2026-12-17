import { describe, expect, it, vi } from 'vitest';
import { createMemoryFirestore } from './helpers/memoryFirestore';
import { swissRunnerDoctorLine } from '../components/pages/AssistedApplicationAutomationPanel';

vi.mock('../functions/src/remoteConfigSecrets.js', () => ({
  getRemoteConfigValue: vi.fn(async () => ''),
  bridgeEmailCascadeCredentialsToEnv: vi.fn(async () => {}),
}));

const { loadAutomationForAdmin } = await import('../functions/src/assistedApplicationAutomationAdmin.js');

const ORDER = 'order_runner_doctor_view';
const ROOT = `assisted_applications/${ORDER}`;
const at = Date.UTC(2026, 11, 17, 9, 0, 0);

const view = async (swissRunnerOffline?: Record<string, unknown>) => {
  const store = createMemoryFirestore({
    [ROOT]: { paymentStatus: 'paid', submissionStatus: 'in_progress' },
    [`${ROOT}/automation/flow`]: {
      state: 'owner_takeover', round: 1, heldBy: ['portal:swiss_runner_offline'], answers: {},
      dispatch: { mode: 'submit', round: 1, attempts: 1 },
      ...(swissRunnerOffline ? { swissRunnerOffline } : {}),
    },
    [`${ROOT}/ai_drafts/current`]: { round: 1, status: 'ready', questions: [] },
  });
  return (await loadAutomationForAdmin(store.db, ORDER, {})) as any;
};

describe('the owner queue shows the runner doctor on a swiss_runner_offline hold', () => {
  it('passes the reason and the sanitized doctor summary to the panel', async () => {
    const doctor = { ok: false, firstBlock: { id: 'codex_login', summary: 'login Codex assente su questo Mac', fix: 'codex login' }, checkedAt: at, checks: [] };
    const { flow } = await view({ at, reason: 'heartbeat_stale', mode: 'submit', round: 1, doctor });
    expect(flow.swissRunnerOffline).toEqual({
      at, reason: 'heartbeat_stale',
      doctor: { ok: false, firstBlock: { id: 'codex_login', summary: 'login Codex assente su questo Mac' }, checkedAt: at },
    });
  });

  it('an older hold without a doctor summary keeps the panel as it was', async () => {
    expect((await view({ at, reason: 'heartbeat_missing', mode: 'submit', round: 1 })).flow.swissRunnerOffline.doctor).toBeNull();
    expect((await view()).flow.swissRunnerOffline).toBeNull();
  });

  it('says the blocker in one line, or that the check found nothing', () => {
    expect(swissRunnerDoctorLine({ ok: false, firstBlock: { id: 'egress', summary: 'uscita di rete in IT, serve CH' } })).toBe('uscita di rete in IT, serve CH (egress)');
    expect(swissRunnerDoctorLine({ ok: true, firstBlock: null })).toMatch(/nessun blocco/);
  });
});

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import YAML from 'yaml';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '..');
const read = (file: string) => readFileSync(resolve(ROOT, file), 'utf8');
const AUTH_ACTION = 'google-github-actions/auth@c200f3691d83b41bf9bbd8638997a462592937ed';
const CORPUS_POOL = 'corpus-github-actions';
const CORPUS_SERVICE_ACCOUNT = 'corpus-actions-ci@frontaliere-ticino.iam.gserviceaccount.com';

type Step = { name?: string; id?: string; uses?: string; run?: string; if?: string; env?: Record<string, string>; with?: Record<string, unknown> };

function stepsOf(workflow: { jobs: Record<string, { steps: Step[] }> }, job: string): Step[] {
  return workflow.jobs[job].steps;
}

describe('the corpus translate-pending artifact reads Remote Config with workload identity', () => {
  const artifactSource = read('.github/corpus-workflows/translate-pending.yml');
  const artifact = YAML.parse(artifactSource);

  it('has no FIREBASE_SERVICE_ACCOUNT_JSON secret left: the corpus account does not have it', () => {
    expect(artifactSource).not.toContain('FIREBASE_SERVICE_ACCOUNT_JSON');
    expect(artifactSource).not.toContain('/tmp/firebase-sa.json');
  });

  it('can mint the federated token (id-token: write) and keeps every other permission', () => {
    expect(artifact.permissions).toEqual({ actions: 'read', contents: 'read', issues: 'write', 'id-token': 'write' });
  });

  for (const job of ['translate', 'translate_timeout_recovery']) {
    it(`${job}: logs in on the corpus pool and hands only the token to the loader`, () => {
      const steps = stepsOf(artifact, job);
      const authIndex = steps.findIndex((step) => step.id === 'corpus_remote_config_auth');
      expect(authIndex).toBeGreaterThan(-1);
      const auth = steps[authIndex];
      expect(auth.uses).toBe(AUTH_ACTION);
      expect(String(auth.with?.workload_identity_provider)).toContain(`/workloadIdentityPools/${CORPUS_POOL}/`);
      expect(auth.with?.service_account).toBe(CORPUS_SERVICE_ACCOUNT);
      expect(auth.with?.token_format).toBe('access_token');
      // Remote Config only: no credentials file, so ADC stays unset for the scripts.
      expect(auth.with?.create_credentials_file).toBe(false);
      expect(auth.with?.export_environment_variables).toBe(false);

      const loader = steps[authIndex + 1];
      expect(loader.run).toBe('node scripts/load-rc-env.mjs');
      expect(loader.env?.REMOTE_CONFIG_ACCESS_TOKEN).toBe('${{ steps.corpus_remote_config_auth.outputs.access_token }}');
      expect(loader.env?.REMOTE_CONFIG_PROJECT_ID).toBe('frontaliere-ticino');
    });
  }

  it('the generator and the reusable logic agree on the step it replaces', () => {
    const logic = YAML.parse(read('.github/workflows/translate-pending-logic.yml'));
    for (const job of ['translate', 'translate_timeout_recovery']) {
      const names = stepsOf(logic, job).map((step) => step.name ?? '');
      expect(names.some((name) => name.startsWith('Prepare Firebase credentials')), job).toBe(true);
    }
  });
});

describe('the reusable housekeeping logic works with and without the Firebase secret', () => {
  const source = read('.github/workflows/housekeeping-jobs-logic.yml');
  const workflow = YAML.parse(source);
  const steps = stepsOf(workflow, 'housekeeping');

  it('keeps the optional secret path and adds workload identity for a caller without it', () => {
    expect(workflow.on.workflow_call.secrets.FIREBASE_SERVICE_ACCOUNT_JSON.required).toBe(false);
    expect(workflow.permissions['id-token']).toBe('write');
    expect(workflow.jobs.housekeeping.env.HAS_FIREBASE_SA).toBe('${{ secrets.FIREBASE_SERVICE_ACCOUNT_JSON != \'\' }}');
    const auth = steps.find((step) => step.id === 'corpus_remote_config_auth');
    expect(auth?.if).toBe("env.HAS_FIREBASE_SA != 'true'");
    expect(auth?.uses).toBe(AUTH_ACTION);
    expect(String(auth?.with?.workload_identity_provider)).toContain(`/workloadIdentityPools/${CORPUS_POOL}/`);
    expect(auth?.with?.service_account).toBe(CORPUS_SERVICE_ACCOUNT);
    expect(auth?.with?.create_credentials_file).toBe(false);
    expect(auth?.with?.export_environment_variables).toBe(false);
  });

  it('the loader receives the federated token and still writes the service-account file when the secret is passed', () => {
    const loader = steps.find((step) => step.name === 'Load production environment');
    expect(loader?.env?.REMOTE_CONFIG_ACCESS_TOKEN).toBe('${{ steps.corpus_remote_config_auth.outputs.access_token }}');
    expect(loader?.env?.REMOTE_CONFIG_PROJECT_ID).toBe('frontaliere-ticino');
    expect(loader?.env?.FIREBASE_SERVICE_ACCOUNT_JSON).toBe('${{ secrets.FIREBASE_SERVICE_ACCOUNT_JSON }}');
    expect(loader?.run).toContain('GOOGLE_APPLICATION_CREDENTIALS');
    expect(loader?.run).toContain('node scripts/load-rc-env.mjs');
    const authIndex = steps.findIndex((step) => step.id === 'corpus_remote_config_auth');
    expect(steps.findIndex((step) => step.name === 'Load production environment')).toBeGreaterThan(authIndex);
  });
});

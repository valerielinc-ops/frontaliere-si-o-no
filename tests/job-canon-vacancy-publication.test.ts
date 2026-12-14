import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { verifyWorkerReceiptReadback } from '../scripts/ci/publish-job-canon-vacancy-proof.mjs';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');

function fixture() {
  const expected = {
    sourceRunId: '12345', sourceRunAttempt: '2', sourceCommit: 'a'.repeat(40),
    scopeSha256: 'b'.repeat(64), publicationSha256: 'c'.repeat(64),
  };
  const generation = '1797278400000';
  const receiptBody = JSON.stringify({
    kind: 'job-canon-vacancy-shard-byte-proof-v1', version: 1, generation, ...expected,
  });
  const receiptSha256 = hash(receiptBody);
  const anchorBody = JSON.stringify({
    kind: 'job-canon-vacancy-release-anchor-v1', generation, ...expected, receiptSha256,
  });
  return { expected, generation, receiptBody, receiptSha256, anchorBody };
}

function responseFor(body: string, status = 200) {
  return new Response(body, { status, headers: { 'content-type': 'application/json' } });
}

it('accepts only byte-identical Worker receipt and anchor for the exact source attempt', async () => {
  const value = fixture();
  const fetchImpl = async (input: string | URL) => responseFor(
    String(input).endsWith('/anchor.json') ? value.anchorBody : value.receiptBody,
  );

  await expect(verifyWorkerReceiptReadback({
    base: 'https://cdn.example.test', generation: value.generation, receiptSha256: value.receiptSha256,
    receiptBody: value.receiptBody, anchorBody: value.anchorBody, expected: value.expected, fetchImpl,
  })).resolves.toMatchObject({
    generation: value.generation, sourceRunId: value.expected.sourceRunId,
    sourceRunAttempt: value.expected.sourceRunAttempt, receiptSha256: value.receiptSha256,
  });

  const wrongAttempt = { ...value.expected, sourceRunAttempt: '1' };
  await expect(verifyWorkerReceiptReadback({
    base: 'https://cdn.example.test', generation: value.generation, receiptSha256: value.receiptSha256,
    receiptBody: value.receiptBody, anchorBody: value.anchorBody, expected: wrongAttempt, fetchImpl,
  })).rejects.toThrow('exact source attempt');
});

it('fails closed when either Worker-consumed proof URL is unavailable', async () => {
  const value = fixture();
  const fetchImpl = async (input: string | URL) => responseFor(
    String(input).endsWith('/anchor.json') ? value.anchorBody : '', 404,
  );

  await expect(verifyWorkerReceiptReadback({
    base: 'https://cdn.example.test', generation: value.generation, receiptSha256: value.receiptSha256,
    receiptBody: value.receiptBody, anchorBody: value.anchorBody, expected: value.expected, fetchImpl,
  })).rejects.toThrow('not readable');
});

it('requires the receipt publication outcome gate before later publish side effects', () => {
  const workflow = readFileSync('.github/workflows/post-deploy-publish.yml', 'utf8');
  const publication = workflow.indexOf('id: vacancy-proof-publication');
  const gate = workflow.indexOf('id: require-vacancy-proof-publication');
  const laterSideEffect = workflow.indexOf('- name: Sync previous-slug winners registry');
  const exactIdentityCondition = "if: success() && steps.live_identity.outputs.status == 'match' && inputs.vacancy_plan_sha256 != ''";

  expect(publication).toBeGreaterThanOrEqual(0);
  expect(gate).toBeGreaterThan(publication);
  expect(workflow.slice(publication, gate)).toContain(exactIdentityCondition);
  expect(workflow.slice(gate, laterSideEffect)).toContain(exactIdentityCondition);
  expect(workflow).toContain("VACANCY_PROOF_PUBLICATION_OUTCOME: ${{ steps.vacancy-proof-publication.outcome }}");
  expect(gate).toBeLessThan(laterSideEffect);
});

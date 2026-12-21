/**
 * Runs a router test file with the agent search `<head>` tags switched off,
 * so a test that pins the rewriter's exact selector list keeps exercising the
 * pipeline it was written for. The production default (on) is restored after
 * each test. The tags themselves are pinned by
 * tests/locale-router-agent-search-meta.test.ts.
 */
import { afterEach, beforeEach } from 'vitest';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-expect-error — plain JS Worker module, no type declarations.
import { setAgentSearchMetaForTests } from '../../infra/cloudflare-worker/locale-router.js';

export function useAgentSearchMetaOff(): void {
  beforeEach(() => setAgentSearchMetaForTests(false));
  afterEach(() => setAgentSearchMetaForTests());
}

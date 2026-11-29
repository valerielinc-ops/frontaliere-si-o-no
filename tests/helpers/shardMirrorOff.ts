/**
 * Runs a router test file with the R2 shard mirror switched off, so it
 * exercises the behaviour of the Worker without any read of
 * /edge/shard-mirror/. The production default (mirror on) is restored after
 * each test.
 */
import { afterEach, beforeEach } from 'vitest';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-expect-error — plain JS Worker module, no type declarations.
import { setShardMirrorEnabledForTests } from '../../infra/cloudflare-worker/locale-router.js';

export function useShardMirrorOff(): void {
  beforeEach(() => setShardMirrorEnabledForTests(false));
  afterEach(() => setShardMirrorEnabledForTests());
}

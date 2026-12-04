/**
 * Runs a router test file with the offline-section origin cutoff switched off,
 * so it exercises exactly the behaviour the Worker had before the cutoff
 * existed. The production default (cutoff on) is restored after each test.
 */
import { afterEach, beforeEach } from 'vitest';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-expect-error — plain JS Worker module, no type declarations.
import { setOfflineSectionOriginCutoffForTests } from '../../infra/cloudflare-worker/locale-router.js';

export function useOfflineSectionCutoffOff(): void {
  beforeEach(() => setOfflineSectionOriginCutoffForTests(false));
  afterEach(() => setOfflineSectionOriginCutoffForTests());
}

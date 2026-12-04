/**
 * Runs a router test file with the articles-API-base injection switched off,
 * so it exercises exactly the behaviour the Worker had before the injection
 * existed. The production default (injection on) is restored after each test.
 */
import { afterEach, beforeEach } from 'vitest';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-expect-error — plain JS Worker module, no type declarations.
import { setArticlesApiBaseInjectionForTests } from '../../infra/cloudflare-worker/locale-router.js';

export function useArticlesApiBaseInjectionOff(): void {
  beforeEach(() => setArticlesApiBaseInjectionForTests(false));
  afterEach(() => setArticlesApiBaseInjectionForTests());
}

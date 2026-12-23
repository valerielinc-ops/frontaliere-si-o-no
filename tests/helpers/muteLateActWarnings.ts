import { beforeEach, vi } from 'vitest';

/**
 * Drops React's «not wrapped in act» warnings in a file that asserts on the first
 * render. The views' effects answer after the last test: if the warning lands
 * while the worker closes, Vitest fails a run whose tests all passed
 * («Closing rpc while "onUserConsoleLog" was pending»). Other errors still print.
 * The spy is not restored on purpose: the late warning comes after the last test.
 */
export function muteLateActWarnings(): void {
  const print = console.error.bind(console);
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      if (!String(args[0]).includes('not wrapped in act')) print(...args);
    });
  });
}

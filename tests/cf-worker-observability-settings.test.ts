import { describe, expect, it } from 'vitest';
import { WORKER_NAME, withRedactedQueryString, workerNameFromArgs } from '../scripts/cf-worker-observability-settings.mjs';

describe('withRedactedQueryString', () => {
  it('enables redaction and preserves the settings owned by wrangler.toml', () => {
    expect(withRedactedQueryString({ enabled: true, head_sampling_rate: 0.1, redact_query_string: false })).toEqual({
      enabled: true,
      head_sampling_rate: 0.1,
      redact_query_string: true,
    });
  });
});

describe('workerNameFromArgs', () => {
  it('defaults to the locale router and takes --worker in both spellings', () => {
    expect(workerNameFromArgs([])).toBe(WORKER_NAME);
    expect(workerNameFromArgs(['--worker', 'frontaliere-agent-search'])).toBe('frontaliere-agent-search');
    expect(workerNameFromArgs(['--worker=frontaliere-agent-search'])).toBe('frontaliere-agent-search');
  });

  it('refuses a missing or path-like name instead of patching another URL', () => {
    expect(() => workerNameFromArgs(['--worker'])).toThrow(/missing/);
    expect(() => workerNameFromArgs(['--worker', '../x'])).toThrow(/invalid/);
  });
});

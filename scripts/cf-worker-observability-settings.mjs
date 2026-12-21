#!/usr/bin/env node
/**
 * Asserts `redact_query_string` on a Worker's Workers Logs: the locale router
 * by default, or the script named by `--worker <name>` (the agent search
 * Worker, whose query strings are what agents searched for).
 *
 * wrangler.toml cannot express this setting, so it lives in the Worker's
 * script settings and is re-asserted after every deploy. The other observability
 * fields are read back and preserved: wrangler.toml stays their source of truth.
 */
import { isInvokedDirectly } from './lib/is-invoked-directly.mjs';

export const WORKER_NAME = 'frontaliere-locale-router';

export function withRedactedQueryString(observability) {
  return { ...observability, redact_query_string: true };
}

async function cloudflare(path, init = {}) {
  const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${process.env.CF_ACCOUNT_ID}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${process.env.CF_API_TOKEN}`, 'Content-Type': 'application/json' },
  });
  const json = await res.json();
  if (!res.ok || json.success === false) {
    throw new Error(`Cloudflare ${path}: HTTP ${res.status} ${JSON.stringify(json.errors ?? [])}`);
  }
  return json.result;
}

/** `--worker <name>` or `--worker=<name>`; the locale router when absent. */
export function workerNameFromArgs(argv = []) {
  const i = argv.findIndex((a) => a === '--worker' || a.startsWith('--worker='));
  if (i < 0) return WORKER_NAME;
  const name = argv[i].includes('=') ? argv[i].slice('--worker='.length) : argv[i + 1];
  if (!name || !/^[a-z0-9][a-z0-9-]*$/.test(name)) throw new Error(`invalid --worker value: ${name ?? '(missing)'}`);
  return name;
}

export async function main(argv = process.argv.slice(2)) {
  if (!process.env.CF_API_TOKEN || !process.env.CF_ACCOUNT_ID) {
    throw new Error('CF_API_TOKEN / CF_ACCOUNT_ID missing');
  }
  const workerName = workerNameFromArgs(argv);
  const path = `/workers/scripts/${workerName}/script-settings`;
  const { observability } = await cloudflare(path);
  if (observability?.redact_query_string === true) {
    console.log(`${workerName}: redact_query_string already enabled`);
    return;
  }
  await cloudflare(path, {
    method: 'PATCH',
    body: JSON.stringify({ observability: withRedactedQueryString(observability) }),
  });
  console.log(`${workerName}: redact_query_string enabled`);
}

if (isInvokedDirectly(import.meta.url)) {
  main().catch((err) => {
    console.error(`::error::${err.message}`);
    process.exit(1);
  });
}

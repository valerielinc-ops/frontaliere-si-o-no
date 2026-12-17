#!/usr/bin/env node
/**
 * Put a person on the opposition list of «Chi contattare in azienda»: from then on they are never proposed and a
 * contact saved before disappears from the candidate's page (the list is applied again on every read).
 *
 *   node scripts/assisted-application/contacts-exclude.mjs --name "First Last" --company "Company SA" [--apply]
 *
 * Dry run by default. The list holds a hash of name and company only (functions/src/applicationContactsCore.js
 * exclusionKey); nothing is printed but the outcome.
 */
import { parseArgs } from 'node:util';
import { isInvokedDirectly } from '../lib/is-invoked-directly.mjs';
import { getFirestoreDb } from '../lib/firestore-admin.mjs';
import { exclusionKey } from '../../functions/src/applicationContactsCore.js';
import { excludeContact } from '../../functions/src/applicationContactsStore.js';

async function main() {
  const { values } = parseArgs({ options: { name: { type: 'string' }, company: { type: 'string' }, apply: { type: 'boolean', default: false } } });
  if (!exclusionKey(values.name, values.company)) throw new Error('give a first and last --name and a --company');
  if (!values.apply) {
    console.log('dry run: would add one person to the opposition list (use --apply)');
    return;
  }
  const result = await excludeContact({ db: await getFirestoreDb(), name: values.name, company: values.company });
  console.log(result.ok ? 'added to the opposition list' : `not added: ${result.reason}`);
}

if (isInvokedDirectly(import.meta.url)) main().catch((error) => {
  console.error('[contacts-exclude]', error instanceof Error ? error.message : 'failed');
  process.exitCode = 1;
});

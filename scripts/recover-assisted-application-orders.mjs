#!/usr/bin/env node
import { pathToFileURL } from 'node:url';
import { realpathSync } from 'node:fs';
/**
 * Owner-run recovery for paid assisted applications (1,99 €) whose customer
 * never received the concierge email — the orders paid before the email-first
 * flow shipped (2026-09-29), when the CV upload was failing with 403 and no
 * email left at all. The hourly sweep deliberately never touches orders older
 * than 72 h, so these go through this script, one explicit order at a time.
 *
 * Modes (dry-run is the default and writes nothing):
 *   node scripts/recover-assisted-application-orders.mjs
 *       → list paid orders without a delivered intro, with the email preview
 *   node scripts/recover-assisted-application-orders.mjs --order <id> --test-to <you@example.com>
 *       → send the real customer + owner emails to YOUR address ("[TEST]" subject);
 *         nothing is recorded on the order, so the real send stays possible
 *   node scripts/recover-assisted-application-orders.mjs --order <id> --apply
 *       → backfill locale/order link from Stripe, then send the recovery email to
 *         the customer and the notice to valerie@ (idempotent: a second run skips)
 *
 * Options: --variant recovery|intro (default recovery), --order may repeat.
 * Credentials: GOOGLE_APPLICATION_CREDENTIALS (Firebase service account); email
 * provider keys and STRIPE_SECRET_KEY are read from Remote Config.
 */

import { createRequire } from 'node:module';
import { getRemoteConfigValue } from '../functions/src/remoteConfigSecrets.js';
import { ASSISTED_APPLICATIONS_COLLECTION, ASSISTED_APPLICATION_ACTIVE_PAYMENT_STATUSES, isAssistedApplicationOrderActive } from '../functions/src/assistedApplicationConstants.js';
import {
  NOTIFICATION_KEYS,
  buildCustomerEmail,
  buildOwnerEmail,
  customerEmailFor,
  localeFromSiteUrl,
  resolveOrderLocale,
  sendPaidOrderNotifications,
} from '../functions/src/assistedApplicationNotifications.js';

// The same firebase-admin module the functions modules resolve. A bare
// modular imports from scripts/ pick the root copy, while
// functions/src resolves functions/node_modules when it is installed: the app
// initialised here would then not exist for getRemoteConfigValue (Stripe key,
// email provider keys) nor match the FieldValue sentinels of the order writes.
export const FUNCTIONS_ADMIN_REQUIRE = createRequire(new URL('../functions/src/', import.meta.url));
const { applicationDefault, getApps, initializeApp } = FUNCTIONS_ADMIN_REQUIRE('firebase-admin/app');
const { getFirestore } = FUNCTIONS_ADMIN_REQUIRE('firebase-admin/firestore');

export function parseArgs(argv) {
  const args = { orders: [], apply: false, testTo: '', variant: 'recovery' };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--apply') args.apply = true;
    else if (arg === '--order') args.orders.push(String(argv[++index] || ''));
    else if (arg === '--test-to') args.testTo = String(argv[++index] || '').trim();
    else if (arg === '--variant') args.variant = String(argv[++index] || '');
    else throw new Error(`unknown argument: ${arg}`);
  }
  if (!['recovery', 'intro'].includes(args.variant)) throw new Error('--variant must be recovery or intro');
  if (args.apply && args.testTo) throw new Error('--apply and --test-to are exclusive');
  if ((args.apply || args.testTo) && args.orders.length === 0) {
    throw new Error('--apply and --test-to need at least one explicit --order <id>');
  }
  if (args.testTo && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(args.testTo)) throw new Error('--test-to is not an email');
  return args;
}

/** Active (paid or card-registered) orders whose customer intro or owner notice was never delivered. */
export function needsRecovery(order) {
  if (!isAssistedApplicationOrderActive(order)) return false;
  const delivered = (key) => ['sent', 'ambiguous'].includes(order.notifications?.[key]?.status);
  return !delivered(NOTIFICATION_KEYS.customerIntro) || !delivered(NOTIFICATION_KEYS.ownerNewOrder);
}

export function maskEmail(value) {
  const [user = '', domain = ''] = String(value || '').split('@');
  return value ? `${user.slice(0, 2)}***@${domain}` : '(none)';
}

/**
 * Locale and resume link from the Stripe session the customer paid in.
 * Resolves null only when the order already stored both at checkout; every
 * other way of not knowing them throws, because the email would otherwise
 * fall back to Italian and the job-board root.
 */
export async function presentationFromStripe(order, {
  getKey = () => getRemoteConfigValue('STRIPE_SECRET_KEY'),
  fetchImpl = fetch,
} = {}) {
  if (order.orderPageUrl && order.locale) return null;
  const sessionId = String(order.stripeCheckoutSessionId || order.stripeSessionId || '');
  if (!sessionId) throw new Error('the order has no Stripe checkout session');
  const key = await getKey();
  if (!key) throw new Error('STRIPE_SECRET_KEY is empty in Remote Config');
  const response = await fetchImpl(`https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(sessionId)}`, {
    headers: { Authorization: `Bearer ${key}` },
  });
  if (!response.ok) throw new Error(`Stripe checkout session lookup returned HTTP ${response.status}`);
  const session = await response.json();
  const locale = localeFromSiteUrl(session.success_url);
  if (!locale) throw new Error('the Stripe success_url is not a frontaliereticino.ch page');
  return { locale, orderPageUrl: session.success_url };
}

/**
 * Presentation for one order, and whether to skip it. A real send (--apply)
 * never goes out when the locale and link cannot be established; a dry run or
 * --test-to still shows the fallback copy, flagged by the printed error.
 */
export async function resolvePresentation(order, { apply, lookup = presentationFromStripe } = {}) {
  try {
    return { presentation: await lookup(order), error: '', skip: false };
  } catch (error) {
    return { presentation: null, error: error instanceof Error ? error.message : String(error), skip: Boolean(apply) };
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!getApps().length) initializeApp({ credential: applicationDefault() });
  const db = getFirestore();
  const collection = db.collection(ASSISTED_APPLICATIONS_COLLECTION);

  const docs = args.orders.length > 0
    ? await Promise.all(args.orders.map((id) => collection.doc(id).get()))
    : (await collection.where('paymentStatus', 'in', [...ASSISTED_APPLICATION_ACTIVE_PAYMENT_STATUSES]).get()).docs;

  for (const snapshot of docs) {
    if (!snapshot.exists) {
      console.log(`✗ ${snapshot.id}: order not found`);
      continue;
    }
    let order = snapshot.data() || {};
    if (!needsRecovery(order)) {
      console.log(`· ${snapshot.id}: intro and owner notice already delivered, skipped`);
      continue;
    }

    const { presentation, error, skip } = await resolvePresentation(order, { apply: args.apply });
    if (error) {
      console.log(`\n✗ ${snapshot.id}: locale backfill from Stripe failed (${error})${skip ? ' — skipped, nothing sent' : ' — the preview below uses the Italian fallback'}`);
    }
    if (skip) continue;
    if (presentation) order = { ...order, ...presentation };
    const customer = buildCustomerEmail(args.variant, order, snapshot.id);
    const owner = buildOwnerEmail('new_order', order, snapshot.id, { customerKey: args.variant });
    console.log(`\n▶ ${snapshot.id} · ${order.jobTitle} — ${order.companyName}`);
    console.log(`  paid ${order.paidAt?.toDate?.().toISOString?.() || '?'} · status ${order.submissionStatus} · CV ${order.cvStorageKey ? 'yes' : 'no'}`);
    console.log(`  customer ${maskEmail(customerEmailFor(order))} · locale ${resolveOrderLocale(order)}${presentation ? ' (from Stripe success_url)' : ''}`);
    console.log(`  → customer subject: ${customer.subject}`);
    console.log(`  → owner subject:    ${owner.subject}`);

    if (!args.apply && !args.testTo) {
      console.log(`\n${customer.text.split('\n').map((line) => `    ${line}`).join('\n')}`);
      continue;
    }

    if (args.apply && presentation) {
      await snapshot.ref.set(presentation, { merge: true });
      console.log(`  backfilled locale=${presentation.locale} and the order link`);
    }
    const results = await sendPaidOrderNotifications(db, snapshot.id, {
      variant: args.variant,
      recipientOverride: args.testTo,
      orderPatch: presentation,
    });
    for (const result of results) {
      console.log(`  ${result.ok ? '✓' : '✗'} ${result.key}: ${result.ok ? `sent to ${args.testTo ? result.to : maskEmail(result.to)} via ${result.provider || '?'}` : result.reason}`);
    }
  }
  if (!args.apply && !args.testTo) console.log('\nDry run: nothing sent or written. Use --order <id> --test-to <email>, then --apply.');
}

if ((() => { try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; } })()) {
  main().then(() => process.exit(0), (error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}

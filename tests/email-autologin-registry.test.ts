/**
 * Every email the platform sends either signs its reader in from the links or
 * says why not. A new sending file that is not registered here fails CI.
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import YAML from 'yaml';
import { importSpecifiers } from '../scripts/ci/check-dependency-free-import-closure.mjs';
import { stripSourceComments } from '../scripts/lib/source-comments.mjs';
import { buildAlertEmail } from '../scripts/send-job-alerts.mjs';
import { personalizeHtmlWithToken } from '../scripts/send-newsletter.mjs';
import { buildNewsletter } from '../services/newsletter-template.mjs';
import { buildConciergeNewJobsEmail } from '../functions/src/applicationConciergeLifecycleEmails.js';
import { buildConciergePaidEmail } from '../functions/src/applicationConciergeNotifications.js';
import { generateAutologinCode, isOwnRewritableHref } from '../functions/src/lib/newsletterUrls.js';

const ROOT = path.resolve(__dirname, '..');
const SLOW = 120_000;
const NEXT = 'da fare: consegna B';
const excluded = (reason: string) => `esclusa: ${reason}`;
const PASSES_SENDER_ON = excluded('passa solo il mittente a un modulo registrato qui');

/** `autologin` | `esclusa: <motivo>` | `da fare: consegna B`, one per sending file. */
const SENDING_FILES: Record<string, string> = {
  'scripts/send-job-alerts.mjs': 'autologin',
  'scripts/send-newsletter.mjs': 'autologin',
  'functions/src/applicationConciergeLifecycle.js': 'autologin',
  'functions/src/applicationConciergeNotifications.js': 'autologin',
  'functions/src/applicationConciergePaymentReminders.js': 'autologin',
  'functions/src/assistedApplicationNotifications.js': 'autologin',

  // Job cards already carry the code; the primary button can still leave the perimeter.
  'functions/src/newsletterWelcomeEmail.js': NEXT,
  'scripts/send-company-alerts.mjs': NEXT,
  'functions/src/assistedApplicationAutomationEffects.js': NEXT,
  'functions/src/assistedApplicationInterviewPrep.js': NEXT,
  'functions/src/candidateProposalEmail.js': NEXT,
  'scripts/blast-publisher-ads.mjs': NEXT,
  'scripts/newsletter-sunset.mjs': NEXT,
  'scripts/newsletter-winback-campaign.mjs': NEXT,
  'scripts/send-application-intent-reminders.mjs': NEXT,
  'scripts/send-onboarding-drip.mjs': NEXT,
  'scripts/send-saved-jobs-digest.mjs': NEXT,

  'functions/src/newsletterConfirmationEmail.js': excluded('precede il consenso e il link di conferma fa già accesso'),
  'scripts/newsletter-confirmation-followups.mjs': excluded('precede il consenso e il link di conferma fa già accesso'),
  'functions/src/assistedApplicationFollowupSweep.js': excluded('bozza con token di revisione; il follow-up va al datore'),
  'functions/src/assistedApplicationInbound.js': excluded('risposta del datore inoltrata: il replyTo è il datore'),
  'functions/src/assistedApplicationUnpaidWithdrawal.js': excluded('destinatario datore'),
  'scripts/assisted-application/lib/submit.mjs': excluded('invio della candidatura al datore'),
  'functions/src/publisherApplicationsCore.js': excluded('candidatura inoltrata al datore'),
  'functions/src/publisherRenewalCore.js': excluded('destinatario datore'),
  'functions/src/stripePublisherCore.js': excluded('destinatario datore'),
  'scripts/send-cold-emails.mjs': excluded('contatto a freddo verso datori'),
  'functions/src/consultingCore.js': excluded('la pagina usa session_id, non serve un account'),
  'functions/src/sendCalculatorReport.js': excluded('nessun link nel corpo'),
  'scripts/monitor-gsc-job-indexation.mjs': excluded('email interna'),
  'scripts/notify-journalist-article-live.mjs': excluded('email interna allo staff'),
  'scripts/send-daily-brief.mjs': excluded('invio bloccato dal proprietario'),
  'scripts/preview-welcome-email.mjs': excluded('strumento di prova'),
  'scripts/ci/maileroo-email-testing.mjs': excluded('strumento di prova del provider'),
  'functions/index.js': excluded('email ai datori; altrove passa solo il mittente ai moduli qui sopra'),
  'functions/src/assistedApplicationAdminCore.js': PASSES_SENDER_ON,
  'functions/src/assistedApplicationAutomationAdmin.js': PASSES_SENDER_ON,
  'functions/src/assistedApplicationReview.js': PASSES_SENDER_ON,
  'scripts/assisted-application/agent.mjs': PASSES_SENDER_ON,
};

/** The transport itself: it delivers what the files above compose. */
const TRANSPORT = new Set(['functions/src/emailCascade.js', 'scripts/lib/email-cascade.mjs']);
const SENDS = /\b(sendEmailCascade|sendCascade|sendAssistedApplicationCascade|sendOrderNotification)\b/;
const PROVIDER_SEND = /smtp\.maileroo\.com|api\.resend\.com\/emails|api\.mailgun\.net\/v3\/[^'"`]*messages|send\.api\.mailtrap\.io|api\.mailjet\.com\/v3(\.1)?\/send/;

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((entry) => {
    const rel = `${dir}/${entry.name}`;
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : sourceFiles(rel);
    return /\.(m?js|cjs|ts)$/.test(entry.name) ? [rel] : [];
  });
}

const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function sends(rel: string): boolean {
  const source = read(rel);
  if (!SENDS.test(source) && !PROVIDER_SEND.test(source)) return false;
  const code = stripSourceComments(source);
  return SENDS.test(code) || PROVIDER_SEND.test(code);
}

describe('email autologin registry', () => {
  it('lists every file that sends email, and nothing else', () => {
    const found = [...sourceFiles('scripts'), ...sourceFiles('services'), ...sourceFiles('functions/src'), 'functions/index.js']
      .filter((rel) => !TRANSPORT.has(rel) && sends(rel))
      .sort();
    expect(found).toEqual(Object.keys(SENDING_FILES).sort());
  }, SLOW);

  it('gives each file one of the three verdicts, with a reason when excluded', () => {
    for (const [file, verdict] of Object.entries(SENDING_FILES)) {
      expect(verdict, file).toMatch(/^(autologin|da fare: consegna B|esclusa: \S.{8,})$/);
    }
  });
});

// ── Senders that mint must load the code policy ─────────────────────────────

const MINTERS = 'generateAutologinCode|makeAuthenticatedUrl|makeAuthenticatedActionUrl|wrapAuthenticatedHrefs|mintAutologinCode';
const IMPORTS_MINTER = new RegExp(`(?:import|const)\\s*\\{[^}]*\\b(?:${MINTERS})\\b[^}]*\\}`);
const MINTER_DEFINITIONS = new Set([
  'functions/src/lib/autologinCode.js',
  'functions/src/lib/newsletterUrls.js',
  'services/newsletterUrls.mjs',
]);
const POLICY_KEYS = ['NEWSLETTER_AC_SCHEME', 'NEWSLETTER_AC_TTL_DAYS', 'NEWSLETTER_AC_LEGACY_SUNSET'];

function resolveImport(from: string, specifier: string): string | null {
  if (!specifier.startsWith('.')) return null;
  const base = path.posix.join(path.posix.dirname(from), specifier);
  for (const candidate of [base, `${base}.mjs`, `${base}.js`, `${base}.ts`]) {
    try {
      if (fs.statSync(path.join(ROOT, candidate)).isFile()) return candidate;
    } catch { /* next */ }
  }
  return null;
}

const importCache = new Map<string, string[]>();
function importsOf(rel: string): string[] {
  let cached = importCache.get(rel);
  if (!cached) {
    cached = /\.(m?js|ts)$/.test(rel)
      ? (importSpecifiers(read(rel)) as string[]).map((spec) => resolveImport(rel, spec)).filter((t): t is string => Boolean(t))
      : [];
    importCache.set(rel, cached);
  }
  return cached;
}

const mintCache = new Map<string, boolean>();
function importsMinter(rel: string): boolean {
  let cached = mintCache.get(rel);
  if (cached === undefined) {
    cached = !MINTER_DEFINITIONS.has(rel) && IMPORTS_MINTER.test(stripSourceComments(read(rel)));
    mintCache.set(rel, cached);
  }
  return cached;
}

function reachesMinter(entry: string): boolean {
  const seen = new Set<string>();
  const queue = [entry];
  while (queue.length) {
    const rel = queue.pop()!;
    if (seen.has(rel) || !fs.existsSync(path.join(ROOT, rel))) continue;
    seen.add(rel);
    if (importsMinter(rel)) return true;
    queue.push(...importsOf(rel));
  }
  return false;
}

it('a workflow that mints autologin codes loads the code policy from Remote Config', () => {
  const dir = '.github/workflows';
  const checked: string[] = [];
  const missing: string[] = [];
  for (const name of fs.readdirSync(path.join(ROOT, dir))) {
    const text = read(`${dir}/${name}`);
    if (!text.includes('--only-env=')) continue;
    const doc = YAML.parse(text, { logLevel: 'silent' }) as any;
    for (const [jobId, job] of Object.entries<any>(doc?.jobs || {})) {
      const runs = (job.steps || []).map((step: any) => String(step?.run || '')).join('\n');
      const listed = [...runs.matchAll(/--only-env=(\S+)/g)].flatMap((m) => m[1].split(','));
      if (!listed.length) continue;
      const entries = [...runs.matchAll(/\bnode\s+(?:--\S+\s+)*((?:scripts|services)\/[\w./-]+\.m?js)/g)].map((m) => m[1]);
      if (!entries.some(reachesMinter)) continue;
      checked.push(name);
      for (const key of POLICY_KEYS) if (!listed.includes(key)) missing.push(`${name}:${jobId} ${key}`);
    }
  }
  expect(checked).toEqual(expect.arrayContaining(['send-job-alerts.yml', 'send-newsletter.yml', 'send-company-alerts.yml']));
  expect(missing).toEqual([]);
}, SLOW);

// ── The rendered emails ─────────────────────────────────────────────────────

const EMAIL = 'reader@example.com';
const SITE = 'https://frontaliereticino.ch';
const JOB_PATH = '/cerca-lavoro-ticino/infermiere-di-reparto-medicina-interna-ospedale-regionale-lugano/';

const hrefsOf = (html: string) => [...html.matchAll(/<a\b[^>]*?href="([^"]+)"/g)]
  .map((m) => m[1].replace(/&amp;/g, '&'))
  .filter((href) => href.startsWith('http'))
  .map((href) => new URL(href));

const job = {
  title: 'Infermiere di reparto',
  company: 'Ospedale Regionale',
  location: 'Lugano',
  slug: 'infermiere-di-reparto-medicina-interna-ospedale-regionale-lugano',
  slugByLocale: {},
  titleByLocale: {},
  url: `${SITE}${JOB_PATH}`,
  firstSeenAt: new Date().toISOString(),
};

function expectSignedEmail(html: string, mustSign: RegExp[]) {
  const links = hrefsOf(html);
  for (const pattern of mustSign) {
    const matching = links.filter((url) => url.host === 'frontaliereticino.ch' && pattern.test(url.pathname));
    expect(matching.length, `${pattern} is linked`).toBeGreaterThan(0);
    for (const url of matching) expect(url.searchParams.get('ac'), url.pathname).toBeTruthy();
  }
  for (const url of links) {
    expect(url.toString().length, url.pathname).toBeLessThanOrEqual(1000);
    if (!isOwnRewritableHref(url.toString())) {
      expect(url.searchParams.has('ac'), url.host).toBe(false);
      expect(url.searchParams.has('ne'), url.host).toBe(false);
    }
  }
}

describe('autologin emails, built with fake data', () => {
  beforeEach(() => {
    vi.stubEnv('NEWSLETTER_SECRET', 'registry-test-secret');
    vi.stubEnv('NEWSLETTER_AC_SCHEME', 'v1');
  });
  afterEach(() => { vi.unstubAllEnvs(); });

  const alert = (locale: string) => ({ id: 'alert-1', email: EMAIL, locale, keywords: ['infermiere'], locations: ['Lugano'], sectors: [] });

  it.each(['it', 'en', 'de', 'fr'])('job alert (%s): cards, main button and preferences carry a v1 code', (locale) => {
    const { html } = buildAlertEmail(alert(locale), [job], true);
    expectSignedEmail(html, [
      /infermiere-di-reparto/,
      /\/(cerca-lavoro-svizzera|find-jobs-switzerland|jobs-in-schweiz|trouver-emploi-suisse)\/$/,
    ]);
    const signed = hrefsOf(html).filter((url) => url.searchParams.has('ac'));
    expect(signed.every((url) => url.searchParams.get('ac')!.startsWith('a1.'))).toBe(true);
  });

  it('job alert with autologin turned off carries neither code nor address', () => {
    const { html } = buildAlertEmail(alert('it'), [job], false);
    for (const url of hrefsOf(html)) {
      expect(url.searchParams.has('ac')).toBe(false);
      expect(url.searchParams.has('ne')).toBe(false);
    }
  });

  it('weekly newsletter: job cards and the all-jobs button carry the code', () => {
    const built = buildNewsletter({
      locale: 'it',
      jobs: [job],
      matchedJobs: [job],
      unsubscribeUrl: `${SITE}/?action=unsubscribe`,
      preferencesUrl: `${SITE}/preferenze-newsletter/?email=reader%40example.com`,
      exchangeRate: { rate: 1 },
    } as any);
    const html = personalizeHtmlWithToken(EMAIL, built, generateAutologinCode(EMAIL), {
      jobs: [job], surfaceId: 'newsletter_weekly', deliveryId: 'delivery-1', variant: 'control', newsletterId: 'weekly_test',
    });
    expectSignedEmail(html, [/infermiere-di-reparto/, /^\/cerca-lavoro-svizzera\/?$/]);
    for (const url of hrefsOf(html).filter((u) => /^\/(calcola-stipendio|compara-servizi)|^\/$/.test(u.pathname))) {
      if (!url.searchParams.has('action')) expect(url.searchParams.has('ac'), url.pathname).toBe(false);
    }
  });

  it('concierge emails: the button and the job cards open the service signed in', () => {
    const autologin = { email: EMAIL, autologinCode: generateAutologinCode(EMAIL) };
    const service = { locale: 'it', amountTotal: 3999 };
    const proposals = [{ jobTitle: 'Infermiere', companyName: 'Ospedale Regionale', location: 'Lugano' }];
    for (const built of [
      buildConciergeNewJobsEmail(service, 'service-test', proposals, { autologin }),
      buildConciergePaidEmail(service, 'service-test', { autologin }),
    ]) {
      expectSignedEmail(built.html, [/^\/automatizza-ricerca-lavoro-svizzera\/$/]);
    }
  });
});

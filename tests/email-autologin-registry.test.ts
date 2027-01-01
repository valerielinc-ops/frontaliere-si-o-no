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
import { buildDigestItem } from '../scripts/send-saved-jobs-digest.mjs';
import { buildBlastEmail } from '../services/publisherBlastEmail.mjs';
import { buildCompanyAlertEmail } from '../services/companyAlertEmail.mjs';
import { buildDormantWinbackStage1Email } from '../services/dormantWinbackStage1Email.mjs';
import { buildWinbackEmail } from '../services/winbackEmail.mjs';
import { buildCandidateAutomationEmail } from '../functions/src/assistedApplicationAutomationEmails.js';
import { buildAuthenticatedJobUrl, buildCustomerEmail } from '../functions/src/assistedApplicationNotifications.js';
import { personalizeHtmlWithToken } from '../scripts/send-newsletter.mjs';
import { buildNewsletter } from '../services/newsletter-template.mjs';
import { buildConciergeNewJobsEmail } from '../functions/src/applicationConciergeLifecycleEmails.js';
import { buildConciergePaidEmail } from '../functions/src/applicationConciergeNotifications.js';
import { generateAutologinCode, isOwnRewritableHref } from '../functions/src/lib/newsletterUrls.js';

const ROOT = path.resolve(__dirname, '..');
const SLOW = 120_000;
const excluded = (reason: string) => `esclusa: ${reason}`;
const PASSES_SENDER_ON = excluded('passa solo il mittente a un modulo registrato qui');

/** `autologin` | `esclusa: <motivo>`, one per sending file. */
const SENDING_FILES: Record<string, string> = {
  'scripts/send-job-alerts.mjs': 'autologin',
  'scripts/send-newsletter.mjs': 'autologin',
  'functions/src/applicationConciergeLifecycle.js': 'autologin',
  'functions/src/applicationConciergeNotifications.js': 'autologin',
  'functions/src/applicationConciergePaymentReminders.js': 'autologin',
  'functions/src/assistedApplicationNotifications.js': 'autologin',

  'functions/src/newsletterWelcomeEmail.js': 'autologin',
  'scripts/send-company-alerts.mjs': 'autologin',
  'functions/src/assistedApplicationAutomationEffects.js': 'autologin',
  'functions/src/assistedApplicationInterviewPrep.js': 'autologin',
  'functions/src/candidateProposalEmail.js': 'autologin',
  'scripts/blast-publisher-ads.mjs': 'autologin',
  'scripts/newsletter-sunset.mjs': 'autologin',
  'scripts/newsletter-winback-campaign.mjs': 'autologin',
  'scripts/send-application-intent-reminders.mjs': 'autologin',
  'scripts/send-onboarding-drip.mjs': 'autologin',
  'scripts/send-saved-jobs-digest.mjs': 'autologin',
  'functions/src/assistedApplicationFollowupSweep.js': 'autologin',

  'functions/src/newsletterConfirmationEmail.js': excluded('precede il consenso e il link di conferma fa già accesso'),
  'scripts/newsletter-confirmation-followups.mjs': excluded('precede il consenso e il link di conferma fa già accesso'),
  'functions/src/assistedApplicationInbound.js': excluded('risposta del datore inoltrata: il replyTo è il datore'),
  'functions/src/assistedApplicationUnpaidWithdrawal.js': excluded('destinatario datore'),
  'scripts/assisted-application/lib/submit.mjs': excluded('invio della candidatura al datore'),
  'functions/src/publisherApplicationsCore.js': excluded('candidatura inoltrata al datore'),
  'functions/src/publisherRenewalCore.js': excluded('destinatario datore'),
  'functions/src/stripePublisherCore.js': excluded('destinatario datore'),
  'scripts/send-cold-emails.mjs': excluded('contatto a freddo verso datori'),
  'functions/src/consultingCore.js': excluded('la pagina usa session_id, non serve un account'),
  'functions/src/contactSubmissionsCore.js': excluded('messaggio di un visitatore alla redazione'),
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

  it('gives each file one of the two verdicts, with a reason when excluded', () => {
    for (const [file, verdict] of Object.entries(SENDING_FILES)) {
      expect(verdict, file).toMatch(/^(autologin|esclusa: \S.{8,})$/);
    }
  });
});

// ── Senders that mint must load the code policy ─────────────────────────────

const MINTERS = 'generateAutologinCode|makeAuthenticatedUrl|makeAuthenticatedActionUrl|wrapAuthenticatedHrefs|signAutologinHrefs|signAutologinTextLinks|mintAutologinCode';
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

// ── The senders signed by delivery S6-B ─────────────────────────────────────

const codeOf = (url: URL) => url.searchParams.get('ac');
const linksTo = (html: string, pattern: RegExp) => hrefsOf(html)
  .filter((url) => url.host === 'frontaliereticino.ch' && pattern.test(url.pathname));
const CONCIERGE = /^\/automatizza-ricerca-lavoro-svizzera\/$/;
const PREFS = /^\/preferenze-newsletter\/?$/;
const textLinks = (text: string) => [...text.matchAll(/https:\/\/frontaliereticino\.ch[^\s()<>]*/g)]
  .map((m) => new URL(m[0]));

function expectNoCodeOnUnsubscribe(html: string) {
  for (const url of hrefsOf(html)) {
    const unsubscribes = /disiscri/i.test(url.pathname) || url.searchParams.get('action') === 'unsubscribe';
    if (unsubscribes) expect(url.searchParams.has('ac'), url.pathname).toBe(false);
  }
}

describe('autologin emails of the remaining senders, built with fake data', () => {
  beforeEach(() => {
    vi.stubEnv('NEWSLETTER_SECRET', 'registry-test-secret');
    vi.stubEnv('NEWSLETTER_AC_SCHEME', 'v1');
  });
  afterEach(() => { vi.unstubAllEnvs(); });

  it.each(['it', 'en', 'de', 'fr'])('job alert (%s): the concierge block opens signed in', (locale) => {
    const { html } = buildAlertEmail({ id: 'alert-1', email: EMAIL, locale, keywords: ['infermiere'], locations: ['Lugano'], sectors: [] }, [job], true);
    const links = linksTo(html, /(automatizza-ricerca|automate-job-search|arbeitssuche-schweiz|automatiser-recherche)/);
    expect(links.length).toBeGreaterThan(0);
    for (const url of links) expect(codeOf(url)).toMatch(/^a1\./);
    expectNoCodeOnUnsubscribe(html);
  });

  it('win-back, both stages: preferences and concierge are signed; articles and unsubscribe are not', () => {
    const stage1 = buildDormantWinbackStage1Email({ email: EMAIL, locale: 'it', articles: [{ title: 'Articolo', url: '/articoli-frontaliere/uno/' }] });
    const stage2 = buildWinbackEmail({ email: EMAIL, locale: 'it' });
    for (const built of [stage1, stage2]) {
      expectSignedEmail(built.html, [PREFS, CONCIERGE]);
      expectNoCodeOnUnsubscribe(built.html);
      expect(textLinks(built.text).filter((url) => PREFS.test(url.pathname)).map(codeOf)).toEqual([expect.stringMatching(/^a1\./)]);
    }
    expect(linksTo(stage1.html, /^\/articoli-frontaliere\//).map(codeOf)).toEqual([null]);
  });

  it('win-back with autologin off keeps only the code the resubscribe button needs', () => {
    const built = buildWinbackEmail({ email: EMAIL, locale: 'it', autologin: false });
    const signed = hrefsOf(built.html).filter((url) => codeOf(url));
    expect(signed.map((url) => url.searchParams.get('action'))).toEqual(['resubscribe']);
    const stage1 = buildDormantWinbackStage1Email({ email: EMAIL, locale: 'it', articles: [], autologin: false });
    expect(hrefsOf(stage1.html).filter((url) => codeOf(url))).toEqual([]);
  });

  const blast = (autologin?: boolean) => buildBlastEmail({
    ad: { title: 'Cuoco', company: { name: 'Ristorante Prova' } },
    recipientEmail: EMAIL,
    locale: 'it',
    adUrl: `${SITE}/lavoro/cuoco-lugano-ristorante-prova/?utm_source=newsletter`,
    unsubscribeUrl: `${SITE}/?action=unsubscribe&email=reader%40example.com`,
    preferencesUrl: `${SITE}/preferenze-newsletter/?email=reader%40example.com`,
    locationLabel: 'Lugano',
    ...(autologin === undefined ? {} : { autologin }),
  }).html;

  it('sponsored blast: the ad button, preferences and concierge are signed', () => {
    const html = blast();
    expectSignedEmail(html, [/^\/lavoro\/cuoco/, PREFS, CONCIERGE]);
    expectNoCodeOnUnsubscribe(html);
  });

  it('sponsored blast to the owner or to a reader with autologin off carries no code', () => {
    expect(hrefsOf(blast(false)).filter((url) => codeOf(url) || url.searchParams.has('ne'))).toEqual([]);
  });

  const digest = (autologin?: boolean) => buildDigestItem({
    uid: 'uid-test',
    email: EMAIL,
    locale: 'it',
    savedEntries: [{ id: 'job-1', title: job.title, company: job.company, location: job.location, url: job.url }],
    applicationIntentEntries: [],
    recommendations: [],
    campaignId: 'saved-jobs-digest-2026-12-23',
    ...(autologin === undefined ? {} : { autologin }),
  }).item.payload;

  it('saved-jobs digest: cards, «manage» and concierge are signed and attributed', () => {
    const { html, text } = digest();
    expectSignedEmail(html, [/infermiere-di-reparto/, /^\/profilo\/$/, CONCIERGE]);
    expectNoCodeOnUnsubscribe(html);
    for (const url of linksTo(html, /infermiere-di-reparto|^\/profilo\/$/)) {
      expect(url.searchParams.get('utm_source')).toBe('saved_jobs_digest');
    }
    expect(textLinks(text).filter((url) => url.pathname === '/profilo/').every((url) => codeOf(url))).toBe(true);
  });

  it('saved-jobs digest with autologin off keeps the attribution and mints nothing', () => {
    const { html } = digest(false);
    expect(hrefsOf(html).filter((url) => codeOf(url))).toEqual([]);
    expect(linksTo(html, /^\/profilo\/$/)[0].searchParams.get('utm_source')).toBe('saved_jobs_digest');
  });

  it('company alert: only the big button of the single-employer form uses the declared wrapper', () => {
    const wrapPrimaryUrl = (url: string) => `${url}${url.includes('?') ? '&' : '?'}ac=primary`;
    const section = (n: number) => ({ alertId: `a${n}`, companyName: `Azienda ${n}`, companySlug: `azienda-${n}`, jobs: [job], unsubscribeUrl: `${SITE}/disiscrivi-alert/?n=${n}` });
    const build = (count: number) => buildCompanyAlertEmail({
      sections: [section(1), section(2)].slice(0, count),
      email: EMAIL, locale: 'it', manageUrl: `${SITE}/aziende-seguite/`, unsubscribeAllUrl: `${SITE}/disiscrivi-alert/?all=1`,
      wrapPrimaryUrl,
    });
    const mono = build(1);
    expect(hrefsOf(mono.html).filter((url) => codeOf(url) === 'primary')).toHaveLength(1);
    expect(mono.text).toContain('ac=primary');
    expect(build(2).html).not.toContain('ac=primary');
    const sender = read('scripts/send-company-alerts.mjs');
    expect(sender).toMatch(/const wrapPrimaryUrl = [\s\S]{0,300}sessionGated:/);
    expect(sender).toMatch(/signAutologinHrefs\(built\.html, recipient, signing\)/);
  });

  const autologin = () => ({ email: EMAIL, autologinCode: generateAutologinCode(EMAIL) as string });
  const order = (jobUrl: string, extra: Record<string, unknown> = {}) => ({
    orderId: 'order-1', jobTitle: job.title, companyName: job.company, jobUrl, locale: 'it',
    paymentStatus: 'paid', submissionStatus: 'awaiting_upload', amountTotal: 399, currency: 'eur',
    customerEmail: EMAIL, ...extra,
  });

  it.each([
    ['our job page', `${SITE}${JOB_PATH}`, true],
    ['a publisher ad', `${SITE}/lavoro/cuoco-lugano/`, true],
    ['an external ad', 'https://jobs.example.ch/infermiere', false],
    ['a redirect of ours', `${SITE}/go/partner`, false],
    ['a look-alike host', `https://frontaliereticino.ch.example.com${JOB_PATH}`, false],
    ['plain http', `http://frontaliereticino.ch${JOB_PATH}`, false],
  ])('assisted application: the job link of %s', (_name, jobUrl, signed) => {
    expect(new URL(buildAuthenticatedJobUrl(jobUrl, autologin())).searchParams.has('ac')).toBe(signed);
    expect(buildAuthenticatedJobUrl(jobUrl, null)).toBe(jobUrl);
  });

  it('assisted application order and review emails sign the ad card, not the token review link', () => {
    const customer = buildCustomerEmail('intro', order(`${SITE}${JOB_PATH}`), 'order-1', { autologin: autologin() });
    expectSignedEmail(customer.html, [/infermiere-di-reparto/]);
    expect(textLinks(customer.text).filter((url) => url.pathname === JOB_PATH).map(codeOf)).toEqual([expect.stringMatching(/^a1\./)]);

    const reviewUrl = `${SITE}/cerca-lavoro-ticino/?assisted_application_review=token`;
    const review = buildCandidateAutomationEmail('candidate_review', {
      locale: 'it', name: 'Maria', job: job.title, company: job.company, orderId: 'order-1',
      jobUrl: `${SITE}${JOB_PATH}`, reviewUrl, deadlineAt: Date.now() + 3_600_000, autologin: autologin(),
    });
    expect(linksTo(review.html, /infermiere-di-reparto/).every((url) => codeOf(url))).toBe(true);
    expect(review.html).toContain(`href="${reviewUrl}"`);
  });

  it('«paga dopo» on a closed ad: the order button signs in', () => {
    const closed = (auto: ReturnType<typeof autologin> | null) => buildCandidateAutomationEmail('candidate_posting_closed', {
      locale: 'it', job: job.title, company: job.company, orderId: 'order-1', payLater: true, price: '3,99 €', autologin: auto,
    });
    const button = (html: string) => hrefsOf(html).find((url) => url.searchParams.has('assisted_application_order_id'))!;
    expect(codeOf(button(closed(autologin()).html))).toMatch(/^a1\./);
    expect(codeOf(button(closed(null).html))).toBeNull();
  });
});

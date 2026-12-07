#!/usr/bin/env node
/**
 * job-gate-experiment-readout.mjs — lettura dei risultati del test A/B del
 * job gate (`jobgate-v7`, id in scripts/experiments/jobgate-plan.mjs) e baseline pre-test. SOLA LETTURA su GA4 Data API,
 * Firestore e Remote Config: nessuna scrittura, nessun publish.
 *
 * Uso:
 *   node scripts/analytics/job-gate-experiment-readout.mjs [--since 2026-09-26] \
 *     [--until 2026-12-20] [--experiment jobgate-v7] [--control control] \
 *     [--weights '{"control":50,"challenger":50}'] [--json out.json] [--md out.md]
 *   node scripts/analytics/job-gate-experiment-readout.mjs --baseline --days 14 [--json out.json]
 *   [--include-bots]  disattiva l'esclusione del traffico automatico (confronto)
 *
 * Per jobgate-v7 `--since` deriva dal marker server-only di Remote Config:
 * il giorno dopo il lancio, così il giorno della pubblicazione (traffico a
 * metà) resta fuori. Una data esplicita precedente al marker viene rifiutata.
 * Per un round chiuso (es. `jobgate-v3`, analisi dal 2026-09-26) passa
 * `--experiment` e `--since` a mano.
 *
 * Fonti:
 *  - GA4: `experiment_assigned` (persone per braccio → SRM), `job_auth_funnel`
 *    per `customEvent:step` × `customEvent:variant`, `newsletter` subscribe
 *    (segnale secondario). "Persone" = totalUsers.
 *  - Firestore `newsletter_subscribers`: nuovi iscritti con
 *    `variant = <experiment>:<braccio>` (esperimento) oppure `source_cta` del
 *    job gate (baseline). Si leggono solo i campi di stato/tempo (`select`),
 *    mai l'email.
 *  - Pesi: `--weights`, altrimenti env/RC della versione richiesta.
 *  - Traffico automatico (GA4_EXCLUDED_TRAFFIC in experiment-stats.mjs):
 *    escluso da ogni query GA4 e contato a parte per firma e braccio, così il
 *    report dice quante persone ha tolto. Non entra nel numeratore Firestore:
 *    quei robot non si iscrivono.
 *
 * I bracci NON sono hard-coded: si scoprono dai dati (GA4 + Firestore + pesi).
 * Tutta la statistica è in scripts/lib/experiment-stats.mjs (pura, testata).
 */
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

import {
  GA4_READONLY_SCOPE,
  getServiceAccountToken,
  runGa4Report,
} from '../lib/ga4-service-account.mjs';
import { GA4_REPORT_TIMEZONE } from '../lib/ga4-report-timezone.mjs';
import { resolveJobGateReadoutWindow } from '../lib/jobgate-readout-window.mjs';
import {
  GA4_EXCLUDED_TRAFFIC,
  aggregateSubscribers,
  attributionCoverage,
  armFromVariantTag,
  buildBaseline,
  buildExperimentReadout,
  classifySubscriber,
  funnelUsersByArm,
  ga4And,
  ga4ExcludeTraffic,
  ga4Exact,
  ga4OnlyTraffic,
  parseArmWeights,
  parseGa4Rows,
  renderBaselineMarkdown,
  renderExperimentMarkdown,
  sumGa4Metric,
} from '../lib/experiment-stats.mjs';
import { JOBGATE_RC_KEYS, JOBGATE_STARTED_AT_KEY } from '../../services/jobGateExperimentCore.mjs';
import { JOBGATE_PLAN } from '../experiments/jobgate-plan.mjs';

const JOB_GATE_CTAS = [
  'job_board_email_unlock',
  'job_board_social_unlock',
  'job_expired_email_unlock',
  'job_orphan_email_unlock',
  'job_bridge_email_unlock',
];
const SUBSCRIBER_FIELDS = [
  'variant', 'status', 'isActive', 'active',
  'confirmed_at', 'confirmedAt',
  'created_at', 'createdAt', 'subscribed_at', 'subscribedAt',
  'consent_given_at', 'consent_ip_recorded_at',
  'source_cta', 'source_channel',
];
const DAY_MS = 24 * 60 * 60 * 1000;

// ── Argomenti ────────────────────────────────────────────────

const { values: args } = parseArgs({
  options: {
    since: { type: 'string' },
    until: { type: 'string' },
    days: { type: 'string' },
    experiment: { type: 'string', default: JOBGATE_PLAN.experimentId },
    control: { type: 'string' },
    weights: { type: 'string' },
    json: { type: 'string' },
    md: { type: 'string' },
    baseline: { type: 'boolean', default: false },
    'include-bots': { type: 'boolean', default: false },
    mde: { type: 'string', default: '0.2' },
    help: { type: 'boolean', short: 'h', default: false },
  },
  strict: true,
});

if (args.help) {
  console.log(fs.readFileSync(new URL(import.meta.url), 'utf8').split('\n').slice(2, 20).join('\n'));
  process.exit(0);
}

function fail(msg) {
  console.error(`❌ ${msg}`);
  process.exit(2);
}

function hasFirebaseCredentials() {
  return Boolean(process.env.GOOGLE_APPLICATION_CREDENTIALS || process.env.FIREBASE_SERVICE_ACCOUNT_JSON);
}

async function readExperimentStartDate() {
  const { getRemoteConfig, fetchRcTemplate } = await import('../lib/remote-config-admin.mjs');
  const template = await fetchRcTemplate(await getRemoteConfig());
  const startedAt = String(template.parameters?.[JOBGATE_STARTED_AT_KEY]?.defaultValue?.value ?? '').trim();
  const parsed = new Date(`${startedAt}T00:00:00.000Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startedAt)
    || !Number.isFinite(parsed.getTime())
    || parsed.toISOString().slice(0, 10) !== startedAt) {
    throw new Error(`${JOBGATE_STARTED_AT_KEY} missing or invalid; refusing to guess the jobgate-v7 analysis window.`);
  }
  return { startedAt, template };
}

function resolveWindow(experimentStart = null) {
  try {
    return resolveJobGateReadoutWindow(args, {
      experimentStart,
      defaultSince: !args.baseline && args.experiment === JOBGATE_PLAN.experimentId
        ? JOBGATE_PLAN.analysisStart
        : null,
    });
  } catch (error) {
    fail(error?.message || String(error));
  }
}

/** Mezzanotte Europe/Zurich del giorno `YYYY-MM-DD` in epoch ms. */
function zurichMidnightMs(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const guess = Date.UTC(y, m - 1, d);
  const offsetAt = (ms) => {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
      timeZone: GA4_REPORT_TIMEZONE, hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    }).formatToParts(new Date(ms)).map((p) => [p.type, p.value]));
    const wall = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
    return wall - ms;
  };
  let ms = guess - offsetAt(guess);
  ms = guess - offsetAt(ms);
  return ms;
}

function parseWeights(raw) {
  try {
    return parseArmWeights(raw);
  } catch (e) {
    return fail(e.message);
  }
}

async function loadWeights(notes, rcTemplate = null) {
  if (args.weights) return { weights: parseWeights(args.weights), source: '--weights' };
  const armsKey = args.experiment === JOBGATE_PLAN.experimentId
    ? JOBGATE_RC_KEYS.arms
    : 'JOBGATE_EXPERIMENT_ARMS';
  if (process.env[armsKey]) {
    return { weights: parseWeights(process.env[armsKey]), source: `env ${armsKey}` };
  }
  try {
    let template = rcTemplate;
    if (!template) {
      const { getRemoteConfig, fetchRcTemplate } = await import('../lib/remote-config-admin.mjs');
      template = await fetchRcTemplate(await getRemoteConfig()); // sola lettura: nessun publish
    }
    const raw = template.parameters?.[armsKey]?.defaultValue?.value;
    if (raw) return { weights: parseWeights(raw), source: `Remote Config ${armsKey}` };
    notes.push(`Remote Config non contiene \`${armsKey}\`: SRM calcolato su allocazione uniforme.`);
  } catch (e) {
    notes.push(`Lettura Remote Config fallita (${String(e?.message || e).slice(0, 120)}): SRM su allocazione uniforme.`);
  }
  return { weights: null, source: 'uniforme (assunta)' };
}

// ── GA4 ──────────────────────────────────────────────────────

const exact = ga4Exact;
const andFilter = ga4And;
const excludedSignatures = () => (args['include-bots'] ? [] : GA4_EXCLUDED_TRAFFIC);

async function ga4(token, body) {
  return runGa4Report({ token, body: { limit: 10000, ...body } });
}

/**
 * Esegue la stessa query GA4 una volta al netto del traffico automatico e una
 * volta per ciascuna firma esclusa (per dichiarare quanto è stato tolto).
 * Con `--include-bots` la query è una sola e senza filtro.
 */
async function ga4WithExclusions(token, body) {
  const signatures = excludedSignatures();
  const [main, ...perSignature] = await Promise.all([
    ga4(token, { ...body, dimensionFilter: ga4ExcludeTraffic(body.dimensionFilter, signatures) }),
    ...signatures.map((sig) => ga4(token, { ...body, dimensionFilter: ga4OnlyTraffic(body.dimensionFilter, sig) })),
  ]);
  return { main, excluded: signatures.map((sig, i) => ({ id: sig.id, label: sig.label, response: perSignature[i] })) };
}

// ── Firestore ────────────────────────────────────────────────

async function loadSubscriberDocs(query) {
  const snap = await query.select(...SUBSCRIBER_FIELDS).get();
  return snap.docs.map((d) => classifySubscriber(d.data()));
}

// ── Main ─────────────────────────────────────────────────────

async function main() {
  let experimentStart = null;
  let rcTemplate = null;
  if (!args.baseline && args.experiment === JOBGATE_PLAN.experimentId) {
    if (!hasFirebaseCredentials()) {
      fail('credenziali mancanti: esporta GOOGLE_APPLICATION_CREDENTIALS (service account) oppure `source bin/rc-env.sh`');
    }
    try {
      ({ startedAt: experimentStart, template: rcTemplate } = await readExperimentStartDate());
    } catch (error) {
      fail(`lettura data di lancio Remote Config fallita: ${error?.message || error}`);
    }
  }
  const { since, until } = resolveWindow(experimentStart);
  const startMs = zurichMidnightMs(since);
  // Fine esclusiva = mezzanotte Zurich del giorno DOPO `until` (corretta anche
  // nei giorni di cambio ora, dove un giorno non dura 24h).
  const endExclusiveMs = zurichMidnightMs(new Date(Date.parse(`${until}T00:00:00Z`) + DAY_MS).toISOString().slice(0, 10));
  const windowDays = Math.round((endExclusiveMs - startMs) / DAY_MS);
  const nowMs = Date.now();
  const notes = [];
  const experimentId = args.experiment;
  const control = args.control || (args.experiment === JOBGATE_PLAN.experimentId ? JOBGATE_PLAN.control : 'control');

  if (!hasFirebaseCredentials()) {
    fail('credenziali mancanti: esporta GOOGLE_APPLICATION_CREDENTIALS (service account) oppure `source bin/rc-env.sh`');
  }
  const token = await getServiceAccountToken([GA4_READONLY_SCOPE], { logInfo: () => {} });
  if (!token) fail('token GA4 non ottenuto (service account)');

  const { getFirestoreDb } = await import('../lib/firestore-admin.mjs');
  const db = await getFirestoreDb('frontaliere-ticino');
  const dateRanges = [{ startDate: since, endDate: until }];

  if (args.baseline) {
    const funnelRes = await ga4WithExclusions(token, {
      dateRanges,
      dimensions: [{ name: 'customEvent:step' }],
      metrics: [{ name: 'totalUsers' }, { name: 'eventCount' }],
      dimensionFilter: exact('eventName', 'job_auth_funnel'),
    });
    const { byKey } = sumGa4Metric(parseGa4Rows(funnelRes.main), { keyDims: ['customEvent:step'] });
    const excluded = {
      applied: !args['include-bots'],
      signatures: funnelRes.excluded.map(({ id, label, response }) => ({
        id,
        label,
        gateView: sumGa4Metric(parseGa4Rows(response), { keyDims: ['customEvent:step'] }).byKey.gate_view || 0,
      })),
    };
    const docs = await loadSubscriberDocs(
      db.collection('newsletter_subscribers').where('source_cta', 'in', JOB_GATE_CTAS),
    );
    const agg = aggregateSubscribers(docs, { keyOf: (s) => s.sourceCta, startMs, endMs: endExclusiveMs, nowMs });
    if (agg.missingCreated) notes.push(`${agg.missingCreated} iscritti job gate senza data di creazione né di consenso esclusi.`);
    if (agg.createdFromConsent) notes.push(`${agg.createdFromConsent} iscritti nella finestra senza \`created_at\`/\`subscribed_at\`: data presa dal timestamp del consenso.`);
    notes.push('`source_cta` è l\'attribuzione registrata sul documento: un iscritto già esistente che passa dal gate può conservare la CTA precedente.');
    notes.push(`GA4 persone = totalUsers per step (non deduplicate fra step); fuso ${GA4_REPORT_TIMEZONE}.`);
    const baseline = buildBaseline({
      gateView: byKey.gate_view || 0,
      authMethodClick: byKey.auth_method_click || 0,
      authSuccess: byKey.auth_success || 0,
      authFail: byKey.auth_fail || 0,
      ctaSubs: agg.byKey,
      ctas: JOB_GATE_CTAS,
    });
    const md = renderBaselineMarkdown(baseline, { since, until, notes, excluded });
    emit(md, { mode: 'baseline', since, until, windowDays, baseline, excluded, notes });
    return;
  }

  // ── Esperimento ──
  const expFilter = exact('customEvent:experiment_id', experimentId);
  const [assignedRes, funnelRes] = await Promise.all([
    ga4WithExclusions(token, {
      dateRanges,
      dimensions: [{ name: 'customEvent:variant' }],
      metrics: [{ name: 'totalUsers' }],
      dimensionFilter: andFilter(exact('eventName', 'experiment_assigned'), expFilter),
    }),
    ga4WithExclusions(token, {
      dateRanges,
      dimensions: [{ name: 'customEvent:variant' }, { name: 'customEvent:step' }],
      metrics: [{ name: 'totalUsers' }],
      dimensionFilter: andFilter(exact('eventName', 'job_auth_funnel'), expFilter),
    }),
  ]);
  let popupViewers = { byKey: {} };
  if (experimentId === JOBGATE_PLAN.experimentId) {
    try {
      const popupImpressionsRes = await ga4WithExclusions(token, {
        dateRanges,
        dimensions: [{ name: 'customEvent:variant' }],
        metrics: [{ name: 'totalUsers' }],
        dimensionFilter: andFilter(exact('eventName', 'job_viewers_activity_prompt_impression'), expFilter),
      });
      popupViewers = sumGa4Metric(parseGa4Rows(popupImpressionsRes.main), { keyDims: ['customEvent:variant'] });
    } catch (error) {
      notes.push(`Persone con popup visto non leggibili in GA4 (${String(error?.message || error).slice(0, 100)}).`);
    }
  }
  let gaSubscribe = {};
  try {
    const subRes = await ga4(token, {
      dateRanges,
      dimensions: [{ name: 'customEvent:variant' }],
      metrics: [{ name: 'totalUsers' }],
      dimensionFilter: ga4ExcludeTraffic(
        andFilter(exact('eventName', 'newsletter'), exact('customEvent:action', 'subscribe'), expFilter),
        excludedSignatures(),
      ),
    });
    gaSubscribe = sumGa4Metric(parseGa4Rows(subRes), { keyDims: ['customEvent:variant'] }).byKey;
  } catch (e) {
    notes.push(`Evento GA4 \`newsletter\` subscribe per braccio non leggibile (${String(e?.message || e).slice(0, 100)}).`);
  }

  const assigned = sumGa4Metric(parseGa4Rows(assignedRes.main), { keyDims: ['customEvent:variant'] });
  const funnel = funnelUsersByArm(funnelRes.main);
  const excluded = {
    applied: !args['include-bots'],
    signatures: assignedRes.excluded.map(({ id, label, response }, i) => ({
      id,
      label,
      assigned: sumGa4Metric(parseGa4Rows(response), { keyDims: ['customEvent:variant'] }).byKey,
      gateView: Object.fromEntries(
        Object.entries(funnelUsersByArm(funnelRes.excluded[i].response).byArm).map(([arm, steps]) => [arm, steps.gate_view || 0]),
      ),
    })),
  };
  if (assigned.unattributed) notes.push(`${assigned.unattributed} persone con \`experiment_assigned\` senza \`variant\` escluse.`);
  if (funnel.unattributed) notes.push(`${funnel.unattributed} persone-step \`job_auth_funnel\` senza \`variant\`/\`step\` escluse.`);

  const prefix = `${experimentId}:`;
  const docs = await loadSubscriberDocs(
    db.collection('newsletter_subscribers').where('variant', '>=', prefix).where('variant', '<', `${experimentId};`),
  );
  const subsAgg = aggregateSubscribers(docs, {
    keyOf: (s) => armFromVariantTag(s.variant, experimentId),
    startMs,
    endMs: endExclusiveMs,
    nowMs,
  });
  if (subsAgg.outsideWindow) notes.push(`${subsAgg.outsideWindow} iscritti \`${prefix}*\` creati fuori finestra esclusi.`);
  if (subsAgg.missingCreated) notes.push(`${subsAgg.missingCreated} iscritti \`${prefix}*\` senza data di creazione né di consenso esclusi.`);
  if (subsAgg.createdFromConsent) notes.push(`${subsAgg.createdFromConsent} iscritti \`${prefix}*\` senza \`created_at\`/\`subscribed_at\`: data presa dal timestamp del consenso.`);

  // Copertura dell'attribuzione: iscritti CREATI nella finestra (per
  // `created_at`) partiti dal job gate, con e senza il tag del braccio.
  const windowSnap = await db.collection('newsletter_subscribers')
    .where('created_at', '>=', new Date(startMs))
    .where('created_at', '<', new Date(endExclusiveMs))
    .select('variant', 'source_page', 'source_component')
    .get();
  const attribution = attributionCoverage(
    windowSnap.docs.map((d) => {
      const x = d.data();
      return { variant: x.variant, sourcePage: x.source_page, sourceComponent: x.source_component };
    }),
    { experimentId },
  );
  if (attribution.untaggedFromGate) {
    notes.push(`Attribuzione: ${attribution.untaggedFromGate} nuovi iscritti partiti da una superficie auth-gate (active/expired/orphan/bridge o login social) SENZA tag \`${prefix}*\` contro ${attribution.tagged} con tag (copertura ${attribution.coverage == null ? '—' : `${Math.round(attribution.coverage * 100)}%`}; per componente: ${Object.entries(attribution.untaggedByComponent).map(([k, v]) => `${k} ${v}`).join(', ')}). Il numeratore della CR primaria è parziale.`);
  }

  const { weights, source: weightsSource } = await loadWeights(notes, rcTemplate);
  const arms = [...new Set([
    ...Object.keys(assigned.byKey),
    ...Object.keys(funnel.byArm),
    ...Object.keys(subsAgg.byKey),
    ...Object.keys(weights || {}),
  ])].sort((a, b) => (a === control ? -1 : b === control ? 1 : a.localeCompare(b)));

  const ga = {};
  for (const arm of arms) {
    ga[arm] = {
      assigned: assigned.byKey[arm] || 0,
      gateView: funnel.byArm[arm]?.gate_view || 0,
      authSuccess: funnel.byArm[arm]?.auth_success || 0,
      gaSubscribe: gaSubscribe[arm] || 0,
      popupViewers: popupViewers.byKey[arm] || 0,
    };
  }
  notes.push(`Pesi SRM: ${weightsSource}${weights ? ` ${JSON.stringify(weights)}` : ''}.`);
  notes.push('CR primaria = nuovi iscritti Firestore / persone gate_view GA4: le due fonti non sono unite per utente (consent mode e adblock abbassano solo il denominatore GA4).');
  notes.push('Conferma entro 72h calcolata solo sugli iscritti "maturi" (creati da almeno 72h).');
  if (Object.keys(assigned.byKey).length && !Object.keys(funnel.byArm).length) {
    notes.push(`Ci sono persone con \`experiment_assigned\` ma nessun \`job_auth_funnel\` con \`experiment_id=${experimentId}\`: verificare che il client passi \`experiment_id\`/\`variant\` sugli step del gate (al 2026-09-24 tutti i \`job_auth_funnel\` in GA4 hanno \`experiment_id\` = (not set)).`);
  }
  if (!arms.length) notes.push(`Nessun dato per \`${experimentId}\` nella finestra: esperimento non ancora avviato o dimensioni GA4 non ancora popolate.`);

  const readout = buildExperimentReadout({
    arms,
    control,
    ga,
    subs: subsAgg.byKey,
    weights,
    relativeMde: Number(args.mde),
    windowDays,
  });
  const md = renderExperimentMarkdown(readout, {
    experimentId,
    since,
    until,
    notes,
    excluded,
    includePopupViewers: experimentId === 'jobgate-v7',
  });
  emit(md, { mode: 'experiment', experimentId, since, until, windowDays, weights, weightsSource, readout, excluded, attribution, notes });
}

function emit(markdown, payload) {
  process.stdout.write(`${markdown}\n`);
  const generatedAt = new Date().toISOString();
  if (args.json) {
    fs.mkdirSync(path.dirname(path.resolve(args.json)), { recursive: true });
    fs.writeFileSync(args.json, `${JSON.stringify({ generatedAt, ...payload }, null, 2)}\n`);
    console.error(`JSON scritto in ${args.json}`);
  }
  if (args.md) {
    fs.mkdirSync(path.dirname(path.resolve(args.md)), { recursive: true });
    fs.writeFileSync(args.md, `${markdown}\n`);
    console.error(`Markdown scritto in ${args.md}`);
  }
}

main().then(() => process.exit(0)).catch((e) => {
  console.error(`❌ ${e?.stack || e}`);
  process.exit(1);
});

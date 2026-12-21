#!/usr/bin/env node
import { writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { getServiceAccountToken } from './lib/ga4-service-account.mjs';
import { gscCalendarDay } from './lib/gsc-final-window.mjs';
import { GSC_READONLY_SCOPE } from './lib/gsc-property.mjs';
import { collectMondayMeasurements, mondayOf, weekMarker } from './lib/seo-monday-gsc.mjs';

const percent = number => number === null ? '—' : new Intl.NumberFormat('it-IT', { style: 'percent', maximumFractionDigits: 2 }).format(number);

function display(metric) {
  if (metric?.status !== 'ok') return `— (${metric?.reason ?? 'dati assenti'})`;
  const { clicks, impressions, ctr, position } = metric.value;
  return `${clicks} / ${impressions}, CTR ${percent(ctr)}, posizione ${position === null ? '—' : position.toFixed(2)}`;
}

function comment(report, createdAt, runUrl) {
  const periods = report.windows.value;
  const recent = report.recentJobs.value;
  const week = report.historical.value?.weeks.at(-1);
  const weekLine = name => {
    const result = week?.[name];
    return result?.status === 'ok' ? `${result.value.clicks} clic su ${result.value.observedRows} giorni osservati` : 'non misurabile';
  };
  return [
    weekMarker(createdAt), '## Misure SEO del lunedì', '',
    `Fonte \`${report.source}\`, ricerca Web, dati GSC finali.`,
    `Creazione del giro ${createdAt}. Ritardo rispetto alle 07:12 UTC ${report.scheduleDelayMinutes} min.`, '',
    ...(periods ? [
      '| Perimetro | `' + periods[0].window.start + ' → ' + periods[0].window.end + '` | `' +
        periods[1].window.start + ' → ' + periods[1].window.end + '` |',
      '|---|---|---|',
      ...Object.entries({ property: 'Proprietà', queries2027: 'Query 2027', ticinoHub: 'Hub lavoro Ticino',
        ticinoHubHeadQuery: 'Hub, «offerte di lavoro ticino»', guidesAndArticles: 'Guide e articoli' }).map(([key, label]) =>
        `| ${label} | ${display(periods[0][key])} | ${display(periods[1][key])} |`),
      '', 'Le aggregazioni per pagina e per proprietà hanno denominatori distinti.',
    ] : [`Finestre GSC non misurabili (${report.windows.reason}).`]), '',
    `- R3 stipendi. Coorte in riconciliazione rispetto ai ${report.r3.expectedUrls} URL storici. CTR non misurabile su un denominatore omogeneo.`,
    ...(week ? [`- Settimana dal ${week.monday}. Web ${weekLine('web')}, JOB_LISTING ${weekLine('JOB_LISTING')}, JOB_DETAILS ${weekLine('JOB_DETAILS')}.`] : []),
    `- URL osservate in JOB_LISTING su 21 giorni. ${report.historical.value?.listingPages.value ?? 'Non misurabile'}.`,
    `- Sitemap. ${report.sitemaps.value ? Object.keys(report.sitemaps.value.submittedByFamily).length + ' famiglie con conteggi nell’artefatto' : 'Non misurabili'}.`,
    recent ? `- Campione annunci. ${recent.inspected}/${recent.sampled} con esito determinato, ${recent.indexed ?? '—'} indicizzati, ${recent.withJobPostingRich ?? '—'} con rich result JobPosting.` :
      `- Campione annunci non misurabile (${report.recentJobs.reason}).`,
    '', `[Run e artefatto JSON](${runUrl})`, '',
  ].join('\n');
}

async function main() {
  const { values } = parseArgs({ options: {
    out: { type: 'string' }, 'as-of': { type: 'string' }, 'dry-run': { type: 'boolean' },
    'created-at': { type: 'string' }, 'comment-out': { type: 'string' }, 'run-url': { type: 'string' },
  } });
  if (!values.out) throw new Error('Expected an output file');
  if (values['as-of'] && (!/^\d{4}-\d{2}-\d{2}$/.test(values['as-of']) ||
      new Date(values['as-of']).toISOString().slice(0, 10) !== values['as-of'])) throw new Error('Invalid Search Console date');
  const token = await getServiceAccountToken([GSC_READONLY_SCOPE], { logInfo() {}, logError() {} });
  const createdAt = values['created-at'];
  const asOf = values['as-of'] ?? (createdAt ? gscCalendarDay(new Date(createdAt)) : undefined);
  const report = await collectMondayMeasurements({ token, asOf });
  if (createdAt) {
    report.runCreatedAt = new Date(createdAt).toISOString();
    const monday = mondayOf(report.runCreatedAt.slice(0, 10));
    report.scheduleDelayMinutes = values['dry-run'] ? null : Math.round((Date.parse(createdAt) - Date.parse(monday + 'T07:12:00Z')) / 60_000);
  }
  if (!values['dry-run'] && values['comment-out']) {
    if (!createdAt || !/^https:\/\/github\.com\/valerielinc-ops\/frontaliere-si-o-no\/actions\/runs\/\d+$/.test(values['run-url'])) {
      throw new Error('Expected scheduled run metadata for the comment');
    }
    await writeFile(values['comment-out'], comment(report, report.runCreatedAt, values['run-url']), { flag: 'wx', mode: 0o600 });
  }
  await writeFile(values.out, JSON.stringify(report, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
}

main().catch(() => {
  console.error('Raccolta delle misure SEO interrotta. Verificare input, credenziali readonly e destinazione del report.');
  process.exitCode = 1;
});

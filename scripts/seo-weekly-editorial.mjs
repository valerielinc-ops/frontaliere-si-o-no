import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { PAGES } from './seo-weekly-gsc.mjs';
import { selectWeeklySeoPage } from './lib/seo-weekly-selection.mjs';
import { decodeControlEscapesByField } from './lib/unescape-ts-string.mjs';

const LOCALES = ['it', 'en', 'de', 'fr'];
const NAV = 'nav:calculator';
const INSURANCE_SOURCES = [
  {
    url: 'https://www.ivass.it/consumatori/rc-auto/assicurazione-veicoli-italia/',
    evidence: 'IVASS describes mandatory Italian motor liability coverage.',
    marker: /assicurazione obbligatoria/iu,
  },
  {
    url: 'https://www.ch.ch/it/veicoli-e-traffico/automobili-e-altri-veicoli/immatriculazione-di-un-automobile-o-di-motoveicolo/',
    evidence: 'The Swiss registration checklist requires proof of motor liability insurance.',
    marker: /assicurazione di responsabilit(?:à|&agrave;) civile/iu,
  },
];

function paths(page, locale) {
  const suffix = page.corpus === 'ch' ? '-ch' : '';
  return {
    meta: `content/blog-meta${suffix}-${locale}.ts`,
    body: `content/blog-body${suffix}/${locale}/${page.id}.ts`,
  };
}

function readFields(corpus, page, locale) {
  return Object.fromEntries(Object.entries(paths(page, locale)).map(([type, path]) => [
    type, { path, text: readFileSync(join(corpus, path), 'utf8') },
  ]));
}

function field(text, id, name) {
  const prefix = `    'blog.article.${id}.${name}': '`;
  const lines = text.split('\n').filter(line => line.startsWith(prefix));
  if (lines.length !== 1 || !lines[0].endsWith("',")) throw new Error(`Unsupported ${id}.${name} field`);
  const raw = lines[0].slice(prefix.length, -2);
  return { line: lines[0], prefix, value: decodeControlEscapesByField(raw, name.startsWith('body') ? 'body' : 'meta', { decodeUnicode: true }) };
}

function encode(value) {
  return JSON.stringify(value).slice(1, -1).replace(/'/gu, "\\'");
}

async function verifiedInsuranceSources() {
  const verified = await Promise.all(INSURANCE_SOURCES.map(async source => {
    const result = await fetch(source.url, { redirect: 'error', signal: AbortSignal.timeout(12_000) });
    return result.ok && source.marker.test(await result.text());
  }));
  return verified.every(Boolean) ? INSURANCE_SOURCES.map(({ url, evidence }) => ({ url, evidence })) : [];
}

function isMissingCalculatorLink(corpus, page) {
  return LOCALES.every(locale => {
    const { body } = readFields(corpus, page, locale);
    return !body.text.includes(NAV) && !body.text.includes('/calcola-stipendio/');
  });
}

async function prepare(snapshot, corpus) {
  const insurance = PAGES.find(page => page.requiresSources);
  const linkPage = PAGES.find(page => page.action === 'internal-link');
  const missingInternalLinks = new Set();
  const verifiedSources = new Set();
  let sources = [];
  const firstPass = selectWeeklySeoPage({ queue: PAGES, snapshot });
  if (firstPass.evaluations.some(row => row.reason === 'link-gap-unconfirmed') &&
      isMissingCalculatorLink(corpus, linkPage)) missingInternalLinks.add(linkPage.id);
  if (firstPass.evaluations.some(row => row.reason === 'sources-unverified')) {
    sources = await verifiedInsuranceSources().catch(() => []);
    if (sources.length) verifiedSources.add(insurance.id);
  }
  const decision = selectWeeklySeoPage({ queue: PAGES, snapshot, verifiedSources, missingInternalLinks });
  if (!decision.candidate) return { decision };
  const page = PAGES.find(item => item.id === decision.candidate.id);
  const evidence = snapshot.pages.find(item => item.id === page.id);
  const contexts = Object.fromEntries(LOCALES.map(locale => {
    const { meta, body } = readFields(corpus, page, locale);
    return [locale, {
      title: field(meta.text, page.id, 'title').value,
      excerpt: field(meta.text, page.id, 'excerpt').value,
      introduction: field(body.text, page.id, 'body1').value.slice(0, 1400),
    }];
  }));
  return { decision, brief: { evidence, action: page.action, sources: page.requiresSources ? sources : [], contexts } };
}

function plainText(value, min, max) {
  return typeof value === 'string' && value === value.trim() && value.length >= min && value.length <= max &&
    !/[\p{C}\p{Zl}\p{Zp}<>\[\]{}*_#@`]|https?:|\.{3}/iu.test(value);
}

function apply(corpus, decision, proposal) {
  if (proposal.status === 'no-change') return;
  if (proposal.status !== 'propose' || !decision.candidate) throw new Error('Unexpected editorial proposal');
  const page = PAGES.find(item => item.id === decision.candidate.id && item.action === decision.candidate.action);
  if (!page) throw new Error('Unknown editorial target');
  const changes = new Map();
  for (const locale of LOCALES) {
    const { meta, body } = readFields(corpus, page, locale);
    const { title, excerpt, anchor } = proposal.locales[locale];
    if (page.action === 'snippet') {
      if (!plainText(title, 12, 66) || !plainText(excerpt, 35, 165) || anchor !== '' ||
          /[\p{N}%€$£]/u.test(title + excerpt)) throw new Error(`Invalid snippet for ${locale}`);
      let result = meta.text;
      for (const [name, value] of Object.entries({ title, excerpt })) {
        const old = field(meta.text, page.id, name);
        result = result.replace(old.line, () => `${old.prefix}${encode(value)}',`);
      }
      if (result === meta.text) throw new Error(`No editorial change for ${locale}`);
      changes.set(meta.path, result);
    } else {
      if (title !== '' || excerpt !== '' || !plainText(anchor, 7, 70) ||
          /[\p{N}%€$£()]/u.test(anchor) || body.text.includes(NAV)) throw new Error(`Invalid internal link for ${locale}`);
      const old = field(body.text, page.id, 'body2');
      const replacement = old.line.slice(0, -2) + encode(`\n\n[${anchor}](${NAV})`) + "',";
      changes.set(body.path, body.text.replace(old.line, () => replacement));
    }
  }
  const status = () => execFileSync('git', ['status', '--porcelain=v1', '-z'], { cwd: corpus, encoding: 'utf8' });
  if (status()) throw new Error('Corpus checkout is dirty');
  for (const [path, contents] of changes) writeFileSync(join(corpus, path), contents);
  execFileSync('git', ['diff', '--check'], { cwd: corpus });
  const actual = status().split('\0').filter(Boolean).map(row => row.slice(3)).sort();
  if (JSON.stringify(actual) !== JSON.stringify([...changes.keys()].sort())) throw new Error('Unexpected corpus diff');
}

function prBody(corpus, sources, runUrl) {
  const filenames = execFileSync('git', ['diff', '--name-only', '-z'], { cwd: corpus, encoding: 'utf8' })
    .split('\0').filter(Boolean);
  if (filenames.length !== LOCALES.length) throw new Error('Expected one edited file in each locale');
  return [
    '## Implementato',
    '',
    ...filenames.map(path => `- Aggiornato ${path} per la pagina selezionata.`),
    '',
    `Evidenza GSC Italia Web e proposta nel [run del workflow](${runUrl}).`,
    ...sources.map(({ url }) => `- [Fonte istituzionale](${url})`),
    '',
    '## Non implementato (ancora)',
    '',
    'Nessuno',
    '',
    '## Test plan',
    '',
    '- [x] Diff limitato alla pagina selezionata nei quattro locali.',
    '',
  ].join('\n');
}

async function smoke(runUrl) {
  const corpus = mkdtempSync(join(tmpdir(), 'seo-weekly-smoke-'));
  const page = PAGES[0];
  const git = (...args) => execFileSync('git', args, { cwd: corpus, encoding: 'utf8' });
  git('init', '--quiet');
  for (const locale of LOCALES) {
    const { meta, body } = paths(page, locale);
    for (const filename of [meta, body]) mkdirSync(dirname(join(corpus, filename)), { recursive: true });
    const key = `blog.article.${page.id}`;
    writeFileSync(join(corpus, meta), `export default {\n    '${key}.title': 'Fixture title',\n    '${key}.excerpt': 'Fixture excerpt',\n};\n`);
    writeFileSync(join(corpus, body), `export default {\n    '${key}.body1': 'Fixture body',\n};\n`);
  }
  git('add', 'content');
  git('-c', 'user.name=Editorial fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', 'Fixture');
  const snapshot = {
    pages: [{
      id: page.id,
      current: { impressions: 200, clicks: 0, position: 4 },
      previous: { impressions: 190, clicks: 30, position: 4 },
      matchingIntentImpressions: 160,
    }],
  };
  const { decision, brief } = await prepare(snapshot, corpus);
  if (decision.candidate?.id !== page.id) throw new Error('Smoke fixture did not select its page');
  const copy = { title: 'Grocery shopping across the border', excerpt: 'How to compare grocery shopping in Switzerland and Italy.', anchor: '' };
  const proposal = { status: 'propose', locales: Object.fromEntries(LOCALES.map(locale => [locale, copy])) };
  apply(corpus, decision, proposal);
  return { body: prBody(corpus, brief.sources, runUrl), patch: git('diff', '--binary') };
}

const [command, corpus, reportFile, outputFile, proposalFile] = process.argv.slice(2);
if (command === 'prepare') {
  const { snapshot } = JSON.parse(readFileSync(reportFile, 'utf8'));
  writeFileSync(outputFile, JSON.stringify(await prepare(snapshot, corpus), null, 2));
} else if (command === 'apply') {
  const selection = JSON.parse(readFileSync(outputFile, 'utf8'));
  apply(corpus, selection.decision, JSON.parse(readFileSync(proposalFile, 'utf8')));
} else if (command === 'body') {
  const selection = JSON.parse(readFileSync(reportFile, 'utf8'));
  process.stdout.write(prBody(corpus, selection.brief.sources, outputFile));
} else if (command === 'smoke') {
  const { body, patch } = await smoke(reportFile);
  writeFileSync(join(corpus, 'smoke-pr-body.md'), body);
  writeFileSync(join(corpus, 'smoke-editorial.patch'), patch);
} else if (command === 'paths') {
  for (const page of PAGES) for (const locale of LOCALES) {
    for (const path of Object.values(paths(page, locale))) console.log(`/${path}`);
  }
} else {
  throw new Error('Unknown editorial command');
}

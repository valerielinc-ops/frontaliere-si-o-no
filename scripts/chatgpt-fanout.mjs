#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { isInvokedDirectly } from './lib/is-invoked-directly.mjs';

// Voci del pannello E5. Gli export del proprietario si identificano con questi ID.
export const PANEL_PROMPTS = [
  ["01", "it", "Conviene fare il frontaliere in Ticino nel 2027?"],
  ["02", "it", "Quanto prende netto un frontaliere con 6.000 franchi lordi?"],
  ["03", "it", "Nuovo frontaliere: quante tasse pago in Italia oltre a quelle svizzere?"],
  ["04", "it", "Vecchio o nuovo frontaliere: come capisco in quale regime sono?"],
  ["05", "it", "Tassa della salute dei frontalieri: va pagata?"],
  ["06", "it", "Permesso G o permesso B: quale conviene?"],
  ["07", "it", "Come si ottiene il permesso G per lavorare in Ticino?"],
  ["08", "it", "Frontaliere: meglio cassa malati svizzera o SSN italiano?"],
  ["09", "it", "Frontalieri e telelavoro al 25%: cosa cambia?"],
  ["10", "it", "Frontaliere disoccupato: NASpI o cassa svizzera?"],
  ["11", "it", "Pensione del frontaliere: come funzionano AVS e secondo pilastro?"],
  ["12", "it", "Quanto guadagna un infermiere in Ticino?"],
  ["13", "it", "Lavoro a Lugano: meglio vivere a Como o a Lugano?"],
  ["14", "it", "Il mio comune è nella fascia dei 20 km dal confine?"],
  ["15", "en", "Living in Italy, working in Ticino: how are G permit holders taxed?"],
  ["16", "en", "Net salary calculator for cross-border workers Italy-Switzerland"],
  ["17", "en", "Health insurance for G permit holders living in Italy"],
  ["18", "en", "Working in Lugano but living in Como or Milan: is it worth it?"],
  ["19", "de", "Grenzgänger aus Italien im Tessin: Steuern nach dem neuen Abkommen"],
  ["20", "fr", "Frontalier italien au Tessin : impôts et salaire net"],
];
const DOMAIN = 'frontaliereticino.ch';
const ENGINES = ['chatgpt', 'gemini_ai_mode', 'perplexity', 'google_forum_tab'];
const CITED = /^(content_references|citations|citation|footnotes|sources_footnote)$/i;
const RETRIEVED = /^(search_result_groups|search_results|retrieved|search_display_results|safe_urls)$/i;
const QUERY = /^(q|query|queries|search_query|search_queries|search_model_queries|fanout_queries)$/i;
const VIDEO = /^(short_videos|video_shorts|short_video_results|video_brevi)$/i;

function parseExport(text) {
  try {
    const root = JSON.parse(text);
    // The old aggregate is an array of per-file results. A conversation is a JSON object.
    return root && typeof root === 'object' && !Array.isArray(root) ? [root] : [];
  } catch {
    const lines = text.split(/\r?\n/).filter(line => line.startsWith('data:'));
    try {
      return lines.map(line => line.slice(5).trim()).filter(data => data !== '[DONE]').map(data => JSON.parse(data));
    } catch {
      return [];
    }
  }
}

export function isOwnUrl(value) {
  const url = URL.parse(value);
  return Boolean(url && ['https:', 'http:'].includes(url.protocol) &&
    (url.hostname === DOMAIN || url.hostname.endsWith('.' + DOMAIN)));
}

function inspectRoots(roots) {
  const cited = new Set();
  const retrieved = new Set();
  const queries = new Set();
  let observable = false;
  let shortVideos = null;

  function walk(node, context = null) {
    if (typeof node === 'string') {
      if (context === 'query' && !/^https?:\/\//i.test(node) && node.trim()) queries.add(node.trim());
      if ((context === 'cited' || context === 'retrieved') && /^https?:\/\//i.test(node)) {
        const url = URL.parse(node);
        if (!url) return;
        for (const key of [...url.searchParams.keys()]) {
          if (key.startsWith('utm_')) url.searchParams.delete(key);
        }
        (context === 'cited' ? cited : retrieved).add(url.href);
      }
      return;
    }
    if (Array.isArray(node)) {
      for (const child of node) walk(child, context);
      return;
    }
    if (!node || typeof node !== 'object' || node.author?.role === 'user') return;
    for (const [key, value] of Object.entries(node)) {
      if (CITED.test(key) || RETRIEVED.test(key)) {
        // Explicit empty arrays are observations. An omitted/null field is not.
        if (!value || typeof value !== 'object') continue;
        observable = true;
        walk(value, CITED.test(key) || context === 'cited' ? 'cited' : 'retrieved');
      } else if (VIDEO.test(key) && Array.isArray(value)) {
        shortVideos = Boolean(shortVideos || value.length);
      } else if (QUERY.test(key)) {
        walk(value, 'query');
      } else {
        walk(value, context);
      }
    }
  }

  for (const root of roots) walk(root);
  const citedHere = [...cited].some(isOwnUrl);
  const status = citedHere ? 'citato' : [...retrieved].some(isOwnUrl) ? 'recuperato' :
    observable ? 'osservato_senza_riscontro' : 'non_osservabile';
  return { status, shortVideos, queries: [...queries], cited: [...cited], retrieved: [...new Set([...retrieved, ...cited])] };
}

export function inspectExport(text) {
  return inspectRoots(parseExport(text));
}

async function optionalFile(file) {
  try {
    return await readFile(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

export async function extractPanel(directory) {
  const seen = new Set();
  const rows = [];
  for (const [id] of PANEL_PROMPTS) {
    const candidates = await Promise.all(['.json', '.sse'].map(ext => optionalFile(join(directory, id + ext))));
    const exports = candidates.filter(value => value !== null);
    if (exports.length !== 1) {
      rows.push({ id, status: exports.length ? 'non_osservabile' : 'input_assente', ...(exports.length ? { reason: 'due_export_per_id' } : {}) });
      continue;
    }
    const roots = parseExport(exports[0]);
    if (!roots.length) {
      rows.push({ id, status: 'non_osservabile', reason: 'export_non_riconosciuto' });
      continue;
    }
    const digest = createHash('sha256').update(JSON.stringify(roots)).digest('hex');
    if (seen.has(digest)) {
      rows.push({ id, status: 'non_osservabile', reason: 'export_duplicato' });
      continue;
    }
    seen.add(digest);
    rows.push({ id, ...inspectRoots(roots) });
  }
  return rows;
}

export async function readGridObservations(text) {
  const { parseCsv } = await import('./generate-swiss-municipality-map.mjs');
  const rows = parseCsv(text.replace(/^\uFEFF/, ''));
  if (!rows.length || !['n', 'lingua', 'prompt', 'motore', 'ci_cita(s/n)'].every(key => Object.hasOwn(rows[0], key))) {
    throw new Error('Griglia non valida');
  }
  const seen = new Set();
  const observations = [];
  for (const row of rows) {
    const id = row.n.trim().padStart(2, '0');
    const known = PANEL_PROMPTS.find(prompt => prompt[0] === id);
    const engine = row.motore.trim();
    const key = id + '/' + engine;
    if (!known || known[1] !== row.lingua.trim() || known[2] !== row.prompt.trim() ||
        !ENGINES.includes(engine) || seen.has(key)) throw new Error('Riga griglia non valida');
    seen.add(key);
    const citation = row['ci_cita(s/n)'].trim().toLowerCase();
    const video = (row['video_brevi(s/n)'] ?? '').trim().toLowerCase();
    if (!['', 's', 'n'].includes(citation) || !['', 's', 'n'].includes(video)) throw new Error('Esito griglia non valido');
    if (citation || video) observations.push({ id, engine, cited: citation ? citation === 's' : undefined,
      shortVideos: video ? video === 's' : undefined });
  }
  return observations;
}

// Le altre celle sono osservazioni del proprietario, senza inferire esiti da un export assente.
export function summarizePanel(fanout, observed = []) {
  const observations = new Map();
  for (const cell of observed) {
    const { id, engine, cited, shortVideos } = cell;
    const key = id + '/' + engine;
    if (!PANEL_PROMPTS.some(prompt => prompt[0] === id) || !ENGINES.includes(engine) ||
        (cited !== undefined && typeof cited !== 'boolean') || (shortVideos !== undefined && typeof shortVideos !== 'boolean') ||
        observations.has(key)) throw new Error('Cella pannello non valida');
    observations.set(key, { cited, shortVideos });
  }
  return Object.fromEntries(ENGINES.map(engine => {
    const counts = { attesi: PANEL_PROMPTS.length, osservati: 0, citati: 0, videoBreviOsservabili: 0, videoBreviPresenti: 0 };
    for (const [id] of PANEL_PROMPTS) {
      const answer = engine === 'chatgpt' ? fanout.find(row => row.id === id) : null;
      const observed = observations.get(id + '/' + engine);
      const extracted = (answer && !['input_assente', 'non_osservabile'].includes(answer.status) ?
          { cited: answer.status === 'citato', shortVideos: answer.shortVideos } : null);
      const cited = observed?.cited ?? extracted?.cited;
      const shortVideos = observed?.shortVideos ?? extracted?.shortVideos;
      if (typeof cited === 'boolean') counts.osservati++;
      if (cited === true) counts.citati++;
      if (typeof shortVideos === 'boolean') counts.videoBreviOsservabili++;
      if (shortVideos === true) counts.videoBreviPresenti++;
    }
    return [engine, counts];
  }));
}

if (isInvokedDirectly(import.meta.url)) {
  try {
    const { values } = parseArgs({ options: { dir: { type: 'string' }, out: { type: 'string' }, griglia: { type: 'string' } } });
    if (!values.dir || !values.out) throw new Error('Input mancante');
    const fanout = await extractPanel(values.dir);
    const observations = values.griglia ? await readGridObservations(await readFile(values.griglia, 'utf8')) : [];
    const totals = summarizePanel(fanout, observations);
    await writeFile(values.out, JSON.stringify({ schema: 'e5-local-report', totals, fanout }, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    console.log(JSON.stringify(totals));
  } catch {
    console.error('Uso: node scripts/chatgpt-fanout.mjs --dir <export 01–20 JSON/SSE> --out <nuovo file privato> [--griglia <griglia-prompt.csv>]');
    process.exitCode = 1;
  }
}

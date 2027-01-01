/**
 * Which files go into one file field of a portal (owner rule of 2027-01-01: a file the candidate gave never
 * stays behind without a word).
 *   - a field that takes one file gets a document of several files as one PDF, not its first file;
 *   - a generic attachments field gets every requested document no other field takes (withCompanions);
 *   - a file whose format the field does not list goes in as a PDF when it can be one;
 *   - what fits in neither way throws `document_not_accepted`: the run stops before the send and the owner
 *     sends the document by hand.
 * The PDFs made here stay in the run's temporary folder, next to the files they come from, and go with it.
 */

import { access, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { uploadContentType } from '../../../../functions/src/lib/uploadedFileType.js';
import { mergeDocument } from '../dossier.mjs';
import { COMMON_TYPES, asPdf, withLighterPictures } from '../sendable-files.mjs';

// One file for a field that takes one: most portals stop at 10 MB.
const FIELD_MAX_BYTES = 10 * 1024 * 1024;

export const DOCUMENT_NOT_ACCEPTED = 'document_not_accepted';

const typeOfPath = (file) => path.extname(file).slice(1).toLowerCase().replace(/^jpe?g$/, 'jpg');
const withExtension = (file, extension) => path.join(path.dirname(file), `${path.basename(file, path.extname(file))}.${extension}`);

/** Whether a field's `accept` lists the type. A list that is missing or says nothing we know takes everything. */
export function fieldAccepts(accept, type) {
  const items = String(accept || '').toLowerCase().split(/[,;]/).map((item) => item.trim()).filter(Boolean);
  if (!items.length || items.some((item) => ['*', '*/*', '.*'].includes(item))) return true;
  const mime = uploadContentType(type);
  return items.some((item) => {
    if (!item.includes('/')) return item.replace(/^\*?\./, '').replace(/^jpe?g$/, 'jpg') === type;
    if (item.endsWith('/*')) return mime.startsWith(item.slice(0, -1));
    return item === mime || (type === 'pdf' && /pdf/.test(item)) || (type === 'jpg' && /jpe?g/.test(item));
  });
}

/**
 * "Bulletins_1_Mario_Rossi.pdf" and "Bulletins_2_Mario_Rossi.jpg" together: "Bulletins_Mario_Rossi.pdf"; a
 * diploma with them: "Diploma_Bulletins_Mario_Rossi.pdf". Never the name of one of the files.
 */
export function mergedFileName(names) {
  const stems = names.map((name) => name.replace(/\.[^.]*$/, ''));
  const words = stems.map((stem) => stem.split('_'));
  // The words every name ends with: the candidate's.
  let shared = 0;
  while (words.every((list) => list.length > shared + 1 && list.at(-1 - shared) === words[0].at(-1 - shared))) shared += 1;
  const labels = words.map((list) => list.slice(0, list.length - shared).join('_').replace(/_\d+$/, ''));
  const owner = shared ? `_${words[0].slice(-shared).join('_')}` : '';
  let whole = `${[...new Set(labels)].join('_').slice(0, 90).replace(/_$/, '')}${owner}`;
  while (stems.includes(whole)) whole += `_${names.length}`;
  return `${whole}.pdf`;
}

// A file field for any document, in the portals' languages (the same words as the extension's OTHER_DOCS_RE).
const ANY_DOCUMENT_RE = /\b(altri documenti|ulteriori documenti|allegati|other documents|additional documents|supporting documents|attachments|weitere (unterlagen|dokumente)|anhange|anlagen|beilagen|autres documents|documents supplementaires|pieces jointes|annexes)\b/;
const plain = (value) => String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

export function takesAnyDocument(field) {
  return ANY_DOCUMENT_RE.test(plain(field?.label));
}

/**
 * The planner gives one document to each field. When the form has a single generic field for several requested
 * documents the others would stay behind: that field's upload carries them too (`companions`).
 * @param {Array<object>} actions the page's planned actions
 * @param {Array<object>} fields
 * @param {object} files the run's files by slot
 * @param {(slot:string) => boolean} placed already uploaded in this run
 */
export function withCompanions(actions, fields, files, placed = () => false) {
  const planned = new Set(actions.filter((action) => action.action === 'upload').map((action) => action.document));
  const left = Object.keys(files || {}).filter((slot) => /^extra_\d+$/.test(slot) && files[slot]?.length && !planned.has(slot) && !placed(slot));
  if (!left.length) return actions;
  const generic = actions.find((action) => action.action === 'upload' && /^extra_\d+$/.test(String(action.document || ''))
    && takesAnyDocument(fields.find((field) => field.id === action.fieldId)));
  return generic ? actions.map((action) => (action === generic ? { ...action, companions: left } : action)) : actions;
}

/**
 * Every name a document of this order may have on a portal: its files, the same as a PDF, and the one PDF of
 * several. A run that finds one of them on the page knows it is ours.
 */
export function uploadNames(paths) {
  const names = paths.map((file) => path.basename(file));
  return [...new Set([...names, ...names.map((name) => name.replace(/\.[^.]*$/, '.pdf')), ...(names.length > 1 ? [mergedFileName(names)] : [])])];
}

/**
 * The names of one slot's upload. The PDF the requested documents may share counts as the first one's: one
 * file on the page, removed once.
 */
export function slotUploadNames(files, slot) {
  const pathsOf = (key) => [files?.[key]].flat().filter((file) => typeof file === 'string' && file);
  const slots = Object.keys(files || {}).filter((key) => /^extra_/.test(key) && pathsOf(key).length);
  const extras = slot === slots[0] ? slots.flatMap(pathsOf) : [];
  return [...new Set([...uploadNames(pathsOf(slot)), ...(extras.length > 1 ? [mergedFileName(extras.map((file) => path.basename(file)))] : [])])];
}

async function pdfOf(file, convert) {
  if (typeOfPath(file) === 'pdf') return file;
  const target = withExtension(file, 'pdf');
  if (await access(target).then(() => true, () => false)) return target;
  const pdf = await convert(await readFile(file), typeOfPath(file));
  if (!pdf) return null;
  await writeFile(target, pdf);
  return target;
}

async function oneFile(paths, convert) {
  const target = path.join(path.dirname(paths[0]), mergedFileName(paths.map((file) => path.basename(file))));
  if (await access(target).then(() => true, () => false)) return target;
  const files = [];
  for (const file of paths) {
    const type = typeOfPath(file);
    const source = type === 'jpg' || type === 'png' ? file : await pdfOf(file, convert);
    if (!source) return null;
    files.push({ fileName: path.basename(source), buffer: await readFile(source), type: typeOfPath(source) });
  }
  const title = path.basename(target, '.pdf').replace(/_/g, ' ');
  const merge = (parts) => mergeDocument({ files: parts, title, maxBytes: FIELD_MAX_BYTES });
  let merged = await merge(files);
  if (!merged.ok && merged.reason === 'bytes') merged = await merge((await withLighterPictures([{ files }]))[0].files);
  if (!merged.ok) return null;
  await writeFile(target, merged.pdf);
  return target;
}

/**
 * @param {string[]} paths the files of one document, in order
 * @param {{multiple?:boolean, accept?:string, convert?:Function}} [field] what the field takes
 * @returns {Promise<string[]>} what to put into it: together they hold every file of `paths`
 */
export async function uploadPathsFor(paths, { multiple = false, accept = '', convert = asPdf } = {}) {
  const list = typeof accept === 'string' ? accept : '';
  const takes = (type) => fieldAccepts(list, type);
  if (paths.length > 1 && !multiple) {
    const merged = takes('pdf') ? await oneFile(paths, convert).catch(() => null) : null;
    if (!merged) throw new Error(DOCUMENT_NOT_ACCEPTED);
    return [merged];
  }
  const out = [];
  for (const file of paths) {
    const type = typeOfPath(file);
    if (takes(type)) { out.push(file); continue; }
    const pdf = takes('pdf') ? await pdfOf(file, convert).catch(() => null) : null;
    if (pdf) { out.push(pdf); continue; }
    // An `accept` is a hint for the file dialog, often incomplete: an ordinary file is still tried, and the
    // portal's own answer decides. An unusual one it does not list would be refused, or worse, ignored.
    if (!COMMON_TYPES.has(type)) throw new Error(DOCUMENT_NOT_ACCEPTED);
    out.push(file);
  }
  return out;
}

/** Whether the field's `accept` has to be read at all: a PDF on its own goes in as it always has. */
export function needsFieldLimits(paths) {
  return paths.length > 1 || (paths.length === 1 && typeOfPath(paths[0]) !== 'pdf');
}

// The files a successful upload put into its field, next to the result without being part of it: results go
// into the evidence, and the names carry the candidate's.
const uploadedPaths = new WeakMap();
export const rememberUploadedPaths = (result, paths) => { uploadedPaths.set(result, paths); return result; };
export const uploadedPathsOf = (result) => uploadedPaths.get(result) || null;

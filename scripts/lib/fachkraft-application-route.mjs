import { parse } from 'parse5';

function fachkraftUrl(value, base) {
  try {
    const url = new URL(String(value || ''), base);
    if (url.protocol === 'https:' && ['www.fachkraft.ch', 'fachkraft.ch'].includes(url.host)
      && !url.username && !url.password && !url.hash) return url;
  } catch {
    // Invalid source or destination.
  }
  return null;
}

export function fachkraftPostingUrl(value) {
  const url = fachkraftUrl(value);
  return url && /^\/stellen\/[^/]+\/?$/.test(url.pathname) ? url : null;
}

export function fachkraftApplicationUrl(value, base) {
  const url = fachkraftUrl(value, base);
  return url && /^\/bewerbung-handwerker\/?$/.test(url.pathname) ? url : null;
}

function applicationKey(url) {
  const keys = url?.searchParams.getAll('job-id') || [];
  return keys.length === 1 && url.searchParams.size === 1 && /^\d+-[A-Z0-9]+$/.test(keys[0]) ? keys[0] : '';
}

export function verifiedFachkraftApplicationUrl(value, postingUrl) {
  const posting = fachkraftPostingUrl(postingUrl);
  const target = fachkraftApplicationUrl(value);
  return posting && target?.origin === posting.origin && applicationKey(target) ? target.href : '';
}

export function sameFachkraftPostingRoute(actual, expected) {
  const current = fachkraftPostingUrl(actual);
  const selected = fachkraftPostingUrl(expected);
  return Boolean(current && selected && current.origin === selected.origin
    && current.pathname.replace(/\/$/, '') === selected.pathname.replace(/\/$/, '')
    && current.search === selected.search);
}

export function sameFachkraftApplicationRoute(actual, expected) {
  const target = fachkraftApplicationUrl(actual);
  const selected = fachkraftApplicationUrl(expected);
  const key = applicationKey(selected);
  return Boolean(key && target?.origin === selected.origin && applicationKey(target) === key);
}

function attr(node, name) {
  return node.attrs?.find((item) => item.name === name)?.value || '';
}

function hasClass(node, name) {
  return attr(node, 'class').split(/\s+/).includes(name);
}

function descendants(root, predicate) {
  const found = [];
  const pending = [...(root.childNodes || [])];
  while (pending.length) {
    const node = pending.pop();
    if (predicate(node)) found.push(node);
    pending.push(...(node.childNodes || []));
  }
  return found;
}

function text(node) {
  return (node.value ?? (node.childNodes || []).map(text).join('')).trim();
}

/** Derive the application from the selected posting's reference and sidebar action. */
export function fachkraftApplicationFromPosting(html, postingUrl) {
  const posting = fachkraftPostingUrl(postingUrl);
  if (!posting || !html) return '';
  const details = descendants(parse(html), (node) => hasClass(node, 'ff-detail-page'));
  if (details.length !== 1) return '';
  const references = descendants(details[0], (node) => hasClass(node, 'ff-detail__job-internal-job-id'));
  const actions = descendants(details[0], (node) => hasClass(node, 'ff-sidebar__actions'));
  if (references.length !== 1 || actions.length !== 1) return '';
  const values = descendants(references[0], (node) => node.tagName === 'p');
  const reference = values.length === 1 ? text(values[0]) : '';
  if (!/^\d+$/.test(reference)) return '';
  const candidates = descendants(actions[0], (node) => node.tagName === 'a'
    && /^jetzt\s+bewerben!?$/iu.test(text(node)));
  const targets = new Set();
  for (const candidate of candidates) {
    const url = fachkraftApplicationUrl(attr(candidate, 'href'), posting.href);
    const key = applicationKey(url);
    if (!url?.searchParams.has('job-id')) continue;
    if (!key || url.origin !== posting.origin || key.split('-')[0] !== reference) return '';
    targets.add(url.href);
  }
  return targets.size === 1 ? [...targets][0] : '';
}

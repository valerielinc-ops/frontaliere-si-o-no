/**
 * Tetto di annunci dello stesso datore in una e-mail (alert, newsletter) e di
 * proposte aperte/accettate dello stesso datore (concierge, proposte al
 * candidato). Senza import di builtin Node: lo raggiungono anche moduli che
 * finiscono nel bundle del browser.
 */
export const MAX_JOBS_PER_EMPLOYER = 3;

// Stessa normalizzazione di scripts/lib/company-key.mjs (normalizeKey) e di
// build-plugins/shared/companyProfileSlug.mjs (rawCompanySlug): le Cloud
// Functions non possono importare da scripts/ ne' da build-plugins/.
function foldKey(value) {
  return String(value ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * Chiave del datore di un annuncio o di una proposta, o '' se non nota.
 *
 * Parte dal nome mostrato (`company`, o `companyName` nelle proposte): e' lo
 * stesso criterio del profilo azienda e dell'alert per azienda, mentre
 * `companyKey` e' la chiave del crawler e un aggregatore (ipersonal,
 * jobmatchpro) la condivide fra datori diversi. `companyKey` serve solo se
 * il nome manca. Lidl ha una dozzina di varianti di ragione sociale: stesso
 * caso speciale del profilo azienda.
 */
export function employerCapKey(job) {
  const name = foldKey(job?.company ?? job?.companyName);
  const key = name || foldKey(job?.companyKey ?? job?.companyId);
  if (!key) return '';
  return key.includes('lidl') ? 'lidl' : key;
}

/** True per un alert creato per una singola azienda: nessun tetto. */
export function isSingleEmployerAlert(alert) {
  return String(alert?.specificCompanyKey ?? '').trim() !== '';
}

/**
 * Tiene l'ordine e scarta gli elementi oltre `max` per lo stesso datore. Gli
 * scartati NON vanno in coda. Un datore ignoto non viene mai raggruppato con
 * altri ignoti. `max` null/non finito disattiva il tetto.
 */
export function capJobsPerEmployer(items, { max = MAX_JOBS_PER_EMPLOYER, keyOf = employerCapKey } = {}) {
  const source = Array.isArray(items) ? items : [];
  if (max === null || max === undefined || !Number.isFinite(Number(max))) return source;
  const limit = Math.max(0, Math.trunc(Number(max)));
  const counts = new Map();
  const kept = [];
  for (const item of source) {
    const key = keyOf(item);
    if (key) {
      const count = counts.get(key) || 0;
      if (count >= limit) continue;
      counts.set(key, count + 1);
    }
    kept.push(item);
  }
  return kept;
}

/**
 * Conteggio per datore con una soglia: `room` dice se ne entra un altro, `add`
 * lo registra. Un datore ignoto ha sempre posto.
 */
export function createEmployerLedger({ max = MAX_JOBS_PER_EMPLOYER } = {}) {
  const counts = new Map();
  return {
    count: (job) => counts.get(employerCapKey(job)) || 0,
    room(job) {
      const key = employerCapKey(job);
      return !key || (counts.get(key) || 0) < max;
    },
    add(job) {
      const key = employerCapKey(job);
      if (key) counts.set(key, (counts.get(key) || 0) + 1);
    },
  };
}

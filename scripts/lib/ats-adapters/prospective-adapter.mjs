/**
 * Adapter per Prospective (ohws.prospective.ch)
 * Utilizzato da Coop, Confédération Suisse (jobs.admin.ch), Stadler Rail,
 * Insel Gruppe, Ospedale Universitario Zurigo (USZ), Helvetia, cantoni e ospedali.
 */

export class ProspectiveAdapter {
  constructor({ apiBase = 'https://ohws.prospective.ch/public/v1', userAgent = 'FrontaliereBot/1.0 (+https://frontaliereticino.ch)' } = {}) {
    this.apiBase = apiBase;
    this.userAgent = userAgent;
  }

  mapJob(item) {
    if (!item) return null;
    const publishedAt = item.publish_date || item.publishedAt || null;
    if (!publishedAt) return null;
    const viewKey = item.viewkey || item.id;
    return {
      id: `prospective_${viewKey}`,
      provider: 'prospective',
      title: item.title || '',
      company: item.company || item.attributes?.company_name || 'Datore di Lavoro Svizzero',
      location: item.location || item.attributes?.city || 'Svizzera',
      canton: item.canton || item.attributes?.canton || null,
      descriptionHtml: item.description || item.body || '',
      applicationUrl: item.directlink || `${this.apiBase}/jobs/${viewKey}`,
      publishedAt
    };
  }

  async fetchJobs(mediumId, { lang = 'de', limit = 100, maxPages = 5, fetchFn = globalThis.fetch } = {}) {
    if (!Number.isSafeInteger(limit) || limit <= 0 || !Number.isSafeInteger(maxPages) || maxPages <= 0) {
      throw new Error('Prospective pagination requires positive integer `limit` and `maxPages` values.');
    }
    const jobs = [];
    const seenIds = new Set();
    let offset = 0;
    let observedCount = 0;
    let total = null;
    let complete = false;

    for (let page = 0; page < maxPages; page++) {
      const url = `${this.apiBase}/medium/${mediumId}/jobs?lang=${encodeURIComponent(lang)}&limit=${limit}&offset=${offset}`;
      const res = await fetchFn(url, {
        headers: { 'User-Agent': this.userAgent, 'Accept': 'application/json' }
      });
      if (!res.ok) throw new Error(`Prospective listings failed at offset=${offset}: HTTP ${res.status}.`);

      const data = await res.json();
      if (!data || !Array.isArray(data.jobs)) {
        throw new Error(`Prospective listing response at offset=${offset} has no jobs array.`);
      }
      const rawJobs = data.jobs;
      const reportedTotal = data.total == null || data.total === '' ? null : Number(data.total);
      if (reportedTotal !== null && (!Number.isSafeInteger(reportedTotal) || reportedTotal < 0)) {
        throw new Error(`Prospective returned an invalid total at offset=${offset}.`);
      }
      if (reportedTotal !== null) {
        if (total !== null && total !== reportedTotal) {
          throw new Error(`Prospective listing total changed between pages (${total} → ${reportedTotal}).`);
        }
        total = reportedTotal;
      }
      if (rawJobs.length > limit) {
        throw new Error(`Prospective returned ${rawJobs.length} jobs for a ${limit}-job page.`);
      }
      observedCount += rawJobs.length;

      for (const raw of rawJobs) {
        if (!raw || typeof raw !== 'object') {
          throw new Error(`Prospective returned a malformed job row at offset=${offset}.`);
        }
        const id = String(raw.viewkey || raw.id || '').trim();
        if (!id) throw new Error(`Prospective job row at offset=${offset} has no stable ID.`);
        if (seenIds.has(id)) throw new Error(`Prospective repeated job ${id} while paginating.`);
        seenIds.add(id);
        if (typeof raw.title !== 'string' || !raw.title.trim()) {
          throw new Error(`Prospective job ${id} at offset=${offset} has no text title.`);
        }
        const mapped = this.mapJob(raw);
        if (!mapped) throw new Error(`Prospective job ${id} could not be mapped to a publishable record.`);
        jobs.push(mapped);
      }

      offset += limit;
      if (total !== null) {
        if (observedCount > total) {
          throw new Error(`Prospective returned more than its advertised total of ${total} jobs.`);
        }
        if (observedCount === total) {
          complete = true;
          break;
        }
        if (rawJobs.length < limit) {
          throw new Error(`Prospective pagination ended before its advertised total of ${total} jobs.`);
        }
      } else if (rawJobs.length < limit) {
        // A valid short page is the only available completion signal when the
        // service omits its total.
        complete = true;
        break;
      }
    }

    if (!complete) throw new Error(`Prospective pagination reached the ${maxPages}-page safety cap before completion.`);

    return jobs;
  }
}

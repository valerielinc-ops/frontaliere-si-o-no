// A vacancy whose workplace is not confirmed leaves the active corpus, and its
// published routes answer with a short noindex page that names the official
// advert (jobsSeoPagesPlugin). It carries no job data and no application
// bundle on purpose, and declares itself with this attribute on <main>.
//
// Keep this module free of imports: the renderer reads it, and whatever it
// imported would become an input of every job page. The audits recognise the
// page with scripts/lib/workplace-hold-page.mjs.
export const WORKPLACE_HOLD_OWNER_ATTR = 'data-workplace-hold-owner';

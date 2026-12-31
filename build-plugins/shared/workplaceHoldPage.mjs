import { readAttr, scanMarkupStartTags } from '../../scripts/lib/html-attr.mjs';

// A vacancy whose workplace is not confirmed leaves the active corpus, and its
// published routes answer with a short noindex page that names the official
// advert (jobsSeoPagesPlugin). It carries no job data and no application
// bundle on purpose. The emitter and the audits share this one attribute, so
// an audit recognises the page by what its producer declares, never by a path.
export const WORKPLACE_HOLD_OWNER_ATTR = 'data-workplace-hold-owner';

/** True only for the declared page: the owner attribute on <main> AND the noindex directive. */
export function isWorkplaceHoldPage(html) {
  const source = String(html ?? '');
  if (!source.includes(WORKPLACE_HOLD_OWNER_ATTR)) return false;
  const declared = [...scanMarkupStartTags(source, 'main')]
    .some(({ raw }) => readAttr(raw, WORKPLACE_HOLD_OWNER_ATTR) !== '');
  return declared && [...scanMarkupStartTags(source, 'meta')]
    .some(({ raw }) => readAttr(raw, 'name').toLowerCase() === 'robots'
      && readAttr(raw, 'content').toLowerCase().split(',').some((part) => part.trim() === 'noindex'));
}

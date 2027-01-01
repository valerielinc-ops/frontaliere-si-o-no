import { WORKPLACE_HOLD_OWNER_ATTR } from '../../build-plugins/shared/workplaceHoldOwnerAttr.mjs';
import { readAttr, scanMarkupStartTags } from './html-attr.mjs';

/**
 * True only for the page jobsSeoPagesPlugin declares for a held vacancy: the
 * owner attribute on <main> AND the noindex directive. An audit recognises it
 * by what its producer declares, never by a path.
 */
export function isWorkplaceHoldPage(html) {
  const source = String(html ?? '');
  if (!source.includes(WORKPLACE_HOLD_OWNER_ATTR)) return false;
  const declared = [...scanMarkupStartTags(source, 'main')]
    .some(({ raw }) => readAttr(raw, WORKPLACE_HOLD_OWNER_ATTR) !== '');
  return declared && [...scanMarkupStartTags(source, 'meta')]
    .some(({ raw }) => readAttr(raw, 'name').toLowerCase() === 'robots'
      && readAttr(raw, 'content').toLowerCase().split(',').some((part) => part.trim() === 'noindex'));
}

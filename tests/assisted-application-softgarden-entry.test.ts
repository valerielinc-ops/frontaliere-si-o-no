import { describe, expect, it } from 'vitest';
import {
  applicationEntryControls,
  portalCtaSelectionMatchesOwnedEntry,
} from '../scripts/assisted-application/lib/portal/portal.mjs';
import { isApplicationRouteBound } from '../scripts/assisted-application/lib/portal/stages.mjs';

const posting = 'https://jobs.alpenblick-hotels.ch/jobs/12345678/Koch-80-100/';
const applyEndpoint = 'https://jobdb.softgarden.de/jobdb/public/jobposting/applyonline/click';
const context = {
  postingUrl: posting,
  applyUrl: posting,
  job: { company: 'Alpenblick Hotels', title: 'Koch 80–100%' },
  allowSingleExternalApplicationEntry: true,
};
const entry = {
  id: 'apply',
  text: 'Jetzt bewerben',
  href: `${applyEndpoint}?jp=12345678&ADP`,
  target: '_blank',
};
const messaging = {
  id: 'messaging',
  text: 'Mit WhatsApp bewerben',
  href: 'https://alpenblick-hotels.pitchyou.de/go/42?jobId=87654321',
  target: '_blank',
};
const snapshot = (links: typeof entry[], url = posting) => ({
  url, buttons: [], links, fields: [], dialogs: [],
});

describe('softgarden application entry', () => {
  it('selects the same-posting link and accepts the cross-origin application route', () => {
    const owned = applicationEntryControls(snapshot([messaging, entry]), context);
    expect(owned).toEqual([entry]);
    expect(portalCtaSelectionMatchesOwnedEntry(entry, owned)).toBe(true);
    expect(isApplicationRouteBound(entry.href, posting)).toBe(true);
  });

  it.each(['jp=12345679&ADP', 'ADP', 'jp=invalid&ADP', 'jp=12345678&jp=12345679'])(
    'rejects an unbound click-through with %s even if its local context matches',
    (query) => {
      const link = { ...entry, href: `${applyEndpoint}?${query}`, vacancyContext: 'Koch 80–100% at Alpenblick Hotels' };
      expect(applicationEntryControls(snapshot([link, messaging]), context)).toEqual([]);
    },
  );

  it.each([
    messaging,
    { ...messaging, text: 'Jetzt bewerben' },
    { ...messaging, href: posting },
  ])('rejects a standalone messaging entry ($text, $href)', (link) => {
    expect(applicationEntryControls(snapshot([link]), context)).toEqual([]);
  });

  it.each([
    ['Apply now', 'https://wa.me/41790000000'],
    ['Bewerben', 'https://api.whatsapp.com/send?phone=41790000001'],
    ['Apply now', 'https://whatsapp.com/send?phone=41790000002'],
    ['Apply now', 'https://web.whatsapp.com/send?phone=41790000003'],
  ])('rejects the neutral label %s for WhatsApp destination %s', (text, href) => {
    const postingUrl = 'https://jobs.example/jobs/123';
    const page = { url: postingUrl, buttons: [{ text, href }] };
    expect(applicationEntryControls(page, { postingUrl, applyUrl: href })).toEqual([]);
  });

  it('leaves a listing with multiple postings unresolved', () => {
    const another = { ...entry, id: 'another', href: `${applyEndpoint}?jp=12345679&ADP` };
    expect(applicationEntryControls(snapshot([entry, another], 'https://jobs.alpenblick-hotels.ch/jobs/'), context)).toEqual([]);
  });
});

import { describe, expect, it, vi } from 'vitest';

// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-expect-error — plain JS script module, no type declarations.
import { MIN_TRANSCRIPT_WORDS, mergeLibrary, sourceIsLive, videoSitemapXml, withoutSocialCalls } from '../scripts/lib/video-library.mjs';
import { daysAgo } from './helpers/annualReportFixture';

const PAGE = 'https://frontaliereticino.ch/articoli-frontaliere/permesso-g/';
const CDN = 'https://cdn.frontaliereticino.ch/images/social';
const live = async () => true;

const BODY = 'Per lavorare in Ticino da frontaliere serve il permesso G, che il datore di lavoro richiede al cantone. ';
const scenes = (body = BODY.repeat(3)) => [
  { type: 'hook', say: 'Il permesso G non arriva da solo.', show: { title: 'Permesso G: chi lo chiede?' } },
  { type: 'document', say: body, show: { title: 'Chi fa la richiesta' } },
  { type: 'recap', say: 'In breve, lo chiede il datore. Leggi l’articolo completo sul sito, link in bio.', show: { title: 'In breve' } },
  { type: 'follow', say: 'Seguimi: ti aiuto a capire il frontalierato.', show: { text: 'Seguimi' } },
  { type: 'outro', say: 'A che ora parti tu di solito? Dimmelo nei commenti.', show: { question: '?' } },
];

function manifest({ kind = 'article', day = daysAgo(3), sourceUrl = PAGE, sha = 'a', body = undefined as string | undefined, label = 'Permesso G' } = {}) {
  return {
    kind,
    slotDay: day,
    builtAt: `${day}T08:30:00.000Z`,
    script: { sourceUrl, sourceLabel: `frontaliereticino.ch · ${label}`, summary: 'Chi richiede il permesso G.', scenes: scenes(body) },
    video: { sha256: sha.repeat(64), durationMs: 52_300, width: 1080, height: 1920 },
    urls: { instagram: { video: `${CDN}/instagram/${kind}-${day}.mp4`, cover: `${CDN}/instagram/${kind}-${day}-0.jpg` } },
  };
}

const merge = (manifests: unknown[], library: unknown = { videos: [] }, checkSource = live) =>
  mergeLibrary(library, manifests, { checkSource });

describe('video library', () => {
  it('builds one entry without the follow scenes and the social calls', async () => {
    const day = daysAgo(3);
    const { videos } = await merge([manifest({ day })]);

    expect(videos).toHaveLength(1);
    expect(videos[0]).toMatchObject({
      slug: `permesso-g-${day}`,
      title: 'Permesso G (video)',
      sourceUrl: PAGE,
      videoUrl: `https://cdn.frontaliereticino.ch/videos/web/permesso-g-${day}-aaaaaaaa.mp4`,
      posterUrl: `https://cdn.frontaliereticino.ch/videos/web/permesso-g-${day}-aaaaaaaa.jpg`,
    });
    const text = videos[0].sections.map((section: { text: string }) => section.text).join(' ');
    expect(text).toContain('In breve, lo chiede il datore.');
    expect(text).not.toMatch(/Seguimi|link in bio|nei commenti/i);
  });

  it('drops only the sentence that asks to follow', () => {
    expect(withoutSocialCalls('Alle 15 si aspetta. Segui il profilo e perdi meno tempo in coda.')).toBe('Alle 15 si aspetta.');
    expect(withoutSocialCalls('Il datore segue la pratica.')).toBe('Il datore segue la pratica.');
  });

  it('excludes job videos', async () => {
    const { videos, skipped } = await merge([manifest({ kind: 'job' })]);
    expect(videos).toEqual([]);
    expect(skipped[0].reason).toContain('job');
  });

  it(`skips a transcript under ${MIN_TRANSCRIPT_WORDS} words`, async () => {
    const { videos, skipped } = await merge([manifest({ body: 'Serve il permesso G.' })]);
    expect(videos).toEqual([]);
    expect(skipped[0].reason).toMatch(/ne servono 50/);
  });

  it('skips a video whose source page does not answer 200', async () => {
    const { videos, skipped } = await merge([manifest()], { videos: [] }, async () => false);
    expect(videos).toEqual([]);
    expect(skipped[0].reason).toContain(PAGE);
  });

  it('keeps one video per source: the newest text under the first slug', async () => {
    const first = await merge([manifest({ day: daysAgo(9) })]);
    const second = await merge([manifest({ day: daysAgo(2), sha: 'b', label: 'Permesso G, nuove regole' })], first);

    expect(second.videos).toHaveLength(1);
    expect(second.videos[0].slug).toBe(first.videos[0].slug);
    expect(second.videos[0].title).toBe('Permesso G, nuove regole (video)');
    expect(second.videos[0].sha256).toBe('b'.repeat(64));
    // An older manifest still on disk must not win back.
    const third = await merge([manifest({ day: daysAgo(9) })], second);
    expect(third.videos).toEqual(second.videos);
  });

  it('keeps a video whose manifest has been deleted', async () => {
    const first = await merge([manifest()]);
    expect((await merge([], first)).videos).toEqual(first.videos);
  });

  it('gives different sources unique titles, descriptions and slugs', async () => {
    const day = daysAgo(3);
    const { videos } = await merge([
      manifest({ day }),
      manifest({ day, sourceUrl: `${PAGE}altro/`, sha: 'b' }),
    ]);
    for (const field of ['slug', 'title', 'description']) {
      expect(new Set(videos.map((video: Record<string, string>) => video[field])).size).toBe(2);
    }
  });

  it('dates the title of a border video by its week', async () => {
    const day = daysAgo(3);
    const { videos } = await merge([manifest({ kind: 'border', day, label: 'attese in dogana' })]);
    expect(videos[0].title).toMatch(/^Permesso G: chi lo chiede\? \(settimana del .+\)$/);
    expect(videos[0].sourceLabel).toBe('Attese in dogana');
  });

  it('accepts only a plain 200 from the source, asking with a named User-Agent', async () => {
    const fetchImpl = vi.fn(async () => new Response('ok', { status: 200 }));
    expect(await sourceIsLive(PAGE, { fetchImpl })).toBe(true);
    const [, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect((init.headers as Record<string, string>)['User-Agent']).toContain('FrontaliereTicino');
    expect(init.redirect).toBe('manual');
    expect(await sourceIsLive(PAGE, { fetchImpl: async () => new Response(null, { status: 301 }) })).toBe(false);
  });

  it('writes a video sitemap with the tags Google requires', async () => {
    const { videos } = await merge([manifest()]);
    const xml = videoSitemapXml([{ ...videos[0], title: 'Permesso G & lavoro' }], (slug: string) => `/video/${slug}/`);

    expect(xml).toContain(`<loc>https://frontaliereticino.ch/video/${videos[0].slug}/</loc>`);
    for (const tag of ['thumbnail_loc', 'title', 'description', 'content_loc', 'publication_date', 'duration']) {
      expect(xml).toContain(`<video:${tag}>`);
    }
    expect(xml).toContain('<video:duration>52</video:duration>');
    expect(xml).toContain('Permesso G &amp; lavoro');
    expect(xml.trimEnd().endsWith('</urlset>')).toBe(true);
  });
});

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-expect-error — plain JS script module, no type declarations.
import { main, publishVideoPages, resolveVideoPagesMode } from '../scripts/publish-video-pages.mjs';
import { daysAgo } from './helpers/annualReportFixture';

const PAGE = 'https://frontaliereticino.ch/articoli-frontaliere/permesso-g/';
const CDN = 'https://cdn.frontaliereticino.ch/images/social/instagram';
const MP4 = Buffer.from('invented mp4 bytes');
const JPG = Buffer.from([0xff, 0xd8, 0xff, 0x00]);

let root: string;

function writeManifest(day: string) {
  const dir = path.join(root, 'data', 'social-explainer');
  mkdirSync(dir, { recursive: true });
  const body = 'Per lavorare in Ticino da frontaliere serve il permesso G, che il datore di lavoro richiede al cantone. '.repeat(4);
  writeFileSync(path.join(dir, `article-${day}.json`), JSON.stringify({
    kind: 'article',
    slotDay: day,
    builtAt: `${day}T08:30:00.000Z`,
    script: {
      sourceUrl: PAGE,
      sourceLabel: 'frontaliereticino.ch · Permesso G',
      summary: 'Chi richiede il permesso G.',
      scenes: [{ type: 'document', say: body, show: { title: 'Chi fa la richiesta' } }],
    },
    video: { sha256: createHash('sha256').update(MP4).digest('hex'), durationMs: 52_000, width: 1080, height: 1920 },
    urls: { instagram: { video: `${CDN}/article-${day}.mp4`, cover: `${CDN}/article-${day}-0.jpg` } },
  }));
}

function run(mode: 'dry' | 'live', overrides: Record<string, unknown> = {}) {
  const spies = {
    upload: vi.fn((_file: string, _key: string, _cacheControl: string) => true),
    purge: vi.fn((_urls: string[]) => {}),
    publishSitemap: vi.fn((_dir: string) => true),
    fetchImpl: vi.fn(async (url: string) => new Response(url.endsWith('.mp4') ? MP4 : JPG)),
  };
  const options = { mode, root, outDir: path.join(root, 'out'), log: () => {}, checkSource: async () => true, ...spies, ...overrides };
  return { spies, result: publishVideoPages(options) };
}

const libraryFile = () => path.join(root, 'data', 'video-library.json');

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'video-pages-test-'));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const MEDIA_SHA8 = createHash('sha256').update(MP4).digest('hex').slice(0, 8);

describe('publish-video-pages', () => {
  it('stays off unless Remote Config says dry or live', async () => {
    expect(resolveVideoPagesMode({})).toBe('off');
    expect(resolveVideoPagesMode({ VIDEO_PAGES_MODE: 'yes' })).toBe('off');
    expect(resolveVideoPagesMode({ VIDEO_PAGES_MODE: ' LIVE ' })).toBe('live');
    expect(await main([], {})).toBe(0);
  });

  it('dry renders pages and sitemap without uploading or touching data/', async () => {
    const day = daysAgo(3);
    writeManifest(day);
    const { spies, result } = run('dry');
    await result;

    const page = readFileSync(path.join(root, 'out', 'video', `permesso-g-${day}`, 'index.html'), 'utf8');
    expect(page).toContain('"@type":"VideoObject"');
    expect(page).toContain(`https://frontaliereticino.ch/video/permesso-g-${day}/`);
    expect(existsSync(path.join(root, 'out', 'video', 'index.html'))).toBe(true);
    expect(readFileSync(path.join(root, 'out', 'sitemap-video.xml'), 'utf8')).toContain(`/video/permesso-g-${day}/`);
    expect(spies.upload).not.toHaveBeenCalled();
    expect(spies.publishSitemap).not.toHaveBeenCalled();
    expect(existsSync(libraryFile())).toBe(false);
  });

  it('live uploads media, page and index once, purges them and records the video', async () => {
    const day = daysAgo(3);
    writeManifest(day);
    const first = run('live');
    expect((await first.result).failures).toEqual([]);

    const slug = `permesso-g-${day}`;
    expect(first.spies.upload.mock.calls.map((call) => call[1])).toEqual([
      `videos/web/${slug}-${MEDIA_SHA8}.mp4`,
      `videos/web/${slug}-${MEDIA_SHA8}.jpg`,
      `edge/video/${slug}/index.html`,
      'edge/video/index.html',
    ]);
    expect(first.spies.publishSitemap).toHaveBeenCalledOnce();
    expect(first.spies.purge.mock.calls[0][0]).toEqual(expect.arrayContaining([
      `https://frontaliereticino.ch/video/${slug}/`,
      'https://frontaliereticino.ch/video/',
      `https://cdn.frontaliereticino.ch/edge/video/${slug}/index.html`,
    ]));
    expect(JSON.parse(readFileSync(libraryFile(), 'utf8')).videos.map((video: { slug: string }) => video.slug)).toEqual([slug]);

    const before = readFileSync(libraryFile(), 'utf8');
    const second = run('live');
    await second.result;
    expect(second.spies.upload).not.toHaveBeenCalled();
    expect(second.spies.publishSitemap).not.toHaveBeenCalled();
    expect(second.spies.purge).not.toHaveBeenCalled();
    expect(readFileSync(libraryFile(), 'utf8')).toBe(before);
  });

  it('does not record a video whose upload failed, so the next run retries it', async () => {
    writeManifest(daysAgo(3));
    const failed = run('live', { upload: () => false });
    expect((await failed.result).failures).toHaveLength(1);
    expect(existsSync(libraryFile())).toBe(false);
    expect(failed.spies.publishSitemap).not.toHaveBeenCalled();
  });

  it('refuses media whose bytes are not the ones of the manifest', async () => {
    writeManifest(daysAgo(3));
    const { spies, result } = run('live', { fetchImpl: async () => new Response('something else') });
    expect((await result).failures).toHaveLength(1);
    expect(spies.upload).not.toHaveBeenCalled();
  });
});

import { describe, expect, it } from 'vitest';

import {
  INSTAGRAM_REEL_VARIANTS,
  buildInstagramReelContent,
  chooseInstagramReelCreative,
  instagramReelLedgerFields,
} from '../scripts/lib/instagram-reel-creative.mjs';
import {
  pendingInstagramReel,
  recentInstagramReel,
} from '../scripts/lib/instagram-reel-queue.mjs';
import { buildReelSlidePlan } from '../scripts/lib/social-reel-image.mjs';
import { buildQueueEntry, selectNextPending } from '../scripts/lib/social-publish-queue.mjs';

const ITEM = {
  title: 'Infermiere/a EOC — Lugano',
  views: 312,
  slug: 'infermiere-eoc-lugano',
  path: '/cerca-lavoro-ticino/infermiere-eoc-lugano',
};

describe('Instagram Reel creative experiment', () => {
  it('keeps the three legacy treatments distinct and adds a follower-growth treatment', () => {
    const expectedMechanics = {
      comments: 'keyword-comment',
      shares: 'direct-share',
      saves: 'save-reminder',
      follows: 'profile-follow',
    };
    expect(INSTAGRAM_REEL_VARIANTS).toHaveLength(4);
    expect(new Set(INSTAGRAM_REEL_VARIANTS.map((variant) => variant.id)).size).toBe(4);
    for (const variant of INSTAGRAM_REEL_VARIANTS) {
      expect(variant.objective).toBeTruthy();
      expect(variant.primaryMetric).toMatch(/comments|shares|saves|follows/);
      expect(variant.hookType).toBeTruthy();
      expect(variant.attentionMechanic).toBeTruthy();
      expect(variant.engagementLoop).toBeTruthy();
      expect(variant.followUpFormat).toBeTruthy();
      expect(variant.hook.article.title).toBeTruthy();
      expect(variant.hook.job.title).toBeTruthy();
      expect(variant.cta.article).toBeTruthy();
      expect(variant.cta.job).toBeTruthy();
      expect(instagramReelLedgerFields(variant).engagementMechanic)
        .toBe(variant.primaryMetric === 'comments' ? 'open-question-comment' : expectedMechanics[variant.primaryMetric]);
    }
    expect(INSTAGRAM_REEL_VARIANTS.find((variant) => variant.id === 'reel-follow')?.primaryMetric).toBe('follows');
  });

  it('uses one follow objective across dates while keeping source-specific creative text', () => {
    const article = chooseInstagramReelCreative({ kind: 'article' });
    const nextDay = chooseInstagramReelCreative({ kind: 'article' });
    const job = chooseInstagramReelCreative({ kind: 'job' });
    expect(article).toMatchObject({ id: 'reel-follow', objective: 'follow', primaryMetric: 'follows' });
    expect(nextDay).toMatchObject({ id: article.id, objective: article.objective, primaryMetric: article.primaryMetric });
    expect(article.kind).toBe('article');
    expect(job.kind).toBe('job');
    expect(job.id).toBe(article.id);
    expect(job.hook).not.toEqual(article.hook);
  });

  it('builds hook, proof and CTA cards without mixing carousel metadata', () => {
    const creative = chooseInstagramReelCreative({ kind: 'job' });
    const content = buildInstagramReelContent({ kind: 'job', dayLabel: '10 ottobre 2026', item: ITEM, creative });
    expect(content.slides).toHaveLength(3);
    expect(buildReelSlidePlan({ slides: content.slides })).toEqual(content.slides);
    expect(content.slides[0].title).toBe(creative.hook.title);
    expect(content.slides[1].title).toContain(ITEM.title);
    expect(content.slides[2].cta).toBeTruthy();
    expect(content.caption).toContain(creative.cta);
    expect(content.caption).toContain('link in bio');
    expect(content.caption).toContain('Testo verificato mostrato nel video');
    expect(content.caption).not.toContain('Voce sintetica');
    expect(content.productionKit.voiceScript).toBe(content.productionKit.subtitles.join(' '));
    expect(content.productionKit.subtitles).toHaveLength(3);
    expect(content.productionKit.subtitles[0]).toContain(content.slides[0].title);
    expect(content.productionKit.subtitles[1]).toContain(content.slides[1].title);
    expect(content.productionKit.subtitles[2]).toContain(content.slides[2].cta);
    expect(content.productionKit.subtitleMode).toBe('exact-card-transcript');
    expect(instagramReelLedgerFields(creative)).toMatchObject({
      creativeBaseId: 'reel',
      creativeFormat: 'reel',
      primaryMetric: creative.primaryMetric,
      engagementMechanic: creative.primaryMetric === 'comments' ? 'open-question-comment' : expect.any(String),
      hookType: creative.hookType,
      attentionMechanic: creative.attentionMechanic,
      engagementLoop: creative.engagementLoop,
      followUpFormat: creative.followUpFormat,
    });
  });

  it('keeps Codex caption and Reel-card copy aligned with the measured objective', () => {
    const creative = chooseInstagramReelCreative({ kind: 'article' });
    const cta = creative.objective === 'follow'
      ? 'Segui il profilo per aggiornamenti verificati tra Italia e Svizzera'
      : creative.objective === 'share'
        ? 'Condividi questo spunto con chi ti è vicino'
        : creative.objective === 'save'
          ? 'Salva questo spunto per quando ti servirà'
          : 'Racconta nei commenti quale tema ti interessa';
    const content = buildInstagramReelContent({
      kind: 'article',
      dayLabel: '10 ottobre 2026',
      item: ITEM,
      creative,
      socialCopy: {
        copyMode: 'codex',
        objective: creative.objective,
        hook: 'Un chiarimento utile per chi lavora oltre confine',
        cta,
      },
    });
    expect(content.caption.split('\n')[0]).toBe('Un chiarimento utile per chi lavora oltre confine');
    expect(content.caption).toContain(cta);
    expect(content.caption).toContain('link in bio');
    expect(content.slides[0].title).toBe('Un chiarimento utile per chi lavora oltre confine');
    expect(content.slides[2].cta).toBe(cta);
    expect(content.slides[2].body).toBe('');
  });

  it('keeps long Unicode source titles intact while rendering within the title limit', () => {
    const sourceTitle = '🙂'.repeat(50);
    const content = buildInstagramReelContent({
      kind: 'article',
      dayLabel: '10 ottobre 2026',
      item: { ...ITEM, title: sourceTitle },
      creative: chooseInstagramReelCreative({ kind: 'article' }),
    });
    const renderedTitle = content.productionKit.renderInput.slides[1].title;

    expect(content.productionKit.valid).toBe(true);
    expect(content.productionKit.sourceFacts[0].title).toBe(sourceTitle);
    expect(renderedTitle.length).toBeLessThanOrEqual(90);
    expect(renderedTitle.endsWith('…')).toBe(true);
    expect(renderedTitle).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/u);
  });

  it('keeps missing source facts and metrics invalid', () => {
    const creative = chooseInstagramReelCreative({ kind: 'article' });
    const missingTitle = buildInstagramReelContent({
      kind: 'article',
      dayLabel: '10 ottobre 2026',
      item: { ...ITEM, title: '' },
      creative,
    });
    const missingViews = buildInstagramReelContent({
      kind: 'article',
      dayLabel: '10 ottobre 2026',
      item: { ...ITEM, views: undefined },
      creative,
    });

    expect(missingTitle.productionKit.valid).toBe(false);
    expect(missingViews.productionKit.valid).toBe(false);
  });

  it('uses a direct follow CTA without a keyword, DM, or promised reply', () => {
    const article = chooseInstagramReelCreative({ kind: 'article' });
    const job = chooseInstagramReelCreative({ kind: 'job' });
    expect(article).toMatchObject({ id: 'reel-follow', objective: 'follow', primaryMetric: 'follows' });
    expect(job).toMatchObject({ id: 'reel-follow', objective: 'follow', primaryMetric: 'follows' });
    expect(article.cta).toContain('Segui il profilo');
    expect(job.cta).toContain('Segui il profilo');
    expect(article.cta).not.toMatch(/GUIDA|LAVORO|DM/iu);
    expect(article.followUpFormat).toBe('none');
    expect(instagramReelLedgerFields(article).engagementMechanic).toBe('profile-follow');
  });

  it('does not guess a mechanic for an unknown future metric', () => {
    expect(instagramReelLedgerFields({ primaryMetric: 'replies' }).engagementMechanic).toBe('unknown');
  });

  it('accepts a verified vertical video in the same guarded queue', () => {
    const entry = buildQueueEntry({
      channel: 'instagram',
      kind: 'reel',
      day: '2026-10-10',
      caption: 'Una domanda utile\n#frontalieri',
      imageUrls: ['https://cdn.frontaliereticino.ch/images/social/instagram/reel-cover.jpg'],
      video: {
        url: 'https://cdn.frontaliereticino.ch/images/social/instagram/reel.mp4',
        bytes: 1234,
        sha256: 'a'.repeat(64),
        durationMs: 12000,
        width: 1080,
        height: 1920,
      },
      ledgerEntries: [{ id: 'job:infermiere-eoc-lugano', kind: 'reel' }],
    });
    expect(entry.id).toBe('reel-2026-10-10');
    expect(selectNextPending({ pending: [entry] }, { channel: 'instagram', now: Date.parse('2026-10-10T12:00:00Z') })).toMatchObject({
      id: 'reel-2026-10-10',
      video: { width: 1080, height: 1920 },
    });
  });

  it('does not replace an active Reel cohort before it is published', () => {
    const current = {
      id: 'reel-current',
      channel: 'instagram',
      kind: 'reel',
      createdAt: '2026-10-10T02:00:00Z',
      expiresAt: '2026-10-12T02:00:00Z',
      ledgerEntries: [{ creativeId: 'reel-number' }],
    };
    expect(pendingInstagramReel({ pending: [current] }, Date.parse('2026-10-10T10:00:00Z'))).toEqual(current);
    expect(pendingInstagramReel({ pending: [current] }, Date.parse('2026-10-12T02:00:00Z'))).toBeNull();
  });

  it('waits 72 hours before opening the next Reel cohort', () => {
    const posted = {
      queueId: 'reel-2026-10-11',
      kind: 'reel',
      ts: '2026-10-11T09:30:00Z',
      creativeId: 'reel-question',
    };
    expect(recentInstagramReel({ posted: [posted] }, Date.parse('2026-10-13T08:00:00Z'))).toEqual(posted);
    expect(recentInstagramReel({ posted: [posted] }, Date.parse('2026-10-14T09:30:00Z'))).toBeNull();
    expect(recentInstagramReel({ posted: [{ ...posted, ts: '2026-10-14T10:00:00Z' }] }, Date.parse('2026-10-13T08:00:00Z'))).toBeNull();
    expect(recentInstagramReel({ posted: [{ ...posted, kind: 'article' }] }, Date.parse('2026-10-13T08:00:00Z'))).toBeNull();
  });
});

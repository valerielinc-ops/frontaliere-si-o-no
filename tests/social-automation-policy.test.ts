import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import {
  isInstagramBrowserPublishingApproved,
  isTikTokBrowserPublishingApproved,
  partitionAutomatedDeliveryChannels,
  resolveSocialAiLabelMode,
  shouldHoldAutomatedSocialDelivery,
  socialAutomatedDeliveryPolicy,
} from '../scripts/lib/social-automation-policy.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

describe('social automated delivery policy', () => {
  it.each([['off', 'off'], [' OFF ', 'off'], ['on', 'on'], ['false', 'on'], [undefined, 'on']])(
    'resolves disclosure mode %s to %s',
    (value, expected) => {
      expect(resolveSocialAiLabelMode({ SOCIAL_AI_LABEL_MODE: value })).toBe(expected);
    },
  );

  it('holds both browser routes until their explicit approval flags are enabled', () => {
    expect(socialAutomatedDeliveryPolicy('tiktok')).toMatchObject({
      allowed: false,
      reason: expect.stringContaining('owner-approved'),
    });
    expect(shouldHoldAutomatedSocialDelivery('tiktok')).toBe(true);
    expect(shouldHoldAutomatedSocialDelivery('tiktok', { dryRun: true })).toBe(false);
    expect(partitionAutomatedDeliveryChannels(['instagram', 'tiktok'])).toEqual({
      allowed: [],
      held: [
        { channel: 'instagram', reason: expect.stringContaining('owner-approved') },
        { channel: 'tiktok', reason: expect.stringContaining('owner-approved') },
      ],
    });
    expect(partitionAutomatedDeliveryChannels(['instagram', 'tiktok'], {
      instagramBrowserPublishingApproved: true,
      tiktokBrowserPublishingApproved: true,
    })).toEqual({
      allowed: ['instagram', 'tiktok'],
      held: [],
    });
    expect(socialAutomatedDeliveryPolicy('instagram')).toMatchObject({
      allowed: false,
      reason: expect.stringContaining('owner-approved'),
    });
    expect(shouldHoldAutomatedSocialDelivery('instagram')).toBe(true);
    expect(socialAutomatedDeliveryPolicy('instagram', { instagramBrowserPublishingApproved: true })).toEqual({
      allowed: true,
      reason: null,
    });
    expect(isInstagramBrowserPublishingApproved({ SOCIAL_ROBOT_INSTAGRAM_BROWSER_PUBLISHING_OWNER_APPROVED: 'true' })).toBe(true);
    expect(isTikTokBrowserPublishingApproved({ SOCIAL_ROBOT_TIKTOK_BROWSER_PUBLISHING_OWNER_APPROVED: 'true' })).toBe(true);
  });

  it('persists both owner decisions in the Firebase Remote Config setup', () => {
    const source = readFileSync(path.join(ROOT, 'scripts/set-instagram-tiktok-rc.mjs'), 'utf8');
    expect(source).toContain("SOCIAL_ROBOT_PUBLISHING_MODE: 'live'");
    expect(source).toContain("SOCIAL_ROBOT_INSTAGRAM_BROWSER_PUBLISHING_OWNER_APPROVED: 'true'");
    expect(source).toContain("SOCIAL_ROBOT_TIKTOK_BROWSER_PUBLISHING_OWNER_APPROVED: 'true'");
    expect(source).not.toContain("SOCIAL_ROBOT_MODE: 'live'");
  });
});

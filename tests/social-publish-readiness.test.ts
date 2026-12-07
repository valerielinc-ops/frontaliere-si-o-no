/**
 * Guard for scripts/lib/social-readiness.mjs — the decision table that tells a
 * social channel's "waiting on a platform review" apart from its "the platform
 * already said no" and from its "it can post right now and nobody noticed".
 *
 * The three states were previously one state ("parked, owner decision"), and
 * that conflation is what these tests pin. The case that matters most is the
 * last describe block: a channel whose credentials arrived while every poster
 * kept soft-skipping is the failure this module exists to make loud.
 */
import { describe, it, expect } from 'vitest';
import { RC_TO_ENV } from '../scripts/load-rc-env.mjs';

import {
  classifyInstagram,
  classifyTikTok,
  classifyReddit,
  classifyAll,
  actionableChannels,
  instagramSetupActionChannels,
  isExternalWait,
  isActionable,
  formatVerdictTable,
  latestConfirmedPostMs,
  readyChannelsNeedingActivation,
  READY_POST_MAX_AGE_HOURS,
  READY,
  ACTION_REQUIRED,
  AWAITING_EXTERNAL_APPROVAL,
  PATH_REFUSED,
  CREDENTIAL_MISSING,
  REDDIT_DATA_API_DENIED_ON,
} from '../scripts/lib/social-readiness.mjs';

describe('Instagram — Page link, publisher identity, and Meta publishing grant', () => {
  it('maps the Page-link verifier token only from its server-side Remote Config key', () => {
    expect(RC_TO_ENV.SERVER_FB_USER_ACCESS_TOKEN).toEqual(['FB_USER_ACCESS_TOKEN']);
  });

  it('requires owner action when the Page is linked but Meta has not granted publishing permission', () => {
    const v = classifyInstagram({
      env: {
        FB_PAGE_ID: 'page',
        FB_USER_ACCESS_TOKEN: 'user-token',
        INSTAGRAM_BUSINESS_ACCOUNT_ID: 'ig',
      },
      probe: { pageLinkStatus: 'matched', publishPermissionStatus: 'missing' },
    });
    expect(v.state).toBe(ACTION_REQUIRED);
    expect(v.reason).toMatch(/instagram_content_publish permission as granted/);
    expect(isExternalWait(v.state)).toBe(false);
    expect(isActionable(v.state)).toBe(true);
  });

  it('is ready only after Page link, publisher identity, and publishing permission are verified', () => {
    const v = classifyInstagram({
      env: { INSTAGRAM_ACCESS_TOKEN: 'ig-token', INSTAGRAM_BUSINESS_ACCOUNT_ID: 'ig' },
      probe: {
        pageLinkStatus: 'matched',
        publisherTokenStatus: 'matched',
        publisherTokenSourceStatus: 'matched',
        pageTaskStatus: 'granted',
        publishPermissionStatus: 'granted',
      },
    });
    expect(v.state).toBe(READY);
  });

  it('does not report ready when a token and account ID exist but publishing probes are unavailable', () => {
    const v = classifyInstagram({
      env: { INSTAGRAM_ACCESS_TOKEN: 'ig-token', INSTAGRAM_BUSINESS_ACCOUNT_ID: 'ig' },
      probe: { pageLinkStatus: 'unavailable' },
    });
    expect(v.state).toBe(ACTION_REQUIRED);
  });

  it('does not report ready when Page and scope match but publisher token identity is unavailable', () => {
    const v = classifyInstagram({
      env: { INSTAGRAM_ACCESS_TOKEN: 'ig-token', INSTAGRAM_BUSINESS_ACCOUNT_ID: 'ig' },
      probe: {
        pageLinkStatus: 'matched',
        publisherTokenStatus: 'unavailable',
        publishPermissionStatus: 'granted',
      },
    });
    expect(v.state).toBe(ACTION_REQUIRED);
  });

  it('does not report ready when the configured Page token came from another user token/app grant', () => {
    const v = classifyInstagram({
      env: { INSTAGRAM_ACCESS_TOKEN: 'ig-token', INSTAGRAM_BUSINESS_ACCOUNT_ID: 'ig' },
      probe: {
        pageLinkStatus: 'matched',
        publisherTokenStatus: 'matched',
        publisherTokenSourceStatus: 'mismatch',
        pageTaskStatus: 'granted',
        publishPermissionStatus: 'granted',
      },
    });
    expect(v.state).toBe(ACTION_REQUIRED);
    expect(v.reason).toMatch(/same Page and user token/);
  });

  it('requires action when the publisher token resolves but Meta has not granted publish scope', () => {
    const v = classifyInstagram({
      env: { INSTAGRAM_ACCESS_TOKEN: 'ig-token', INSTAGRAM_BUSINESS_ACCOUNT_ID: 'ig' },
      probe: {
        pageLinkStatus: 'matched',
        publisherTokenStatus: 'matched',
        publishPermissionStatus: 'missing',
      },
    });
    expect(v.state).toBe(ACTION_REQUIRED);
  });

  it('requires action when Meta does not expose the Page link and does not infer that ids prove it', () => {
    const v = classifyInstagram({
      env: { FB_PAGE_ID: 'page', INSTAGRAM_BUSINESS_ACCOUNT_ID: 'ig' },
      probe: { pageLinkStatus: 'unverified' },
    });
    expect(v.state).toBe(ACTION_REQUIRED);
    expect(v.reason).toMatch(/cannot be verified against the Facebook Page/);
    expect(isActionable(v.state)).toBe(true);
  });

  it('requires action when the Page exposes a different account than the configured id', () => {
    const v = classifyInstagram({
      env: { INSTAGRAM_ACCESS_TOKEN: 'ig-token', INSTAGRAM_BUSINESS_ACCOUNT_ID: 'ig-configured' },
      probe: { pageLinkStatus: 'mismatch' },
    });
    expect(v.state).toBe(ACTION_REQUIRED);
    expect(v.reason).toMatch(/does not match INSTAGRAM_BUSINESS_ACCOUNT_ID/);
  });

  it('does not call a configured id alone a verified Page link', () => {
    const v = classifyInstagram({
      env: { FB_PAGE_ID: 'p', INSTAGRAM_BUSINESS_ACCOUNT_ID: 'ig' },
      probe: { pageLinkStatus: 'unverified' },
    });
    expect(v.state).toBe(ACTION_REQUIRED);
  });

  it('is a missing credential, not a wait, when nothing was ever submitted', () => {
    const v = classifyInstagram({ env: {}, probe: {} });
    expect(v.state).toBe(CREDENTIAL_MISSING);
    expect(isActionable(v.state)).toBe(true);
  });

  it('requires the target account id when only an access token is configured', () => {
    expect(classifyInstagram({ env: { INSTAGRAM_ACCESS_TOKEN: 'token' } }).state).toBe(ACTION_REQUIRED);
  });

  it('uses the direct Instagram Login identity probe without requiring a Facebook Page link', () => {
    const verdict = classifyInstagram({
      env: {
        INSTAGRAM_PUBLISHING_AUTH_MODE: 'instagram_login',
        INSTAGRAM_LOGIN_ACCESS_TOKEN: 'direct-token',
        INSTAGRAM_LOGIN_USER_ID: '17841400000000000',
        INSTAGRAM_LOGIN_GRANTED_SCOPES: 'instagram_business_basic,instagram_business_content_publish',
      },
      probe: { loginPublisherStatus: 'matched' },
    });
    expect(verdict.state).toBe(READY);
    expect(verdict.reason).toMatch(/professional account and its basic and content-publishing scopes were granted/);
  });

  it('does not report direct Login ready when its server-side token is missing or identity mismatches', () => {
    expect(classifyInstagram({
      env: { INSTAGRAM_PUBLISHING_AUTH_MODE: 'instagram_login', INSTAGRAM_LOGIN_USER_ID: '17841400000000000' },
      probe: { loginPublisherStatus: 'matched' },
    }).state).toBe(CREDENTIAL_MISSING);
    expect(classifyInstagram({
      env: {
        INSTAGRAM_PUBLISHING_AUTH_MODE: 'instagram_login',
        INSTAGRAM_LOGIN_ACCESS_TOKEN: 'direct-token',
        INSTAGRAM_LOGIN_USER_ID: '17841400000000000',
        INSTAGRAM_LOGIN_GRANTED_SCOPES: 'instagram_business_basic,instagram_business_content_publish',
      },
      probe: { loginPublisherStatus: 'mismatch' },
    }).state).toBe(ACTION_REQUIRED);
    expect(classifyInstagram({
      env: {
        INSTAGRAM_PUBLISHING_AUTH_MODE: 'instagram_login',
        INSTAGRAM_LOGIN_ACCESS_TOKEN: 'direct-token',
        INSTAGRAM_LOGIN_USER_ID: '17841400000000000',
      },
      probe: { loginPublisherStatus: 'matched' },
    }).state).toBe(ACTION_REQUIRED);
  });
});

describe('TikTok — browser publishing owner decision', () => {
  it('keeps API credentials from clearing the external policy hold', () => {
    for (const env of [
      {},
      { TIKTOK_ACCESS_TOKEN: 'act...' },
      { TIKTOK_REFRESH_TOKEN: 'r', TIKTOK_CLIENT_KEY: 'k', TIKTOK_CLIENT_SECRET: 's' },
      { TIKTOK_ACCESS_TOKEN: 'a', TIKTOK_PRIVACY_LEVEL: 'PUBLIC_TO_EVERYONE' },
    ]) {
      const v = classifyTikTok({ env, probe: { appLive: true } });
      expect(v.state).toBe(AWAITING_EXTERNAL_APPROVAL);
      expect(v.reason).toMatch(/Content Posting API/);
      expect(isActionable(v.state)).toBe(false);
    }
  });

  it('reports the owner-approved browser uploader as ready without claiming API approval', () => {
    const v = classifyTikTok({ env: { SOCIAL_ROBOT_TIKTOK_BROWSER_PUBLISHING_OWNER_APPROVED: 'true' } });
    expect(v.state).toBe(READY);
    expect(v.reason).toContain('does not claim Content Posting API approval');
  });
});

describe('Reddit — the refusal that is not a wait', () => {
  it('is path-refused, never awaiting-external-approval', () => {
    const v = classifyReddit({ env: {} });
    expect(v.state).toBe(PATH_REFUSED);
    expect(isExternalWait(v.state)).toBe(false);
    // A refusal is work to do (find another path), not patience to exercise.
    expect(isActionable(v.state)).toBe(true);
  });

  it('carries the denial date and states that no publishing route is approved', () => {
    const v = classifyReddit({ env: {} });
    expect(v.reason).toContain(REDDIT_DATA_API_DENIED_ON);
    expect(v.reason).toMatch(/no approved alternative publishing route is currently configured/i);
  });

  it('does not treat credentials alone as approval to use the Data API', () => {
    const v = classifyReddit({ env: { REDDIT_CLIENT_ID: 'id', REDDIT_CLIENT_SECRET: 'sec' } });
    expect(v.state).toBe(PATH_REFUSED);
    expect(v.reason).toMatch(/REDDIT_DATA_API_APPROVED=true/);
  });

  it('reopens the classic path only with explicit approval and credentials', () => {
    const v = classifyReddit({ env: {
      REDDIT_DATA_API_APPROVED: 'true',
      REDDIT_CLIENT_ID: 'id',
      REDDIT_CLIENT_SECRET: 'sec',
    } });
    expect(v.state).toBe(READY);
  });

  it('reports missing credentials if approval is recorded but credentials are absent', () => {
    expect(classifyReddit({ env: { REDDIT_DATA_API_APPROVED: 'true' } }).state).toBe(CREDENTIAL_MISSING);
  });

  it('treats whitespace-only credentials as absent', () => {
    expect(classifyReddit({ env: { REDDIT_CLIENT_ID: '   ', REDDIT_CLIENT_SECRET: '\t' } }).state).toBe(PATH_REFUSED);
  });
});

describe('classifyAll / actionableChannels', () => {
  it('covers every channel exactly once', () => {
    const all = classifyAll({ env: {}, probes: {} });
    expect(all.map((v) => v.channel).sort()).toEqual(['instagram', 'reddit', 'tiktok']);
  });

  it('keeps TikTok external waits out of actionable while Instagram verification remains actionable', () => {
    const all = classifyAll({
      env: { FB_PAGE_ID: 'p', INSTAGRAM_BUSINESS_ACCOUNT_ID: 'ig', TIKTOK_CLIENT_KEY: 'k' },
      probes: { instagram: { pageLinkStatus: 'matched' }, tiktok: { appLive: true } },
    });
    expect(actionableChannels(all).map((v) => v.channel).sort()).toEqual(['instagram', 'reddit']);
    expect(instagramSetupActionChannels(all).map((v) => v.channel)).toEqual(['instagram']);
  });

  it('recognizes the owner-approved browser publishing routes as ready', () => {
    const all = classifyAll({
      env: {
        SOCIAL_ROBOT_INSTAGRAM_BROWSER_PUBLISHING_OWNER_APPROVED: 'true',
        SOCIAL_ROBOT_TIKTOK_BROWSER_PUBLISHING_OWNER_APPROVED: 'true',
      },
      probes: {},
    });
    expect(all.find((v) => v.channel === 'instagram')?.state).toBe(READY);
    expect(all.find((v) => v.channel === 'tiktok')?.state).toBe(READY);
  });

  it('keeps the Instagram setup issue open for both incomplete linkage and missing credentials', () => {
    const all = classifyAll({ env: {}, probes: {} });
    expect(instagramSetupActionChannels(all).map((v) => v.channel)).toEqual(['instagram']);
  });

  it('surfaces an eligible channel whose credential quietly arrived — the RC_TO_ENV failure mode', () => {
    // Instagram RC params existed for days while load-rc-env.mjs did not map
    // them; a token without its target account id still needs action.
    const all = classifyAll({
      env: { INSTAGRAM_ACCESS_TOKEN: 'EAAG', TIKTOK_ACCESS_TOKEN: 'act' },
      probes: {},
    });
    expect(actionableChannels(all).map((v) => v.channel).sort()).toEqual(['instagram', 'reddit']);
  });

  it('never throws on a completely empty environment', () => {
    expect(() => classifyAll()).not.toThrow();
    expect(classifyAll()).toHaveLength(3);
  });

  it('formats one aligned line per channel', () => {
    const lines = formatVerdictTable(classifyAll({ env: {}, probes: {} })).split('\n');
    expect(lines).toHaveLength(3);
    expect(lines.every((l) => /\S/.test(l))).toBe(true);
  });

  it('does not reopen activation for a ready channel with a recent confirmed ledger post', () => {
    const now = Date.now();
    const verdicts = classifyAll({
      env: {
        SOCIAL_ROBOT_INSTAGRAM_BROWSER_PUBLISHING_OWNER_APPROVED: 'true',
        SOCIAL_ROBOT_TIKTOK_BROWSER_PUBLISHING_OWNER_APPROVED: 'true',
      },
    });
    const recent = new Date(now - 12 * 60 * 60 * 1000).toISOString();
    const ledgers = {
      instagram: { posted: [{ id: 'ig-post', ts: recent }] },
      tiktok: { posted: [{ id: 'tt-post', ts: recent }] },
    };

    expect(latestConfirmedPostMs(ledgers.instagram)).toBe(Date.parse(recent));
    expect(readyChannelsNeedingActivation(verdicts, ledgers, { now })).toEqual([]);
  });

  it('keeps the activation alert fail-closed for a missing, stale, or timestamp-less ledger', () => {
    const now = Date.now();
    const verdicts = classifyAll({
      env: {
        SOCIAL_ROBOT_INSTAGRAM_BROWSER_PUBLISHING_OWNER_APPROVED: 'true',
        SOCIAL_ROBOT_TIKTOK_BROWSER_PUBLISHING_OWNER_APPROVED: 'true',
      },
    });
    const stale = new Date(now - (READY_POST_MAX_AGE_HOURS + 1) * 60 * 60 * 1000).toISOString();
    const pending = readyChannelsNeedingActivation(verdicts, {
      instagram: { posted: [{ id: 'stale', ts: stale }] },
      tiktok: { posted: [{ id: 'legacy-no-time' }] },
    }, { now });

    expect(pending.map((v) => v.channel)).toEqual(['instagram', 'tiktok']);
  });
});

import { describe, expect, it } from 'vitest';
import {
  FRESH_LINKS_SALT,
  NOTIFY_SALT,
  freshLinksPercent,
  inFreshLinksGroup,
  isFreshLinksHoldout,
  linkBucket,
  inRotationLinksGroup,
  rotationLinksPercent,
  ROTATION_LINKS_SALT,
} from '../build-plugins/shared/freshLinksExperiment.mjs';
import { RC_TO_ENV, SITE_ONLY_RC_KEYS } from '../scripts/load-rc-env.mjs';

describe('fresh job links experiment', () => {
  it.each([
    ['job-1', 16],
    ['svar-spitalverbund-ar-07411f3f4838', 83],
  ])('keeps the S1-1 fresh bucket for %s', (id, fresh) => {
    expect(linkBucket(id, FRESH_LINKS_SALT)).toBe(fresh);
  });

  it.each([undefined, '', 'abc', '50', '080'])('defaults to off for %s', (value) => {
    expect(freshLinksPercent({ JOB_FRESH_LINKS_PERCENT: value })).toBe(0);
  });

  it('accepts only the explicit 80 and 100 percent rollouts', () => {
    expect(freshLinksPercent({ JOB_FRESH_LINKS_PERCENT: ' 80 ' })).toBe(80);
    expect(freshLinksPercent({ JOB_FRESH_LINKS_PERCENT: '100' })).toBe(100);
    expect(freshLinksPercent({})).toBe(0);
  });

  it.each([undefined, '', 'abc', '50', '080'])('keeps rotation off for unsupported value %s', (value) => {
    expect(rotationLinksPercent({ JOB_ROTATION_LINKS_PERCENT: value })).toBe(0);
  });

  it('accepts only the explicit rotation rollout values', () => {
    expect(rotationLinksPercent({ JOB_ROTATION_LINKS_PERCENT: ' 33 ' })).toBe(33);
    expect(rotationLinksPercent({ JOB_ROTATION_LINKS_PERCENT: '60' })).toBe(60);
    expect(rotationLinksPercent({ JOB_ROTATION_LINKS_PERCENT: ' 80 ' })).toBe(80);
    expect(rotationLinksPercent({ JOB_ROTATION_LINKS_PERCENT: '100' })).toBe(100);
    expect(rotationLinksPercent({})).toBe(0);
  });

  it('maps the S1-2 fresh rollout to the site environment without a client alias', () => {
    expect(SITE_ONLY_RC_KEYS.has('JOB_FRESH_LINKS_PERCENT')).toBe(true);
    expect(RC_TO_ENV.JOB_FRESH_LINKS_PERCENT).toEqual(['JOB_FRESH_LINKS_PERCENT']);
  });

  it('maps the S1-3 rotation rollout as a site-only key', () => {
    expect(SITE_ONLY_RC_KEYS.has('JOB_ROTATION_LINKS_PERCENT')).toBe(true);
    expect(RC_TO_ENV.JOB_ROTATION_LINKS_PERCENT).toEqual(['JOB_ROTATION_LINKS_PERCENT']);
  });

  it('keeps one stable group and one holdout at 80 percent', () => {
    expect(inFreshLinksGroup('job-1', 80)).toBe(true);
    expect(isFreshLinksHoldout('job-1', 80)).toBe(false);
    expect(inFreshLinksGroup('svar-spitalverbund-ar-07411f3f4838', 80)).toBe(false);
    expect(isFreshLinksHoldout('svar-spitalverbund-ar-07411f3f4838', 80)).toBe(true);
  });

  it('includes every identified offer at 100 and neither cohort when off', () => {
    expect(inFreshLinksGroup('svar-spitalverbund-ar-07411f3f4838', 100)).toBe(true);
    expect(isFreshLinksHoldout('svar-spitalverbund-ar-07411f3f4838', 100)).toBe(false);
    expect(inFreshLinksGroup('', 100)).toBe(false);
    expect(isFreshLinksHoldout('', 80)).toBe(false);
    expect(inFreshLinksGroup('job-1', 0)).toBe(false);
    expect(isFreshLinksHoldout('job-1', 0)).toBe(false);
  });

  it('uses an independent stable salt for the rotation cohort', () => {
    expect(ROTATION_LINKS_SALT).not.toBe(FRESH_LINKS_SALT);
    expect(inRotationLinksGroup('job-1', 33)).toBe(linkBucket('job-1', ROTATION_LINKS_SALT) < 33);
    expect(inRotationLinksGroup('job-1', 0)).toBe(false);
  });

  it('pins an independent notification cohort salt for S1-5', () => {
    expect(NOTIFY_SALT).toBe('s1-notify-2026-12');
    expect(NOTIFY_SALT).not.toBe(FRESH_LINKS_SALT);
    expect(NOTIFY_SALT).not.toBe(ROTATION_LINKS_SALT);
  });
});

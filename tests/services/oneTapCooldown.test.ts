// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ONE_TAP_COOLDOWN_KEY,
  ONE_TAP_COOLDOWN_STEPS_MS,
  clearOneTapCooldown,
  isFedCmPromptContext,
  isOneTapCoolingDown,
  recordOneTapRefusal,
} from '@/services/oneTapCooldown';

const DAY = 24 * 60 * 60 * 1000;
const T0 = Date.now();

function stored(): { level: number; until: number } | null {
  const raw = window.localStorage.getItem(ONE_TAP_COOLDOWN_KEY);
  return raw ? JSON.parse(raw) : null;
}

describe('One Tap FedCM refusal cooldown', () => {
  beforeEach(() => {
    clearOneTapCooldown();
  });

  it('escalates one day, one week, four weeks, then stays at four weeks', () => {
    expect(ONE_TAP_COOLDOWN_STEPS_MS).toEqual([DAY, 7 * DAY, 28 * DAY]);

    recordOneTapRefusal(T0);
    expect(stored()).toEqual({ level: 1, until: T0 + DAY });
    expect(isOneTapCoolingDown(T0 + DAY - 1)).toBe(true);
    expect(isOneTapCoolingDown(T0 + DAY)).toBe(false);

    const t1 = T0 + DAY;
    recordOneTapRefusal(t1);
    expect(stored()).toEqual({ level: 2, until: t1 + 7 * DAY });

    const t2 = t1 + 7 * DAY;
    recordOneTapRefusal(t2);
    expect(stored()).toEqual({ level: 3, until: t2 + 28 * DAY });

    const t3 = t2 + 28 * DAY;
    recordOneTapRefusal(t3);
    expect(stored()).toEqual({ level: 3, until: t3 + 28 * DAY });
  });

  it('does not escalate on a second refusal inside the same window', () => {
    recordOneTapRefusal(T0);
    recordOneTapRefusal(T0 + 60_000);
    expect(stored()).toEqual({ level: 1, until: T0 + DAY });
  });

  it('forgets every refusal after a One Tap sign-in', () => {
    recordOneTapRefusal(T0);
    clearOneTapCooldown();
    expect(isOneTapCoolingDown(T0 + 1)).toBe(false);
    expect(window.localStorage.getItem(ONE_TAP_COOLDOWN_KEY)).toBeNull();

    recordOneTapRefusal(T0 + 2);
    expect(stored()).toEqual({ level: 1, until: T0 + 2 + DAY });
  });

  it('treats a corrupt stored value as no cooldown', () => {
    for (const raw of ['not json', '{"level":0,"until":123}', '{"level":"x"}', 'null', '[]']) {
      window.localStorage.setItem(ONE_TAP_COOLDOWN_KEY, raw);
      expect(isOneTapCoolingDown(T0)).toBe(false);
    }
    recordOneTapRefusal(T0);
    expect(stored()).toEqual({ level: 1, until: T0 + DAY });
  });
});

describe('isFedCmPromptContext', () => {
  afterEach(() => {
    delete (window as unknown as Record<string, unknown>).IdentityCredential;
  });

  it('follows the presence of the FedCM API', () => {
    delete (window as unknown as Record<string, unknown>).IdentityCredential;
    expect(isFedCmPromptContext()).toBe(false);
    (window as unknown as Record<string, unknown>).IdentityCredential = function IdentityCredential() {};
    expect(isFedCmPromptContext()).toBe(true);
  });
});

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { APPLICATION_CONTACTS_PROMISE_RC_KEY, contactsPromiseIsOn } from '../services/applicationContactsPromise';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const KEY = 'jobBoard.assisted.benefit.contacts';
const KEY_PATTERN = new RegExp(KEY.replace(/\./g, '\\.'), 'g');

describe('the «chi contattare in azienda» line in the offers', () => {
  it('is on only for the exact word on; anything else leaves the offer as it was', () => {
    expect(contactsPromiseIsOn('on')).toBe(true);
    expect(contactsPromiseIsOn(' ON ')).toBe(true);
    for (const value of [null, undefined, '', 'off', 'shadow', 'true', '1', 'onn']) expect(contactsPromiseIsOn(value)).toBe(false);
  });

  it('reads the public key, which the allowlist delivers and the client defaults to off', () => {
    expect(APPLICATION_CONTACTS_PROMISE_RC_KEY).toBe('APPLICATION_CONTACTS_PROMISE');
    expect(read('functions/src/publicConfigKeys.js')).toContain("'APPLICATION_CONTACTS_PROMISE'");
    expect(read('services/firebase.ts')).toMatch(/APPLICATION_CONTACTS_PROMISE:\s*'off'/);
  });

  it('has one conditional sentence in the four languages, with no number and no certain promise', () => {
    const conditional = {
      it: /se ci sono nomi pubblici/,
      en: /if public names exist/,
      de: /sofern es öffentliche Namen gibt/,
      fr: /si nous trouvons des personnes citées sur des sources publiques/,
    };
    for (const [locale, pattern] of Object.entries(conditional)) {
      const line = read(`services/locales/${locale}-core.ts`).split('\n').find((row) => row.includes(`'${KEY}'`)) ?? '';
      expect(line, locale).toMatch(pattern);
      expect(line, locale).not.toMatch(/\d/);
    }
  });

  it('is mounted behind the switch in the offer and in the concierge page, and nowhere else', () => {
    const offer = read('components/community/AssistedApplicationOffer.tsx');
    expect(offer).toContain('useApplicationContactsPromise()');
    expect(offer).toMatch(/const benefitsPanel = contactsPromise \? \(/);
    expect(offer.match(KEY_PATTERN)).toHaveLength(1);
    const concierge = read('components/community/ApplicationConciergePortal.tsx');
    expect(concierge).toMatch(/\{contactsPromise \? \(/);
    expect(concierge.match(KEY_PATTERN)).toHaveLength(1);
  });
});

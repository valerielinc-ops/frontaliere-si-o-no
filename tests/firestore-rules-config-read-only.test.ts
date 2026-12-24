import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { directRules, matchBlock } from './helpers/firestoreRulesBlock';

// Static twin of the emulator cases in firestore-rules-consent-write.test.ts,
// which pull-request CI does not run.
describe('firestore.rules — config', () => {
  const rules = readFileSync(resolve(import.meta.dirname, '..', 'firestore.rules'), 'utf8');
  const config = directRules(matchBlock(rules, 'match /config/{docId}'));

  it('is readable and not writable by clients', () => {
    expect(config.match(/allow [^;]+;/g)).toEqual(['allow read: if true;', 'allow write: if false;']);
  });
});

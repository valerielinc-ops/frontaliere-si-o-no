import assert from 'node:assert/strict';
import test from 'node:test';
import { crawlerSourceBlobMatches } from '../scripts/lib/crawler-generation-contract.mjs';

const original = {
  crawlerKey: 'fixture',
  jobs: [{
    id: 'one',
    sourceLang: 'de',
    title: 'Pflege',
    titleByLocale: { de: 'Pflege' },
    descriptionByLocale: { de: 'Beschreibung' },
    needsRetranslation: true,
  }],
};

function matches(update) {
  const blobs = { before: JSON.stringify(original), after: JSON.stringify(update, null, 2) };
  return crawlerSourceBlobMatches((oid) => blobs[oid], 'after', { state: 'present', blobOid: 'before' });
}

test('translation and serialization preserve an already delivered crawler slice', () => {
  const translated = structuredClone(original);
  translated.jobs[0].titleByLocale.it = 'Assistenza';
  translated.jobs[0].descriptionByLocale.it = 'Descrizione';
  delete translated.jobs[0].needsRetranslation;
  assert.equal(matches(translated), true);
  assert.equal(matches(original), true);
});

test('missing rows, changed source facts and absent files fail verification', () => {
  assert.equal(matches({ ...original, jobs: [] }), false);
  assert.equal(matches({ ...original, jobs: [{ ...original.jobs[0], id: 'other' }] }), false);
  assert.equal(matches({ ...original, jobs: [{
    ...original.jobs[0], titleByLocale: { de: 'Geändert' },
  }] }), false);
  assert.equal(matches({ ...original, jobs: [{
    ...original.jobs[0], descriptionByLocale: { de: 'Geändert' },
  }] }), false);
  assert.equal(crawlerSourceBlobMatches(() => assert.fail(), null, { state: 'present', blobOid: 'before' }), false);
  assert.equal(crawlerSourceBlobMatches(() => assert.fail(), 'after', { state: 'absent', blobOid: null }), false);
});

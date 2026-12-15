import test from 'node:test';
import assert from 'node:assert/strict';

import {
  canonicalPhotoSourceUrl,
  photoRecordCollision,
} from '../packages/articles/engine/shared/generatedImageEngine.mjs';

test('photo collision keys ignore URL case, query, fragment, encoding and trailing slash', () => {
  assert.equal(
    canonicalPhotoSourceUrl('HTTPS://WWW.PEXELS.COM/photo/caf%C3%A8/?utm_source=feed#credit'),
    'https://www.pexels.com/photo/caf%C3%A8',
  );

  assert.deepEqual(
    photoRecordCollision(
      {
        kind: 'photo',
        scope: 'article-hero',
        sourcePageUrl: 'https://www.pexels.com/photo/caf%C3%A8/',
      },
      [{
        scope: 'article-hero',
        assetId: 'legacy-credit.json',
        sourcePageUrl: 'https://www.pexels.com/photo/caf%c3%a8',
      }],
    ),
    {
      type: 'sourcePageUrl',
      value: 'https://www.pexels.com/photo/caf%C3%A8',
      assetId: 'legacy-credit.json',
    },
  );
});

test('an Openverse photo collides with the same WordPress page and ignores Pexels pages', () => {
  const used = [{
    scope: 'article-hero',
    assetId: 'earlier-openverse-cover',
    provider: 'openverse',
    sourcePageUrl: 'https://wordpress.org/photos/photo/0a1b2c3d4e/',
  }, {
    scope: 'article-hero',
    assetId: 'earlier-pexels-cover',
    provider: 'pexels',
    sourcePageUrl: 'https://www.pexels.com/photo/museum-hall-123/',
  }];

  assert.deepEqual(
    photoRecordCollision({
      kind: 'photo',
      scope: 'article-hero',
      provider: 'openverse',
      sourcePageUrl: 'https://wordpress.org/photos/photo/0a1b2c3d4e',
    }, used),
    {
      type: 'sourcePageUrl',
      value: 'https://wordpress.org/photos/photo/0a1b2c3d4e',
      assetId: 'earlier-openverse-cover',
    },
  );
  assert.equal(
    photoRecordCollision({
      kind: 'photo',
      scope: 'article-hero',
      provider: 'openverse',
      sourcePageUrl: 'https://wordpress.org/photos/photo/ffffffffff/',
    }, used),
    null,
  );
});

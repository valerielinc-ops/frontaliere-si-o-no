// These repository files entered the original CI program through tests/.
// Keep them in the blocking program. Type-only imports let the sparse gate
// report deliberately unmaterialized modules using its regular TS2307 path.

// Preserve the DOM globals and Firebase/Vitest augmentations from test imports.
import type {} from '@firebase/rules-unit-testing';
import type {} from '@testing-library/jest-dom/vitest';
import type {} from '@testing-library/react';
import type {} from '@testing-library/user-event';

import type {} from '../../../.github/actions/claude-codex-fallback/bridge-transport.mjs';
import type {} from '../../../.github/actions/claude-codex-fallback/child-lifecycle.mjs';
import type {} from '../../../.github/actions/claude-codex-fallback/gh-bridge-server.mjs';
import type {} from '../../../.github/actions/claude-codex-fallback/git-bridge-server.mjs';
import type {} from '../../../.github/actions/claude-codex-fallback/response-artifact.mjs';
import type {} from '../../../.github/actions/claude-codex-fallback/sanitize-git-config.mjs';
import type {} from '../../../.github/corpus-workflows/observers/scripts/lib/github-actions-read-client.mjs';
import type {} from '../../../data/border-routing-geometry.json';
import type {} from '../../../data/canton-location-aliases.json';
import type {} from '../../../data/pharmacy-duties-ticino-status.json';
import type {} from '../../../data/pharmacy-duty-week-recovery.json';
import type {} from '../../../data/pharmacy-enrichment-sources.json';
import type {} from '../../../data/swiss-articles-data.ts';
import type {} from '../../../data/ustat-rss-ticino.json';
import type {} from '../../../packages/articles/content/blog-body-ch/de/naturalizzazione-canton-san-gallo-procedura.ts';
import type {} from '../../../packages/articles/content/blog-body-ch/de/tassi-interesse-svizzera-bassi.ts';
import type {} from '../../../packages/articles/content/blog-meta-ch-de.ts';
import type {} from '../../../packages/articles/content/blog-meta-ch-en.ts';
import type {} from '../../../packages/articles/content/blog-meta-ch-fr.ts';
import type {} from '../../../packages/articles/content/blog-meta-ch-it.ts';
import type {} from '../../../packages/articles/content/blog-meta-de.ts';
import type {} from '../../../packages/articles/content/blog-meta-en.ts';
import type {} from '../../../packages/articles/content/blog-meta-fr.ts';
import type {} from '../../../packages/articles/content/blog-meta-it.ts';
import type {} from '../../../packages/articles/content/blogArticleIds.ts';
import type {} from '../../../public/data/fuel-prices.json';
import type {} from '../../fixtures/rheinfelden-corridor-osm.json';
import type {} from '../../lib/section-shard-slugs.json';
import type {} from '../../../services/locales/blog-meta-ch-de.ts';
import type {} from '../../../services/locales/blog-meta-ch-en.ts';
import type {} from '../../../services/locales/blog-meta-ch-fr.ts';
import type {} from '../../../services/locales/blog-meta-ch-it.ts';
import type {} from '../../../services/locales/blog-meta-de.ts';
import type {} from '../../../services/locales/blog-meta-en.ts';
import type {} from '../../../services/locales/blog-meta-fr.ts';
import type {} from '../../../services/locales/blog-meta-it.ts';

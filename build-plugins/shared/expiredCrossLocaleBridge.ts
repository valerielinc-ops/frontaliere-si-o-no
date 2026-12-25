import { ROBOTS_NOINDEX_FOLLOW } from '../constants';
import { JOB_BOARD_NOINDEX_TARGET_MARKER } from './jobBoardNoindexTargetMarker.mjs';
import { inlineScriptJson } from './inlineJsonScript';
import { readLiveMetaAttr, scanLiveMetaTags } from '../../scripts/lib/live-meta-tags.mjs';

export function hasNoindexRobotsMeta(html: string): boolean {
  for (const raw of scanLiveMetaTags(String(html || ''))) {
    if (readLiveMetaAttr(raw, 'name').toLowerCase() !== 'robots') continue;
    if (/\bnoindex\b/i.test(readLiveMetaAttr(raw, 'content'))) return true;
  }
  return false;
}

export function markJobBoardNoindexTargetHtml(html: string): string {
  return hasNoindexRobotsMeta(html) ? insertJobBoardNoindexTargetMarker(html) : html;
}

/** For a page whose robots tag the caller knows to be `noindex`. */
export function insertJobBoardNoindexTargetMarker(html: string): string {
  if (html.includes(JOB_BOARD_NOINDEX_TARGET_MARKER)) return html;
  return html.replace('</head>', ' ' + JOB_BOARD_NOINDEX_TARGET_MARKER + '\n </head>');
}

export function noindexJobAliasHtml(html: string): string {
  const noindexTag = ROBOTS_NOINDEX_FOLLOW.trim();
  const robotsMeta = /<meta\b(?=[^>]*\bname\s*=\s*["']?robots["']?)[^>]*>/i;
  const existingRobotsTag = html.match(robotsMeta)?.[0];
  if (existingRobotsTag === noindexTag) return markJobBoardNoindexTargetHtml(html);
  const noindexHtml = existingRobotsTag
    ? html.replace(robotsMeta, noindexTag)
    : html.replace('</head>', ' ' + noindexTag + '\n </head>');
  return markJobBoardNoindexTargetHtml(noindexHtml);
}

export function writeExpiredCrossLocaleBridgeHtml(input: {
  path: string;
  baseHtml: string;
  targetSlug: string;
  alreadyBridge?: boolean;
  write: (path: string, html: string) => void;
}): string {
  const bridgeHtml = input.alreadyBridge
    ? input.baseHtml
    : input.baseHtml.replace(
      '</head>',
      ' <script>window.__BRIDGE_TARGET_SLUG__=' + inlineScriptJson(input.targetSlug) + ';</script>\n </head>',
    );
  const noindexHtml = noindexJobAliasHtml(bridgeHtml);
  input.write(input.path, noindexHtml);
  return noindexHtml;
}

#!/usr/bin/env node
/**
 * run.mjs — the Playwright robot that publishes queued Instagram and TikTok
 * content from the owner's browser profile on the agents' Mac host.
 *
 *   node scripts/social-robot/run.mjs                    # dry run (default)
 *   node scripts/social-robot/run.mjs --publish          # press, if Remote Config says live
 *   node scripts/social-robot/run.mjs --platform=tiktok  # owner-approved uploader
 *   node scripts/social-robot/run.mjs --login            # owner: log in once, then close the window
 *
 * Instagram's Insights and Community browser routes stay held until their
 * separate Meta permission flags are verified. Business Suite Inbox is
 * read-only because it does not reliably identify inbound direction and
 * message age; permitted community actions and static Stories use the
 * explicitly selected Graph API path. The owner has explicitly selected the
 * existing browser uploader for Instagram and TikTok; this records owner
 * authorization, not approval of either platform's API product.
 *
 * What it publishes: data/<channel>-queue.json on origin/main, filled by the
 * daily posters (see scripts/lib/social-publish-queue.mjs). What it records:
 * nothing in the repository directly — on a confirmed publish it dispatches
 * social-robot-confirm.yml, which writes the ledger on main.
 *
 * Effective mode = the command line AND Remote Config: --publish presses the
 * button only when SOCIAL_ROBOT_PUBLISHING_MODE is `live`; `off` stops posting; absent
 * or unknown → dry run. In a dry run it goes up to the publish button, takes a
 * screenshot and stops.
 *
 * Env:
 *   SOCIAL_ROBOT_PUBLISHING_MODE off | dry | live (Remote Config; posting only)
 *   SOCIAL_ROBOT_MODE           off | dry | live (Remote Config; Community/Insights)
 *   META_INSTAGRAM_BROWSER_PUBLISHING_APPROVED
 *                              legacy Meta route-approval flag; exactly `true` permits queueing
 *   SOCIAL_ROBOT_INSTAGRAM_BROWSER_PUBLISHING_OWNER_APPROVED
 *                              owner permission for the existing browser publisher
 *   SOCIAL_ROBOT_TIKTOK_BROWSER_PUBLISHING_OWNER_APPROVED
 *                              owner permission for the existing browser uploader
 *   META_INSTAGRAM_BROWSER_INSIGHTS_APPROVED
 *                              Dashboard reader is held unless exactly `true`
 *   META_INSTAGRAM_BROWSER_COMMUNITY_APPROVED
 *                              browser inbox worker is held unless exactly `true`
 *   SOCIAL_ROBOT_SITE_REPO     the site checkout whose origin/main holds the queue
 *                              (default: the repository this file is in)
 *   SOCIAL_ROBOT_STATE_DIR     profile, journal, diagnostics
 *                              (default: ~/Library/Application Support/frontaliere/social-robot)
 *   SOCIAL_ROBOT_BROWSER_PATH  browser binary (default: Google Chrome, else cached Chromium)
 *   SOCIAL_ROBOT_INSIGHTS_SOURCE browser (selected by default) | graph | off
 *                              browser Insights/community need separate flags;
 *                              Graph community is an explicit selection
 *   INSTAGRAM_ACCESS_TOKEN / INSTAGRAM_BUSINESS_ACCOUNT_ID
 *                              optional explicit Graph fallback credentials
 *   FB_PAGE_ID / FB_PAGE_ACCESS_TOKEN
 *                              optional Conversations API credentials
 *   TRUSTED_GH_BIN / PATH      `gh` = the workspace coordinator shim
 *
 * Install the twice-a-day launchd job: bash scripts/social-robot/launchd.sh install
 */
import { existsSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { createGithubIssue, resolveGithubIssue } from '../lib/github-issue-creator.mjs';
import {
  collectInstagramBrowserSnapshots,
  mergeInstagramBrowserSnapshots,
} from '../lib/instagram-insights-browser.mjs';
import { runInstagramCommunityBrowserAutomation } from '../lib/instagram-community-browser.mjs';
import { resolveInstagramCommunityMode, runInstagramCommunityAutomation } from '../lib/instagram-community-automation.mjs';
import { getFirestoreDb } from '../lib/firestore-admin.mjs';
import { mergeInstagramCommunityOutcomeSnapshots } from '../lib/instagram-community-outcomes.mjs';
import { buildSocialRobotDeliverySnapshot } from '../lib/social-robot-delivery-health.mjs';
import { SOCIAL_CHANNELS, resolveSocialPublishingMode, resolveSocialRobotMode } from '../lib/social-publish-queue.mjs';
import {
  isInstagramBrowserCommunityApproved,
  isInstagramBrowserInsightsApproved,
  isInstagramBrowserPublishingApproved,
  isTikTokBrowserPublishingApproved,
  isTikTokStudioBrowserInsightsApproved,
  partitionAutomatedDeliveryChannels,
} from '../lib/social-automation-policy.mjs';
import {
  loadPrivateSocialNativeInsights,
  mergePrivateInstagramStoryState,
  mergePrivateTikTokStudioSnapshots,
  toInstagramBrowserSnapshotDocument,
  updatePrivateSocialNativeInsights,
} from '../lib/social-native-insights-store.mjs';
import { acquireLock, defaultStateDir, diagnosticsDir, downloadsDir, openProfile, pruneRobotState, resolveBrowserLaunch } from './lib/browser.mjs';
import { START_JITTER_MAX_MS, fileJournalStore, randomBetween } from './lib/cadence.mjs';
import { instagramStoryFlow, resolveStoryMode, STORY_CHANNEL } from './lib/instagram-story.mjs';
import { DEFAULT_TIKTOK_USERNAME, FLOWS, aiLabelOptions, INSTAGRAM_HOME, captureDiagnostics, classifyError, findTikTokPublishedPost, resolveTikTokMusicVariant, stepTracker } from './lib/flows.mjs';
import { SITE_REPO, downloadEntryFiles, ghConfirmDispatcher, gitMainReader, runRobot } from './lib/robot.mjs';
import { withSingleFlightLockAsync } from '../lib/single-flight-lock.mjs';
import { collectTikTokStudioSnapshots } from './lib/tiktok-studio-insights.mjs';
import { resolveThreadsWebMode, runThreadsWeb } from './lib/threads-web.mjs';
import { configureSocialRobotRuntime } from './lib/runtime.mjs';
import { renewLinkedInMember } from './lib/oauth-reauth.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export function parseArgs(argv) {
  const opts = { mode: 'dry-run', platforms: [...SOCIAL_CHANNELS], login: false, jitter: false, help: false };
  if (argv[0] === '--reauth') {
    if (argv[1] !== 'linkedin' || argv.length > 3 || (argv.length === 3 && argv[2] !== '--force')) {
      throw new Error('usage: --reauth linkedin [--force]');
    }
    return { ...opts, reauth: true, force: argv[2] === '--force' };
  }
  if (argv.length === 1 && argv[0] === '--login-linkedin') return { ...opts, loginLinkedIn: true };
  for (const arg of argv) {
    if (arg === '--publish') opts.mode = 'publish';
    else if (arg === '--dry-run') opts.mode = 'dry-run';
    else if (arg === '--login') opts.login = true;
    else if (arg === '--jitter') opts.jitter = true;
    else if (arg === '-h' || arg === '--help') opts.help = true;
    else if (arg.startsWith('--platform=')) {
      const value = arg.slice('--platform='.length);
      opts.platforms = value === 'all' ? [...SOCIAL_CHANNELS] : value.split(',');
      for (const p of opts.platforms) if (!SOCIAL_CHANNELS.includes(p)) throw new Error(`unknown platform: ${p}`);
    } else throw new Error(`unknown argument: ${arg}`);
  }
  return opts;
}

const stamp = (at) => new Date(at).toISOString().replace(/[:.]/g, '-');

export function runHasErrors({ results = [], confirmationRetries = [], community = null, insights = null, tiktokStudioInsights = null, deliveryTelemetry = null } = {}) {
  return (Array.isArray(results) && results.some((r) => r.outcome === 'error' || r.outcome === 'unconfirmed'))
    || (Array.isArray(confirmationRetries) && confirmationRetries.some((retry) => retry.confirmDispatched !== true))
    || deliveryTelemetry?.status === 'write-failed'
    || community?.status === 'api-error'
    || community?.status === 'partial'
    || community?.status === 'credentials-missing'
    || community?.status === 'login-required'
    || community?.status === 'browser-unavailable'
    || community?.outcomesPersisted === false
    || insights?.status === 'api-error'
    || insights?.status === 'login-required'
    || insights?.status === 'page-error'
    || ['page-error', 'partial', 'login-required', 'challenge'].includes(tiktokStudioInsights?.status);
}

export function filterAutomatedDeliveryPlatforms(platforms, env = process.env) {
  return partitionAutomatedDeliveryChannels(platforms, {
    instagramBrowserPublishingApproved: isInstagramBrowserPublishingApproved(env),
    tiktokBrowserPublishingApproved: isTikTokBrowserPublishingApproved(env),
  });
}

function readLocalJson(file) {
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function writeJsonAtomically(file, value, options = 'utf8') {
  mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.tmp-${process.pid}`;
  writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, options);
  renameSync(temporary, file);
}

async function runTikTokStudioInsights({ context, reader, stateDir }) {
  const localPath = path.join(stateDir, 'tiktok-studio-insights.json');
  const page = await context.newPage();
  try {
    const result = await collectTikTokStudioSnapshots({ page, ledger: reader.readLedger('tiktok') });
    if (result.snapshots.length) {
      const saved = await withSingleFlightLockAsync(`${localPath}.persist.lock`, async () => {
        const existing = readLocalJson(localPath)?.snapshots;
        const snapshots = mergePrivateTikTokStudioSnapshots(existing, result.snapshots);
        writeJsonAtomically(localPath, { snapshots }, { encoding: 'utf8', mode: 0o600 });
      });
      if (!saved.acquired) return { status: 'partial', candidates: result.candidates, additions: 0 };
    }
    return { status: result.status, candidates: result.candidates, exactLedgerMatches: result.exactLedgerMatches, additions: result.snapshots.length };
  } catch (error) {
    const code = error?.errorClass;
    return { status: ['login-required', 'challenge'].includes(code) ? code : 'page-error' };
  } finally {
    await page.close().catch(() => {});
  }
}

function resolveInsightsSource(env = process.env) {
  const source = String(env.SOCIAL_ROBOT_INSIGHTS_SOURCE || '').trim().toLowerCase();
  const selected = ['browser', 'graph', 'off'].includes(source) ? source : 'browser';
  return selected === 'browser' && !isInstagramBrowserInsightsApproved(env) ? 'off' : selected;
}

function resolveCommunitySource(env = process.env) {
  const selected = String(env.SOCIAL_ROBOT_INSIGHTS_SOURCE || '').trim().toLowerCase();
  if (selected === 'graph' || selected === 'off') return selected;
  return isInstagramBrowserCommunityApproved(env) ? 'browser' : 'off';
}

function resolveInsightsWindows(env = process.env) {
  const raw = String(env.INSTAGRAM_INSIGHTS_WINDOWS || '').trim();
  let values = [];
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      values = Array.isArray(parsed) ? parsed : [];
    } catch {
      values = raw.split(',');
    }
  }
  const windows = [...new Set(values
    .map((value) => Number(value))
    .filter((value) => Number.isInteger(value) && value > 0 && value <= 168))]
    .sort((a, b) => a - b);
  return windows.length ? windows : [24, 72];
}

async function runBrowserInsights({ context, reader, stateDir, mode, log = console }) {
  if (mode === 'off' || resolveInsightsSource() !== 'browser') {
    return { status: 'disabled', additions: [], candidates: 0, source: resolveInsightsSource() };
  }
  const localPath = path.join(stateDir, 'instagram-insights.json');
  const page = await context.newPage();
  try {
    const privateDocument = await loadPrivateSocialNativeInsights(await getFirestoreDb());
    const remoteExisting = toInstagramBrowserSnapshotDocument(privateDocument);
    const localExisting = readLocalJson(localPath);
    const existing = mergeInstagramBrowserSnapshots(remoteExisting, {
      additions: localExisting?.posts || [],
    });
    const windows = resolveInsightsWindows();
    const ledger = reader.readLedger('instagram');
    let document = existing;
    const passes = [];
    const additions = [];
    let candidates = 0;
    let matched = 0;
    let cards = 0;
    let skipped = [];
    for (const windowHours of windows) {
      const result = await collectInstagramBrowserSnapshots({
        page,
        ledger,
        existing: document,
        asOf: new Date(),
        windowHours,
        log,
      });
      passes.push({
        windowHours,
        status: result.status,
        candidates: result.candidates || 0,
        matched: result.matched || 0,
        additions: result.additions?.length || 0,
      });
      candidates += result.candidates || 0;
      matched += result.matched || 0;
      cards += result.cards || 0;
      skipped = [...skipped, ...(result.skipped || [])];
      if (result.additions?.length) {
        document = mergeInstagramBrowserSnapshots(document, result, { generatedAt: new Date(), windowHours });
        additions.push(...result.additions);
        writeJsonAtomically(localPath, document);
      }
    }
    return {
      status: additions.length ? 'snapshots-added' : 'nothing-collected',
      source: 'browser',
      windows,
      passes,
      additions,
      candidates,
      matched,
      cards,
      skipped,
      output: additions.length ? localPath : undefined,
    };
  } catch (error) {
    return {
      status: 'page-error',
      source: 'browser',
      additions: [],
      candidates: 0,
      skipped: [{ reason: 'browser-insights-failed', message: String(error.message || error).slice(0, 180) }],
    };
  } finally {
    await page.close().catch(() => {});
  }
}

async function login({ stateDir, platforms }) {
  const delivery = filterAutomatedDeliveryPlatforms(platforms);
  for (const held of delivery.held) console.warn(`⏸️  ${held.channel}: ${held.reason}`);
  if (delivery.allowed.length === 0) return;
  const context = await openProfile({ stateDir });
  for (const p of delivery.allowed) {
    const page = await context.newPage();
    await page.goto(INSTAGRAM_HOME).catch(() => {});
  }
  console.log('🔑 Log in on every tab, then close the browser window. Nothing is read or saved but the profile itself.');
  await new Promise((resolve) => context.on('close', resolve));
}

async function loginLinkedIn(stateDir) {
  const context = await openProfile({ stateDir });
  const closed = new Promise((resolve) => context.once('close', resolve));
  try {
    const page = await context.newPage();
    console.log('Completa l’accesso LinkedIn nella finestra e poi chiudila.');
    await page.goto('https://www.linkedin.com/').catch(() => {});
    await closed;
  } finally {
    await context.close().catch(() => {});
  }
}

async function reauthorizeMember(stateDir, force = false) {
  let status;
  try {
    status = await renewLinkedInMember({ env: process.env, stateDir, openProfile, force });
  } catch {
    status = 'reauth-failed';
  }
  console.log(`LinkedIn member reauth: ${status}`);
  return ['off', 'dry-due', 'not-due', 'daily-limit', 'renewed'].includes(status);
}

async function main() {
  configureSocialRobotRuntime();
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(readUsage());
    return 0;
  }
  const stateDir = defaultStateDir();
  const release = acquireLock(stateDir);
  if (!release) {
    console.log('ℹ️  another robot run holds the profile — skipping');
    return 0;
  }
  try {
    if (opts.reauth) return await reauthorizeMember(stateDir, opts.force) ? 0 : 1;
    if (opts.loginLinkedIn) {
      await loginLinkedIn(stateDir);
      return 0;
    }
    if (opts.login) {
      await login({ stateDir, platforms: opts.platforms });
      return 0;
    }
    const requestedPlatforms = [...opts.platforms];
    const delivery = filterAutomatedDeliveryPlatforms(requestedPlatforms);
    opts.platforms = delivery.allowed;
    for (const held of delivery.held) {
      console.warn(`⏸️  ${held.channel}: ${held.reason}`);
    }
    const stateCleanup = pruneRobotState(stateDir);
    if (stateCleanup.errors.length) {
      throw new Error('social robot state cleanup failed: ' + stateCleanup.errors.join('; '));
    }
    const rcMode = resolveSocialRobotMode();
    const publishingMode = resolveSocialPublishingMode();
    const launch = resolveBrowserLaunch();
    console.log(`─── social robot — ${opts.mode}, SOCIAL_ROBOT_PUBLISHING_MODE=${publishingMode}, SOCIAL_ROBOT_MODE=${rcMode}, browser ${launch.kind} ───`);
    if (opts.jitter) await new Promise((r) => setTimeout(r, randomBetween(Math.random, { min: 0, max: START_JITTER_MAX_MS })));

    const reauthOk = opts.mode !== 'publish' || await reauthorizeMember(stateDir);
    const repoDir = process.env.SOCIAL_ROBOT_SITE_REPO || path.resolve(__dirname, '..', '..');
    const reader = gitMainReader({ repoDir });
    let context = null;
    const page = async () => {
      context ||= await openProfile({ stateDir, launch });
      return context.pages()[0] || context.newPage();
    };
    try {
      const robotStartedAt = new Date();
      const labelOptions = aiLabelOptions(process.env);
      const robotResult = await runRobot({
        cliMode: opts.mode,
        rcMode: publishingMode,
        platforms: opts.platforms,
        confirmationPlatforms: requestedPlatforms,
        reader,
        socialPublishAccountId: process.env.INSTAGRAM_BUSINESS_ACCOUNT_ID,
        socialPublishRepoRoot: repoDir,
        journalStore: fileJournalStore(stateDir),
        fetchImages: (entry) => downloadEntryFiles(entry, path.join(downloadsDir(stateDir), entry.channel, entry.id)),
        cleanupFiles: ({ entry }) => {
          const directory = path.join(downloadsDir(stateDir), entry.channel, entry.id);
          rmSync(directory, { recursive: true, force: true });
        },
        // --jitter marks the unattended launchd run: there a queue entry gets
        // one dry run, not one per window; by hand every --dry-run runs.
        repeatDryRun: !opts.jitter,
        // Off by default: the Instagram Story through Business Suite is switched on only by Remote Config (SOCIAL_STORY_MODE).
        storyMode: resolveStoryMode(),
        aiLabelMode: labelOptions.aiLabelMode,
        diagnosticsFor: (channel, entry, at) => path.join(diagnosticsDir(stateDir), `${stamp(at)}-${channel}-${entry?.id || 'none'}`),
        publishWith: async (channel, entry, files, { dryRun, human, diagnosticsDir: dir }) => {
          const p = await page();
          const step = stepTracker();
          const snap = (label, tab = p) => captureDiagnostics(tab, dir, label, { channel, queueId: entry.id, step: step.get() });
          try {
            if (channel === STORY_CHANNEL) {
              return await instagramStoryFlow({
                page: p,
                files,
                video: entry.video,
                dryRun,
                human,
                snap,
                step,
                aiLabelMode: labelOptions.aiLabelMode,
              });
            }
            return await FLOWS[channel]({
              page: p,
              files,
              caption: entry.caption,
              video: entry.video,
              dryRun,
              human,
              snap,
              step,
              musicVariant: channel === 'tiktok' ? resolveTikTokMusicVariant({ queueId: entry.id }) : undefined,
              ...labelOptions,
              targetUsername: channel === 'tiktok' ? (process.env.TIKTOK_USERNAME || DEFAULT_TIKTOK_USERNAME) : undefined,
            });
          } catch (err) {
            const e = classifyError(err);
            e.step ||= step.get();
            await captureDiagnostics(p, dir, 'error', { channel, queueId: entry.id, step: e.step, errorClass: e.errorClass, message: e.message });
            throw e;
          }
        },
        findPublishedPost: async (channel, attempt) => {
          if (channel !== 'tiktok') return null;
          return findTikTokPublishedPost({ page: await page(), caption: attempt.caption });
        },
        dispatchConfirm: ghConfirmDispatcher({ ghBin: process.env.TRUSTED_GH_BIN || 'gh' }),
        reportIssue: ({ title, description, labels }) => {
          process.env.GH_REPO ||= SITE_REPO;
          return createGithubIssue({ title, description, priority: 2, labels, workflow: 'social-robot (Mac host)' });
        },
        resolveIssue: ({ title }) => {
          process.env.GH_REPO ||= SITE_REPO;
          return resolveGithubIssue(title, { workflow: 'social-robot (Mac host)', exactTitle: true });
        },
      });
      const { results, confirmationRetries } = robotResult;
      const deliverySnapshotAt = new Date();
      const deliveryQueues = {};
      const deliveryLedgers = {};
      const deliveryChannels = [
        ...delivery.allowed.map((channel) => ({ channel, state: 'eligible' })),
        ...delivery.held.map(({ channel }) => ({ channel, state: 'policy-held' })),
      ];
      for (const { channel } of deliveryChannels) {
        try {
          deliveryQueues[channel] = reader.readQueue(channel);
        } catch {
          deliveryQueues[channel] = null;
        }
        try {
          deliveryLedgers[channel] = reader.readLedger(channel);
        } catch {
          deliveryLedgers[channel] = null;
        }
      }
      const deliverySnapshot = buildSocialRobotDeliverySnapshot({
        startedAt: robotStartedAt,
        recordedAt: deliverySnapshotAt,
        mode: publishingMode,
        dryRun: robotResult.dryRun,
        channels: deliveryChannels,
        results,
        confirmationRetries,
        queues: deliveryQueues,
        ledgers: deliveryLedgers,
      });
      let deliveryTelemetry = { status: 'write-failed' };
      try {
        const db = await getFirestoreDb();
        await updatePrivateSocialNativeInsights(db, (current) => ({
          ...current,
          generatedAt: deliverySnapshot.recordedAt,
          sources: {
            ...current.sources,
            socialRobotDelivery: {
              ...(current.sources?.socialRobotDelivery || {}),
              status: deliverySnapshot.coverage === 'complete' ? 'available' : 'partial',
              lastAttemptAt: deliverySnapshot.recordedAt,
              latestSnapshotAt: deliverySnapshot.recordedAt,
              ...(deliverySnapshot.coverage === 'complete'
                ? { lastSuccessAt: deliverySnapshot.recordedAt }
                : {}),
            },
          },
          robotDelivery: deliverySnapshot,
        }), { updatedAt: deliverySnapshotAt });
        deliveryTelemetry = { status: 'persisted' };
      } catch (error) {
        console.warn(`⚠️  social robot delivery telemetry could not be persisted (${error.name || 'error'})`);
      }
      // Threads non ha una coda propria: riusa il video explainer in coda per Instagram o TikTok, al più uno al
      // giorno. Come la storia, un suo errore non cambia l'esito degli altri canali.
      let threadsWeb = null;
      const threadsMode = resolveThreadsWebMode();
      if (threadsMode !== 'off' && publishingMode !== 'off' && requestedPlatforms.includes('instagram')) {
        threadsWeb = await runThreadsWeb({
          mode: opts.mode === 'publish' && publishingMode === 'live' ? threadsMode : 'dry',
          stateDir,
          readQueue: (channel) => reader.readQueue(channel),
          openPage: page,
          reportIssue: ({ title, description, labels }) => {
            process.env.GH_REPO ||= SITE_REPO;
            return createGithubIssue({ title, description, priority: 2, labels, workflow: 'social-robot (Mac host)' });
          },
          resolveIssue: ({ title }) => {
            process.env.GH_REPO ||= SITE_REPO;
            return resolveGithubIssue(title, { workflow: 'social-robot (Mac host)', exactTitle: true });
          },
        });
      }
      let community = null;
      let insights = null;
      if (requestedPlatforms.includes('instagram') && rcMode !== 'off') {
        const communityMode = resolveInstagramCommunityMode({ ...process.env, SOCIAL_ROBOT_MODE: rcMode });
        const communitySource = resolveCommunitySource();
        if (communitySource === 'graph') {
          community = await runInstagramCommunityAutomation({
            accountId: process.env.INSTAGRAM_BUSINESS_ACCOUNT_ID,
            accessToken: process.env.INSTAGRAM_ACCESS_TOKEN,
            ledger: reader.readLedger('instagram'),
            statePath: path.join(stateDir, 'instagram-community-state.json'),
            reservationRepoRoot: repoDir,
            mode: communityMode,
            now: robotStartedAt,
            log: console,
          });
        } else if (communitySource === 'browser') {
          context ||= await openProfile({ stateDir, launch });
          community = await runInstagramCommunityBrowserAutomation({
            context,
            mode: communityMode,
            log: console,
          });
        } else if (String(process.env.SOCIAL_ROBOT_INSIGHTS_SOURCE || '').trim().toLowerCase() !== 'off') {
          community = {
            status: 'disabled',
            reason: 'Meta express permission for browser-based community automation is unverified',
          };
        } else {
          community = { status: 'disabled' };
        }
        const publishedStories = Array.isArray(community?.publishedStories) ? community.publishedStories : [];
        if (community?.outcomes || publishedStories.length > 0) {
          try {
            const db = await getFirestoreDb();
            const asOf = new Date();
            await updatePrivateSocialNativeInsights(db, (current) => ({
              ...current,
              ...(community?.outcomes ? {
                communityOutcomes: mergeInstagramCommunityOutcomeSnapshots(current.communityOutcomes, community.outcomes),
              } : {}),
              ...mergePrivateInstagramStoryState(current, {
                publicationAdditions: publishedStories,
                asOf,
              }),
            }), { updatedAt: asOf });
            community.outcomesPersisted = true;
            community.storyPublicationsPersisted = true;
          } catch (error) {
            community.outcomesPersisted = false;
            community.storyPublicationsPersisted = false;
            community.errors = [...(Array.isArray(community.errors) ? community.errors : []), `private outcome persistence failed: ${String(error?.message || error).replace(/access_token[=:][^\s&]+/giu, 'access_token=[REDACTED]').slice(0, 180)}`];
            if (!['api-error', 'partial', 'credentials-missing', 'login-required', 'browser-unavailable'].includes(community.status)) {
              community.status = 'partial';
            }
          }
        }
        if (community) {
          community.storyPublicationCount = publishedStories.length;
          delete community.publishedStories;
        }
        if (resolveInsightsSource() === 'browser') {
          context ||= await openProfile({ stateDir, launch });
        }
        insights = await runBrowserInsights({ context, reader, stateDir, mode: rcMode, log: console });
        if (resolveInsightsSource() === 'off'
          && String(process.env.SOCIAL_ROBOT_INSIGHTS_SOURCE || '').trim().toLowerCase() !== 'off') {
          insights.reason = 'Meta express permission for browser-based Insights collection is unverified';
        }
      }
      let tiktokStudioInsights = null;
      if (requestedPlatforms.includes('tiktok') && rcMode !== 'off' && isTikTokStudioBrowserInsightsApproved()) {
        try {
          context ||= await openProfile({ stateDir, launch });
          tiktokStudioInsights = await runTikTokStudioInsights({ context, reader, stateDir });
        } catch {
          tiktokStudioInsights = { status: 'page-error' };
        }
      }
      console.log(JSON.stringify({ results, threadsWeb, community, insights, tiktokStudioInsights, deliveryTelemetry }));
      return !reauthOk || runHasErrors({ results, confirmationRetries, community, insights, tiktokStudioInsights, deliveryTelemetry }) ? 1 : 0;
    } finally {
      if (context) await context.close().catch(() => {});
    }
  } finally {
    release();
  }
}

function readUsage() {
  return [
    'node scripts/social-robot/run.mjs [--dry-run | --publish] [--platform=instagram|tiktok|all] [--jitter]',
    'node scripts/social-robot/run.mjs --login [--platform=...] | --login-linkedin',
    'node scripts/social-robot/run.mjs --reauth linkedin [--force]',
    '',
    '--publish presses the button only when Remote Config SOCIAL_ROBOT_PUBLISHING_MODE=live. See scripts/social-robot/README.md.',
    '--jitter (the launchd job) waits up to 20 minutes first and takes each queue entry to the button once in a dry run.',
  ].join('\n');
}

const invokedDirectly = (() => {
  try {
    return Boolean(process.argv[1]) && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
  } catch {
    return false;
  }
})();

if (invokedDirectly) {
  main()
    .then((code) => process.exit(code))
    .catch((err) => {
      console.error(`❌ social robot: ${err.message}`);
      process.exit(1);
    });
}

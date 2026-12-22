import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { getFirestoreDb } from '../lib/firestore-admin.mjs';
import { getLinkedInMemberAccessToken } from '../lib/linkedin-member-access-token.mjs';
import {
  SOCIAL_VIDEO_LEDGER_FILES,
  markSocialPublishReservationPublished,
  releaseSocialPublishReservation,
  reserveSocialPublishBatch,
  socialPublishReservationKey,
} from '../lib/social-publish-reservations.mjs';
import { facebookReels } from './facebook.mjs';
import { appendVideoLedger, readVideoLedger, videoProgress } from './ledger.mjs';
import { linkedinMemberVideo, linkedinTokenStatus } from './linkedin.mjs';
import { readVerifiedVideo, selectManifest, videoMode } from './manifest.mjs';
import { publishVideo, recoverDryVideo } from './publish.mjs';
import { VideoApiError } from './http.mjs';
import { threadsProfile } from './threads-oauth.mjs';
import { threadsVideo } from './threads.mjs';
import { youtubeAccessToken } from './youtube-oauth.mjs';
import { youtubeShorts } from './youtube.mjs';

const MODE_KEYS = Object.freeze({
  facebook: 'SOCIAL_VIDEO_FACEBOOK_MODE',
  linkedinMember: 'SOCIAL_VIDEO_LINKEDIN_MODE',
  youtube: 'SOCIAL_VIDEO_YOUTUBE_MODE',
  threads: 'SOCIAL_VIDEO_THREADS_MODE',
});

const platform = process.argv[2];
const env = process.env;
const project = process.cwd();
const now = new Date();

function output(name, value) {
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `${name}=${value}\n`);
}

async function run() {
  if (!Object.hasOwn(MODE_KEYS, platform)) throw new Error('Canale video non supportato');
  const config = MODE_KEYS[platform];
  const configured = videoMode(env[config]);
  const mode = configured === 'dry' && env.SOCIAL_VIDEO_MANUAL !== 'true' ? 'off' : configured;
  const recovery = [env.SOCIAL_VIDEO_RECOVERY_ACCOUNT, env.SOCIAL_VIDEO_RECOVERY_SHA, env.SOCIAL_VIDEO_RECOVERY_FINGERPRINT];
  const recover = recovery.some(Boolean);
  const isK = ['facebook', 'linkedinMember'].includes(platform);
  if (recover && (env.SOCIAL_VIDEO_MANUAL !== 'true' || mode !== 'dry' || !isK
      || recovery[0] !== (platform === 'facebook' ? env.FB_PAGE_ID : env.LINKEDIN_MEMBER_URN)
      || !recovery.slice(1).every((value) => /^[a-f0-9]{64}$/u.test(value ?? '')))) {
    throw new Error('Recupero dry non autorizzato');
  }
  output('mode', mode);
  if (mode === 'off') {
    console.log(`${platform}: off`);
    return;
  }

  let adapter;
  if (platform === 'facebook') {
    adapter = facebookReels({ accountId: env.FB_PAGE_ID, token: env.FB_PAGE_ACCESS_TOKEN });
  } else if (platform === 'threads') {
    const token = env.SERVER_THREADS_ACCESS_TOKEN;
    const { id: accountId } = await threadsProfile(token);
    adapter = threadsVideo({ accountId, token });
  } else if (platform === 'youtube') {
    if (mode === 'live' && !env.SERVER_YOUTUBE_UPLOAD_CHECKPOINT_KEY) throw new Error('Chiave checkpoint YouTube assente');
    adapter = youtubeShorts({
      token: mode === 'live' ? await youtubeAccessToken(env) : undefined,
      checkpointKey: env.SERVER_YOUTUBE_UPLOAD_CHECKPOINT_KEY,
    });
  } else {
    const token = recover ? env.LINKEDIN_MEMBER_ACCESS_TOKEN : await getLinkedInMemberAccessToken({ env });
    if (!recover) {
      const status = await linkedinTokenStatus({
        token, clientId: env.LINKEDIN_MEMBER_CLIENT_ID, clientSecret: env.LINKEDIN_MEMBER_CLIENT_SECRET, now,
      });
      output('token_status', status.expiring ? 'expiring' : 'valid');
      output('token_days_left', status.daysLeft);
    }
    adapter = linkedinMemberVideo({ accountId: env.LINKEDIN_MEMBER_URN, token });
  }

  const db = await getFirestoreDb();
  const progress = videoProgress(db, platform, adapter.accountId, mode);
  if (recover) {
    const result = await recoverDryVideo({ adapter, progress, sha256: recovery[1], fingerprint: recovery[2] });
    output('outcome', result.outcome);
    console.log(`${platform}: ${result.outcome}`);
    return;
  }
  const daily = { db, platform, capGroup: 'video', accountId: adapter.accountId, now };
  const keyFor = (state) => socialPublishReservationKey(platform, 'video', state.sha256);
  const ledgerPath = join(project, SOCIAL_VIDEO_LEDGER_FILES[platform]);
  const result = await publishVideo({
    platform,
    mode,
    adapter,
    progress,
    requireDryProof: isK || platform === 'threads',
    previousDry: videoProgress(db, platform, adapter.accountId, 'dry'),
    reservations: {
      async claim(state) {
        const [decision] = await reserveSocialPublishBatch({
          ...daily, repoRoot: project, reservations: [{ key: keyFor(state), pendingGroup: 'video' }],
        });
        return decision;
      },
      mark: (state, publishedAt) => markSocialPublishReservationPublished({
        ...daily, key: keyFor(state), publishAt: state.startedAt, publishedAt,
      }),
      release: (state) => releaseSocialPublishReservation({ ...daily, key: keyFor(state), publishAt: state.startedAt }),
    },
    readLedger: () => readVideoLedger(ledgerPath),
    appendLedger: (rows, row) => appendVideoLedger(ledgerPath, rows, row),
    select: (seen) => selectManifest(join(project, 'data/social-explainer'), now, adapter.limits, seen, env.SOCIAL_AI_LABEL_MODE),
    download: readVerifiedVideo,
    now,
    aiLabelMode: env.SOCIAL_AI_LABEL_MODE,
  });
  output('outcome', result.outcome);
  const receipt = result.nativePostId ?? result.mediaId;
  if (receipt && (platform === 'youtube' ? /^[-\w]{11}$/u.test(receipt) : /^(?:\d{5,32}|urn:li:(?:share|ugcPost|video):[-\w]+)$/u.test(receipt))) {
    output('native_id', receipt);
    console.log(`Ricevuta nativa: ${receipt}`);
  }
  console.log(`${platform}: ${result.outcome}${result.evidence ? ` (${result.evidence})` : ''}`);
}

try {
  await run();
} catch (error) {
  // Le API di terzi e gli SDK possono includere URL firmate o credenziali
  // nelle proprie eccezioni. Non inoltrare il body o lo stack del provider.
  const phase = error instanceof VideoApiError && error.phase ? ` (${error.phase}/${error.reason})` : '';
  const detail = error instanceof VideoApiError && error.detail ? ` [${error.detail}]` : '';
  const refused = error instanceof VideoApiError && error.refused ? ` [rifiutato: ${error.refused}]` : '';
  console.error(`${platform}: il giro video è fallito${phase}${Number.isInteger(error?.status) ? ` (HTTP ${error.status})` : ''}${detail}${refused}`);
  process.exitCode = 1;
}

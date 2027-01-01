/**
 * Candidatura spontanea (scheda 18b), lato server, dati e robot. Datori, nomi, ruoli e URL sono inventati.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  isSpontaneousChannelFresh, isSpontaneousJobId, isSpontaneousOrder, normalizeDesiredArea, normalizeDesiredRole,
  spontaneousOrderTitle,
} from '../functions/src/lib/spontaneousApplication.js';
import { spontaneousJobId } from '../functions/src/lib/spontaneousChannelId.js';
import {
  isSpontaneousApplicationsEnabled, parsePublishedChannels, readSpontaneousChannel, resetSpontaneousChannelsCache,
  spontaneousAlreadyApplied, spontaneousCheckoutFields, spontaneousChannelGone,
} from '../functions/src/assistedApplicationSpontaneous.js';
import { buildPublicChannels, channelLanguage, publishPublicChannels } from '../scripts/lib/spontaneous-channels-public.mjs';
import { applicationDestinationDiversionHint, applicationDiversionHint } from '../scripts/assisted-application/lib/portal/stages.mjs';
import { documentsSystemPrompt, documentsUserText } from '../functions/src/assistedApplicationAiPrompts.js';
import {
  spontaneousMatch, spontaneousPostingText, spontaneousRequirements,
} from '../scripts/assisted-application/lib/spontaneous-draft.mjs';
import { retiredSliceRows } from '../scripts/assemble-jobs-dataset.mjs';

const NOW = Date.parse('2027-03-10T09:00:00.000Z');
const iso = (daysAgo: number) => new Date(NOW - daysAgo * 86_400_000).toISOString();
const ID = spontaneousJobId('employer-demo');
const compact = (overrides = {}) => ({
  employerKey: 'employer-demo', companyKey: 'demo-ag', company: 'Demo AG', url: 'https://demo.example/lavora-con-noi/',
  canton: 'TI', location: 'Lugano', titleLang: 'it', sourceCrawler: 'demo', firstSeenAt: iso(90), evidence: 'page',
  lastSeenAt: iso(5), lastVerifiedAt: iso(5), status: 'active', ...overrides,
});
const published = (records: any[] = [{ ...buildPublicChannels({ channels: [compact()] }).channels[0] }]) => ({ version: 1, count: records.length, channels: records });
const fetchOf = (data: unknown, status = 200) => (async () => ({
  ok: status === 200, status, headers: { get: () => null }, text: async () => JSON.stringify(data), json: async () => data,
})) as unknown as typeof fetch;

beforeEach(() => resetSpontaneousChannelsCache());

describe('desired role and order identity', () => {
  it('asks a short role with a letter, and no address', () => {
    expect(normalizeDesiredRole('  Infermiere   di notte ')).toBe('Infermiere di notte');
    expect(normalizeDesiredRole('')).toBe('');
    expect(normalizeDesiredRole('12')).toBe('');
    expect(normalizeDesiredRole('https://example.test')).toBe('');
    expect(normalizeDesiredRole('scrivimi a nome@example.test')).toBe('');
    expect(normalizeDesiredRole('x'.repeat(200))).toHaveLength(80);
  });
  it('keeps the area optional and simple', () => {
    expect(normalizeDesiredArea('')).toBe('');
    expect(normalizeDesiredArea('Reparto cure')).toBe('Reparto cure');
    expect(normalizeDesiredArea('www.example.test')).toBe('');
  });
  it('recognizes only its own id and kind', () => {
    expect(isSpontaneousJobId(ID)).toBe(true);
    expect(isSpontaneousJobId('ext-abc')).toBe(false);
    expect(isSpontaneousJobId('abc123')).toBe(false);
    expect(isSpontaneousOrder({ applicationKind: 'spontaneous' })).toBe(true);
    expect(isSpontaneousOrder({})).toBe(false);
    expect(spontaneousOrderTitle('it', 'Infermiere')).toBe('Candidatura spontanea: Infermiere');
  });
  it('uses one id per employer', () => {
    expect(spontaneousJobId('employer-demo')).toBe(ID);
    expect(spontaneousJobId('other')).not.toBe(ID);
  });
  it('trusts a channel only while its evidence is recent', () => {
    expect(isSpontaneousChannelFresh(compact({ lastVerifiedAt: iso(59) }), NOW)).toBe(true);
    expect(isSpontaneousChannelFresh(compact({ lastVerifiedAt: iso(61) }), NOW)).toBe(false);
    expect(isSpontaneousChannelFresh(compact({ evidence: 'feed', lastSeenAt: iso(27), lastVerifiedAt: iso(300) }), NOW)).toBe(true);
    expect(isSpontaneousChannelFresh(compact({ evidence: 'feed', lastSeenAt: iso(29) }), NOW)).toBe(false);
    expect(isSpontaneousChannelFresh(compact({ lastVerifiedAt: null }), NOW)).toBe(false);
  });
});

describe('public copy of the channels', () => {
  // Every path lives under one temporary directory: nothing here reads the checkout's data.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'spontaneous-public-'));
  beforeEach(() => {
    fs.rmSync(path.join(tmp, 'data'), { recursive: true, force: true });
    fs.rmSync(path.join(tmp, 'public'), { recursive: true, force: true });
    fs.mkdirSync(path.join(tmp, 'data'));
  });
  afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const writeSource = (channels: object[]) => fs.writeFileSync(
    path.join(tmp, 'data', 'spontaneous-channels.json'),
    JSON.stringify({ version: 1, count: channels.length, channels }),
  );
  const readCopy = () => JSON.parse(fs.readFileSync(path.join(tmp, 'public', 'data', 'spontaneous-channels.json'), 'utf8'));

  it('adds the id, keeps active channels only and no internal fields', () => {
    const result = buildPublicChannels({ channels: [compact(), compact({ employerKey: 'gone', status: 'inactive' })] });
    expect(result.count).toBe(1);
    expect(result.channels[0]).toMatchObject({ id: ID, company: 'Demo AG', evidence: 'page' });
    expect(result.channels[0]).not.toHaveProperty('sourceCrawler');
    expect(result.channels[0]).not.toHaveProperty('employerKey');
  });
  it('keeps the mark of a channel that opens a list, and adds none to the others', () => {
    expect(buildPublicChannels({ channels: [compact({ listing: true })] }).channels[0]).toMatchObject({ id: ID, listing: true });
    expect(buildPublicChannels({ channels: [compact()] }).channels[0]).not.toHaveProperty('listing');
  });
  it('writes only on change, and never empties a full copy', () => {
    writeSource([compact()]);
    expect(publishPublicChannels(tmp)).toMatchObject({ written: true, count: 1 });
    expect(publishPublicChannels(tmp)).toMatchObject({ written: false });
    writeSource([]);
    expect(publishPublicChannels(tmp).written).toBe(false);
    expect(readCopy().count).toBe(1);
  });
  it('leaves the copy alone when the source cannot be read', () => {
    expect(publishPublicChannels(tmp)).toMatchObject({ written: false, reason: 'source_unreadable' });
  });
  it('always names a language: the recorded one, else the title\'s, else an unambiguous canton\'s, else leaves the channel out', () => {
    expect(channelLanguage({ titleLang: 'de', canton: 'TI' })).toBe('de');
    expect(channelLanguage({ titleLang: '', title: 'Initiativbewerbung', canton: 'TI' })).toBe('de');
    expect(channelLanguage({ titleLang: 'xx', canton: 'TI' })).toBe('it');
    expect(channelLanguage({ titleLang: '', canton: 'ge' })).toBe('fr');
    expect(channelLanguage({ titleLang: '', canton: 'ZH' })).toBe('de');
    for (const canton of ['BE', 'FR', 'VS', 'GR', '', 'ZZ']) expect(channelLanguage({ titleLang: '', canton })).toBe('');
    const result = buildPublicChannels({ channels: [compact({ titleLang: '', canton: 'TI' }), compact({ employerKey: 'x', titleLang: '', canton: 'BE' })] });
    expect(result.channels.map((channel: any) => channel.titleLang)).toEqual(['it']);
    expect(result.count).toBe(1);
  });
  it('is a copy outside the job data: it writes only its own file', () => {
    writeSource([compact()]);
    publishPublicChannels(tmp);
    expect(fs.readdirSync(path.join(tmp, 'data'))).toEqual(['spontaneous-channels.json']);
    expect(fs.readdirSync(path.join(tmp, 'public', 'data'))).toEqual(['spontaneous-channels.json']);
  });
});

describe('server: the official channel', () => {
  it('flag: only `on` opens it', async () => {
    expect(await isSpontaneousApplicationsEnabled(async () => 'on')).toBe(true);
    expect(await isSpontaneousApplicationsEnabled(async () => ' ON ')).toBe(true);
    expect(await isSpontaneousApplicationsEnabled(async () => 'off')).toBe(false);
    expect(await isSpontaneousApplicationsEnabled(async () => '')).toBe(false);
    expect(await isSpontaneousApplicationsEnabled(async () => { throw new Error('rc down'); })).toBe(false);
  });
  it('refuses a file that is not complete', () => {
    expect(parsePublishedChannels({ version: 1, count: 2, channels: published().channels })).toBeNull();
    expect(parsePublishedChannels({ version: 2, count: 0, channels: [] })).toBeNull();
    expect(parsePublishedChannels(published())?.get(ID)?.company).toBe('Demo AG');
  });
  it('opens a fresh channel, closes a missing or stale one, and knows nothing from a broken file', async () => {
    expect((await readSpontaneousChannel(ID, { fetchImpl: fetchOf(published()), nowMs: NOW })).status).toBe('open');
    resetSpontaneousChannelsCache();
    expect((await readSpontaneousChannel(spontaneousJobId('other'), { fetchImpl: fetchOf(published()), nowMs: NOW })).status).toBe('gone');
    resetSpontaneousChannelsCache();
    const stale = published([{ ...published().channels[0], lastVerifiedAt: iso(100) }]);
    expect((await readSpontaneousChannel(ID, { fetchImpl: fetchOf(stale), nowMs: NOW })).status).toBe('gone');
    resetSpontaneousChannelsCache();
    expect((await readSpontaneousChannel(ID, { fetchImpl: fetchOf({}, 500), nowMs: NOW })).status).toBe('unknown');
    resetSpontaneousChannelsCache();
    expect(await spontaneousChannelGone(ID, fetchOf({}, 500))).toBe(false);
  });
  it('takes employer, address and title from the channel, never from the browser', () => {
    const channel = published().channels[0];
    const result = spontaneousCheckoutFields(channel, {
      jobId: ID, jobUrl: 'https://evil.example/', jobTitle: 'Altro', companyName: 'Altro SA', desiredRole: 'Infermiere', desiredArea: 'Cure', salaryMin: 90000,
    }, 'it') as any;
    expect(result.ok).toBe(true);
    expect(result.body).toMatchObject({ jobId: ID, jobUrl: 'https://demo.example/lavora-con-noi/', companyName: 'Demo AG', jobTitle: 'Candidatura spontanea: Infermiere' });
    expect(result.body.salaryMin).toBeUndefined();
    expect(result.fields).toMatchObject({ applicationKind: 'spontaneous', desiredRole: 'Infermiere', desiredArea: 'Cure', employerLanguage: 'it' });
  });
  it('skips a published channel without a language: it is not offered', () => {
    const withoutLanguage = { ...published().channels[0], id: spontaneousJobId('no-lang'), titleLang: '' };
    const channels = [published().channels[0], withoutLanguage];
    const parsed = parsePublishedChannels({ version: 1, count: 2, channels });
    expect([...parsed!.keys()]).toEqual([ID]);
  });
  it('refuses a channel that opens a list, whatever the role; without the mark nothing changes', () => {
    const channel = published().channels[0];
    for (const desiredRole of ['Infermiere', ' ']) {
      expect(spontaneousCheckoutFields({ ...channel, listing: true }, { desiredRole }, 'it'))
        .toEqual({ ok: false, status: 409, error: 'spontaneous_channel_unavailable' });
    }
    expect(spontaneousCheckoutFields(channel, { desiredRole: 'Infermiere' }, 'it')).toMatchObject({ ok: true });
  });
  it('needs the role', () => {
    expect(spontaneousCheckoutFields(published().channels[0], { desiredRole: ' ' }, 'it')).toMatchObject({ ok: false, status: 400, error: 'spontaneous_role_required' });
  });
});

describe('server: already applied = same employer, spontaneous, last six months', () => {
  const orders = (rows: Record<string, unknown>[]) => ({
    collection: () => ({ where: () => ({ get: async () => ({ docs: rows.map((data, index) => ({ id: `o${index}`, data: () => data })) }) }) }),
  });
  const base = { applicationKind: 'spontaneous', jobId: ID, paymentStatus: 'paid', createdAt: iso(30) };
  const ask = (rows: Record<string, unknown>[], extra = {}) => spontaneousAlreadyApplied({
    firestore: orders(rows), collectionName: 'orders', userId: 'u1', jobId: ID, nowMs: NOW, ...extra,
  } as any);

  it('blocks within six months', async () => { expect(await ask([base])).toEqual({ orderId: 'o0' }); });
  it('lets it through after six months', async () => { expect(await ask([{ ...base, createdAt: iso(200) }])).toBeNull(); });
  it('ignores another employer, an ordinary order, a refund and the request itself', async () => {
    expect(await ask([{ ...base, jobId: spontaneousJobId('other') }])).toBeNull();
    expect(await ask([{ ...base, applicationKind: undefined }])).toBeNull();
    expect(await ask([{ ...base, submissionStatus: 'refunded' }])).toBeNull();
    expect(await ask([{ ...base, paymentStatus: 'pending' }])).toBeNull();
    expect(await ask([{ ...base, checkoutRequestKeyHash: 'h' }], { requestKeyHash: 'h' })).toBeNull();
  });
  it('charge_failed counts only once the sending is proven: it is the charge after the send that failed', async () => {
    const failedCharge = { ...base, paymentOption: 'on_submission', paymentStatus: 'charge_failed' };
    expect(await ask([{ ...failedCharge, submissionStatus: 'submitted' }])).toEqual({ orderId: 'o0' });
    expect(await ask([{ ...failedCharge, submittedAt: iso(20) }])).toEqual({ orderId: 'o0' });
    expect(await ask([failedCharge])).toBeNull();
    expect(await ask([{ ...failedCharge, submissionStatus: 'awaiting_upload' }])).toBeNull();
  });
  it('a «Subito» payment that failed or was abandoned does not block a new checkout', async () => {
    expect(await ask([{ ...base, paymentStatus: 'failed' }])).toBeNull();
    expect(await ask([{ ...base, paymentStatus: 'pending' }])).toBeNull();
    expect(await ask([{ ...base, paymentStatus: 'failed', paymentOption: 'on_submission' }])).toBeNull();
  });
  it('an open «a candidatura inviata» order is already applied, a «Subito» authorization is not an application', async () => {
    expect(await ask([{ ...base, paymentOption: 'on_submission', paymentStatus: 'authorized' }])).toEqual({ orderId: 'o0' });
    expect(await ask([{ ...base, paymentStatus: 'authorized' }])).toBeNull();
  });
  it('counts a registered card («a candidatura inviata») only while the application can still be sent or was sent', async () => {
    const later = { ...base, paymentOption: 'on_submission', paymentStatus: 'authorized' };
    expect(await ask([later])).toEqual({ orderId: 'o0' });
    expect(await ask([{ ...later, submissionStatus: 'submitted', submissionCharge: { status: 'charging' } }])).toEqual({ orderId: 'o0' });
    expect(await ask([{ ...later, submissionCharge: { status: 'not_due' } }])).toBeNull();
    expect(await ask([{ ...later, candidateStaleArchivedAt: iso(2) }])).toBeNull();
    expect(await ask([{ ...later, paymentStatus: 'charge_failed', submissionStatus: 'submitted' }])).toEqual({ orderId: 'o0' });
  });
});

describe('robot: protections against talent pool and unsolicited applications', () => {
  const talentPool = { title: 'Talent pool', url: 'https://careers.example/talent-pool', text: 'Join our talent pool' };
  const unsolicited = { title: 'Application', text: 'This is an unsolicited application' };
  const spontaneousPage = { title: 'Application', pageHeadings: ['Personal information', 'Candidature spontanée'], url: 'https://careers.example/apply/REQ-42' };
  const jobAlert = { title: 'Create a job alert', url: 'https://careers.example/jobalert/' };

  it('an ordinary order is still stopped on a talent pool, an unsolicited form and a spontaneous heading', () => {
    expect(applicationDiversionHint(talentPool)).toBe('talent_pool_or_job_alert');
    expect(applicationDestinationDiversionHint(unsolicited)).toBe('talent_pool_or_job_alert');
    expect(applicationDestinationDiversionHint(spontaneousPage)).toBe('talent_pool_or_job_alert');
    expect(applicationDestinationDiversionHint(spontaneousPage, { designatedUrls: [], spontaneous: false })).toBe('talent_pool_or_job_alert');
    expect(applicationDiversionHint(talentPool, { designatedUrls: [], spontaneous: false })).toBe('talent_pool_or_job_alert');
  });
  it('a spontaneous order crosses them', () => {
    expect(applicationDiversionHint(talentPool, { spontaneous: true })).toBe('');
    expect(applicationDestinationDiversionHint(unsolicited, { spontaneous: true })).toBe('');
    expect(applicationDestinationDiversionHint(spontaneousPage, { spontaneous: true })).toBe('');
  });
  it('a job-alert signup stays a diversion for both', () => {
    expect(applicationDiversionHint(jobAlert)).toBe('talent_pool_or_job_alert');
    expect(applicationDiversionHint(jobAlert, { spontaneous: true })).toBe('talent_pool_or_job_alert');
    expect(applicationDestinationDiversionHint({ title: 'Application', url: 'https://careers.example/job-alerts/' }, { spontaneous: true })).toBe('talent_pool_or_job_alert');
  });
});

describe('draft: letter without a posting', () => {
  const order = { companyName: 'Demo AG', desiredRole: 'Infermiere', desiredArea: 'Cure', employerLanguage: 'de' };
  it('builds neutral requirements, no match, and a text made of role and employer page', () => {
    const requirements = spontaneousRequirements(order) as any;
    expect(requirements.requirements).toEqual([]);
    expect(requirements.roleTitle).toBe('Infermiere');
    expect(requirements.postingLanguage).toBe('de');
    expect(spontaneousMatch().matches).toEqual([]);
    const text = spontaneousPostingText(order, { text: 'Demo AG gestisce una clinica a Lugano.' });
    expect(text).toContain('Infermiere');
    expect(text).toContain('Demo AG gestisce una clinica');
  });
  it('the prompt names no posting only for a spontaneous application, the ordinary prompt is unchanged', () => {
    const ordinary = documentsSystemPrompt('it');
    expect(documentsSystemPrompt('it', { spontaneous: false })).toBe(ordinary);
    const spontaneous = documentsSystemPrompt('it', { spontaneous: true });
    expect(spontaneous.startsWith(ordinary)).toBe(true);
    expect(spontaneous).toContain('UNSOLICITED');
    expect(spontaneous).toMatch(/Never refer to a posting/);
    expect(ordinary).not.toContain('UNSOLICITED');
  });
  it('the user text carries the desired role only for a spontaneous application', () => {
    const args = { candidateName: 'Mario Rossi', profile: {}, requirements: spontaneousRequirements(order), matches: [], answers: [], posting: {}, postingExcerpt: '' } as any;
    expect(documentsUserText(args)).not.toContain('desiredRole');
    expect(documentsUserText({ ...args, spontaneous: { desiredRole: 'Infermiere' } })).toContain('"desiredRole"');
  });
});

describe('what stays out: counts, sitemap, feed, alerts, Indexing API', () => {
  const repoRoot = path.resolve(__dirname, '..');
  const walk = (dir: string): string[] => (fs.existsSync(dir)
    ? fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? walk(path.join(dir, entry.name)) : [path.join(dir, entry.name)]))
    : []);
  it('no build plugin knows the channel file, and in functions only the order and its checks read it', () => {
    const knows = (dir: string) => walk(path.join(repoRoot, dir))
      .filter((file) => /\.(ts|js|mjs)$/.test(file))
      .filter((file) => /spontaneous-channels|spontaneousChannel/.test(fs.readFileSync(file, 'utf8')))
      .map((file) => path.relative(repoRoot, file));
    expect(knows('build-plugins')).toEqual([]);
    expect(knows(path.join('functions', 'src')).every((file) => /functions\/src\/(assistedApplication|lib\/spontaneous)/.test(file))).toBe(true);
  });
  it('a spontaneous row dropped from a crawler slice follows the normal expired route', () => {
    const row = { slug: 'infermiere-demo', url: 'https://demo.example/lavora-con-noi/', title: 'Candidatura spontanea', company: 'Demo AG' };
    const retired = retiredSliceRows([row], []);
    expect(retired.map((job: any) => job.slug)).toEqual(['infermiere-demo']);
  });
});

describe('the data refresh', () => {
  const workflow = fs.readFileSync(path.resolve(__dirname, '..', '.github', 'workflows', 'capture-ats-application-forms.yml'), 'utf8');
  it('verifies at most 20 channels and publishes the copy, in the workflow that already commits data on main', () => {
    expect(workflow).toContain('node scripts/verify-spontaneous-channels.mjs --max 20');
    expect(workflow).toContain('node scripts/publish-spontaneous-channels.mjs');
    expect(workflow.indexOf('verify-spontaneous-channels')).toBeLessThan(workflow.indexOf('git-commit-data.sh'));
    expect(workflow).toContain('spontaneous-channels.json');
    expect(workflow).toContain('--extra-only');
  });
});

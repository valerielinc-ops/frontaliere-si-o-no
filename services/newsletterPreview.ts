import { doc, getDoc, getFirestore } from 'firebase/firestore';
import { getWeeklyFact } from '@/services/newsletter-weekly-fact.mjs';
import { getApp } from '@/services/firebase';
import { buildNewsletter, FEATURED_TOOLS } from '@/services/newsletter-template.mjs';
import {
 matchJobsForSubscriber,
 getFallbackBriefing,
 buildBriefingPrompt,
 buildSubjectPrompt,
 FALLBACK_SUBJECT,
} from '@/services/newsletter-content-core.mjs';
import { reportCaughtError } from '@/services/errorReporter';
import { DEFAULT_EXCHANGE_RATE } from '@/constants';
import { cdnDataUrl } from '@/services/cdnDataBase';

const BASE_URL = 'https://frontaliereticino.ch';

export type NewsletterPreviewPayload = {
 subject: string;
};

export type NewsletterPreviewResult = {
 html: string;
 /** AI-generated subject (or fallback if AI failed) */
 subject: string;
};

async function fetchExchangeRate(db: ReturnType<typeof getFirestore>) {
 try {
 const snapshot = await getDoc(doc(db, 'config', 'exchange_rate'));
 if (!snapshot.exists()) return null;
 const data = snapshot.data() || {};
 const normalize = (value: number) => (value > 0 && value < 0.8 ? 1 / value : value);
 return {
 rate: normalize(Number(data.rate || DEFAULT_EXCHANGE_RATE)),
 previousRate: normalize(Number(data.previousRate || data.rate || DEFAULT_EXCHANGE_RATE)),
 };
 } catch (e) {
 reportCaughtError(e, 'newsletterPreview.fetchExchangeRate');
 return null;
 }
}

/**
 * Call the server-side Codex-backed endpoint for preview AI content.
 * Returns null on any failure — callers must provide fallback.
 */
async function callCodexForPreview(
 systemPrompt: string,
 userPrompt: string,
 maxTokens: number,
 temperature: number,
): Promise<string | null> {
 try {
 // Codex runs server-side (historical geminiGenerate Cloud Function endpoint);
 // no provider key is exposed in the browser.
 const res = await fetch('https://europe-west6-frontaliere-ticino.cloudfunctions.net/geminiGenerate', {
 method: 'POST',
 headers: { 'Content-Type': 'application/json' },
 body: JSON.stringify({ systemPrompt, userPrompt, maxTokens, temperature }),
 });
 if (!res.ok) return null;

 const data = await res.json();
 return (data?.ok && data.text) ? data.text : null;
 } catch {
 return null;
 }
}

/**
 * Generate AI briefing for preview. Falls back to static briefing.
 */
async function generatePreviewBriefing(
 exchangeRate: { rate: number; previousRate: number },
 matchedJobs: any[],
 weeklyFact: any,
 featuredTool: any,
): Promise<string> {
 const ctx = {
 subscriber: { locale: 'it', preferences: { jobs: true, exchangeRate: true, taxUpdates: true } },
 exchangeRate,
 exchangeInsight: null, // Not available in preview (requires Firestore history)
 matchedJobs,
 weeklyFact,
 featuredTool,
 };
 const prompts = buildBriefingPrompt(ctx);
 const result = await callCodexForPreview(prompts.system, prompts.user, 500, 0.7);

 if (result) {
 // Ensure output has <p> tags (same cleanup as send-newsletter.mjs)
 if (!result.includes('<p')) {
 return result.split('\n\n').filter(Boolean).map((p: string) =>
 `<p style="font-size:14px;color:#334155;line-height:1.65;margin:0 0 14px;">${p.trim()}</p>`
 ).join('');
 }
 return result;
 }
 return getFallbackBriefing('it', exchangeRate);
}

/**
 * Generate AI subject for preview. Falls back to FALLBACK_SUBJECT.
 */
async function generatePreviewSubject(
 exchangeRate: { rate: number; previousRate: number },
 matchedJobs: any[],
 briefingHtml: string,
): Promise<string> {
 // Extract briefing summary (strip HTML, first 100 chars)
 const briefingSummary = briefingHtml
 .replace(/<[^>]+>/g, ' ')
 .replace(/\s+/g, ' ')
 .trim()
 .slice(0, 100);

 const ctx = {
 subscriber: { locale: 'it', preferences: {} },
 exchangeRate,
 matchedJobs,
 briefingSummary,
 };
 const prompts = buildSubjectPrompt(ctx);
 const result = await callCodexForPreview(prompts.system, prompts.user, 80, 0.8);

 if (result) {
 // Clean up: strip quotes and markdown artifacts (same as send-newsletter.mjs)
 return result.replace(/^["'`]+|["'`]+$/g, '').trim().slice(0, 80);
 }
 return (FALLBACK_SUBJECT as Record<string, string>).it;
}

export async function buildNewsletterPreviewHtml(
 payload: NewsletterPreviewPayload,
): Promise<NewsletterPreviewResult> {
 const app = await getApp();
 const db = getFirestore(app);

 const exchangeRate = await fetchExchangeRate(db);
 const fallbackExchange = exchangeRate || { rate: 1.0942, previousRate: 1.0885 };

 let jobs: any[] = [];
 try {
 // Newsletter preview is IT-only (sample render for the editor). The full
 // per-locale `jobs-it.json` monolith is no longer shipped (its descriptions
 // duplicated job-detail). matchJobsForSubscriber's quality gate needs each
 // candidate's description (>=120 chars), but the slim index carries none, so
 // we: (1) fetch the slim index, (2) take a recency-ranked shortlist, (3)
 // enrich just those with descriptions from job-detail/{id}.json. In the
 // preview's serverless context job-popularity.json is absent, so the matcher
 // already ranks by freshness only — the recency shortlist matches its pick.
 const res = await fetch(cdnDataUrl('/data/jobs-it-index.json'));
 const index: any[] = res.ok ? await res.json() : [];
 const recencyVal = (j: any) => Date.parse(j?.postedDate || j?.crawledAt || j?.firstSeenAt || '') || 0;
 const shortlist = [...index].sort((a, b) => recencyVal(b) - recencyVal(a)).slice(0, 40);
 jobs = await Promise.all(
 shortlist.map(async (j) => {
 if (!j?.id) return j;
 try {
 const dRes = await fetch(cdnDataUrl(`/data/job-detail/${j.id}.json`));
 if (!dRes.ok) return j;
 const detail = await dRes.json();
 return { ...j, descriptionByLocale: detail?.descriptionByLocale, description: detail?.description };
 } catch {
 return j;
 }
 }),
 );
 } catch (e) {
 reportCaughtError(e, 'newsletterPreview.fetchJobsData');
 }

 const matchedJobs = matchJobsForSubscriber({ locationInterest: null, sectorInterest: null }, jobs, 5);
 const toolIndex = Math.floor((Date.now() - new Date('2025-01-06').getTime()) / (7 * 24 * 60 * 60 * 1000)) % FEATURED_TOOLS.length;
 const weeklyFact = getWeeklyFact();
 const featuredTool = FEATURED_TOOLS[toolIndex];

 // Use the same article as the real email
 const defaultArticle = {
 title: 'Votazioni cantonali Ticino 2026: 4 temi che toccano il tuo portafoglio',
 excerpt: 'SSR, imposizione individuale, fondo climatico: 4 temi su cui voti (o dovresti). Ecco cosa significa per il tuo portafoglio.',
 // `url` — matches renderArticle's destructured param and directUrl()
 // call in services/newsletter-template.mjs (the live template).
 url: '/articoli-frontaliere/votazioni-imposizione-ticino-2026/',
 badge: '\ud83d\uddf3\ufe0f Voto 18 maggio',
 };

 // Generate AI briefing (or fallback)
 const aiBriefing = await generatePreviewBriefing(fallbackExchange, matchedJobs, weeklyFact, featuredTool);

 // Generate AI subject (or fallback) — uses briefing as input
 const subject = payload.subject || await generatePreviewSubject(fallbackExchange, matchedJobs, aiBriefing);

 const html = buildNewsletter({
 aiBriefing,
 exchangeRate: fallbackExchange,
 matchedJobs,
 totalJobs: jobs.length,
 article: defaultArticle,
 featuredTool,
 weeklyFact,
 locale: 'it',
 unsubscribeUrl: `${BASE_URL}/?action=unsubscribe&email=preview%40frontaliereticino.ch`,
 resubscribeUrl: `${BASE_URL}/?action=resubscribe&email=preview%40frontaliereticino.ch`,
 preheaderText: subject,
 });

 return { html, subject };
}

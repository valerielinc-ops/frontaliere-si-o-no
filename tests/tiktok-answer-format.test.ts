import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  answerMatchesQuestion,
  articleBodyApiPath,
  buildAnswerCaption,
  buildAnswerCards,
  buildAnswerVoiceScript,
  parseArticleFaq,
  pcmToWav,
  planAnswerTimeline,
  selectAnswerFaq,
  synthesizeAnswerVoice,
  trimAnswer,
} from '../scripts/lib/tiktok-answer-format.mjs';
import { buildAnswerVideoFfmpegArgs } from '../scripts/lib/social-carousel-video.mjs';
import { answerCardFontSize } from '../scripts/lib/social-carousel-image.mjs';
import { TIKTOK_VIDEO_CREATIVE_VARIANTS, isTikTokAnswerFormatAssigned, tiktokVideoCreativeLedgerFields } from '../scripts/lib/tiktok-video-creative.mjs';

const ANSWER = "Il reddito è tassato esclusivamente in Svizzera con una trattenuta alla fonte. In Italia si evita la doppia imposizione con il credito d'imposta. Per i vecchi frontalieri l'esenzione è di €7'500.";

describe('published article FAQ', () => {
  it('maps only the two Italian article hubs to the API', () => {
    expect(articleBodyApiPath('/articoli-svizzera/costo-vita-svizzera-2026')).toBe('bodies/svizzera/it/costo-vita-svizzera-2026.json');
    expect(articleBodyApiPath('/articoli-frontaliere/permesso-g/')).toBe('bodies/frontaliere/it/permesso-g.json');
    expect(articleBodyApiPath('/cerca-lavoro-ticino/ruolo')).toBeNull();
  });

  it('reads the FAQ string of the payload and survives a broken one', () => {
    const faq = JSON.stringify([{ q: 'Come funziona?', a: 'Così  e basta.' }, { q: '', a: 'orfana' }]);
    expect(parseArticleFaq({ translations: { faq } })).toEqual([{ question: 'Come funziona?', answer: 'Così e basta.' }]);
    expect(parseArticleFaq({ translations: { faq: '{broken' } })).toEqual([]);
    expect(parseArticleFaq({})).toEqual([]);
    const linked = JSON.stringify([{ q: 'Come si calcola?', a: 'Usa il [calcolatore stipendio](nav:calculator) del sito.' }]);
    expect(parseArticleFaq({ translations: { faq: linked } })[0].answer).toBe('Usa il calcolatore stipendio del sito.');
  });
});

describe('selectAnswerFaq', () => {
  const question = 'Come viene tassato il reddito dei frontalieri?';

  it('takes the first searched question that fits the spoken budget', () => {
    const faq = selectAnswerFaq([
      { question: 'Dove si è svolta la manifestazione di sabato a Como?', answer: ANSWER },
      { question, answer: ANSWER },
    ]);
    expect(faq).toEqual({ question, answer: ANSWER });
  });

  it('refuses statements, thin answers and an answer without a whole sentence in budget', () => {
    expect(selectAnswerFaq([{ question: 'Come viene tassato il reddito dei frontalieri.', answer: ANSWER }])).toBeNull();
    expect(selectAnswerFaq([{ question, answer: 'Dipende dal caso.' }])).toBeNull();
    expect(selectAnswerFaq([{ question, answer: `${'parola '.repeat(80)}fine.` }])).toBeNull();
  });

  it('refuses an answer that only makes sense under its article', () => {
    const answer = "Gli insegnanti frontalieri devono presentare una domanda all'Autorità di competenza, accompagnata da una copia del contratto di lavoro e da una dichiarazione dell'impiego.";
    expect(answerMatchesQuestion('Quali sono i requisiti per ottenere il permesso G?', answer)).toBe(false);
    expect(selectAnswerFaq([{ question: 'Quali sono i requisiti per ottenere il permesso G?', answer }])).toBeNull();
    expect(answerMatchesQuestion('Come viene tassato il reddito dei frontalieri?', ANSWER)).toBe(true);
  });

  it('refuses speculative news FAQs and answers bound to the page', () => {
    expect(selectAnswerFaq([{ question: 'Quali sono le implicazioni della tassa sui frontalieri?', answer: `La tassa sui frontalieri cambia. ${ANSWER}` }])).toBeNull();
    expect(selectAnswerFaq([{ question: 'Come viene tassato il reddito dei frontalieri?', answer: `L'articolo chiarisce come viene tassato il reddito dei frontalieri. ${ANSWER}` }])).toBeNull();
    expect(selectAnswerFaq([{ question: 'Come cambia il prezzo dei carburanti per i frontalieri?', answer: `Il prezzo dei carburanti per i frontalieri cambia. ${ANSWER}` }])).toBeNull();
  });

  it('cuts only at a sentence boundary and keeps the words unchanged', () => {
    const long = `${ANSWER} ${'Questa frase in più resta oltre il limite di lettura del video verticale. '.repeat(5)}`;
    const trimmed = trimAnswer(long);
    expect(long.startsWith(trimmed)).toBe(true);
    expect(trimmed.endsWith('.')).toBe(true);
    expect(trimmed.length).toBeLessThanOrEqual(420);
  });
});

describe('answer video plan', () => {
  const cards = buildAnswerCards({ question: 'Come viene tassato un frontaliere?', answer: ANSWER });

  it('opens on the question and ends on the save prompt', () => {
    expect(cards[0].text).toBe('Come viene tassato un frontaliere?');
    expect(cards.at(-1).kicker).toBe('SALVA QUESTO VIDEO');
    expect(cards.length).toBe(5);
  });

  it('puts the Codex CTA on both the final card and caption', () => {
    const faq = { question: 'Come viene tassato un frontaliere?', answer: ANSWER };
    const socialCopy = {
      copyMode: 'codex',
      hook: 'Un chiarimento utile per chi lavora oltre confine',
      cta: 'Salva questa risposta per quando ti servirà',
    };
    const generatedCards = buildAnswerCards(faq, socialCopy);

    expect(generatedCards[0].text).toBe(faq.question);
    expect(generatedCards.at(-1)).toEqual({ kicker: 'IL PROSSIMO PASSO', text: socialCopy.cta });
    expect(buildAnswerCaption(faq, socialCopy)).toContain(socialCopy.cta);
  });

  it('speaks the on-screen words, without the Swiss thousands apostrophe', () => {
    const script = buildAnswerVoiceScript(cards);
    expect(script).toContain('€7500');
    expect(script).toContain('Come viene tassato un frontaliere?');
  });

  it('spends exactly the voice length, with a minimum per card', () => {
    const timeline = planAnswerTimeline(cards, 30);
    expect(timeline.reduce((a, b) => a + b, 0)).toBeCloseTo(30, 6);
    expect(Math.min(...timeline)).toBeGreaterThanOrEqual(1.4);
    expect(() => planAnswerTimeline(cards, 2)).toThrow(/too short/);
    expect(() => planAnswerTimeline(cards, Number.NaN)).toThrow(/too short/);
  });

  it('keeps the voice as the only audio track of the video', () => {
    const args = buildAnswerVideoFfmpegArgs(['a.jpg', 'b.jpg'], [1.5, 2.25], 'voice.wav', 'out.mp4');
    expect(args).toContain('2:a:0');
    expect(args.join(' ')).not.toContain('anullsrc');
    expect(args.join(' ')).toContain('concat=n=2:v=1:a=0[video]');
    expect(() => buildAnswerVideoFfmpegArgs(['a.jpg'], [1, 2], 'v.wav', 'o.mp4')).toThrow(/one duration per card/);
  });

  it('shrinks long sentences on screen', () => {
    expect(answerCardFontSize('a'.repeat(50))).toBeGreaterThan(answerCardFontSize('a'.repeat(120)));
  });
});

describe('buildAnswerCaption', () => {
  it('leads with the question and discloses the verified on-screen text', () => {
    const caption = buildAnswerCaption({ question: 'Quanto resta da 5000 franchi?', answer: ANSWER });
    expect(caption.split('\n')[0]).toBe('Quanto resta da 5000 franchi?');
    expect(caption).toContain('Testo verificato mostrato nel video');
    expect(caption).not.toContain('visualizzazioni');
    expect(caption.match(/#\w+/g)).toHaveLength(4);
  });

  it('uses Codex hook and one CTA without replacing the question or disclosure', () => {
    const caption = buildAnswerCaption(
      { question: 'Quanto resta da 5000 franchi?', answer: ANSWER },
      {
        copyMode: 'codex',
        hook: 'Un chiarimento utile sul lavoro oltre confine',
        cta: 'Approfondisci dal link in bio',
      },
    );
    expect(caption.split('\n')[0]).toBe('Quanto resta da 5000 franchi?');
    expect(caption).toContain('Un chiarimento utile sul lavoro oltre confine');
    expect(caption).toContain('Approfondisci dal link in bio');
    expect(caption).not.toContain('Ti è capitato?');
    expect(caption).toContain('Testo verificato mostrato nel video');
    expect(caption).toContain('frontaliereticino.ch');
  });
});

describe('voice', () => {
  it('wraps PCM in a WAV header ffmpeg can read', () => {
    const wav = pcmToWav(Buffer.alloc(48_000));
    expect(wav.toString('ascii', 0, 4)).toBe('RIFF');
    expect(wav.readUInt32LE(24)).toBe(24_000);
    expect(wav.readUInt32LE(40)).toBe(48_000);
  });

  it('keeps the retired voice lane disabled until a non-Google provider is approved', async () => {
    await expect(synthesizeAnswerVoice('Una risposta verificata.', { apiKey: 'ignored' }))
      .rejects.toThrow(/TTS provider retired/);
  });
});

describe('answer format assignment', () => {
  it('stays off until a non-Google voice provider is approved', () => {
    expect(isTikTokAnswerFormatAssigned({ queueId: 'article-2026-11-01', env: {} })).toBe(false);
    const env = { TIKTOK_ANSWER_FORMAT_ROLLOUT_PERCENT: '100' };
    expect(isTikTokAnswerFormatAssigned({ queueId: 'article-2026-11-01', env })).toBe(false);
    expect(isTikTokAnswerFormatAssigned({ queueId: '', env })).toBe(false);
  });

  it('records the spoken variant in the ledger fields', () => {
    expect(tiktokVideoCreativeLedgerFields(TIKTOK_VIDEO_CREATIVE_VARIANTS.ANSWER).creativeVariant).toBe('answer-voice-v1');
  });
});

describe('loadJobIndex', () => {
  it('reaches the dataset instead of dying on a missing fs import', async () => {
    const { loadJobIndex } = await import('../scripts/lib/social-post-utils.mjs');
    // a small fixture checkout, not the live corpus: the test is about the function reaching its data (every fs call
    // it makes), and reading the whole live dataset took 37 s on the CI runner against a 15 s timeout
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'job-index-'));
    const dir = path.join(root, 'data', 'jobs', 'by-crawler');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'azienda.json'), JSON.stringify({ jobs: [{ slug: 'operatore-a', slugByLocale: { en: 'operator-a' }, title: 'Operatore' }] }));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const index = loadJobIndex({ root });
    expect(warn).not.toHaveBeenCalledWith(expect.stringContaining('could not build the job index'));
    expect([...index.keys()].sort()).toEqual(['operator-a', 'operatore-a']);
    // and the assembled file wins when it exists
    fs.writeFileSync(path.join(root, 'data', 'jobs.json'), JSON.stringify({ jobs: [{ slug: 'solo-assemblato' }] }));
    expect([...loadJobIndex({ root }).keys()]).toEqual(['solo-assemblato']);
    // no dataset at all: an empty index, never a throw
    expect(loadJobIndex({ root: path.join(root, 'assente') }).size).toBe(0);
    warn.mockRestore();
    fs.rmSync(root, { recursive: true, force: true });
  });
});

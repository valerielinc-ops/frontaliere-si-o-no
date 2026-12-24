import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Listings are collected in scheduled waves (infra/crawler-runner/vm/schedule.json),
 * so a page may say «every day», never «several times a day», «every 6 hours»,
 * «in real time» or «within hours». Border waits, exchange rates and fuel
 * prices do refresh more often: sentences about them are left alone.
 */
const ROOT = resolve(__dirname, '..');

const TOO_OFTEN = new RegExp(
  [
    'più volte al (?:giorno|dì)',
    '(?:\\w+) times (?:a|per|each|every) day',
    '(?:multiple|several) times daily',
    'throughout the day',
    'mehrmals (?:täglich|am Tag|pro Tag)',
    '(?:zwei|drei|vier)mal (?:täglich|am Tag|pro Tag)',
    '(?:plusieurs|deux|trois|quatre|\\d+) fois par jour',
    // «every 24 hours» is every day, so it passes.
    '(?:ogni|every|alle|toutes les) (?!24 )\\d{1,2}(?:\\s?[-–]\\s?\\d{1,2})? (?:ore|hours|Stunden|heures)',
    'daily or hourly|giornaliera o oraria|oder stündliche|quotidienne ou horaire',
    'tempo reale|real[- ]time|Echtzeit|temps réel',
    'entro poche ore|fra qualche ora|within (?:a few )?hours|innerhalb weniger Stunden|en quelques heures',
    '(?:raccolt|aggiornat)\\w+ di continuo|crawled continuously|laufend (?:aktualisiert|erfasst)|(?:mises? à jour|collectées?) en continu',
    // The waves have no fixed hour a page could promise.
    'ogni mattina alle|every morning at|täglich um \\d|tous les matins à',
  ].join('|'),
  'i',
);
const ABOUT_LISTINGS =
  /annunc|offert[ae]|lavoro|\bjobs?\b|listing|opening|vacanc|\bstellen?\b|stellen(?:angebot|markt|portal)|inserat|emploi|\boffres?\b|crawler|\blista\b|elenco|\blists?\b|\bliste\b|archivio|\barchive\b|archiv\b/i;
const REALLY_LIVE =
  /valic|dogan|traffic|traffico|verkehr|trafic|douan|crossing|grenzübergang|grenzwart|passage|webcam|cambio|exchange|wechselkurs|\btaux\b|carburant|benzin|fuel|treibstoff|kraftstoff|meteo|weather|calcolator|calculat|simulat|rechner|e-?mail/i;
/** «may not be updated in real time»: the negation comes shortly before the claim. */
const NEGATION = /\b(?:non|not|nicht|pas|never|mai|nie|jamais)\b[^.]{0,60}$/i;

function tooOftenClaims(text: string): string[] {
  return text
    .split(/(?<=[.!?;])\s|<\/?(?:p|li|h\d|td|div|br)\b[^>]*>/)
    .filter((sentence) => {
      const claim = TOO_OFTEN.exec(sentence);
      return (
        claim !== null &&
        ABOUT_LISTINGS.test(sentence) &&
        !REALLY_LIVE.test(sentence) &&
        !NEGATION.test(sentence.slice(0, claim.index))
      );
    })
    .map((sentence) => sentence.trim());
}

function sourceFiles(dir: string, accept: RegExp, deep = true): string[] {
  return readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((entry) => {
    const path = `${dir}/${entry.name}`;
    if (entry.isDirectory()) return deep ? sourceFiles(path, accept) : [];
    return accept.test(entry.name) ? [path] : [];
  });
}

const COPY_FILES = [
  ...sourceFiles('build-plugins', /\.ts$/),
  // Release notes and article bodies quote what was true when they were written.
  ...sourceFiles('services/locales', /^(?!.*(?:whatsnew|blog)).*\.ts$/),
  ...sourceFiles('services/seo', /^(?!.*blog).*\.ts$/),
  ...sourceFiles('services', /^newsletter.*\.mjs$/, false),
  ...sourceFiles('components', /\.tsx?$/),
  ...['public/llms.txt', 'public/en/llms.txt', 'public/de/llms.txt', 'public/fr/llms.txt'],
];

describe('how often listings are said to be refreshed', () => {
  it.each([
    'La lista è aggiornata più volte al giorno.',
    'The list refreshes multiple times per day.',
    'Die Stellen werden mehrmals täglich aktualisiert.',
    'La liste est mise à jour plusieurs fois par jour.',
    'Il job-board viene aggiornato ogni 6-12 ore con offerte attive.',
    'Real-time feed of jobs in Ticino.',
    'Eine neue Stelle erscheint innerhalb weniger Stunden, nicht erst am Folgetag.',
    "Offres d'emploi au Tessin, mises à jour en continu",
  ])('rejects «%s»', (sentence) => {
    expect(tooOftenClaims(sentence)).toEqual([sentence]);
  });

  it.each([
    'La lista è aggiornata ogni giorno.',
    'The listings are collected by our crawler every 24 hours.',
    'I tempi di attesa ai valichi si aggiornano più volte al giorno.',
    'Exchange rates in real time, next to the job listings.',
    'I dati sulle offerte di lavoro potrebbero non essere aggiornati in tempo reale.',
    'Un contratto di lavoro a ore, 6 ore al giorno.',
  ])('accepts «%s»', (sentence) => {
    expect(tooOftenClaims(sentence)).toEqual([]);
  });

  it('never promises more than a daily refresh, in any language', () => {
    const claims = COPY_FILES.flatMap((file) =>
      readFileSync(join(ROOT, file), 'utf8')
        .split('\n')
        .flatMap((line, index) =>
          /^\s*(?:\/\/|\*|\/\*)/.test(line)
            ? []
            : tooOftenClaims(line).map((claim) => `${file}:${index + 1}: ${claim.slice(0, 200)}`),
        ),
    );
    expect(claims).toEqual([]);
  });
});

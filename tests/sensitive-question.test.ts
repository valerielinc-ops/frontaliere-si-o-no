/** Which answers must never rest in the browser while they are being written. */
import { describe, expect, it } from 'vitest';
import { asksForSensitiveData } from '../functions/src/lib/sensitiveQuestion.js';

describe('questions that ask for sensitive data', () => {
  it.each([
    'Hai problemi di salute che limitano il lavoro?', 'Haben Sie Vorstrafen?', 'Quelle est votre nationalité ?',
    'What is your date of birth?', 'AHV-Nummer', 'Inserisci il tuo IBAN', 'Besitzen Sie eine gültige Bewilligung?',
  ])('recognises %s', (question) => expect(asksForSensitiveData({ question })).toBe(true));

  it.each([
    'Perché vuoi lavorare con noi?', 'Wie viele Jahre Erfahrung haben Sie?', 'Décrivez votre parcours professionnel',
    'Do you have a driving licence?',
  ])('leaves %s to the draft', (question) => expect(asksForSensitiveData({ question })).toBe(false));

  it('reads the context and the section too, and survives a question without text', () => {
    expect(asksForSensitiveData({ question: 'Specifica', context: 'Casellario giudiziale' })).toBe(true);
    expect(asksForSensitiveData({ question: 'Specifica', section: 'Santé' })).toBe(true);
    expect(asksForSensitiveData({})).toBe(false);
    expect(asksForSensitiveData(undefined as any)).toBe(false);
  });
});

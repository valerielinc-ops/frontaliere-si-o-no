// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearAllTextDrafts, clearTextDraft, DRAFT_TTL_MS, patchTextDraft, readTextDraft, textDraftScope } from '@/services/textDrafts';

const NOW = Date.now();
const keys = () => Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index));

beforeEach(() => { localStorage.clear(); clearAllTextDrafts(); });
afterEach(() => { vi.restoreAllMocks(); });

describe('text drafts kept in the browser', () => {
  it('gives back what was written and removes one field at a time', () => {
    patchTextDraft('contact', { message: 'Buongiorno', subject: 'Domanda' }, NOW);
    expect(readTextDraft('contact', NOW)).toEqual({ message: 'Buongiorno', subject: 'Domanda' });
    patchTextDraft('contact', { subject: '' }, NOW);
    expect(readTextDraft('contact', NOW)).toEqual({ message: 'Buongiorno' });
    patchTextDraft('contact', { message: null }, NOW);
    expect(keys()).toEqual([]);
  });

  it('expires, and an expired draft leaves the browser at the next write', () => {
    patchTextDraft('vecchia', { message: 'Settimana scorsa' }, NOW - DRAFT_TTL_MS - 1000);
    expect(readTextDraft('vecchia', NOW)).toEqual({});
    patchTextDraft('nuova', { message: 'Oggi' }, NOW);
    expect(keys()).toEqual(['ft_text_draft:nuova']);
  });

  it('never shows whose form it is, in the key or in the text', () => {
    const scope = textDraftScope('review', 'ordine-segreto');
    expect(scope).not.toContain('ordine-segreto');
    expect(scope).toBe(textDraftScope('review', 'ordine-segreto'));
    expect(scope).not.toBe(textDraftScope('review', 'ordine-segretO'));
    expect(textDraftScope('contact', '', null)).toBe('contact');
  });

  it('leaves no one’s words after a logout, and nothing else is touched', () => {
    localStorage.setItem('altra_chiave', '1');
    patchTextDraft('a', { message: 'x' }, NOW);
    patchTextDraft('b', { message: 'y' }, NOW);
    clearAllTextDrafts();
    expect(keys()).toEqual(['altra_chiave']);
    expect(readTextDraft('a', NOW)).toEqual({});
  });

  it('keeps the text in the page when the storage refuses it, and says so', () => {
    vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new DOMException('full', 'QuotaExceededError'); });
    expect(patchTextDraft('contact', { message: 'Testo' }, NOW)).toBe(false);
    expect(readTextDraft('contact', NOW)).toEqual({ message: 'Testo' });
    clearTextDraft('contact');
    expect(readTextDraft('contact', NOW)).toEqual({});
  });

  it('ignores a stored value that is not a draft', () => {
    localStorage.setItem('ft_text_draft:contact', '{"v":1,"fields":[]}');
    expect(readTextDraft('contact', NOW)).toEqual({});
  });
});

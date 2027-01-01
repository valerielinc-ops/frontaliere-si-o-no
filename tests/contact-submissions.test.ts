/** A message from the contact page reaches the public mailbox whole, once, whatever mail app the visitor has. */
import { describe, expect, it, vi } from 'vitest';
import { createMemoryFirestore } from './helpers/memoryFirestore';
import { PUBLIC_CONTACT_EMAIL } from '@/services/publicContact';
import { CLAIM_LEASE_MS, CONTACT_MAILBOX, MAX_NOTICES_PER_DAY, MAX_UNCONFIRMED_SENDS, contactSubmissionEmail, handleContactSubmission } from '../functions/src/contactSubmissionsCore.js';

const PATH = 'contact_submissions/messaggio-1';
const NOW = Date.now();
const LONG = `Buongiorno,\nnon riesco ad allegare il documento <b>richiesto</b>.\n${'Ho provato da due telefoni diversi. '.repeat(400)}Ultima parola: girasole.`;
const submission = { name: 'Bruna Esempio', email: 'bruna@example.test', topic: 'contact.topic.bug', message: LONG, locale: 'it' };

const setup = (data: Record<string, unknown> = submission, outcome: Record<string, unknown[]> = { accepted: [{}] }) => {
  const store = createMemoryFirestore({ [PATH]: data });
  const send = vi.fn(async (_emails: any[]) => ({ sent: [], accepted: [], ambiguous: [], failed: [], ...outcome }));
  const run = () => handleContactSubmission('messaggio-1', { db: store.db, send: send as any, prepare: async () => {}, nowMs: NOW });
  return { store, send, run };
};

describe('contact page messages', () => {
  it('are sent to the mailbox the page shows, whole, with the visitor to reply to', async () => {
    const { send, run } = setup();
    expect(CONTACT_MAILBOX).toBe(PUBLIC_CONTACT_EMAIL);
    expect(await run()).toEqual({ ok: true });
    const [{ payload }] = send.mock.calls[0][0];
    expect(payload).toMatchObject({ to: PUBLIC_CONTACT_EMAIL, replyTo: 'bruna@example.test', subject: 'Messaggio dal sito: Segnalazione di un problema' });
    expect(payload.text).toContain('girasole');
    expect(payload.html).toContain('girasole');
    expect(payload.html).toContain('&lt;b&gt;richiesto&lt;/b&gt;');
    expect(payload.html).toContain('Buongiorno,<br>');
  });

  it('are sent once even when the trigger fires twice', async () => {
    const { send, run } = setup();
    await run();
    expect(await run()).toEqual({ ok: true, skipped: 'nothing_to_send' });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('can be tried again after the providers fail', async () => {
    const { store, run } = setup(submission, { failed: [{ error: 'timeout' }] });
    expect(await run()).toEqual({ ok: false, error: 'send_failed:timeout' });
    expect(store.read(PATH)).not.toHaveProperty('notifiedAt');
    expect(store.read(PATH)).not.toHaveProperty('notifyingAt');
    expect(store.read(PATH)?.message).toBe(LONG);
  });

  it('are sent by the next try when a run died between its claim and the send', async () => {
    const { store, send, run } = setup({ ...submission, notifyingAt: NOW - CLAIM_LEASE_MS - 1 });
    expect(await run()).toEqual({ ok: true });
    expect(send).toHaveBeenCalledTimes(1);
    expect(store.read(PATH)).toMatchObject({ notifiedAt: NOW });
    expect(store.read(PATH)).not.toHaveProperty('notifyingAt');
  });

  it('wait, and are tried again, while another run is sending them', async () => {
    const { send, run } = setup({ ...submission, notifyingAt: NOW - 1000 });
    expect(await run()).toEqual({ ok: false, error: 'claimed_by_another_run' });
    expect(send).not.toHaveBeenCalled();
  });

  it.each([
    ['accepted without an identifier', { ambiguous: [{ recipient: { email: CONTACT_MAILBOX } }] }],
    ['cut off after the request left', { failed: [{ error: 'timeout', ambiguousDelivery: true }] }],
  ])('are never taken as delivered when %s: tried again, three times in all', async (_case, outcome) => {
    const { store, send, run } = setup(submission, outcome);
    for (let attempt = 1; attempt <= MAX_UNCONFIRMED_SENDS; attempt += 1) {
      expect(await run()).toEqual({ ok: false, error: 'send_unconfirmed' });
      expect(store.read(PATH)).toMatchObject({ unconfirmedSends: attempt });
      expect(store.read(PATH)).not.toHaveProperty('notifiedAt');
      expect(store.read(PATH)).not.toHaveProperty('notifyingAt');
    }
    expect(await run()).toEqual({ ok: true, skipped: 'unconfirmed' });
    expect(send).toHaveBeenCalledTimes(MAX_UNCONFIRMED_SENDS);
    expect(store.read(PATH)?.message).toBe(LONG);
  });

  it('are tried again when the cascade reports nothing at all', async () => {
    const { store, run } = setup(submission, {});
    expect(await run()).toEqual({ ok: false, error: 'send_failed:unknown' });
    expect(store.read(PATH)).not.toHaveProperty('notifiedAt');
  });

  it('stay stored past the daily cap', async () => {
    const { store, send, run } = setup();
    for (let index = 0; index < MAX_NOTICES_PER_DAY; index += 1) store.docs.set(`contact_submissions/altro-${index}`, { notifiedAt: NOW - 1000 });
    expect(await run()).toEqual({ ok: true, skipped: 'daily_cap' });
    expect(send).not.toHaveBeenCalled();
    expect(store.read(PATH)?.message).toBe(LONG);
  });

  it('carry no reply address when the one written is not an address', () => {
    expect(contactSubmissionEmail({ ...submission, email: 'a@b.ch, altro@c.ch' })).not.toHaveProperty('replyTo');
  });
});

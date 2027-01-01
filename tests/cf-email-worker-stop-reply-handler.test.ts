import { describe, it, expect, vi, afterEach } from 'vitest';
import { createHmac } from 'node:crypto';
// @ts-expect-error — Cloudflare Worker module, no types
import worker, { isStopReply, isAutoReply, extractSenderEmail, hmacHex, isAssistedAlias, ASSISTED_CV_MAX_BYTES, TRUNCATED_MESSAGE_HEADER } from '../infra/cloudflare-email-worker/stop-reply-handler.js';

// The worker binds TWO Email Routing addresses to the same script
// (scripts/cf-email-worker-setup.mjs's ROUTING_RULES) and branches on
// `message.to`: NEWSLETTER_ADDRESS → auto-unsubscribe via the one-click Cloud
// Function, anything else → the existing cold-email outreach STOP path. Both
// must keep forwarding to the human inbox unconditionally.

const SECRET = 'shared-test-secret';

function fakeMessage({ from, to, subject, rawText = '', headers = {} }: { from: string; to: string; subject: string; rawText?: string; headers?: Record<string, string> }) {
  const bytes = new TextEncoder().encode(rawText);
  const headerMap = new Map(Object.entries({ subject, ...headers }).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    from,
    to,
    headers: { get: (name: string) => headerMap.get(name.toLowerCase()) },
    raw: {
      getReader() {
        let done = false;
        return {
          async read() {
            if (done) return { done: true, value: undefined };
            done = true;
            return { done: false, value: bytes };
          },
          releaseLock() {},
        };
      },
    },
    forward: vi.fn().mockResolvedValue(undefined),
  };
}

function fakeCtx() {
  const waited: Promise<unknown>[] = [];
  return { waitUntil: (p: Promise<unknown>) => { waited.push(p); }, waited };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('isAutoReply', () => {
  const headers = (h: Record<string, string>) => ({ get: (name: string) => h[name.toLowerCase()] });

  it('detects RFC 3834 Auto-Submitted values other than "no"', () => {
    expect(isAutoReply(headers({ 'auto-submitted': 'auto-replied' }))).toBe(true);
    expect(isAutoReply(headers({ 'auto-submitted': 'auto-generated' }))).toBe(true);
    expect(isAutoReply(headers({ 'auto-submitted': 'no' }))).toBe(false);
  });

  it('detects the de-facto vendor autoresponder headers', () => {
    expect(isAutoReply(headers({ 'x-autoreply': 'yes' }))).toBe(true);
    expect(isAutoReply(headers({ 'x-autorespond': 'vacation' }))).toBe(true);
    expect(isAutoReply(headers({ precedence: 'auto_reply' }))).toBe(true);
  });

  it('treats Precedence: bulk as automated ONLY with a second signal', () => {
    // Plenty of human-sent list mail carries Precedence: bulk — on its own it
    // must not cost us the message.
    expect(isAutoReply(headers({ precedence: 'bulk' }))).toBe(false);
    expect(isAutoReply(headers({ precedence: 'bulk', 'x-auto-response-suppress': 'All' }))).toBe(true);
  });

  it('falls back to out-of-office subject shapes when the headers are absent', () => {
    // The subject of the real incident (a vacation responder answering a job
    // alert), plus the other forms autoresponders use.
    expect(isAutoReply(headers({}), 'Out of office Re: 🔔 MaP Executive Director at ETH Zürich (+9 more)')).toBe(true);
    expect(isAutoReply(headers({}), 'Automatic reply: Frontaliere Weekly')).toBe(true);
    expect(isAutoReply(headers({}), 'Risposta automatica: offerte della settimana')).toBe(true);
    expect(isAutoReply(headers({}), 'Re: Automatische Antwort')).toBe(true);
    expect(isAutoReply(headers({}), 'Re: your email [Out of Office]')).toBe(true);
  });

  it('does not drop human mail that merely mentions the phrase', () => {
    expect(isAutoReply(headers({}), 'Re: our out of office policy for August')).toBe(false);
    expect(isAutoReply(headers({}), 'Re: 🔔 MaP Executive Director at ETH Zürich')).toBe(false);
    expect(isAutoReply(headers({}), '')).toBe(false);
  });

  it('survives a missing/throwing headers object', () => {
    expect(isAutoReply(undefined, 'hello')).toBe(false);
    expect(isAutoReply({ get: () => { throw new Error('boom'); } }, 'hello')).toBe(false);
  });
});

describe('worker email() — automatic responses', () => {
  it('drops an out-of-office reply: no tracking, no suppression, no forward', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('{}'));
    vi.stubGlobal('fetch', fetchMock);

    // Reproduces the incident headers verbatim: a Gmail vacation responder
    // answering a job-alert send, landing on the abuse@ role address.
    const message = fakeMessage({
      from: '"Away Recipient" <away@example.com>',
      to: 'abuse@frontaliereticino.ch',
      subject: 'Out of office Re: 🔔 MaP Executive Director at ETH Zürich (+9 more)',
      rawText: 'Thanks for your email. I am currently out of office.',
      headers: { precedence: 'bulk', 'x-autoreply': 'yes', 'auto-submitted': 'auto-replied' },
    });
    const ctx = fakeCtx();

    await worker.email(message, {
      STOP_SECRET: SECRET,
      REPLY_TRACK_FN_URL: 'https://fn.example/track',
      STOP_REPLY_FN_URL: 'https://fn.example/stop',
      NEWSLETTER_ADDRESS: 'newsletter@frontaliereticino.ch',
      OUTREACH_ADDRESS: 'valerie@frontaliereticino.ch',
      FORWARD_TO: 'human@example.com',
    }, ctx);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(message.forward).not.toHaveBeenCalled();
  });

  it('never unsubscribes a real subscriber from an auto-reply body', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('{}'));
    vi.stubGlobal('fetch', fetchMock);

    // A corporate out-of-office footer routinely carries the word
    // "unsubscribe" — without the auto-reply gate this wrote a real Firestore
    // unsubscribe for someone who never asked.
    const message = fakeMessage({
      from: 'Jane Reader <jane.reader@example.com>',
      to: 'newsletter@frontaliereticino.ch',
      subject: 'Automatic reply: Frontaliere Weekly',
      rawText: 'I am on leave until August. To unsubscribe from our own updates, click here.',
      headers: { 'auto-submitted': 'auto-replied' },
    });
    const ctx = fakeCtx();

    await worker.email(message, {
      STOP_SECRET: SECRET,
      NEWSLETTER_UNSUB_URL: 'https://frontaliereticino.ch/disiscrivi-newsletter/',
      NEWSLETTER_ADDRESS: 'newsletter@frontaliereticino.ch',
      OUTREACH_ADDRESS: 'valerie@frontaliereticino.ch',
      FORWARD_TO: 'human@example.com',
    }, ctx);

    await Promise.all(ctx.waited);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(message.forward).not.toHaveBeenCalled();
  });
});

describe('worker email() — forward-only addresses', () => {
  it('forwards a human message to a bound role address without outreach tracking', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('{}'));
    vi.stubGlobal('fetch', fetchMock);

    const message = fakeMessage({
      from: 'Someone <someone@example.com>',
      to: 'alerts@frontaliereticino.ch',
      subject: 'question about a job alert',
      rawText: 'Hi, can you stop sending these on weekends?',
    });
    const ctx = fakeCtx();

    await worker.email(message, {
      STOP_SECRET: SECRET,
      REPLY_TRACK_FN_URL: 'https://fn.example/track',
      STOP_REPLY_FN_URL: 'https://fn.example/stop',
      NEWSLETTER_ADDRESS: 'newsletter@frontaliereticino.ch',
      OUTREACH_ADDRESS: 'valerie@frontaliereticino.ch',
      FORWARD_TO: 'human@example.com',
    }, ctx);

    await Promise.all(ctx.waited);
    // alerts@ is not the outreach mailbox: the message must reach the human
    // inbox, but it is not a company reply and must not be recorded as one —
    // note the body would otherwise match the loose \bstop\b intent.
    expect(fetchMock).not.toHaveBeenCalled();
    expect(message.forward).toHaveBeenCalledWith('human@example.com');
  });

  it('still forwards the paid-consulting lead notification to consulenza@', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('{}'));
    vi.stubGlobal('fetch', fetchMock);

    // functions/src/consultingCore.js mails this to consulenza@ on every paid
    // booking. It IS machine-generated, so the auto-reply filter must not be
    // greedy enough to swallow it — this is why `Precedence: bulk` alone never
    // counts as an automatic response.
    const message = fakeMessage({
      from: 'Frontaliere Ticino <consulenza@frontaliereticino.ch>',
      to: 'consulenza@frontaliereticino.ch',
      subject: 'Nuova consulenza pagata — Pro',
      rawText: 'Dettagli prenotazione.',
      headers: { precedence: 'bulk' },
    });
    const ctx = fakeCtx();

    await worker.email(message, {
      STOP_SECRET: SECRET,
      REPLY_TRACK_FN_URL: 'https://fn.example/track',
      NEWSLETTER_ADDRESS: 'newsletter@frontaliereticino.ch',
      OUTREACH_ADDRESS: 'valerie@frontaliereticino.ch',
      FORWARD_TO: 'human@example.com',
    }, ctx);

    await Promise.all(ctx.waited);
    expect(message.forward).toHaveBeenCalledWith('human@example.com');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('auto-reply subject patterns — worker/lib lockstep', () => {
  it('keeps the Worker copy byte-identical to scripts/lib/stop-reply-detect.mjs', async () => {
    // The Worker cannot import across the wrangler bundle boundary, so the
    // subject rules exist twice (AGENTS.md #6). This assertion is what makes
    // the duplication safe: any edit to one copy without the other fails CI
    // instead of silently drifting the queue processor away from the inbound
    // filter.
    const { readFile } = await import('node:fs/promises');
    const marker = /const AUTO_REPLY_SUBJECT_MARKER =\s*\n?\s*'([^']+)'/;
    const [workerSrc, libSrc] = await Promise.all([
      readFile(new URL('../infra/cloudflare-email-worker/stop-reply-handler.js', import.meta.url), 'utf-8'),
      readFile(new URL('../scripts/lib/stop-reply-detect.mjs', import.meta.url), 'utf-8'),
    ]);
    const workerMarker = workerSrc.match(marker)?.[1];
    const libMarker = libSrc.match(marker)?.[1];
    expect(workerMarker).toBeTruthy();
    expect(workerMarker).toBe(libMarker);
  });

  it('agrees with the lib implementation on the same subjects', async () => {
    const { isAutoReplySubject } = await import('../scripts/lib/stop-reply-detect.mjs');
    const subjects = [
      'Out of office Re: 🔔 MaP Executive Director at ETH Zürich (+9 more)',
      'Automatic reply: Frontaliere Weekly',
      'Risposta automatica: offerte',
      'Re: your email [Out of Office]',
      'Re: our out of office policy for August',
      'STOP',
    ];
    for (const s of subjects) {
      expect(isAutoReplySubject({ subject: s })).toBe(isAutoReply({ get: () => undefined }, s));
    }
  });
});

describe('worker email() — unreadable message', () => {
  it('still forwards when headers.get throws', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('{}'));
    vi.stubGlobal('fetch', fetchMock);

    // A malformed/duplicated header must not cost us the message: a throw
    // escaping the handler makes Email Routing bounce it back to the sender.
    const message = fakeMessage({
      from: 'Someone <someone@example.com>',
      to: 'valerie@frontaliereticino.ch',
      subject: 'hello',
    });
    message.headers = { get: () => { throw new Error('malformed header'); } };
    const ctx = fakeCtx();

    await worker.email(message, {
      STOP_SECRET: SECRET,
      REPLY_TRACK_FN_URL: 'https://fn.example/track',
      NEWSLETTER_ADDRESS: 'newsletter@frontaliereticino.ch',
      OUTREACH_ADDRESS: 'valerie@frontaliereticino.ch',
      FORWARD_TO: 'human@example.com',
    }, ctx);

    await Promise.all(ctx.waited);
    expect(message.forward).toHaveBeenCalledWith('human@example.com');
  });

  it('fails closed: a mid-extraction throw skips classification entirely', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('{}'));
    vi.stubGlobal('fetch', fetchMock);

    // `to` resolves fine, then the subject read throws — so isAutoReply never
    // ran and we do NOT know whether this is an autoresponder. Classifying
    // anyway would run the STOP patterns over this out-of-office body, whose
    // footer says "unsubscribe", and suppress a company that never opted out.
    const message = fakeMessage({
      from: 'HR <hr@casale.ch>',
      to: 'valerie@frontaliereticino.ch',
      subject: 'irrelevant — never read',
      rawText: 'Sono assente fino ad agosto. To unsubscribe from our updates, click here.',
    });
    message.headers = { get: () => { throw new Error('malformed header'); } };
    const ctx = fakeCtx();

    await worker.email(message, {
      STOP_SECRET: SECRET,
      REPLY_TRACK_FN_URL: 'https://fn.example/track',
      STOP_REPLY_FN_URL: 'https://fn.example/stop',
      NEWSLETTER_ADDRESS: 'newsletter@frontaliereticino.ch',
      OUTREACH_ADDRESS: 'valerie@frontaliereticino.ch',
      FORWARD_TO: 'human@example.com',
    }, ctx);

    await Promise.all(ctx.waited);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(message.forward).toHaveBeenCalledWith('human@example.com');
  });
});

describe('hmacHex (Web Crypto)', () => {
  it('matches Node createHmac(sha256).digest(hex) byte-for-byte', async () => {
    const expected = createHmac('sha256', SECRET).update('someone@example.com').digest('hex');
    expect(await hmacHex(SECRET, 'someone@example.com')).toBe(expected);
  });
});

describe('worker email() — newsletter mailbox branch', () => {
  it('signs the sender email and calls the one-click unsubscribe endpoint, then forwards', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('{"success":true}'));
    vi.stubGlobal('fetch', fetchMock);

    const message = fakeMessage({
      from: 'Jane Reader <jane.reader@example.com>',
      to: 'newsletter@frontaliereticino.ch',
      subject: 'Unsubscribe Frontaliere Weekly',
      rawText: 'Please unsubscribe jane.reader@example.com from Frontaliere Weekly.',
    });
    const ctx = fakeCtx();
    const env = {
      NEWSLETTER_ADDRESS: 'newsletter@frontaliereticino.ch',
      NEWSLETTER_UNSUB_URL: 'https://frontaliereticino.ch/disiscrivi-newsletter/',
      STOP_SECRET: SECRET,
      FORWARD_TO: 'ops@example.com',
    };

    await worker.email(message, env, ctx);
    await Promise.all(ctx.waited);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const calledUrl = new URL(fetchMock.mock.calls[0][0]);
    expect(calledUrl.origin + calledUrl.pathname).toBe('https://frontaliereticino.ch/disiscrivi-newsletter/');
    expect(calledUrl.searchParams.get('action')).toBe('unsubscribe');
    expect(calledUrl.searchParams.get('email')).toBe('jane.reader@example.com');
    expect(calledUrl.searchParams.get('token')).toBe(
      createHmac('sha256', SECRET).update('jane.reader@example.com').digest('hex'),
    );
    expect(message.forward).toHaveBeenCalledWith('ops@example.com');
  });

  it('still routes to the newsletter path when `to` is display-name-wrapped (defensive, #4369)', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('{"success":true}'));
    vi.stubGlobal('fetch', fetchMock);

    const message = fakeMessage({
      from: 'Jane Reader <jane.reader@example.com>',
      to: '"Frontaliere Newsletter" <newsletter@frontaliereticino.ch>',
      subject: 'Unsubscribe Frontaliere Weekly',
      rawText: 'Please unsubscribe jane.reader@example.com from Frontaliere Weekly.',
    });
    const ctx = fakeCtx();
    const env = {
      NEWSLETTER_ADDRESS: 'newsletter@frontaliereticino.ch',
      NEWSLETTER_UNSUB_URL: 'https://frontaliereticino.ch/disiscrivi-newsletter/',
      STOP_SECRET: SECRET,
      FORWARD_TO: 'ops@example.com',
    };

    await worker.email(message, env, ctx);
    await Promise.all(ctx.waited);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const calledUrl = new URL(fetchMock.mock.calls[0][0]);
    expect(calledUrl.searchParams.get('email')).toBe('jane.reader@example.com');
    expect(message.forward).toHaveBeenCalledWith('ops@example.com');
  });

  it('does NOT unsubscribe on a loose conversational STOP form (newsletter path is stricter than outreach)', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const message = fakeMessage({
      from: 'reader@example.com',
      to: 'newsletter@frontaliereticino.ch',
      subject: 'Question',
      rawText: 'Will this promo stop working next month? Also please remove me from the CC list on future threads, not the newsletter.',
    });
    const ctx = fakeCtx();
    const env = {
      NEWSLETTER_ADDRESS: 'newsletter@frontaliereticino.ch',
      NEWSLETTER_UNSUB_URL: 'https://frontaliereticino.ch/disiscrivi-newsletter/',
      STOP_SECRET: SECRET,
      FORWARD_TO: 'ops@example.com',
    };

    await worker.email(message, env, ctx);
    await Promise.all(ctx.waited);

    // "stop" and "remove me" alone are outreach-path intent tokens (see
    // STOP_INTENT_PATTERNS) but are NOT in NEWSLETTER_STOP_INTENT_PATTERNS —
    // a real subscriber's ordinary reply must never trigger an unsubscribe.
    expect(fetchMock).not.toHaveBeenCalled();
    expect(message.forward).toHaveBeenCalledWith('ops@example.com');
  });

  it('never calls the unsubscribe endpoint when the reply has no STOP intent', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const message = fakeMessage({
      from: 'reader@example.com',
      to: 'newsletter@frontaliereticino.ch',
      subject: 'Question about last week issue',
      rawText: 'Hey, loved the article on cross-border commuters, any plans to cover Basel?',
    });
    const ctx = fakeCtx();
    const env = {
      NEWSLETTER_ADDRESS: 'newsletter@frontaliereticino.ch',
      NEWSLETTER_UNSUB_URL: 'https://frontaliereticino.ch/disiscrivi-newsletter/',
      STOP_SECRET: SECRET,
      FORWARD_TO: 'ops@example.com',
    };

    await worker.email(message, env, ctx);
    await Promise.all(ctx.waited);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(message.forward).toHaveBeenCalledWith('ops@example.com');
  });

  it('does not route the outreach reply address into the newsletter path', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('{}'));
    vi.stubGlobal('fetch', fetchMock);

    const message = fakeMessage({
      from: 'hr@aldi.ch',
      to: 'valerie@frontaliereticino.ch',
      subject: 'STOP',
      rawText: '',
    });
    const ctx = fakeCtx();
    const env = {
      NEWSLETTER_ADDRESS: 'newsletter@frontaliereticino.ch',
      NEWSLETTER_UNSUB_URL: 'https://frontaliereticino.ch/disiscrivi-newsletter/',
      STOP_REPLY_FN_URL: 'https://example.test/outreachStopReply',
      REPLY_TRACK_FN_URL: 'https://example.test/outreachReplyTrack',
      STOP_SECRET: SECRET,
      FORWARD_TO: 'ops@example.com',
    };

    await worker.email(message, env, ctx);
    await Promise.all(ctx.waited);

    const calledUrls = fetchMock.mock.calls.map((c: unknown[]) => String(c[0]));
    expect(calledUrls.some((u: string) => u.startsWith('https://example.test/'))).toBe(true);
    expect(calledUrls.some((u: string) => u.includes('disiscrivi-newsletter'))).toBe(false);
    expect(message.forward).toHaveBeenCalledWith('ops@example.com');
  });
});

describe('isAssistedAlias (mirror of functions/src/assistedApplicationAlias.js)', () => {
  it('recognises both alias shapes and nothing that only looks like one', () => {
    expect(isAssistedAlias('c-abcdefghjk@candidature.frontaliereticino.ch')).toBe(true);
    expect(isAssistedAlias('luigi.prova.k7m2@candidature.frontaliereticino.ch')).toBe(true);
    expect(isAssistedAlias('Maria.De.Luca.x9ab@Candidature.Frontaliereticino.ch')).toBe(true);
    expect(isAssistedAlias('luigi.dangelo-mueller.k7m2@candidature.frontaliereticino.ch')).toBe(true);
    // the candidate's own address (functions/src/lib/candidateAddress.js): nome.cognome, a homonym number, at most 17 characters
    expect(isAssistedAlias('luigi.prova@candidature.frontaliereticino.ch')).toBe(true);
    expect(isAssistedAlias('Luigi.Prova2@candidature.frontaliereticino.ch')).toBe(true);
    expect(isAssistedAlias('luigi.prova1@candidature.frontaliereticino.ch')).toBe(false);
    expect(isAssistedAlias('luigi@candidature.frontaliereticino.ch')).toBe(false);
    expect(isAssistedAlias('luigi.provaprovaprovaprova@candidature.frontaliereticino.ch')).toBe(false);
    expect(isAssistedAlias('luigi.prova.k7m2@frontaliereticino.ch')).toBe(false);
    expect(isAssistedAlias('luigi.prova.k7m1@candidature.frontaliereticino.ch')).toBe(false);
    expect(isAssistedAlias(`${'a'.repeat(40)}.k7m2@candidature.frontaliereticino.ch`)).toBe(false);
    expect(isAssistedAlias('valerie@frontaliereticino.ch')).toBe(false);
  });
});

describe('isStopReply / extractSenderEmail (worker-local mirror)', () => {
  it('matches the same intent forms as the shared lib', () => {
    expect(isStopReply('Unsubscribe Frontaliere Weekly', '')).toBe(true);
    expect(isStopReply('', 'Please unsubscribe me from this list.')).toBe(true);
    expect(isStopReply('Re: last newsletter', 'loved this week issue')).toBe(false);
  });

  it('extracts a bare address from a display-name From header', () => {
    expect(extractSenderEmail('Jane Reader <jane.reader@example.com>')).toBe('jane.reader@example.com');
  });
});

describe('worker email() — assisted-application CV replies', () => {
  const env = {
    STOP_SECRET: SECRET,
    REPLY_TRACK_FN_URL: 'https://fn.example/track',
    STOP_REPLY_FN_URL: 'https://fn.example/stop',
    ASSISTED_CV_FN_URL: 'https://fn.example/assisted-cv',
    FORWARD_TO: 'inbox@example.com',
    OUTREACH_ADDRESS: 'valerie@frontaliereticino.ch',
  };

  it('hands a reply with attachments to the CV endpoint as the raw message, and still forwards it', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('{}'));
    vi.stubGlobal('fetch', fetchMock);
    const raw = 'Content-Type: multipart/mixed; boundary=x\r\n\r\n--x\r\nContent-Type: text/plain\r\n\r\nEcco il CV\r\n--x--\r\n';
    const message = fakeMessage({
      from: 'maria@example.com',
      to: 'valerie@frontaliereticino.ch',
      subject: 'Re: la tua candidatura',
      rawText: raw,
      headers: { 'content-type': 'multipart/mixed; boundary=x' },
    });
    const ctx = fakeCtx();
    await worker.email(message, env, ctx);
    await Promise.all(ctx.waited);
    const handoff = fetchMock.mock.calls.find(([url]) => url === env.ASSISTED_CV_FN_URL);
    expect(handoff).toBeTruthy();
    expect(handoff![1]).toMatchObject({ method: 'POST', headers: { 'content-type': 'message/rfc822', 'x-stop-secret': SECRET } });
    expect(new TextDecoder().decode(handoff![1].body)).toBe(raw);
    expect(message.forward).toHaveBeenCalledWith('inbox@example.com');
  });

  it('offers a threaded employer reply to order matching and still forwards it to the owner', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('{}'));
    vi.stubGlobal('fetch', fetchMock);
    const endpoint = 'https://fn.example/inbound';
    const raw = 'References: <followup@frontaliereticino.ch>\r\n\r\nThank you for applying.';
    const message = fakeMessage({
      from: 'hr@employer.example',
      to: env.OUTREACH_ADDRESS,
      subject: 'Re: application',
      rawText: raw,
      headers: { references: '<followup@frontaliereticino.ch>' },
    });
    const ctx = fakeCtx();
    await worker.email(message, { ...env, ASSISTED_INBOUND_FN_URL: endpoint }, ctx);
    await Promise.all(ctx.waited);
    const handoff = fetchMock.mock.calls.find(([url]) => url === endpoint);
    expect(handoff?.[1].headers).toMatchObject({ 'x-envelope-to': env.OUTREACH_ADDRESS });
    expect(new TextDecoder().decode(handoff?.[1].body)).toBe(raw);
    expect(message.forward).toHaveBeenCalledWith(env.FORWARD_TO);
  });

  it('still reads a STOP in a reply too large to hand over (size unknown until read), and hands over its first part', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('{}'));
    vi.stubGlobal('fetch', fetchMock);
    const raw = `Content-Type: multipart/mixed; boundary=x\r\n\r\n--x\r\nContent-Type: text/plain\r\n\r\nPlease unsubscribe me from this list.\r\n--x\r\n${'A'.repeat(ASSISTED_CV_MAX_BYTES)}`;
    const message = fakeMessage({ from: 'maria@example.com', to: 'valerie@frontaliereticino.ch', subject: 'Re: newsletter', rawText: raw, headers: { 'content-type': 'multipart/mixed; boundary=x' } });
    const ctx = fakeCtx();
    await worker.email(message, env, ctx);
    await Promise.all(ctx.waited);
    expect(fetchMock.mock.calls.some(([url]) => url === env.STOP_REPLY_FN_URL)).toBe(true);
    const handoff = fetchMock.mock.calls.find(([url]) => url === env.ASSISTED_CV_FN_URL)!;
    expect(handoff[1].body.length).toBe(256 * 1024);
    expect(new TextDecoder().decode(handoff[1].body)).toBe(raw.slice(0, 256 * 1024));
    // The function reads the sender and the text, and tells the candidate that the files did not arrive.
    expect(Number(handoff[1].headers[TRUNCATED_MESSAGE_HEADER])).toBeGreaterThanOrEqual(256 * 1024);
    expect(message.forward).toHaveBeenCalledWith('inbox@example.com');
  });

  it('rejects every employer reply the inbound function did not accept, after a copy to the owner inbox', async () => {
    const aliasEnv = { ...env, ASSISTED_INBOUND_FN_URL: 'https://fn.example/inbound' };
    const aliasMail = () => ({
      ...fakeMessage({ from: 'hr@ats.example', to: 'c-abcdefghjk@candidature.frontaliereticino.ch', subject: 'Einladung', rawText: 'Guten Tag' }),
      setReject: vi.fn(),
    });
    // 503 from the function: the owner's inbox gets a marked copy, and the
    // message is still rejected, so the employer's server retries or reports it.
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('busy', { status: 503 })));
    const unavailable = aliasMail();
    await worker.email(unavailable, aliasEnv, fakeCtx());
    expect(unavailable.forward).toHaveBeenCalledTimes(1);
    const [to, headers] = unavailable.forward.mock.calls[0] as any;
    expect(to).toBe('inbox@example.com');
    expect(headers.get('X-Frontaliere-Alias-Fallback')).toBe('http_503 c-abcdefghjk@candidature.frontaliereticino.ch');
    expect(unavailable.setReject).toHaveBeenCalledWith('Temporary failure, please retry later');
    // Connection refused: same copy, same reject.
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('connection refused')));
    const refused = aliasMail();
    await worker.email(refused, aliasEnv, fakeCtx());
    expect((refused.forward.mock.calls[0] as any)[1].get('X-Frontaliere-Alias-Fallback')).toBe('network c-abcdefghjk@candidature.frontaliereticino.ch');
    expect(refused.setReject).toHaveBeenCalledWith('Temporary failure, please retry later');
    // A failing copy does not skip the reject either.
    const copyFails = aliasMail();
    copyFails.forward.mockRejectedValue(new Error('unverified'));
    await worker.email(copyFails, aliasEnv, fakeCtx());
    expect(copyFails.setReject).toHaveBeenCalledWith('Temporary failure, please retry later');
    // Network error and no fallback inbox: rejected, so the sender's MTA reports it.
    const unreachable = aliasMail();
    await worker.email(unreachable, { ...aliasEnv, FORWARD_TO: '' }, fakeCtx());
    expect(unreachable.forward).not.toHaveBeenCalled();
    expect(unreachable.setReject).toHaveBeenCalledWith('Temporary failure, please retry later');
  });

  it('hands a multipart alias message with an attachment to the inbound function whole, never to the CV endpoint', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('{}'));
    vi.stubGlobal('fetch', fetchMock);
    const aliasEnv = { ...env, ASSISTED_INBOUND_FN_URL: 'https://fn.example/inbound' };
    const raw = 'Content-Type: multipart/mixed; boundary=x\r\n\r\n--x\r\nContent-Type: text/plain\r\n\r\nUnterlagen\r\n--x\r\nContent-Type: application/pdf; name=vertrag.pdf\r\nContent-Disposition: attachment; filename=vertrag.pdf\r\n\r\nJVBERi0x\r\n--x--\r\n';
    // The real raw stream is one-shot: a second reader gets nothing.
    let consumed = false;
    const message = {
      ...fakeMessage({ from: 'hr@arbeitgeber.ch', to: 'c-abcdefghjk@candidature.frontaliereticino.ch', subject: 'Unterlagen', headers: { 'content-type': 'multipart/mixed; boundary=x' } }),
      raw: {
        getReader() {
          return {
            async read() {
              if (consumed) return { done: true, value: undefined };
              consumed = true;
              return { done: false, value: new TextEncoder().encode(raw) };
            },
            releaseLock() {},
          };
        },
      },
      setReject: vi.fn(),
    };
    await worker.email(message, aliasEnv, fakeCtx());
    const call = fetchMock.mock.calls.find(([url]) => url === aliasEnv.ASSISTED_INBOUND_FN_URL);
    expect(new TextDecoder().decode(call![1].body)).toBe(raw);
    expect(fetchMock.mock.calls.some(([url]) => url === env.ASSISTED_CV_FN_URL)).toBe(false);
    expect(message.setReject).not.toHaveBeenCalled();
    expect(message.forward).not.toHaveBeenCalled();
  });

  it('hands employer mail on an order alias to the inbound function, even when automatic, and never to the human inbox', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('{}'));
    vi.stubGlobal('fetch', fetchMock);
    const aliasEnv = { ...env, ASSISTED_INBOUND_FN_URL: 'https://fn.example/inbound' };
    const message = fakeMessage({
      from: 'noreply@ats.example',
      to: 'c-abcdefghjk@candidature.frontaliereticino.ch',
      subject: 'We have received your application',
      rawText: 'Auto-Submitted: auto-generated\r\n\r\nThanks',
      headers: { 'auto-submitted': 'auto-generated' },
    });
    const ctx = fakeCtx();
    await worker.email(message, aliasEnv, ctx);
    await Promise.all(ctx.waited);
    const call = fetchMock.mock.calls.find(([url]) => url === aliasEnv.ASSISTED_INBOUND_FN_URL);
    expect(call![1].headers).toMatchObject({ 'x-envelope-to': 'c-abcdefghjk@candidature.frontaliereticino.ch', 'x-stop-secret': SECRET });
    expect(message.forward).not.toHaveBeenCalled();
    expect(fetchMock.mock.calls.some(([url]) => url === env.REPLY_TRACK_FN_URL)).toBe(false);
  });

  it('hands a plain-text reply too (the facts the candidate writes), and still forwards it', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('{}'));
    vi.stubGlobal('fetch', fetchMock);
    const raw = 'Content-Type: text/plain; charset=utf-8\r\n\r\nMaria Rossi / permesso C / disponibile da 1/12/2026\r\n';
    const plain = fakeMessage({ from: 'a@example.com', to: 'valerie@frontaliereticino.ch', subject: 'Re: la tua candidatura', rawText: raw, headers: { 'content-type': 'text/plain' } });
    const ctx = fakeCtx();
    await worker.email(plain, env, ctx);
    await Promise.all(ctx.waited);
    const handoff = fetchMock.mock.calls.find(([url]) => url === env.ASSISTED_CV_FN_URL);
    expect(handoff).toBeTruthy();
    expect(new TextDecoder().decode(handoff![1].body)).toBe(raw);
    expect(plain.forward).toHaveBeenCalledWith('inbox@example.com');
  });

  // 9 MB was the limit until 2027-01: a reply with three phone photos went past it and nobody was told.
  it('hands over whole a message of 20 MB, in one piece and byte for byte', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('{}'));
    vi.stubGlobal('fetch', fetchMock);
    const bytes = new Uint8Array(20 * 1024 * 1024).map((_, index) => index % 251);
    for (const rawSize of [bytes.length, 0]) {
      let at = 0;
      const message = {
        ...fakeMessage({ from: 'a@example.com', to: 'valerie@frontaliereticino.ch', subject: 'Re: documenti', headers: { 'content-type': 'multipart/mixed; boundary=y' } }),
        rawSize,
        // As the platform does: many pieces, once.
        raw: { getReader: () => ({
          async read() {
            if (at >= bytes.length) return { done: true, value: undefined };
            const value = bytes.subarray(at, at + 1_000_003);
            at += value.length;
            return { done: false, value };
          },
          releaseLock() {},
        }) },
      };
      const ctx = fakeCtx();
      await worker.email(message, env, ctx);
      await Promise.all(ctx.waited);
      const handoff = fetchMock.mock.calls.filter(([url]) => url === env.ASSISTED_CV_FN_URL).at(-1)!;
      expect(Buffer.from(handoff[1].body).equals(Buffer.from(bytes))).toBe(true);
      expect(handoff[1].headers).not.toHaveProperty(TRUNCATED_MESSAGE_HEADER);
      expect(message.forward).toHaveBeenCalledWith('inbox@example.com');
    }
  });

  it('takes the same size as the function', async () => {
    const { MAX_RAW_MESSAGE_BYTES, TRUNCATED_MESSAGE_HEADER: header }: any = await import('../functions/src/assistedApplicationEmailCv.js');
    expect(MAX_RAW_MESSAGE_BYTES).toBe(ASSISTED_CV_MAX_BYTES);
    expect(header).toBe(TRUNCATED_MESSAGE_HEADER);
  });

  it('tells the function when the message breaks off while it is read', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('{}'));
    vi.stubGlobal('fetch', fetchMock);
    let first = true;
    const message = {
      ...fakeMessage({ from: 'a@example.com', to: 'valerie@frontaliereticino.ch', subject: 'Re: documenti' }),
      rawSize: 5000,
      raw: { getReader: () => ({
        async read() {
          if (!first) throw new Error('stream broken');
          first = false;
          return { done: false, value: new TextEncoder().encode('From: a@example.com\r\n\r\nEcco') };
        },
        releaseLock() {},
      }) },
    };
    const ctx = fakeCtx();
    await worker.email(message, env, ctx);
    await Promise.all(ctx.waited);
    const handoff = fetchMock.mock.calls.find(([url]) => url === env.ASSISTED_CV_FN_URL)!;
    expect(handoff[1].headers[TRUNCATED_MESSAGE_HEADER]).toBe('5000');
    expect(new TextDecoder().decode(handoff[1].body)).toContain('Ecco');
    expect(message.forward).toHaveBeenCalledWith('inbox@example.com');
  });

  it('tries the handoff once more when the function is down, never when it refuses', async () => {
    vi.useFakeTimers();
    try {
      const run = async (answers: Array<Response | Error>) => {
        const queue = [...answers];
        const fetchMock = vi.fn(async (url: string) => {
          if (url !== env.ASSISTED_CV_FN_URL) return new Response('{}');
          const answer = queue.shift()!;
          if (answer instanceof Error) throw answer;
          return answer;
        });
        vi.stubGlobal('fetch', fetchMock);
        const ctx = fakeCtx();
        await worker.email(fakeMessage({ from: 'a@example.com', to: 'valerie@frontaliereticino.ch', subject: 'Re: cv', rawText: 'Ecco' }), env, ctx);
        const done = Promise.all(ctx.waited);
        await vi.runAllTimersAsync();
        await done;
        return fetchMock.mock.calls.filter(([url]) => url === env.ASSISTED_CV_FN_URL).length;
      };
      expect(await run([new Response('', { status: 503 }), new Response('{}')])).toBe(2);
      expect(await run([new Error('network'), new Error('network'), new Response('{}')])).toBe(2);
      expect(await run([new Response('', { status: 413 }), new Response('{}')])).toBe(1);
      expect(await run([new Response('{}'), new Response('{}')])).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

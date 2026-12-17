import { describe, expect, it } from 'vitest';
import { citedMessageIds, normalizeMessageId, orderOwnsMessageId, resolveInboundOrder } from '../functions/src/assistedApplicationInboundMatch.js';

// Two orders of the same invented candidate: different employers unless a test says otherwise.
const alpha = {
  id: 'ord-alpha-1', companyName: 'Muster Pflege AG', jobTitle: 'Pflegefachfrau', employerHosts: ['muster-pflege.example', 'careers.portal-one.example'],
  outboundIds: ['<sent-alpha@mail.example>'], outbound: [{ to: 'jobs@muster-pflege.example', subject: 'Bewerbung als Pflegefachfrau' }], waiting: [],
};
const beta = {
  id: 'ord-beta-2', companyName: 'Beispiel Logistik SA', jobTitle: 'Magazziniere', employerHosts: ['beispiel-logistik.example', 'jobs.portal-two.example'],
  outboundIds: [], outbound: [{ to: 'hr@beispiel-logistik.example', subject: 'Candidatura magazziniere' }], waiting: [],
};
const orders = [alpha, beta];
const mail = (over: Record<string, unknown> = {}) => ({ from: 'someone@unknown.example', subject: 'Ihre Bewerbung', text: 'Guten Tag', ...over });

describe('resolveInboundOrder', () => {
  it('a candidate with one order has no doubt', () => {
    expect(resolveInboundOrder({ message: mail(), orders: [beta] })).toMatchObject({ orderId: beta.id, via: 'sole' });
  });

  it('a. the thread: In-Reply-To or References cite a message sent for that order', () => {
    expect(resolveInboundOrder({ message: mail({ inReplyTo: '<SENT-alpha@mail.example>' }), orders })).toMatchObject({ orderId: alpha.id, via: 'thread' });
    expect(resolveInboundOrder({ message: mail({ references: '<x@y.example> <sent-alpha@mail.example>' }), orders })).toMatchObject({ orderId: alpha.id, via: 'thread' });
    // our own ids carry the order: aa- for the application, fu- for a follow-up
    expect(resolveInboundOrder({ message: mail({ inReplyTo: '<aa-ord-beta-2-1765000000000@candidature.frontaliereticino.ch>' }), orders })).toMatchObject({ orderId: beta.id, via: 'thread' });
    expect(resolveInboundOrder({ message: mail({ inReplyTo: '<fu-ord-beta-2-1-1765000000000@candidature.frontaliereticino.ch>' }), orders })).toMatchObject({ orderId: beta.id, via: 'thread' });
    // the provider's own id, found through its log: recipient and subject of what we sent
    expect(resolveInboundOrder({
      message: mail({ inReplyTo: '<provider-id@maileroo.example>', citedOutbound: [{ to: 'HR@beispiel-logistik.example', subject: 'Candidatura magazziniere' }] }),
      orders,
    })).toMatchObject({ orderId: beta.id, via: 'thread' });
  });

  it('a. an id of another order prefix does not count', () => {
    expect(orderOwnsMessageId('ord-1', '<aa-ord-1-5@candidature.frontaliereticino.ch>')).toBe(true);
    expect(orderOwnsMessageId('ord-1', '<aa-ord-1-x-5@candidature.frontaliereticino.ch>')).toBe(false);
    expect(orderOwnsMessageId('ord-1', '<aa-ord-1-5@elsewhere.example>')).toBe(false);
    expect(orderOwnsMessageId('', '<aa--5@candidature.frontaliereticino.ch>')).toBe(false);
    expect(normalizeMessageId(' <A@B.example> ')).toBe('<a@b.example>');
    expect(normalizeMessageId('not an id')).toBe('');
    expect(citedMessageIds({ inReplyTo: '<A@b.example>', references: '<a@b.example> <c@d.example>' })).toEqual(['<a@b.example>', '<c@d.example>']);
  });

  it('b. a code, a verification or a reset goes to the order waiting for it on that portal, the latest', () => {
    // the account's host is one of the order's hosts too (candidateOrderFacts adds it)
    const waiting = (since: number) => ({ waiting: [{ host: 'careers.portal-one.example', since }], employerHosts: ['careers.portal-one.example'] });
    const message = mail({ from: 'no-reply@careers.portal-one.example', operation: true, text: 'Il tuo codice è 482913' });
    expect(resolveInboundOrder({ message, orders: [{ ...alpha, ...waiting(10) }, beta] })).toMatchObject({ orderId: alpha.id, via: 'operation' });
    // the link's host counts too
    expect(resolveInboundOrder({
      message: mail({ operation: true, text: 'Conferma: https://careers.portal-one.example/verify?t=1' }),
      orders: [{ ...alpha, ...waiting(10) }, beta],
    })).toMatchObject({ orderId: alpha.id, via: 'operation' });
    // two orders waiting on the same portal: the most recent operation
    const both = [{ ...alpha, ...waiting(10) }, { ...beta, ...waiting(20) }];
    expect(resolveInboundOrder({ message, orders: both })).toMatchObject({ orderId: beta.id, via: 'operation' });
    // same moment: no choice
    const tie = [{ ...alpha, ...waiting(10) }, { ...beta, ...waiting(10) }];
    expect(resolveInboundOrder({ message, orders: tie })).toMatchObject({ orderId: null, candidates: [alpha.id, beta.id] });
    // not an operation: the waiting account decides nothing
    expect(resolveInboundOrder({ message: { ...message, operation: false }, orders: [{ ...alpha, ...waiting(10) }, beta] }).via).not.toBe('operation');
  });

  it('c. the host of the sender or of a link is the employer’s or portal’s of exactly one order', () => {
    expect(resolveInboundOrder({ message: mail({ from: 'Anna <hr@muster-pflege.example>' }), orders })).toMatchObject({ orderId: alpha.id, via: 'domain' });
    expect(resolveInboundOrder({ message: mail({ text: 'Dettagli: https://jobs.portal-two.example/c/9' }), orders })).toMatchObject({ orderId: beta.id, via: 'domain' });
    // a sibling subdomain of the same site
    expect(resolveInboundOrder({ message: mail({ from: 'x@mail.beispiel-logistik.example' }), orders })).toMatchObject({ orderId: beta.id, via: 'domain' });
    // both orders at the same portal: no choice
    const same = [{ ...alpha, employerHosts: ['careers.shared.example'] }, { ...beta, employerHosts: ['careers.shared.example'] }];
    expect(resolveInboundOrder({ message: mail({ from: 'x@careers.shared.example' }), orders: same })).toMatchObject({ orderId: null, candidates: [alpha.id, beta.id] });
    // free-mail and job boards say nothing
    const boards = [{ ...alpha, employerHosts: ['gmail.com'] }, { ...beta, employerHosts: ['job-room.ch'] }];
    expect(resolveInboundOrder({ message: mail({ from: 'x@gmail.com', text: 'https://www.job-room.ch/x' }), orders: boards }).orderId).toBeNull();
  });

  it('d. the company, then the posting title, in the text', () => {
    expect(resolveInboundOrder({ message: mail({ text: 'Vielen Dank für Ihr Interesse an der Muster Pflege AG.' }), orders })).toMatchObject({ orderId: alpha.id, via: 'text' });
    expect(resolveInboundOrder({ message: mail({ subject: 'BEISPIEL LOGISTIK sa: Candidatura' }), orders })).toMatchObject({ orderId: beta.id, via: 'text' });
    // the same company twice: the title tells them apart
    const twin = [{ ...alpha, companyName: 'Muster AG', jobTitle: 'Pflegefachfrau' }, { ...beta, companyName: 'Muster AG', jobTitle: 'Koch EFZ' }];
    expect(resolveInboundOrder({ message: mail({ text: 'Muster AG: Stelle Koch EFZ' }), orders: twin })).toMatchObject({ orderId: beta.id, via: 'text' });
    expect(resolveInboundOrder({ message: mail({ text: 'Muster AG: wir melden uns' }), orders: twin })).toMatchObject({ orderId: null });
    // a title alone is not enough; a part of a word is not a mention
    expect(resolveInboundOrder({ message: mail({ text: 'Wir suchen eine Pflegefachfrau' }), orders }).orderId).toBeNull();
    expect(resolveInboundOrder({ message: mail({ text: 'Musterpflege AGB' }), orders }).orderId).toBeNull();
  });

  it('two or more orders left: no automatic choice, every possible order listed', () => {
    const result = resolveInboundOrder({ message: mail(), orders });
    expect(result).toEqual({ orderId: null, via: null, candidates: [alpha.id, beta.id] });
  });

  it('a road that narrows without deciding hands the rest to the next one', () => {
    const three = [alpha, beta, { ...alpha, id: 'ord-gamma-3', companyName: 'Dritte GmbH', employerHosts: ['muster-pflege.example'], outboundIds: [] }];
    // the sender's host leaves alpha and gamma; the company name then picks alpha
    expect(resolveInboundOrder({ message: mail({ from: 'x@muster-pflege.example', text: 'Muster Pflege AG' }), orders: three })).toMatchObject({ orderId: alpha.id, via: 'text' });
    expect(resolveInboundOrder({ message: mail({ from: 'x@muster-pflege.example' }), orders: three })).toMatchObject({ orderId: null, candidates: [alpha.id, 'ord-gamma-3'] });
  });

  it('the thread wins over the sender’s domain', () => {
    expect(resolveInboundOrder({
      message: mail({ from: 'x@beispiel-logistik.example', inReplyTo: '<sent-alpha@mail.example>' }),
      orders,
    })).toMatchObject({ orderId: alpha.id, via: 'thread' });
  });
});

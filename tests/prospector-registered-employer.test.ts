import { describe, expect, it, vi } from 'vitest';
import { XMLParser } from 'fast-xml-parser';
import { enrichRegisteredEmployers } from '../scripts/lib/prospector/sources/registered-employers.mjs';
import { reconcileEmployerRegistry } from '../scripts/lib/prospector/employer-registry.mjs';

const UID = 'CHE123456789';
const LEI = 'ABCD0000000000000012';
const now = () => new Date().toISOString();
const delay = async () => {};
const seat = () => ({
  key: 'example-employer-lugano',
  name: 'Example & Partners SA', country: 'CH', city: 'Lugano', zip: '6900',
  sources: ['seco'], status: 'new', jobLocations: ['Bellinzona'],
});
type Proof = {
  source: 'uid'; uid: string; legalName: string; country: string; city: string;
  zip: string; checkedAt: string; lei?: string;
};
const proof = (checkedAt = now()): Proof => ({
  source: 'uid', uid: UID, legalName: 'Example & Partners SA', country: 'CH', city: 'Lugano', zip: '6900', checkedAt,
});

const soap = (body: string, status = 200) => new Response(
  `<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body>${body}</s:Body></s:Envelope>`, { status },
);
const uidItem = ({ id = '123456789', city = 'Lugano', history = 'false' } = {}) => `
  <uidEntitySearchResultItem><organisation><organisation><organisationIdentification>
    <uid><uidOrganisationIdCategorie>CHE</uidOrganisationIdCategorie><uidOrganisationId>${id}</uidOrganisationId></uid>
    <organisationName>Example &amp; Partners SA</organisationName>
  </organisationIdentification>
  <address><town>${city}</town><swissZipCode>6900</swissZipCode><countryIdISO2>CH</countryIdISO2></address>
  <contact><internetAddress>https://should-not-be-imported.example/</internetAddress></contact>
  </organisation></organisation><rating>100</rating><isHistoryMatch>${history}</isHistoryMatch></uidEntitySearchResultItem>`;
const uidResponse = (...rows: string[]) => soap(`<SearchResponse><SearchResult>${rows.join('')}</SearchResult></SearchResponse>`);
function gleifResponse({ country = 'CH', registeredAs = UID, authority = 'RA000548' } = {}) {
  return Response.json({ data: [{ attributes: {
    lei: LEI, registration: { status: 'ISSUED' }, entity: {
      legalName: { name: 'Example & Partners SA' },
      legalAddress: { city: 'Lugano', postalCode: '6900', country },
      registeredAt: { id: authority }, registeredAs,
      website: 'https://should-not-be-imported.example/',
    },
  } }] });
}

describe('P12 employer legal registration', () => {
  it('uses the SOAP v5 request and exact UID↔LEI reference, retaining the separate offer locations', async () => {
    const first = { ...seat(), registeredEmployer: undefined as Proof | undefined };
    const second = { ...first, key: 'example-employer-second-offer', jobLocations: ['Locarno'] };
    const fetcher = vi.fn<(url: string, init: RequestInit) => Promise<Response>>()
      .mockResolvedValueOnce(uidResponse(uidItem()))
      .mockResolvedValueOnce(gleifResponse());
    expect(await enrichRegisteredEmployers([first, second], { fetcher, delay, now }))
      .toMatchObject({ uidRequests: 1, gleifRequests: 1, uidAccepted: 1, leiAccepted: 1, uidQuota: false });
    const [url, request] = fetcher.mock.calls[0];
    expect(url).toBe('https://www.uid-wse.admin.ch/V5.0/PublicServices.svc');
    expect(request).toMatchObject({ method: 'POST', headers: {
      soapaction: '"http://www.uid.admin.ch/xmlns/uid-wse/IPublicServices/Search"',
    } });
    // Production XSDs: PublicServices.svc?xsd=xsd0 (Search) and ?xsd=xsd9 (searchConfiguration).
    const requestBody = String(request.body);
    expect(requestBody).toContain('xmlns:u="http://www.uid.admin.ch/xmlns/uid-wse"');
    expect(requestBody).toContain('xmlns:c="http://www.uid.admin.ch/xmlns/uid-wse-shared/2"');
    expect(requestBody).toMatch(/<u:config><c:searchMode>Normal<\/c:searchMode><c:maxNumberOfRecords>30<\/c:maxNumberOfRecords><c:searchNameAndAddressHistory>false<\/c:searchNameAndAddressHistory><\/u:config>/);
    expect(requestBody).not.toContain('searchSettings');
    const xml = new XMLParser({ removeNSPrefix: true, parseTagValue: false }).parse(String(request.body));
    expect(xml.Envelope.Body.Search).toEqual({
      searchParameters: { uidEntitySearchParameters: {
        organisationName: 'Example & Partners SA',
        address: { town: 'Lugano', swissZipCode: '6900', countryIdISO2: 'CH' },
      } },
      config: { searchMode: 'Normal', maxNumberOfRecords: '30', searchNameAndAddressHistory: 'false' },
    });
    expect(new URL(fetcher.mock.calls[1][0]).searchParams.get('filter[entity.legalName]')).toBe(first.name);
    expect(first.registeredEmployer).toMatchObject({ uid: UID, lei: LEI, city: 'Lugano' });
    expect(second.registeredEmployer).toEqual(first.registeredEmployer);
    expect(first.jobLocations).toEqual(['Bellinzona']);
    expect(second.jobLocations).toEqual(['Locarno']);
    expect(first).not.toHaveProperty('domain');
    expect(JSON.stringify(first.registeredEmployer)).not.toContain('should-not-be-imported');
    expect(reconcileEmployerRegistry({ candidates: { [first.key]: first, [second.key]: second } }, {})
      .records[`uid:${UID}`].keys).toEqual([first.key, second.key]);
  });

  it.each([
    uidItem({ history: 'true' }),
    uidItem({ city: 'Zurigo' }),
    uidItem({ id: '123' }),
  ])('keeps incomplete, historical or mismatched results unconfirmed', async (row) => {
    const candidate = seat();
    await enrichRegisteredEmployers([candidate], { fetcher: async () => uidResponse(row), delay });
    expect(candidate).not.toHaveProperty('registeredEmployer');
  });

  it('refuses ambiguous UID records and ignores registration references outside the verified Swiss seat', async () => {
    const candidate = seat();
    await enrichRegisteredEmployers([candidate], { fetcher: async () => uidResponse(uidItem(), uidItem({ id: '123456780' })), delay });
    expect(candidate).not.toHaveProperty('registeredEmployer');
    for (const response of [
      gleifResponse({ country: 'LI' }), gleifResponse({ registeredAs: 'CHE123456780' }),
      gleifResponse({ authority: 'RA000549' }),
    ]) {
      const existing = { ...seat(), registeredEmployer: proof() };
      await enrichRegisteredEmployers([existing], { fetcher: async () => response, delay });
      expect(existing.registeredEmployer).not.toHaveProperty('lei');
    }
  });

  it.each([429, 500])('stops UID immediately after limit HTTP %i and preserves earlier proof', async (status) => {
    const old = { ...seat(), registeredEmployer: proof(new Date(Date.now() - 86_400_000).toISOString()) };
    const existing = { ...old.registeredEmployer };
    const fresh = Array.from({ length: 3 }, (_, n) => ({ ...seat(), key: 'fresh-' + n, name: 'Fresh SA ' + n }));
    const fetcher = vi.fn<(url: string) => Promise<Response>>(async (url) => url.includes('gleif.org')
      ? new Response('', { status: 503 })
      : status === 429 ? new Response('', { status })
        : soap('<s:Fault><detail><BusinessFault><errorCode>Request_limit_exceeded</errorCode></BusinessFault></detail></s:Fault>', 500));
    expect(await enrichRegisteredEmployers([...fresh, old], { fetcher, delay }))
      .toMatchObject({ uidRequests: 1, uidQuota: true, gleifRequests: 1 });
    expect(old.registeredEmployer).toEqual(existing);
    expect(fresh.every((row) => !Object.hasOwn(row, 'registeredEmployer'))).toBe(true);
  });

  it('does not assign a third candidate the disputed UID of two older records', async () => {
    const first = { ...seat(), registeredEmployer: proof() };
    const second = { ...seat(), key: 'disputed', registeredEmployer: { ...proof(), uid: 'CHE123456780' } };
    const unknown = { ...seat(), key: 'unconfirmed' };
    const fetcher = vi.fn();
    expect(await enrichRegisteredEmployers([first, second, unknown], { fetcher, delay }))
      .toMatchObject({ uidRequests: 0, gleifRequests: 0, seatsConfirmed: 0 });
    expect(fetcher).not.toHaveBeenCalled();
    expect(unknown).not.toHaveProperty('registeredEmployer');
    expect(first.registeredEmployer.uid).toBe(UID);
    expect(second.registeredEmployer.uid).toBe('CHE123456780');
  });

  it('does not treat unrelated 500s as quota and retains the P6 EHRA identity', async () => {
    const first = { ...seat(), sources: ['seco', 'zefix'], zefixId: 999991, registeredEmployer: proof() };
    const queue = Array.from({ length: 12 }, (_, n) => ({ ...seat(), key: 'fresh-' + n, name: 'Fresh SA ' + n }));
    const fetcher = vi.fn(async () => soap('<s:Fault><detail><BusinessFault><errorCode>Application_error</errorCode></BusinessFault></detail></s:Fault>', 500));
    const pause = vi.fn(delay);
    expect(await enrichRegisteredEmployers(queue, { fetcher, delay: pause }))
      .toMatchObject({ uidRequests: 10, uidQuota: false, uidAccepted: 0 });
    expect(pause).toHaveBeenCalledTimes(9);
    expect(pause).toHaveBeenCalledWith(1200);
    expect(reconcileEmployerRegistry({ candidates: { [first.key]: first } }, {}).byCandidate.get(first.key))
      .toBe('zefix:ehra:999991');
  });
});

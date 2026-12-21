import { setTimeout as sleep } from 'node:timers/promises';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { readBoundedResponseBytes } from '../../bounded-response-body.mjs';
import { employerLegalSeatKey, employerRegistration, verifiedUidEvidence } from '../employer-identity.mjs';

const UID_URL = 'https://www.uid-wse.admin.ch/V5.0/PublicServices.svc';
const GLEIF_URL = 'https://api.gleif.org/api/v1/lei-records';
const LIMIT = 10;
const PAGE_SIZE = 30;
const parser = new XMLParser({ removeNSPrefix: true, parseTagValue: false });
const list = (value) => value === undefined ? [] : Array.isArray(value) ? value : [value];
const escapeXml = (value) => String(value).replace(/[<>&"']/g, (char) => ({
  '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;',
})[char]);

function searchEnvelope({ name, zip, city }) {
  // Lo XSD distribuito dichiara Search/config, mentre il PDF UST lo chiama searchSettings.
  // https://www.uid-wse.admin.ch/V5.0/PublicServices.svc?xsd=xsd0
  return `<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" xmlns:u="http://www.uid.admin.ch/xmlns/uid-wse" xmlns:p="http://www.uid.admin.ch/xmlns/uid-wse/5" xmlns:c="http://www.uid.admin.ch/xmlns/uid-wse-shared/2">
<s:Body><u:Search><u:searchParameters><p:uidEntitySearchParameters>
<p:organisationName>${escapeXml(name)}</p:organisationName><p:address><p:town>${escapeXml(city)}</p:town><p:swissZipCode>${String(zip).trim()}</p:swissZipCode><p:countryIdISO2>CH</p:countryIdISO2></p:address>
</p:uidEntitySearchParameters></u:searchParameters><u:config><c:searchMode>Normal</c:searchMode><c:maxNumberOfRecords>${PAGE_SIZE}</c:maxNumberOfRecords><c:searchNameAndAddressHistory>false</c:searchNameAndAddressHistory></u:config></u:Search></s:Body></s:Envelope>`;
}

function parseUid(status, xml, candidate, checkedAt) {
  if (status === 429) return { quota: true };
  if (/<!DOCTYPE|<!ENTITY/i.test(xml) || XMLValidator.validate(xml) !== true) return {};
  const body = parser.parse(xml)?.Envelope?.Body;
  if (body?.Fault) return { quota: /\bRequest_limit_exceeded\b/u.test(JSON.stringify(body.Fault)) };
  if (status !== 200 || !Object.hasOwn(body?.SearchResponse ?? {}, 'SearchResult')) return {};
  const rows = list(body.SearchResponse.SearchResult?.uidEntitySearchResultItem);
  // A full page may hide another match. Multiple reported organisations also
  // prevent attribution if a result omits the fields needed to compare it.
  if (rows.length !== 1) return {};
  const [row] = rows;
  if (row.isHistoryMatch !== 'false' && row.isHistoryMatch !== '0') return {};
  const org = row.organisation?.organisation;
  const identity = org?.organisationIdentification;
  const [address] = list(org?.address);
  if (list(org?.address).length !== 1 || identity?.uid?.uidOrganisationIdCategorie !== 'CHE') return {};
  const evidence = {
    source: 'uid',
    uid: 'CHE' + identity.uid.uidOrganisationId,
    legalName: identity.organisationLegalName || identity.organisationName,
    city: address?.town,
    zip: address?.swissZipCode,
    country: address?.countryIdISO2,
    checkedAt,
  };
  return { evidence: verifiedUidEvidence({ ...candidate, registeredEmployer: evidence }) };
}

function gleifLei(json, evidence) {
  if (!Array.isArray(json?.data) || json.links?.next || json.data.length >= PAGE_SIZE
    || (Number.isFinite(json.meta?.pagination?.total) && json.meta.pagination.total > json.data.length)) return '';
  const matches = json.data.filter(({ attributes }) => attributes?.entity?.registeredAt?.id === 'RA000548'
    && String(attributes.entity.registeredAs ?? '').replace(/[.\-\s]/g, '') === evidence.uid);
  if (matches.length !== 1) return '';
  const { lei, entity, registration } = matches[0].attributes;
  if (registration?.status !== 'ISSUED' || !/^[A-Z0-9]{18}\d{2}$/.test(lei ?? '')
    || employerLegalSeatKey({ name: entity?.legalName?.name, city: entity?.legalAddress?.city,
      zip: entity?.legalAddress?.postalCode, country: entity?.legalAddress?.country })
    !== employerLegalSeatKey({ ...evidence, name: evidence.legalName })) return '';
  return lei;
}

/** Runs on the already limited TRACE queue, before P6 reconciles identities. */
export async function enrichRegisteredEmployers(queue, {
  fetcher = fetch, delay = sleep, now = () => new Date().toISOString(),
} = {}) {
  const groups = new Map();
  for (const candidate of queue) {
    if (!candidate.sources?.includes('seco') && !candidate.sources?.includes('zefix')) continue;
    const key = employerLegalSeatKey(candidate);
    if (!key) continue;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(candidate);
  }

  const counts = { uidRequests: 0, gleifRequests: 0, uidAccepted: 0, leiAccepted: 0, seatsConfirmed: 0, uidQuota: false };
  async function request(provider, url, options) {
    const counter = provider + 'Requests';
    if (counts[counter]) await delay(1200);
    counts[counter]++;
    const response = await fetcher(url, {
      ...options, redirect: 'error', signal: AbortSignal.timeout(5000),
    });
    const bytes = response.status === 429 ? null : await readBoundedResponseBytes(response, 512 * 1024);
    return { status: response.status, body: bytes ? new TextDecoder().decode(bytes) : '' };
  }

  for (const members of groups.values()) {
    const candidate = members[0];
    if (new Set(members.map(employerRegistration).filter(Boolean)).size > 1) continue;
    // Preserve and only extend evidence already held. Treat disagreement
    // between stored records for the seat as a conflict, never as an alias.
    const stored = members.filter((member) => member.registeredEmployer);
    const proofs = stored.map(verifiedUidEvidence);
    if (proofs.some((proof) => !proof) || new Set(proofs.map((proof) => proof.uid)).size > 1
      || new Set(proofs.map((proof) => proof.lei).filter(Boolean)).size > 1) continue;
    let evidence = proofs.find((proof) => proof.lei) ?? proofs[0];
    if (!evidence && !counts.uidQuota && counts.uidRequests < LIMIT) {
      try {
        const { status, body } = await request('uid', UID_URL, {
          method: 'POST',
          headers: {
            'content-type': 'text/xml; charset=utf-8',
            soapaction: '"http://www.uid.admin.ch/xmlns/uid-wse/IPublicServices/Search"',
          },
          body: searchEnvelope(candidate),
        });
        const result = parseUid(status, body, candidate, now());
        counts.uidQuota = result.quota === true;
        evidence = result.evidence;
        if (evidence) counts.uidAccepted++;
      } catch { /* existing TRACE continues if the public register is unavailable */ }
    }
    if (!evidence) continue;
    counts.seatsConfirmed++;
    if (!evidence.lei && counts.gleifRequests < LIMIT) {
      try {
        const query = new URLSearchParams({ 'filter[entity.legalName]': evidence.legalName, 'page[size]': String(PAGE_SIZE) });
        const { status, body } = await request('gleif', GLEIF_URL + '?' + query, {});
        const lei = status === 200 ? gleifLei(JSON.parse(body), evidence) : '';
        if (lei) {
          evidence = { ...evidence, lei, leiCheckedAt: now(), leiSource: 'gleif' };
          counts.leiAccepted++;
        }
      } catch { /* keep independently verified UID evidence */ }
    }

    for (const member of members) {
      const prior = verifiedUidEvidence(member);
      if (!prior) member.registeredEmployer = evidence;
      else if (!prior.lei && evidence.lei) {
        member.registeredEmployer = { ...prior, lei: evidence.lei, leiCheckedAt: evidence.leiCheckedAt, leiSource: 'gleif' };
      }
    }
  }
  return counts;
}

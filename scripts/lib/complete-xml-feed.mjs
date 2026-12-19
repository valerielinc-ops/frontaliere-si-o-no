import { XMLParser, XMLValidator } from 'fast-xml-parser';

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '',
  parseTagValue: false,
  trimValues: false,
});

function valueAtPath(value, path) {
  return path.reduce((current, segment) => {
    if (!current || typeof current !== 'object' || Array.isArray(current)) return undefined;
    return current[segment];
  }, value);
}

function normalizePath(path, label) {
  if (!Array.isArray(path) || path.length === 0 || path.some((part) => typeof part !== 'string' || !part)) {
    throw new TypeError(`${label} must be a non-empty array of XML element names`);
  }
  return path;
}

/**
 * Parse a complete XML document and require the source-specific envelope,
 * record container and record path before a feed may be used as a snapshot.
 *
 * XML well-formedness alone is not a coverage claim. Callers must also compare
 * their record parser's count with `records.length`, require each record's
 * stable source identity, and reject `rel="next"` when pagination is not
 * implemented for that feed. The RSS endpoints using this helper do not
 * publish an authoritative total, so parser-count parity detects omissions by
 * our own scanner but cannot detect an upstream response cut exactly at a
 * record boundary. We deliberately do not infer a total from historical job
 * volume.
 */
export function parseCompleteXmlFeed(xmlText, {
  source,
  rootPath,
  containerPath,
  recordsPath,
  nextLinkPath,
  allowEmpty = true,
} = {}) {
  const label = String(source || 'XML feed');
  if (typeof xmlText !== 'string' || !xmlText.trim()) {
    throw new Error(`${label}: empty XML response`);
  }

  const root = normalizePath(rootPath, 'rootPath');
  const container = normalizePath(containerPath ?? root, 'containerPath');
  const recordPath = normalizePath(recordsPath, 'recordsPath');
  const validation = XMLValidator.validate(xmlText);
  if (validation !== true) {
    const location = validation?.err;
    const where = location && Number.isInteger(location.line) && Number.isInteger(location.col)
      ? ` at ${location.line}:${location.col}`
      : '';
    throw new Error(`${label}: XML document is malformed${where}`);
  }

  let document;
  try {
    document = parser.parse(xmlText);
  } catch (error) {
    throw new Error(`${label}: XML parser rejected the complete document`, { cause: error });
  }

  const rootValue = valueAtPath(document, root);
  if (rootValue === undefined || rootValue === null || Array.isArray(rootValue)
      || (typeof rootValue === 'string' && rootValue.trim() !== '')) {
    throw new Error(`${label}: expected XML root <${root.join('><')}>`);
  }
  const containerValue = valueAtPath(document, container);
  if (containerValue === undefined || containerValue === null || Array.isArray(containerValue)
      || (typeof containerValue === 'string' && containerValue.trim() !== '')) {
    throw new Error(`${label}: expected XML feed envelope <${container.join('><')}>`);
  }

  const recordValue = valueAtPath(document, recordPath);
  const records = recordValue === undefined || recordValue === null
    ? []
    : Array.isArray(recordValue) ? recordValue : [recordValue];
  if (records.some((record) => !record || typeof record !== 'object' || Array.isArray(record))) {
    throw new Error(`${label}: feed contains a malformed <${recordPath.at(-1)}> record`);
  }
  if (!allowEmpty && records.length === 0) {
    throw new Error(`${label}: feed has no <${recordPath.at(-1)}> records`);
  }

  if (nextLinkPath) {
    const nextValue = valueAtPath(document, normalizePath(nextLinkPath, 'nextLinkPath'));
    const nextLinks = nextValue === undefined || nextValue === null
      ? []
      : Array.isArray(nextValue) ? nextValue : [nextValue];
    if (nextLinks.some((link) => link?.rel === 'next')) {
      throw new Error(`${label}: paginated feed is incomplete because a next page was advertised`);
    }
  }

  return { document, records };
}

/** Fail closed if a legacy record mapper did not consume every source record. */
export function assertXmlRecordCount(source, sourceRecordCount, parsedRecordCount) {
  if (!Number.isSafeInteger(sourceRecordCount) || !Number.isSafeInteger(parsedRecordCount)
      || sourceRecordCount !== parsedRecordCount) {
    throw new Error(`${source || 'XML feed'}: record parser consumed ${parsedRecordCount} of ${sourceRecordCount} source records`);
  }
}

/** Return a scalar field's text for XML values configured with parseTagValue:false. */
export function xmlFeedText(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return String(value).trim();
  if (typeof value === 'object' && !Array.isArray(value)) {
    return String(value['#text'] ?? '').trim();
  }
  return '';
}

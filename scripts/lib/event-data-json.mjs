function serializeDocument(document, compactFields) {
  const fields = Object.entries(document).map(([key, value]) => {
    const formatted = Object.hasOwn(compactFields, key)
      ? compactFields[key](value)
      : JSON.stringify(value, null, 2)?.replaceAll('\n', '\n  ');
    return formatted === undefined ? undefined : `  ${JSON.stringify(key)}: ${formatted}`;
  }).filter((field) => field !== undefined);
  return `{\n${fields.join(',\n')}\n}\n`;
}

function serializeRows(rows, open, close) {
  return rows.length === 0 ? open + close : `${open}\n    ${rows.join(',\n    ')}\n  ${close}`;
}

export function serializeEventsDataset(dataset) {
  return serializeDocument(dataset, {
    events: (events) => serializeRows(events.map((event) => JSON.stringify(event) ?? 'null'), '[', ']'),
  });
}

function serializeEntryMap(entries) {
  const rows = Object.entries(entries).flatMap(([key, entry]) => {
    const json = JSON.stringify(entry);
    return json === undefined ? [] : [`${JSON.stringify(key)}:${json}`];
  });
  return serializeRows(rows, '{', '}');
}

export function serializeEventRewriteArchive(archive) {
  return serializeDocument(archive, { entries: serializeEntryMap, rejections: serializeEntryMap });
}

export function assertEventDataGitSize(json, label) {
  const bytes = Buffer.byteLength(json, 'utf8');
  if (bytes > 95_000_000) {
    throw new Error(`[event-data] ${label} is ${bytes} bytes and exceeds the 95 MB Git file limit`);
  }
  if (bytes >= 80_000_000) {
    console.warn(`[event-data] ${label} is ${bytes} bytes (80 MB warning threshold)`);
  }
}

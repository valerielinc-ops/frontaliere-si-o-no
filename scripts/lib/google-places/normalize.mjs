function e164(value) {
  if (typeof value !== 'string') return null;
  const compact = value.trim().replace(/[ .()-]/g, '').replace(/^00/, '+');
  return /^\+[1-9]\d{7,14}$/.test(compact) ? compact : null;
}

function openingPoint(value) {
  if (!value || typeof value !== 'object') return null;
  const { day = 0, hour = 0, minute = 0, date } = value;
  if (!Number.isInteger(day) || day < 0 || day > 6 || !Number.isInteger(hour) || hour < 0 || hour > 23
    || !Number.isInteger(minute) || minute < 0 || minute > 59) return null;
  if (date !== undefined) {
    const { year, month, day: dateDay } = date ?? {};
    if (![year, month, dateDay].every(Number.isInteger) || year < 1000 || month < 1 || month > 12
      || dateDay < 1 || dateDay > new Date(Date.UTC(year, month, 0)).getUTCDate()) return null;
  }
  return { day, hour, minute, ...(date ? { date } : {}) };
}

function openingHours(value) {
  if (!Array.isArray(value?.periods)) return null;
  const periods = [];
  for (const raw of value.periods) {
    const open = openingPoint(raw?.open);
    const close = openingPoint(raw?.close);
    if (!open) return null;
    if (!close) {
      if (raw.close !== undefined || value.periods.length !== 1
        || open.day !== 0 || open.hour !== 0 || open.minute !== 0 || open.date) return null;
      return { alwaysOpen: true, periods: [] };
    }
    periods.push({ open, close });
  }
  return { alwaysOpen: false, periods };
}

export function normalizePlace(place) {
  return {
    placeId: typeof place?.id === 'string' ? place.id : null,
    phone: e164(place?.internationalPhoneNumber),
    openingHours: openingHours(place?.regularOpeningHours),
    specialHours: openingHours(place?.currentOpeningHours),
  };
}

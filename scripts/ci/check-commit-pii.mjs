#!/usr/bin/env node

import { readFileSync, realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const SEPARATOR = String.raw`[\s()./-]?`;

const PERSONAL_EMAIL_DOMAINS = [
  'gmail.com', 'googlemail.com', 'yahoo.com', 'yahoo.it', 'yahoo.de', 'yahoo.ch',
  'yahoo.co.uk', 'outlook.com', 'outlook.it', 'outlook.de', 'hotmail.com',
  'hotmail.it', 'hotmail.de', 'live.com', 'live.it', 'msn.com', 'icloud.com',
  'me.com', 'mac.com', 'proton.me', 'protonmail.com', 'tuta.io', 'tutanota.com',
  'gmx.com', 'gmx.net', 'gmx.ch', 'gmx.de', 'mail.com', 'aol.com', 'web.de',
  'freenet.de', 'bluewin.ch', 'sunrise.ch', 'hispeed.ch', 'swissonline.ch',
  'libero.it', 'virgilio.it', 'alice.it', 'tin.it', 'fastwebnet.it', 'poste.it',
  'fastmail.com',
];

const PERSONAL_EMAIL_RE = new RegExp(
  String.raw`(?<![a-z0-9._%+-])[a-z0-9._%+-]+@(?:${PERSONAL_EMAIL_DOMAINS
    .map((domain) => domain.replaceAll('.', String.raw`\.`))
    .join('|')})(?![a-z0-9.-])`,
  'i',
);

const POSIX_HOME_RE = new RegExp(
  String.raw`(?<![a-z0-9_])(?:\/(?:Users|home)\/[^/\s"'<>]+|\/${['ro', 'ot'].join('')})(?=$|[/\s"'<>.,;:)])`,
  'i',
);

const WINDOWS_HOME_ROOTS = ['Users', ['Documents', 'and', 'Settings'].join(' ')];
const WINDOWS_HOME_RE = new RegExp(
  String.raw`(?<![a-z0-9])(?:[a-z]:[\\/](?:${WINDOWS_HOME_ROOTS
    .map((root) => root.replaceAll(' ', String.raw`\s+`))
    .join('|')})[\\/][^\\/\s"'<>]+)(?=$|[\\/\s"'<>.,;:)])`,
  'i',
);

const ITALIAN_MOBILE_RE = new RegExp(
  String.raw`(?<![0-9])(?:(?:\+|00)39${SEPARATOR})?3[0-9]{2}(?:${SEPARATOR}[0-9]){7}(?![0-9])`,
);

const SWISS_MOBILE_RE = new RegExp(
  String.raw`(?<![0-9])(?:(?:(?:\+|00)41${SEPARATOR}7[5-9])|07[5-9])(?:${SEPARATOR}[0-9]){7}(?![0-9])`,
);

const GENERIC_CHECKS = [
  ['home path', POSIX_HOME_RE],
  ['Windows home path', WINDOWS_HOME_RE],
  ['personal email address', PERSONAL_EMAIL_RE],
  ['Italian mobile number', ITALIAN_MOBILE_RE],
  ['Swiss mobile number', SWISS_MOBILE_RE],
];

/** Return matching generic categories without retaining or printing the values. */
export function findGenericPiiKinds(value) {
  const text = String(value ?? '');
  return GENERIC_CHECKS
    .filter(([, pattern]) => pattern.test(text))
    .map(([kind]) => kind);
}

function main() {
  try {
    const text = readFileSync(0, 'utf8');
    const kinds = findGenericPiiKinds(text);
    if (kinds.length > 0) {
      console.error(`PII scan blocked the commit: runner check matched ${kinds.join(', ')}. Details are suppressed.`);
      process.exitCode = 1;
      return;
    }
    console.log('PII scan passed (generic CI checks).');
  } catch {
    console.error('PII scan blocked the commit: runner scan input could not be read. Details are suppressed.');
    process.exitCode = 1;
  }
}

if (process.argv[1] && (() => {
  try {
    return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
  } catch {
    return false;
  }
})()) {
  main();
}

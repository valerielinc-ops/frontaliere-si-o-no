/**
 * Side-effect import: inside a GitHub workflow every email address written to
 * stdout or stderr is replaced, provider error texts and links included. This
 * repository is public, and so are its Actions logs.
 *
 * firestore-admin.mjs and email-cascade.mjs load it, so a script that reads
 * subscribers or sends mail is covered without doing anything
 * (tests/public-logs-and-network.test.ts). Outside Actions nothing changes.
 */
const ADDRESS = /[^\s<>"'`(),;:=&?/\\[\]{}|]{1,64}(?:@|%40)[\p{L}\d.-]+\.\p{L}{2,}/giu;

export function redactAddresses(text) {
  return /@|%40/i.test(text) ? text.replace(ADDRESS, '<email-redacted>') : text;
}

if (process.env.GITHUB_ACTIONS === 'true' && !process.env.VITEST) {
  for (const stream of [process.stdout, process.stderr]) {
    const write = stream.write.bind(stream);
    stream.write = (chunk, ...rest) => write(typeof chunk === 'string' ? redactAddresses(chunk) : chunk, ...rest);
  }
  // Node prints an uncaught error, or an unhandled rejection, past process.stderr.
  process.on('uncaughtException', (error) => {
    if (process.listenerCount('uncaughtException') > 1) return;
    console.error(error);
    process.exit(1);
  });
}

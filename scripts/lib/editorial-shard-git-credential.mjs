import { readCorpusGitHubPat } from './corpus-github-pat.mjs';

const EDITORIAL_REPOSITORY = /^consolatoliechtenstein-art\/frontaliere-articoli(?:frontaliere|svizzera)-(?:it|en|de|fr)(?:\.git)?$/u;

if (process.argv[2] === 'get') {
  let input = '';
  for await (const chunk of process.stdin) input += chunk;
  const fields = new Map(input.split('\n').flatMap((line) => {
    const separator = line.indexOf('=');
    return separator === -1 ? [] : [[line.slice(0, separator), line.slice(separator + 1)]];
  }));
  if (fields.get('protocol') === 'https' && fields.get('host') === 'github.com'
    && EDITORIAL_REPOSITORY.test(fields.get('path') ?? '')) {
    try {
      const token = await readCorpusGitHubPat();
      // stdout is the Git credential protocol pipe. Never invoke with terminal stdout.
      process.stdout.write(`username=consolatoliechtenstein-art\npassword=${token}\n\n`);
    } catch {
      process.stderr.write('Editorial shard credential unavailable\n');
      process.exitCode = 1;
    }
  }
}

import { spawnSync } from 'node:child_process';
import { readCorpusGitHubPat } from '../lib/corpus-github-pat.mjs';

// Git invokes the helper over a private pipe. Decline store/erase and any URL
// outside the corpus, so the child cannot persist or forward the credential.
const helper = `!f() {
  [ "$1" = get ] || return 0
  protocol= host= path=
  while IFS="=" read -r key value && [ -n "$key" ]; do
    case "$key" in protocol) protocol=$value;; host) host=$value;; path) path=$value;; esac
  done
  [ "$protocol" = https ] && [ "$host" = github.com ] &&
    [ "$path" = consolatoliechtenstein-art/frontaliere-articles.git ] || return 0
  printf 'username=x-access-token\\npassword=%s\\n\\n' "$GH_TOKEN"
}; f`;

try {
  const token = await readCorpusGitHubPat();
  const env = { ...process.env, GH_TOKEN: token, GIT_TERMINAL_PROMPT: '0' };
  delete env.FIREBASE_SERVICE_ACCOUNT_JSON;
  delete env.GOOGLE_APPLICATION_CREDENTIALS;

  const entries = [
    ['credential.helper', ''],
    ['credential.useHttpPath', 'true'],
    ['credential.helper', helper],
  ];
  const base = Number.parseInt(env.GIT_CONFIG_COUNT ?? '0', 10);
  for (const [offset, [key, value]] of entries.entries()) {
    env[`GIT_CONFIG_KEY_${base + offset}`] = key;
    env[`GIT_CONFIG_VALUE_${base + offset}`] = value;
  }
  env.GIT_CONFIG_COUNT = String(base + entries.length);

  const child = spawnSync('bash', ['-s'], { env, stdio: 'inherit' });
  process.exitCode = child.status ?? 1;
} catch {
  console.error('::error::Could not authenticate the restored corpus mirror');
  process.exitCode = 1;
}

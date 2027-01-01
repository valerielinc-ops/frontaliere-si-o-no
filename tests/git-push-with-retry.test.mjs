import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readFile, readlink, rm, symlink, writeFile } from 'node:fs/promises';
import { execFileSync, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const scriptPath = process.env.GIT_PUSH_WITH_RETRY_SCRIPT
  ?? fileURLToPath(new URL('../scripts/lib/git-push-with-retry.sh', import.meta.url));

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

function command(commandName, args, cwd, env = {}) {
  const result = spawnSync(commandName, args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
  return {
    status: result.status,
    output: `${result.stdout ?? ''}${result.stderr ?? ''}`,
  };
}

function configureIdentity(cwd) {
  git(cwd, ['config', 'user.name', 'Test Runner']);
  git(cwd, ['config', 'user.email', 'test@example.invalid']);
}

async function setupScenario({
  cleanRebase = false,
  overlappingWip = false,
  deletedWip = false,
  stagedAndDeletedWip = false,
  stagedOnlyWip = false,
  stagedOnlyAddedWip = false,
  untrackedWip = false,
} = {}) {
  const root = await mkdtemp(join(tmpdir(), 'git-push-with-retry-'));
  const bare = join(root, 'remote.git');
  const seed = join(root, 'seed');
  const local = join(root, 'local');
  const updater = join(root, 'updater');
  const bin = join(root, 'bin');

  git(root, ['init', '--bare', '--initial-branch=main', bare]);
  git(root, ['init', '--initial-branch=main', seed]);
  configureIdentity(seed);
  await writeFile(join(seed, 'conflict.txt'), 'base\n');
  await writeFile(join(seed, 'wip.txt'), 'base\n');
  const seedFiles = ['conflict.txt', 'wip.txt'];
  if (stagedOnlyWip) {
    await writeFile(join(seed, 'staged-only.txt'), 'base\n');
    seedFiles.push('staged-only.txt');
  }
  git(seed, ['add', ...seedFiles]);
  git(seed, ['commit', '-m', 'base']);
  git(seed, ['remote', 'add', 'origin', bare]);
  git(seed, ['push', 'origin', 'main']);

  git(root, ['clone', '--branch', 'main', bare, local]);
  git(root, ['clone', '--branch', 'main', bare, updater]);
  configureIdentity(local);
  configureIdentity(updater);

  await writeFile(join(local, 'conflict.txt'), 'local commit\n');
  git(local, ['add', 'conflict.txt']);
  git(local, ['commit', '-m', 'local change']);
  await writeFile(join(local, 'wip.txt'), 'dirty WIP\n');
  if (deletedWip) {
    await rm(join(local, 'wip.txt'));
  }
  if (stagedAndDeletedWip) {
    await writeFile(join(local, 'wip.txt'), 'staged WIP\n');
    git(local, ['add', 'wip.txt']);
    await rm(join(local, 'wip.txt'));
  }
  if (overlappingWip) {
    await writeFile(join(local, 'conflict.txt'), 'dirty WIP conflict\n');
  }
  if (stagedOnlyWip) {
    await rm(join(local, 'staged-only.txt'));
    await symlink('staged-only-target', join(local, 'staged-only.txt'));
    git(local, ['add', 'staged-only.txt']);
    await rm(join(local, 'staged-only.txt'));
    await writeFile(join(local, 'staged-only.txt'), 'base\n');
  }
  if (stagedOnlyAddedWip) {
    await writeFile(join(local, 'staged-only-added.txt'), 'staged-only WIP\n');
    git(local, ['add', 'staged-only-added.txt']);
    await rm(join(local, 'staged-only-added.txt'));
  }
  if (untrackedWip) {
    await writeFile(join(local, 'untracked-wip.txt'), 'untracked WIP\n');
  }

  const remoteFile = cleanRebase ? 'remote.txt' : 'conflict.txt';
  await writeFile(join(updater, remoteFile), 'remote change\n');
  git(updater, ['add', remoteFile]);
  git(updater, ['commit', '-m', 'remote change']);
  git(updater, ['push', 'origin', 'main']);

  await mkdir(bin);
  await writeFile(join(bin, 'sleep'), '#!/bin/sh\nexit 0\n');
  await chmod(join(bin, 'sleep'), 0o755);

  return {
    root,
    bare,
    local,
    updater,
    sleepPath: bin,
    file(name) {
      return join(local, name);
    },
  };
}

for (const { name, budget, remoteFile, expectedRuns, skipped } of [
  { name: 'oltre il tetto salta il secondo rebase pulito', budget: 5, remoteFile: 'remote.txt', expectedRuns: 1, skipped: true },
  { name: 'senza tetto rigenera a ogni rebase pulito', budget: null, remoteFile: 'remote.txt', expectedRuns: 2, skipped: false },
  { name: 'al tetto esatto non rigenera più', budget: 6, remoteFile: 'remote.txt', expectedRuns: 1, skipped: true },
  { name: 'sotto il tetto rigenera a ogni rebase pulito', budget: 20, remoteFile: 'remote.txt', expectedRuns: 2, skipped: false },
  { name: 'oltre il tetto rigenera comunque in caso di conflitto', budget: 5, remoteFile: 'conflict.txt', expectedRuns: 2, skipped: false },
]) {
  test(name, async () => {
    const scenario = await setupScenario({ cleanRebase: true });
    const clock = join(scenario.root, 'clock');
    const date = join(scenario.sleepPath, 'date');
    const regenerate = join(scenario.root, 'regenerate.sh');
    try {
      git(scenario.local, ['restore', 'wip.txt']);
      await writeFile(clock, '100\n');
      await writeFile(date, '#!/bin/sh\ncat "$REGEN_CLOCK"\n', { mode: 0o755 });
      await writeFile(regenerate, `#!/bin/sh
set -eu
now=$(cat "$REGEN_CLOCK")
echo "$((now + 6))" > "$REGEN_CLOCK"
echo "$now" > conflict.txt
git add conflict.txt
if [ "$now" -eq 100 ]; then
  git -C "$UPDATER" commit --allow-empty -m "Avanzamento concorrente"
  echo concorrente > "$UPDATER/$REMOTE_FILE"
  git -C "$UPDATER" add "$REMOTE_FILE"
  git -C "$UPDATER" commit -m "Aggiornamento concorrente"
  git -C "$UPDATER" push origin main
fi
`);
      const result = command('bash', [
        scriptPath, '--max-attempts', '3', '--regenerate-after-rebase',
        '--regenerate-cmd', `bash '${regenerate}'`,
        ...(budget === null ? [] : ['--clean-regen-budget-seconds', String(budget)]),
      ], scenario.local, {
        PATH: `${scenario.sleepPath}:${process.env.PATH}`,
        REGEN_CLOCK: clock,
        REMOTE_FILE: remoteFile,
        UPDATER: scenario.updater,
        SECONDS: '999',
      });

      assert.equal(result.status, 0, result.output);
      assert.match(result.output, /Push successful \(attempt 3\)/);
      const warning = /::warning::Rigenerazione dopo rebase puliti: 6 s cumulati\..*2 commit prima/;
      if (skipped) assert.match(result.output, warning);
      else assert.doesNotMatch(result.output, warning);
      assert.equal(await readFile(clock, 'utf8'), `${100 + 6 * expectedRuns}\n`);
      assert.equal(git(scenario.bare, ['show', 'main:conflict.txt']), expectedRuns === 1 ? '100' : '106');
    } finally {
      await rm(scenario.root, { recursive: true, force: true });
    }
  });
}

test('rifiuta un tetto che non è un numero o senza rigenerazione dopo il rebase', async () => {
  const scenario = await setupScenario({ cleanRebase: true });
  try {
    for (const args of [
      ['--regenerate-after-rebase', '--regenerate-cmd', 'true', '--clean-regen-budget-seconds', 'dieci'],
      ['--clean-regen-budget-seconds', '300'],
    ]) {
      const result = command('bash', [scriptPath, ...args], scenario.local, {});
      assert.equal(result.status, 2, result.output);
      assert.match(result.output, /--clean-regen-budget-seconds requires/);
    }
  } finally {
    await rm(scenario.root, { recursive: true, force: true });
  }
});

function invoke(scenario, args) {
  return command(
    'bash',
    [scriptPath, '--branch', 'main', '--max-attempts', '2', '--stash-dirty', ...args],
    scenario.local,
    { PATH: `${scenario.sleepPath}:${process.env.PATH}` },
  );
}

async function assertWipRestored(scenario) {
  assert.equal(await readFile(scenario.file('wip.txt'), 'utf8'), 'dirty WIP\n');
  assert.equal(git(scenario.local, ['stash', 'list']), '');
}

test('no resolver restores non-overlapping WIP after rebase abort', async () => {
  const scenario = await setupScenario();
  try {
    const result = invoke(scenario, []);

    assert.equal(result.status, 1, result.output);
    assert.match(result.output, /Rebase conflict and no resolver provided/);
    await assertWipRestored(scenario);
    assert.equal(await readFile(scenario.file('conflict.txt'), 'utf8'), 'local commit\n');
  } finally {
    await rm(scenario.root, { recursive: true, force: true });
  }
});

test('regenerate path restores WIP after abort and hard reset', async () => {
  const scenario = await setupScenario();
  const regenerate = join(scenario.root, 'regenerate.sh');
  try {
    await writeFile(
      regenerate,
      '#!/bin/sh\nprintf \'regenerated\\n\' > regenerate.txt\ngit add regenerate.txt\n',
    );
    await chmod(regenerate, 0o755);

    const result = invoke(scenario, ['--regenerate-cmd', `bash '${regenerate}'`]);

    assert.equal(result.status, 0, result.output);
    await assertWipRestored(scenario);
    assert.equal(await readFile(scenario.file('regenerate.txt'), 'utf8'), 'regenerated\n');
  } finally {
    await rm(scenario.root, { recursive: true, force: true });
  }
});

test('in-place resolver sees WIP and restores it if the resolver fails', async () => {
  const scenario = await setupScenario();
  const resolver = join(scenario.root, 'resolver.sh');
  try {
    await writeFile(
      resolver,
      '#!/bin/sh\nset -eu\ntest "$(cat wip.txt)" = "dirty WIP"\nexit 1\n',
    );
    await chmod(resolver, 0o755);

    const result = invoke(scenario, ['--in-place-resolver-cmd', `bash '${resolver}'`]);

    assert.equal(result.status, 1, result.output);
    assert.match(result.output, /In-place conflict resolver failed/);
    await assertWipRestored(scenario);
    assert.equal(await readFile(scenario.file('conflict.txt'), 'utf8'), 'local commit\n');
  } finally {
    await rm(scenario.root, { recursive: true, force: true });
  }
});

test('in-place resolver can resolve the rebase while WIP is applied', async () => {
  const scenario = await setupScenario();
  const resolver = join(scenario.root, 'resolver.sh');
  try {
    await writeFile(
      resolver,
      '#!/bin/sh\nset -eu\ntest "$(cat wip.txt)" = "dirty WIP"\nprintf \'resolved\\n\' > conflict.txt\ngit add conflict.txt\n',
    );
    await chmod(resolver, 0o755);

    const result = invoke(scenario, ['--in-place-resolver-cmd', `bash '${resolver}'`]);

    assert.equal(result.status, 0, result.output);
    await assertWipRestored(scenario);
    assert.equal(await readFile(scenario.file('conflict.txt'), 'utf8'), 'resolved\n');
  } finally {
    await rm(scenario.root, { recursive: true, force: true });
  }
});

test('in-place resolver preserves WIP staged only in the original stash index', async () => {
  const scenario = await setupScenario({ stagedOnlyWip: true });
  const resolver = join(scenario.root, 'resolver.sh');
  try {
    await writeFile(
      resolver,
      "#!/bin/sh\nset -eu\ntest -L staged-only.txt\ntest \"$(readlink staged-only.txt)\" = \"staged-only-target\"\nprintf 'resolved\\n' > conflict.txt\ngit add conflict.txt\n",
    );
    await chmod(resolver, 0o755);

    const result = invoke(scenario, ['--in-place-resolver-cmd', `bash '${resolver}'`]);

    assert.equal(result.status, 0, result.output);
    await assertWipRestored(scenario);
    assert.equal(await readlink(scenario.file('staged-only.txt')), 'staged-only-target');
  } finally {
    await rm(scenario.root, { recursive: true, force: true });
  }
});

test('in-place resolver restores a never-committed staged-only WIP path', async () => {
  const scenario = await setupScenario({ stagedOnlyAddedWip: true });
  const resolver = join(scenario.root, 'resolver.sh');
  try {
    await writeFile(
      resolver,
      "#!/bin/sh\nset -eu\ntest \"$(cat staged-only-added.txt)\" = \"staged-only WIP\"\ntest -z \"$(git ls-tree -r --name-only 'stash@{0}^1' -- staged-only-added.txt)\"\ntest -n \"$(git ls-tree -r --name-only 'stash@{0}^2' -- staged-only-added.txt)\"\nprintf 'resolved\\n' > conflict.txt\ngit add -A\n",
    );
    await chmod(resolver, 0o755);

    const result = invoke(scenario, ['--in-place-resolver-cmd', `bash '${resolver}'`]);

    assert.equal(result.status, 0, result.output);
    await assertWipRestored(scenario);
    assert.equal(await readFile(scenario.file('staged-only-added.txt'), 'utf8'), 'staged-only WIP\n');
    const committedWip = command(
      'git',
      ['cat-file', '-e', 'HEAD:staged-only-added.txt'],
      scenario.local,
    );
    assert.notEqual(committedWip.status, 0, committedWip.output);
    assert.match(
      command('git', ['status', '--porcelain', '--', 'staged-only-added.txt'], scenario.local).output,
      /\?\? staged-only-added\.txt/,
    );
  } finally {
    await rm(scenario.root, { recursive: true, force: true });
  }
});

test('in-place resolver leaves an unstaged untracked WIP path available', async () => {
  const scenario = await setupScenario({ untrackedWip: true });
  const resolver = join(scenario.root, 'resolver.sh');
  try {
    await writeFile(
      resolver,
      "#!/bin/sh\nset -eu\ntest \"$(cat untracked-wip.txt)\" = \"untracked WIP\"\nprintf 'resolved\\n' > conflict.txt\ngit add conflict.txt\n",
    );
    await chmod(resolver, 0o755);

    const result = invoke(scenario, ['--in-place-resolver-cmd', `bash '${resolver}'`]);

    assert.equal(result.status, 0, result.output);
    await assertWipRestored(scenario);
    assert.equal(await readFile(scenario.file('untracked-wip.txt'), 'utf8'), 'untracked WIP\n');
  } finally {
    await rm(scenario.root, { recursive: true, force: true });
  }
});

test('in-place resolver keeps broadly staged original WIP out of the rebased commit', async () => {
  const scenario = await setupScenario();
  const resolver = join(scenario.root, 'resolver.sh');
  try {
    await writeFile(
      resolver,
      "#!/bin/sh\nset -eu\ntest \"$(cat wip.txt)\" = \"dirty WIP\"\nprintf 'resolved\\n' > conflict.txt\ngit add -A\n",
    );
    await chmod(resolver, 0o755);

    const result = invoke(scenario, ['--in-place-resolver-cmd', `bash '${resolver}'`]);

    assert.equal(result.status, 0, result.output);
    await assertWipRestored(scenario);
    assert.equal(git(scenario.local, ['show', 'HEAD:wip.txt']), 'base');
    assert.equal(await readFile(scenario.file('conflict.txt'), 'utf8'), 'resolved\n');
  } finally {
    await rm(scenario.root, { recursive: true, force: true });
  }
});

test('in-place resolver restores original WIP after staging resolver output on that path', async () => {
  const scenario = await setupScenario();
  const resolver = join(scenario.root, 'resolver.sh');
  try {
    await writeFile(
      resolver,
      '#!/bin/sh\nset -eu\ntest "$(cat wip.txt)" = "dirty WIP"\nprintf \'resolver output\\n\' > wip.txt\nprintf \'resolved\\n\' > conflict.txt\ngit add -A\n',
    );
    await chmod(resolver, 0o755);

    const result = invoke(scenario, ['--in-place-resolver-cmd', `bash '${resolver}'`]);

    assert.equal(result.status, 0, result.output);
    assert.equal(git(scenario.local, ['show', 'HEAD:wip.txt']), 'resolver output');
    assert.equal(await readFile(scenario.file('wip.txt'), 'utf8'), 'dirty WIP\n');
    assert.equal(git(scenario.local, ['stash', 'list']), '');
  } finally {
    await rm(scenario.root, { recursive: true, force: true });
  }
});

test('in-place resolver keeps a broadly staged WIP deletion out of the rebased commit', async () => {
  const scenario = await setupScenario({ deletedWip: true });
  const resolver = join(scenario.root, 'resolver.sh');
  try {
    await writeFile(
      resolver,
      "#!/bin/sh\nset -eu\ntest ! -e wip.txt\nprintf 'resolved\\n' > conflict.txt\ngit add -A\n",
    );
    await chmod(resolver, 0o755);

    const result = invoke(scenario, ['--in-place-resolver-cmd', `bash '${resolver}'`]);

    assert.equal(result.status, 0, result.output);
    assert.equal(git(scenario.local, ['show', 'HEAD:wip.txt']), 'base');
    assert.equal(await readFile(scenario.file('conflict.txt'), 'utf8'), 'resolved\n');
    assert.equal(command('test', ['-e', scenario.file('wip.txt')]).status, 1);
    assert.equal(git(scenario.local, ['stash', 'list']), '');
  } finally {
    await rm(scenario.root, { recursive: true, force: true });
  }
});

test('in-place resolver preserves a WIP deletion when the path is also staged', async () => {
  const scenario = await setupScenario({ stagedAndDeletedWip: true });
  const resolver = join(scenario.root, 'resolver.sh');
  try {
    await writeFile(
      resolver,
      "#!/bin/sh\nset -eu\ntest ! -e wip.txt\ntest -z \"$(git ls-tree -r --name-only 'stash@{0}' -- wip.txt)\"\ntest -n \"$(git diff-tree --no-commit-id --name-only -r 'stash@{0}^1' 'stash@{0}' -- wip.txt)\"\ntest -n \"$(git diff-tree --no-commit-id --name-only -r 'stash@{0}^1' 'stash@{0}^2' -- wip.txt)\"\nprintf 'resolved\\n' > conflict.txt\ngit add -A\n",
    );
    await chmod(resolver, 0o755);

    const result = invoke(scenario, ['--in-place-resolver-cmd', `bash '${resolver}'`]);

    assert.equal(result.status, 0, result.output);
    assert.equal(git(scenario.local, ['show', 'HEAD:wip.txt']), 'base');
    assert.equal(command('test', ['-e', scenario.file('wip.txt')]).status, 1);
    assert.match(
      git(scenario.local, ['status', '--porcelain', '--', 'wip.txt']),
      /D wip\.txt/,
    );
    assert.equal(git(scenario.local, ['stash', 'list']), '');
  } finally {
    await rm(scenario.root, { recursive: true, force: true });
  }
});

test('in-place resolver preserves staged fixes when WIP overlaps the conflict', async () => {
  const scenario = await setupScenario({ overlappingWip: true });
  const resolver = join(scenario.root, 'resolver.sh');
  const preCommitHook = join(scenario.local, '.git', 'hooks', 'pre-commit');
  try {
    await writeFile(
      resolver,
      '#!/bin/sh\nset -eu\ntest "$(cat conflict.txt)" = "dirty WIP conflict"\nprintf \'resolved\\n\' > conflict.txt\ngit add conflict.txt\n',
    );
    await chmod(resolver, 0o755);
    await writeFile(
      preCommitHook,
      '#!/bin/sh\nset -eu\ngit diff --cached --name-only | grep -Fx conflict.txt >/dev/null\n',
    );
    await chmod(preCommitHook, 0o755);

    const result = invoke(scenario, ['--in-place-resolver-cmd', `bash '${resolver}'`]);

    assert.equal(result.status, 0, result.output);
    await assertWipRestored(scenario);
    assert.equal(await readFile(scenario.file('conflict.txt'), 'utf8'), 'dirty WIP conflict\n');
    assert.equal(git(scenario.bare, ['show', 'main:conflict.txt']), 'resolved');
  } finally {
    await rm(scenario.root, { recursive: true, force: true });
  }
});

test('guarded main push refuses a collapsed tree before bypassing the pre-push hook', async () => {
  const root = await mkdtemp(join(tmpdir(), 'git-push-with-retry-tree-guard-'));
  const bare = join(root, 'remote.git');
  const local = join(root, 'local');
  const bin = join(root, 'bin');
  try {
    git(root, ['init', '--bare', '--initial-branch=main', bare]);
    git(root, ['init', '--initial-branch=main', local]);
    configureIdentity(local);
    const tracked = join(local, 'tracked');
    await mkdir(tracked, { recursive: true });
    for (let index = 0; index < 1_001; index += 1) {
      await writeFile(join(tracked, `path-${index}.txt`), `tracked ${index}\n`);
    }
    git(local, ['add', 'tracked']);
    git(local, ['commit', '-m', 'seed main']);
    git(local, ['remote', 'add', 'origin', bare]);
    git(local, ['push', '-u', 'origin', 'main']);

    await rm(tracked, { recursive: true, force: true });
    await mkdir(tracked, { recursive: true });
    await writeFile(join(tracked, 'path-0.txt'), 'tracked 0\n');
    git(local, ['add', '--all']);
    git(local, ['commit', '-m', 'collapsed tree candidate']);

    await mkdir(bin);
    await writeFile(join(bin, 'sleep'), '#!/bin/sh\nexit 0\n');
    await chmod(join(bin, 'sleep'), 0o755);

    const result = invoke({ root, local, sleepPath: bin }, []);

    assert.equal(result.status, 1, result.output);
    assert.match(result.output, /Possible catastrophic main tree shrink/u);
    assert.match(result.output, /refusing to retry (?:or soft-fail|a potentially destructive write)/u);
    assert.equal(git(bare, ['ls-tree', '-r', '--name-only', 'main']).split('\n').length, 1_001);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('guarded main push retries when the refreshed base advanced after the candidate was created', async () => {
  const root = await mkdtemp(join(tmpdir(), 'git-push-with-retry-stale-base-'));
  const bare = join(root, 'remote.git');
  const seed = join(root, 'seed');
  const local = join(root, 'local');
  const updater = join(root, 'updater');
  const bin = join(root, 'bin');
  try {
    git(root, ['init', '--bare', '--initial-branch=main', bare]);
    git(root, ['init', '--initial-branch=main', seed]);
    configureIdentity(seed);
    await writeFile(join(seed, 'base.txt'), 'base\n');
    git(seed, ['add', 'base.txt']);
    git(seed, ['commit', '-m', 'seed main']);
    git(seed, ['remote', 'add', 'origin', bare]);
    git(seed, ['push', '-u', 'origin', 'main']);

    git(root, ['clone', '--branch', 'main', bare, local]);
    git(root, ['clone', '--branch', 'main', bare, updater]);
    configureIdentity(local);
    configureIdentity(updater);
    await writeFile(join(local, 'generated.txt'), 'generated\n');
    git(local, ['add', 'generated.txt']);
    git(local, ['commit', '-m', 'generated candidate']);

    await writeFile(join(updater, 'concurrent.txt'), 'concurrent\n');
    git(updater, ['add', 'concurrent.txt']);
    git(updater, ['commit', '-m', 'concurrent writer']);
    git(updater, ['push', 'origin', 'main']);

    // Model old-history-guard's refresh: origin/main now names the newer
    // remote tip even though HEAD still contains the candidate from the old
    // tip. The first guarded push must classify this as retryable.
    git(local, ['fetch', 'origin', 'main']);

    await mkdir(bin);
    await writeFile(join(bin, 'sleep'), '#!/bin/sh\nexit 0\n');
    await chmod(join(bin, 'sleep'), 0o755);

    const result = invoke({ root, local, sleepPath: bin }, []);

    assert.equal(result.status, 0, result.output);
    assert.match(result.output, /Push rejected \(attempt 1\/2\); rebasing/u);
    assert.equal(git(bare, ['show', 'main:generated.txt']), 'generated');
    assert.equal(git(bare, ['show', 'main:concurrent.txt']), 'concurrent');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

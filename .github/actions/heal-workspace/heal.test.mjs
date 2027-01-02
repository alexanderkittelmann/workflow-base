import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./heal.sh', import.meta.url));
let root;
let workspace;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'heal-'));
  workspace = join(root, 'work space');
  mkdirSync(workspace);
  mkdirSync(join(root, 'bin'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const git = (...args) => execFileSync('git', args, { cwd: workspace, encoding: 'utf8' });

// The stub records its arguments and the sparse setting it finds, which shows the order of the repairs.
const heal = (dockerExit = 0, containerUser = undefined) => {
  const docker = join(root, 'bin', 'docker');
  writeFileSync(
    docker,
    `#!/usr/bin/env bash\nprintf '%s\\n' "$@" > ../docker-args\n` +
      `git config --local core.sparseCheckout > ../sparse-at-chown 2>/dev/null\nexit ${dockerExit}\n`,
  );
  chmodSync(docker, 0o755);
  const { CI_CONTAINER_USER: _, ...env } = process.env;
  if (containerUser !== undefined) env.CI_CONTAINER_USER = containerUser;
  return spawnSync('bash', [script], {
    encoding: 'utf8',
    env: { ...env, PATH: join(root, 'bin') + delimiter + process.env.PATH, GITHUB_WORKSPACE: workspace },
  });
};

// What actions/checkout runs for a full checkout into an existing clone.
const fullCheckout = (ref) => {
  git('sparse-checkout', 'disable');
  git('config', '--local', '--unset-all', 'extensions.worktreeConfig');
  git('checkout', '-q', '--force', '--detach', ref);
};

const commitFile = (name) => {
  writeFileSync(join(workspace, name), name);
  git('add', '--sparse', '.');
  git('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', name);
  return git('rev-parse', 'HEAD').trim();
};

test('clears a stale sparse setting, so the next checkout is complete', () => {
  git('init', '-q');
  const first = commitFile('kept.txt');
  const second = commitFile('hidden.txt');
  const leaveSparse = () => {
    git('checkout', '-q', '--force', '--detach', first);
    git('config', '--local', 'core.sparseCheckout', 'true');
    mkdirSync(join(workspace, '.git', 'info'), { recursive: true });
    writeFileSync(join(workspace, '.git', 'info', 'sparse-checkout'), '/kept.txt\n');
  };

  // Without the repair the checkout stays sparse: this is the failure the action exists for.
  leaveSparse();
  fullCheckout(second);
  assert.equal(existsSync(join(workspace, 'hidden.txt')), false);

  leaveSparse();
  const result = heal();
  assert.equal(result.status, 0, result.stderr);
  fullCheckout(second);
  assert.equal(existsSync(join(workspace, 'hidden.txt')), true);
});

test('hands the workspace back to the runner user before it touches .git', () => {
  git('init', '-q');
  git('config', 'core.sparseCheckout', 'true');

  assert.equal(heal().status, 0);

  const args = readFileSync(join(root, 'docker-args'), 'utf8').trim().split('\n');
  assert.deepEqual(args.slice(0, 3), ['run', '--rm', '-v']);
  assert.match(args[3], /work space:\/work$/);
  // By digest: a tag can be moved to other code.
  assert.match(args[4], /^alpine:[\d.]+@sha256:[0-9a-f]{64}$/);
  assert.deepEqual(args.slice(5, 7), ['chown', '-R']);
  const id = (flag) => execFileSync('bash', ['-c', `id ${flag}`], { encoding: 'utf8' }).trim();
  assert.equal(args[7], `${id('-u')}:${id('-g')}`);
  assert.equal(args[8], '/work');
  assert.equal(readFileSync(join(root, 'sparse-at-chown'), 'utf8').trim(), 'true');
});

test('hands the workspace to CI_CONTAINER_USER when the runner sets it (rootless Docker)', () => {
  assert.equal(heal(0, '4711:4712').status, 0);
  const args = readFileSync(join(root, 'docker-args'), 'utf8').trim().split('\n');
  assert.deepEqual(args.slice(5), ['chown', '-R', '4711:4712', '/work']);
});

test('passes on a clean clone and on the empty workspace of a first run', () => {
  assert.equal(heal().status, 0);
  git('init', '-q');
  assert.equal(heal().status, 0);
});

test('fails when the ownership cannot be restored', () => {
  assert.equal(heal(1).status, 1);
});

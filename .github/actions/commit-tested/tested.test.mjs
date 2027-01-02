// Run: node --test .github/actions/commit-tested/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lookUp } from './tested.mjs';

const SHA = 'a'.repeat(40);
const JOB = 'build-snapshot / build-java-maven-snapshot';
const ASK = { repository: 'o/r', workflow: 'build-snapshot.yml', job: JOB, sha: SHA, branch: 'main' };
const RUN = { id: 7, html_url: 'https://run/7', head_sha: SHA, event: 'push', head_branch: 'main', status: 'completed', conclusion: 'success' };
const GREEN = { name: JOB, status: 'completed', conclusion: 'success' };

/** Serves the run list and the job list; returns the mock to inspect the requests. */
function api(t, runs, jobs = [GREEN]) {
  return t.mock.method(globalThis, 'fetch', async (url) =>
    Response.json(new URL(url).pathname.endsWith('/jobs') ? { jobs } : { workflow_runs: runs }));
}

test('green: the push run and its test job succeeded', async (t) => {
  const fetched = api(t, [RUN]);
  const verdict = await lookUp(ASK);
  assert.equal(verdict.tested, true);
  assert.match(verdict.reason, /https:\/\/run\/7/);
  const query = new URL(fetched.mock.calls[0].arguments[0]).searchParams;
  assert.deepEqual([query.get('head_sha'), query.get('event'), query.get('branch')], [SHA, 'push', 'main']);
});

test('not green: failed, cancelled or still running', async (t) => {
  for (const run of [
    { ...RUN, conclusion: 'failure' },
    { ...RUN, conclusion: 'cancelled' },
    { ...RUN, status: 'in_progress', conclusion: null },
  ]) {
    api(t, [run]);
    const verdict = await lookUp(ASK);
    assert.equal(verdict.tested, false);
    assert.match(verdict.reason, new RegExp(run.conclusion ?? run.status));
    t.mock.restoreAll();
  }
});

test('not green: one of several runs failed', async (t) => {
  api(t, [RUN, { ...RUN, id: 8, conclusion: 'failure' }]);
  assert.equal((await lookUp(ASK)).tested, false);
});

test('not green: the run is green but its test job was skipped or is missing', async (t) => {
  api(t, [RUN], [{ ...GREEN, conclusion: 'skipped' }]);
  assert.match((await lookUp(ASK)).reason, /is "skipped"/);
  t.mock.restoreAll();
  api(t, [RUN], [{ ...GREEN, name: 'other' }]);
  assert.match((await lookUp(ASK)).reason, /has no job/);
});

test('not green: no run, or only runs of a PR, another branch or another commit', async (t) => {
  api(t, [
    { ...RUN, event: 'pull_request' },
    { ...RUN, head_branch: 'feature' },
    { ...RUN, head_sha: 'b'.repeat(40) },
  ]);
  assert.match((await lookUp(ASK)).reason, /no push run/);
});

test('not readable: HTTP error, network error, unexpected body', async (t) => {
  for (const answer of [
    async () => new Response('Resource not accessible by integration', { status: 403 }),
    async () => { throw new TypeError('fetch failed'); },
    async () => Response.json({}),
  ]) {
    t.mock.method(globalThis, 'fetch', answer);
    const verdict = await lookUp(ASK);
    assert.equal(verdict.tested, false);
    assert.match(verdict.reason, /not readable/);
    t.mock.restoreAll();
  }
});

test('refuses incomplete questions without asking the API', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => assert.fail('no request expected'));
  assert.equal((await lookUp({ ...ASK, job: '' })).tested, false);
  assert.equal((await lookUp({ ...ASK, workflow: '' })).tested, false);
  assert.equal((await lookUp({ ...ASK, sha: 'main' })).tested, false);
});

/** Answers the run list with one state after the other (the last one stays); jobs as in `api`. */
function sequence(t, ...answers) {
  let asked = 0;
  return t.mock.method(globalThis, 'fetch', async (url) => {
    const answer = answers[Math.min(asked, answers.length - 1)];
    if (new URL(url).pathname.endsWith('/jobs')) return Response.json({ jobs: answer.jobs ?? [GREEN] });
    asked += 1;
    if (answer.down) throw new TypeError('fetch failed');
    return Response.json({ workflow_runs: [{ ...RUN, ...answer }] });
  });
}
const QUEUED = { status: 'queued', conclusion: null, jobs: [] };
const RUNNING = { status: 'in_progress', conclusion: null, jobs: [{ name: JOB, status: 'in_progress', conclusion: null }] };
const WAIT = { ...ASK, waitMinutes: 1, pollSeconds: 0 };

test('waits for a queued or running run and takes its result', async (t) => {
  sequence(t, QUEUED, RUNNING, {});
  assert.equal((await lookUp(WAIT)).tested, true);
  t.mock.restoreAll();
  sequence(t, RUNNING, { conclusion: 'failure' });
  const red = await lookUp(WAIT);
  assert.equal(red.tested, false);
  assert.match(red.reason, /"failure"/);
});

test('an unreadable answer during the wait does not end it', async (t) => {
  sequence(t, RUNNING, { down: true }, {});
  assert.equal((await lookUp(WAIT)).tested, true);
});

test('does not wait for a run whose test job already failed', async (t) => {
  const fetched = sequence(t, { ...RUNNING, jobs: [{ ...GREEN, conclusion: 'failure' }] });
  assert.match((await lookUp(WAIT)).reason, /is "failure"/);
  assert.equal(fetched.mock.callCount(), 2);
});

test('the wait is bounded, and off by default', async (t) => {
  sequence(t, RUNNING);
  const late = await lookUp({ ...ASK, waitMinutes: 0.002, pollSeconds: 0.02 });
  assert.equal(late.tested, false);
  assert.match(late.reason, /"in_progress"/);
  t.mock.restoreAll();
  const fetched = sequence(t, RUNNING, {});
  assert.equal((await lookUp(ASK)).tested, false);
  assert.equal(fetched.mock.callCount(), 2);
});

// Run: node --test .github/actions/sonar-pr-new-issues/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { annotation, fetchOpenIssues, fileFilters, parseChangedLines, selectNewIssues, withCleanup } from './check.mjs';

const DIFF = `diff --git a/src/A.java b/src/A.java
index 1..2 100644
--- a/src/A.java
+++ b/src/A.java
@@ -10,0 +11,2 @@ class A {
+  int x;
+  int y;
@@ -20 +22 @@ class A {
-  old();
+  neu();
@@ -30,3 +31,0 @@ class A {
-  a();
-  b();
-  c();
diff --git a/src/New.java b/src/New.java
new file mode 100644
--- /dev/null
+++ b/src/New.java
@@ -0,0 +1,3 @@
+class New {
+}
+
diff --git a/src/Gone.java b/src/Gone.java
deleted file mode 100644
--- a/src/Gone.java
+++ /dev/null
@@ -1,2 +0,0 @@
-class Gone {
-}
`;

test('parses added and modified lines per file, ignoring pure deletions', () => {
  const changed = parseChangedLines(DIFF);
  assert.deepEqual([...changed.get('src/A.java').lines], [11, 12, 22]);
  assert.equal(changed.get('src/A.java').added, false);
  assert.deepEqual([...changed.get('src/New.java').lines], [1, 2, 3]);
  assert.equal(changed.get('src/New.java').added, true);
  assert.equal(changed.has('src/Gone.java'), false);
});

test('keeps only issues on changed lines, file-level issues only for added files', () => {
  const changed = parseChangedLines(DIFF);
  const issue = (component, line) => ({ component: `k-pr-1:${component}`, line, rule: 'java:S1', message: 'm' });
  const issues = [
    issue('src/A.java', 11), // changed line -> kept
    issue('src/A.java', 15), // untouched line -> pre-existing
    issue('src/A.java', undefined), // file-level on a modified file -> pre-existing
    issue('src/New.java', undefined), // file-level on an added file -> kept
    issue('src/Other.java', 1), // file not in the PR
    { component: 'k-pr-1', rule: 'x', message: 'project level' },
  ];
  assert.deepEqual(selectNewIssues(issues, changed, 'k-pr-1'), [issues[0], issues[3]]);
});

test('escapes annotation properties and data', () => {
  const line = annotation({ component: 'k:src/a,b.java', line: 3, rule: 'java:S2', message: '50% off\nnext' }, 'k');
  assert.equal(line, '::error file=src/a%2Cb.java,line=3,title=Sonar java%3AS2::50%25 off%0Anext');
});

const modified = (...lines) => ({ added: false, lines: new Set(lines) });

test('fileFilters packs paths into bounded chunks and skips files without new lines', () => {
  const changed = new Map([['src/A.java', modified(1)], ['src/Del.java', modified()], ['src/Empty.java', { added: true, lines: new Set() }]]);
  assert.deepEqual(fileFilters(changed), ['src/A.java,src/Empty.java']);
  assert.deepEqual(fileFilters(new Map()), []);

  const many = new Map(Array.from({ length: 300 }, (_, n) => [`src/main/java/pkg/File${n}.java`, modified(1)]));
  const filters = fileFilters(many);
  assert.ok(filters.length > 1);
  assert.ok(filters.every((f) => encodeURIComponent(f).length <= 4000));
  assert.deepEqual(filters.flatMap((f) => f.split(',')), [...many.keys()]);
});

test('fileFilters falls back to no filter for a path with a comma', () => {
  assert.deepEqual(fileFilters(new Map([['a,b.ts', modified(1)], ['c.ts', modified(1)]])), [null]);
});

test('fetchOpenIssues pages every chunk on its own', async (t) => {
  // 150 paths of ~40 encoded characters: two chunks; the first has two pages.
  const changed = new Map(Array.from({ length: 150 }, (_, n) => [`src/main/java/File${n}.java`, modified(1)]));
  const filters = fileFilters(changed);
  assert.equal(filters.length, 2);
  const fetched = t.mock.method(globalThis, 'fetch', async (url) => {
    const q = new URL(url).searchParams;
    const first = q.get('files') === filters[0];
    return Response.json({ issues: [{ key: `${first ? 'a' : 'b'}${q.get('p')}` }], paging: { total: first ? 2 : 1 } });
  });
  process.env.SONAR_HOST_URL = 'https://sonar.example';
  assert.deepEqual((await fetchOpenIssues('k-pr-1', changed)).map((i) => i.key), ['a1', 'a2', 'b1']);
  assert.equal(fetched.mock.callCount(), 3);
});

test('fetchOpenIssues asks nothing when the PR adds no line', async (t) => {
  const fetched = t.mock.method(globalThis, 'fetch', async () => assert.fail('no request expected'));
  assert.deepEqual(await fetchOpenIssues('k-pr-1', new Map([['a.ts', modified()]])), []);
  assert.equal(fetched.mock.callCount(), 0);
});

test('withCleanup deletes the scratch project on success, failure and error', async (t) => {
  process.env.SONAR_HOST_URL = 'https://sonar.example';
  const fetched = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 204 }));
  assert.equal(await withCleanup('k-pr-1', true, async () => 0), 0);
  assert.equal(await withCleanup('k-pr-1', true, async () => 1), 1);
  await assert.rejects(withCleanup('k-pr-1', true, async () => { throw new Error('boom'); }), /boom/);
  assert.deepEqual(
    fetched.mock.calls.map(({ arguments: [url, { method }] }) => `${method} ${url}`),
    Array(3).fill('POST https://sonar.example/api/projects/delete?project=k-pr-1'),
  );
});

test('withCleanup keeps the project when deleting is off', async (t) => {
  const fetched = t.mock.method(globalThis, 'fetch', async () => assert.fail('no request expected'));
  assert.equal(await withCleanup('k', false, async () => 1), 1);
  assert.equal(fetched.mock.callCount(), 0);
});

test('withCleanup: a failed delete neither hides the error of the check nor changes its result', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => new Response('no', { status: 403 }));
  const log = t.mock.method(console, 'log', () => {});
  await assert.rejects(withCleanup('k-pr-1', true, async () => { throw new Error('boom'); }), /boom/);
  assert.equal(await withCleanup('k-pr-1', true, async () => 0), 0);
  assert.equal(log.mock.callCount(), 2);
  assert.match(log.mock.calls[0].arguments[0], /^::warning .*Could not delete the scratch project k-pr-1/);
});

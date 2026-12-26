// Run: node --test .github/actions/doc-drift/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildIndex, checkDocument, globToRegExp, parseSpec, proseLines, renderSummary, replayTables, stripComments } from './drift.mjs';

const BACKEND = {
  'pom.xml': '<java.version>25</java.version>',
  Dockerfile: 'FROM vendor/openjdk-alpine:25',
  'README.md': '',
  'docs/modules/market.md': '',
  'src/main/java/app/OrderService.java': '/* replaces OldOrderService */\npublic class OrderService { OrderRepository repo; } // GoneService',
  'src/main/resources/db/changelog/0001_a.xml': '<createTable tableName="hs_order"/><createTable tableName="hs_legacy"/>',
  'src/main/resources/db/changelog/0002_b.xml':
    '<dropTable tableName="hs_legacy"/><rollback><createTable tableName="hs_legacy"/></rollback><createIndex indexName="hs_order_idx" tableName="hs_order"/>',
};
const API = {
  'api/hotstox_api.yaml':
    "openapi: 3.0.3\ninfo:\n  title: X\n  version: 24.0.0\npaths:\n  /orders:\n    $ref: './orders.yaml'\n  /me/orders/{id}:\n    get:\n      tags: [x]\n    delete:\n      tags: [x]\ncomponents: {}\n",
  'api/orders.yaml': 'get:\n  tags: [x]\npost:\n  tags: [x]\n',
};
const FRONTEND = {
  '.nvmrc': '24\n',
  'src/lib/order.ts': 'export type OrderDto = {};',
  'src/routes/admin/jobs/+page.svelte': '',
  '.github/workflows/build.yml': "java-version: '21'",
};

const repo = (name, files) => ({ name, files: Object.keys(files), read: (f) => files[f] });
function check(markdown, { complete = true, own = 'backend', repos = [repo('backend', BACKEND), repo('api', API), repo('frontend', FRONTEND)] } = {}) {
  const index = buildIndex(repos);
  index.complete = complete;
  return checkDocument(index, { repo: own, path: 'docs/modules/market.md' }, markdown);
}
const tokens = (markdown, options) => check(markdown, options).findings.map((f) => `${f.kind}:${f.token}`);

test('names that exist are not reported', () => {
  for (const good of [
    'See `docs/modules/market.md`, `../../README.md`, `src/main/java/app/`, `app/OrderService` and `backend/pom.xml:3`.',
    'Another repo: `src/lib/order.ts`, `frontend/src/lib/order.ts`, `frontend/build.yml`, `src/lib/*.ts`, `bash src/lib/order.ts --fix`.',
    '`OrderService`, `OrderService.place()`, `OrderDto`, table `hs_order`, index `hs_order_idx`, family `hs_or*`.',
    '`GET /orders`, `GET /orders?limit=5`, `GET / POST /orders`, `DELETE /me/orders/{orderKey}`, `/me/orders`, `/admin/jobs`.',
    'API 24.0.0 is current. Java 25, Node 24. Liquibase `0001`/`0002`.',
  ]) assert.deepEqual(tokens(good), [], good);
});

test('names that do not exist are reported with their line', () => {
  const { findings } = check('ok\n\n`docs/modules/gone.md` is the guide.');
  assert.deepEqual(findings, [{ doc: 'docs/modules/market.md', line: 3, kind: 'path', token: 'docs/modules/gone.md', reason: 'no such file or directory' }]);
  assert.deepEqual(tokens('Handled by `PaymentService`.'), ['class:PaymentService']);
  assert.deepEqual(tokens('Stored in `hs_payment` and `hs_legacy`.'), ['table:hs_payment', 'table:hs_legacy']);
  assert.deepEqual(tokens('Call `GET /orders/{id}/lines`.'), ['api:GET /orders/{id}/lines']);
  assert.deepEqual(tokens('Call `PUT /orders`.'), ['api:PUT /orders']);
  assert.deepEqual(tokens('Reads `/me/payments`.'), ['api:/me/payments']);
  assert.deepEqual(tokens('Built with Java 21 and Node 22.'), ['runtime:Java 21', 'runtime:Node 22']);
  assert.deepEqual(tokens('Added in Liquibase `0002`/`0007`.'), ['changeset:0007']);
  assert.deepEqual(tokens('The current API 23.1.0 has it; API 25.0.0 too.'), ['version:23.1.0', 'version:25.0.0']);
});

test('a class that only survives in a comment does not exist', () => {
  assert.deepEqual(tokens('`OldOrderService` and `GoneService` do the work.'), ['class:OldOrderService', 'class:GoneService']);
  assert.equal(stripComments('a.ts', "const u = 'https://x.y/z'; // note").trim(), "const u = 'https://x.y/z';");
});

test('history, examples, placeholders and foreign names are not reported', () => {
  for (const quiet of [
    '`PaymentService` was removed in #12.',
    'Die Tabelle `hs_legacy` wurde gelöscht.',
    'It moved: `POST /orders/sync` went\n  with #671.',
    'Deleted: `PaymentService`, `ReportService`,\n`docs/modules/gone.md` and more names\nplus `InvoiceService` at the end.',
    'New in API 16.2.0, served by backend#1.',
    '`docs/<slug>.md`, `docs/.../x.md`, `src/{a,b}/c.ts`, `path/to/script.sh`, `db/00NN_x.xml`',
    '`https://x.y/docs/gone.md`, `~/docs/gone.md`, `/etc/app/gone.conf`, `example.com/data/gone.json`, `text/html`, `Europe/Berlin`',
    '`GET /api/filings`, `GET /v7/finance/quote`, `POST /orders/{a,b}`',
    '`NoSuchBeanDefinitionException`, `HashMap`, `Kauf`',
    '`target/site/index.html`, `../../../other-checkout/docs/x.md`, `../../../../elsewhere/file.md`',
    'JDK 21 only for the openapi generator in `build.yml`. Java 21 -> 25, Java 22+.',
    '```\n`docs/modules/gone.md` PaymentService\n```',
    '`docs/modules/gone.md` <!-- doc-drift: ignore -->',
    '<!-- doc-drift: ignore -->\n`docs/modules/gone.md`',
  ]) assert.deepEqual(tokens(quiet), [], quiet);
});

test('history wording covers its own paragraph only', () => {
  assert.deepEqual(tokens('Deleted: `PaymentService`.\n\nUse `ReportService`.'), ['class:ReportService']);
  assert.deepEqual(tokens('- Deleted: `PaymentService`\n- Use `ReportService`'), ['class:ReportService']);
  assert.deepEqual(tokens('| `PaymentService` | removed |\n| `ReportService` | in use |'), ['class:ReportService']);
});

test('without the related repositories a missing name is not judged, unless it names this one', () => {
  const options = { complete: false, repos: [repo('backend', BACKEND)] };
  const result = check('`src/lib/order.ts` `PaymentService` `GET /orders` `docs/gone.md`', options);
  assert.deepEqual(result.findings, []);
  assert.equal(result.unchecked, 4);
  assert.deepEqual(tokens('`backend/docs/gone.md`', options), ['path:backend/docs/gone.md']);
  // First real run: in a repository called `docs`, `docs/routes/today.md` meant a directory of another one.
  assert.deepEqual(tokens('`docs/routes/today.md`', { complete: false, own: 'docs', repos: [repo('docs', BACKEND)] }), []);
});

test('replayTables follows create, drop, rename and raw SQL in order and ignores rollbacks', () => {
  const { live, dropped } = replayTables(
    [
      '<createTable tableName="hs_a"/><createTable tableName="hs_b"/>',
      '<renameTable oldTableName="hs_a" newTableName="hs_c"/><sql>CREATE TABLE IF NOT EXISTS hs_d (id int); ALTER TABLE hs_d RENAME TO hs_e</sql>',
      '<dropTable tableName="hs_b"/><rollback>DROP TABLE hs_c</rollback><!-- <dropTable tableName="hs_e"/> -->',
    ],
    'hs_',
  );
  assert.deepEqual([...live].sort(), ['hs_c', 'hs_e']);
  assert.ok(dropped.has('hs_a') && dropped.has('hs_b') && dropped.has('hs_d'));
});

test('parseSpec reads the version, inline and referenced methods', () => {
  const spec = parseSpec(API['api/hotstox_api.yaml'], () => API['api/orders.yaml']);
  assert.equal(spec.version, '24.0.0');
  assert.deepEqual([...spec.paths.get('/orders')], ['GET', 'POST']);
  assert.deepEqual([...spec.paths.get('/me/orders/{}')], ['GET', 'DELETE']);
});

test('globs and fences', () => {
  assert.ok(globToRegExp('**/audits/**').test('a/audits/b/c.md'));
  assert.ok(globToRegExp('**/audits/**').test('audits/c.md'));
  assert.ok(!globToRegExp('docs/*.md').test('docs/a/b.md'));
  assert.deepEqual(proseLines('a\n````\n```\nb\n````\nc').map((l) => l.text), ['a', 'c']);
});

test('the summary names the gaps of a partial check and escapes table pipes', () => {
  const base = { source: 'docs', docs: 1, checked: 2, unchecked: 0, historical: 0 };
  assert.match(renderSummary({ ...base, findings: [], missingRepos: ['api'] }), /0 findings[\s\S]*Partial check[\s\S]*`api`/);
  const one = renderSummary({ ...base, findings: [{ doc: 'a.md', line: 1, kind: 'path', token: 'a|b', reason: 'x' }], missingRepos: [] });
  assert.match(one, /1 finding\n[\s\S]*`a\\\|b`/);
});

test('the script reports without failing, and fails only when asked to', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'doc-drift-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'source');
  mkdirSync(path.join(dir, 'docs'), { recursive: true });
  writeFileSync(path.join(dir, '.gitignore'), 'docs/local.yml\n');
  writeFileSync(path.join(dir, 'docs/a.md'), 'See `docs/gone.md`; copy `docs/local.yml`.\n');
  const git = (...args) => execFileSync('git', ['-C', dir, ...args], { stdio: 'ignore' });
  git('init', '-q');
  git('add', '-A');
  const summary = path.join(root, 'summary.md');
  const runIt = (extra) =>
    spawnSync(process.execPath, [fileURLToPath(new URL('./drift.mjs', import.meta.url))], {
      encoding: 'utf8',
      env: { ...process.env, SOURCE_DIR: dir, SOURCE_NAME: 'source', GITHUB_STEP_SUMMARY: summary, GITHUB_OUTPUT: path.join(root, 'out'), ...extra },
    });
  const report = runIt({});
  assert.equal(report.status, 0, report.stderr);
  const text = readFileSync(summary, 'utf8');
  assert.match(text, /1 finding\n/);
  assert.match(text, /docs\/a\.md:1 \| Path \| `docs\/gone\.md`/);
  assert.match(readFileSync(path.join(root, 'out'), 'utf8'), /findings=1/);
  assert.equal(runIt({ FAIL_ON_FINDINGS: 'true' }).status, 1);
});

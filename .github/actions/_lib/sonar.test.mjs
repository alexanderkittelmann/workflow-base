// Run: node --test .github/actions/_lib/
import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { ServerUnavailable, cell, sonar, waitForAnalysis } from './sonar.mjs';

const realFetch = globalThis.fetch;
let calls;

function respond(...responses) {
  calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init });
    const next = responses.shift();
    if (next instanceof Error) throw next;
    return new Response(next.body ?? '', { status: next.status ?? 200 });
  };
}

beforeEach(() => {
  process.env.SONAR_HOST_URL = 'https://sonar.example';
  process.env.SONAR_TOKEN = 't0ken';
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

test('sonar sends the token as basic auth and parses JSON', async () => {
  respond({ body: '{"a":1}' });
  assert.deepEqual(await sonar('/api/x'), { a: 1 });
  assert.equal(calls[0].url, 'https://sonar.example/api/x');
  assert.equal(calls[0].init.headers.Authorization, `Basic ${Buffer.from('t0ken:').toString('base64')}`);
});

test('sonar returns {} for an empty body (projects/delete answers 204)', async () => {
  globalThis.fetch = async () => new Response(null, { status: 204 });
  assert.deepEqual(await sonar('/api/projects/delete', { method: 'POST' }), {});
});

test('an outage is ServerUnavailable, a client error is not', async () => {
  respond(new Error('timeout'), { status: 503 }, { status: 400, body: 'bad' }, { status: 404 }, { status: 404 });
  await assert.rejects(sonar('/a'), ServerUnavailable);
  await assert.rejects(sonar('/a'), ServerUnavailable);
  await assert.rejects(sonar('/a'), (e) => !(e instanceof ServerUnavailable) && /HTTP 400 bad/.test(e.message));
  await assert.rejects(sonar('/a'), (e) => !(e instanceof ServerUnavailable) && /HTTP 404/.test(e.message));
  assert.equal(await sonar('/a', { allow404: true }), null);
});

test('waitForAnalysis polls past a 404 until the revision shows up, and gives up after the wait', async () => {
  respond({ status: 404 }, { body: '{"analyses":[{"key":"A","revision":"old"},{"key":"B","revision":"new"}]}' });
  assert.equal(await waitForAnalysis('k', 'new', 5, 0), 'B');
  assert.equal(calls.length, 2);
  assert.equal(await waitForAnalysis('k', 'new', 0, 0), null);
});

test('waitForAnalysis retries an outage and reports it only when it lasts until the deadline', async () => {
  respond(new Error('timeout'), { status: 503 }, { body: '{"analyses":[{"key":"B","revision":"new"}]}' });
  assert.equal(await waitForAnalysis('k', 'new', 5, 0), 'B');
  assert.equal(calls.length, 3);

  globalThis.fetch = async () => new Response('', { status: 503 });
  await assert.rejects(waitForAnalysis('k', 'new', 0.1, 0.02), ServerUnavailable);
});

test('waitForAnalysis does not retry a client error', async () => {
  respond({ status: 401, body: 'no' });
  await assert.rejects(waitForAnalysis('k', 'new', 5, 0), /HTTP 401/);
  assert.equal(calls.length, 1);
});

test('cell escapes pipes and line breaks', () => {
  assert.equal(cell('a | b\r\nc\nd'), 'a \\| b c d');
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { startDemo } from '../demo/app';
import { demoConfig } from '../demo/config';
import { canonical, items } from '../src/records';
import { exitCode, scan, type Result, type Status } from '../src/scan';

const routes = (results: Result[], status: Status) =>
  results.filter((r) => r.status === status).map((r) => `${r.method} ${r.path}`).sort();

async function withDemo(leaky: boolean, run: (url: string) => Promise<void>) {
  const { app, url } = await startDemo(leaky);
  try {
    await run(url);
  } finally {
    await app.close();
  }
}

test('finds every deliberate read leak and nothing else', () =>
  withDemo(true, async (url) => {
    const results = await scan(demoConfig(url));
    assert.deepEqual(routes(results, 'LEAK'), ['GET /invoices/{id}', 'GET /reports/search']);
    assert.deepEqual(routes(results, 'UNSURE'), []);
    assert.equal(exitCode(results), 1);
    assert.ok(results.every((r) => r.method === 'GET'), 'no writes without opt-in');
  }));

test('finds the write leaks when writes are enabled', () =>
  withDemo(true, async (url) => {
    const config = demoConfig(url);
    config.bodies = { 'PATCH /invoices/{id}': { title: 'changed by B' } };
    const results = await scan(config, { writes: true });
    assert.deepEqual(routes(results, 'LEAK'), [
      'DELETE /invoices/{id}',
      'GET /invoices/{id}',
      'GET /reports/search',
      'PATCH /invoices/{id}',
      'POST /projects/{projectId}/tasks',
    ]);
    assert.ok(routes(results, 'OK').includes('PATCH /projects/{id}'));
  }));

test('passes a correctly isolated API, including writes and nested routes', () =>
  withDemo(false, async (url) => {
    const results = await scan(demoConfig(url), { writes: true });
    assert.deepEqual(routes(results, 'LEAK'), []);
    assert.deepEqual(routes(results, 'UNSURE'), []);
    assert.ok(routes(results, 'OK').includes('GET /projects/{projectId}/tasks'));
    assert.equal(exitCode(results), 0);
  }));

test('refuses to report success when a tenant cannot log in', () =>
  withDemo(false, async (url) => {
    const config = demoConfig(url);
    config.tenants.b = { headers: { authorization: 'Bearer expired' } };
    await assert.rejects(scan(config), /Tenant b cannot read/);
  }));

test('refuses identical tenant credentials', () =>
  withDemo(false, async (url) => {
    const config = demoConfig(url);
    config.tenants.b = config.tenants.a;
    await assert.rejects(scan(config), /same credentials/);
  }));

test('a run that verified nothing is not a pass', () => {
  assert.equal(exitCode([]), 2);
});

test('compares records regardless of key order and unwraps list envelopes', () => {
  assert.equal(canonical({ a: 1, b: [2] }), canonical({ b: [2], a: 1 }));
  assert.deepEqual(items({ data: { items: [{ id: 7 }, 'x', {}] } }).map((i) => i.id), ['7']);
});

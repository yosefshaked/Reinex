import assert from 'node:assert/strict';
import { test } from 'node:test';
import { respondWithTracking } from '../api/_shared/error-events.js';
import contactRequest from '../api/contact-request/index.js';
import orgDetail from '../api/system-admin-org-detail/index.js';

test('mixed-status results preserve normal responses and track only server failures', async () => {
  const rows = [];
  const client = { from(table) {
    assert.equal(table, 'error_events');
    return {
      delete: () => ({ lt: async () => ({ error: null }) }),
      insert: async row => { rows.push(row); return { error: null }; },
    };
  } };
  const context = {};
  const req = { method: 'GET', url: '/api/test' };
  const headers = { 'Cache-Control': 'no-store' };
  for (const status of [200, 401, 409]) {
    const body = { message: 'existing_code', value: true };
    await respondWithTracking(context, req, client, status, body, { headers });
    assert.equal(context.res.status, status);
    assert.equal(context.res.headers['Cache-Control'], 'no-store');
    assert.deepEqual(JSON.parse(context.res.body), body);
  }
  assert.equal(rows.length, 0);
  const error = new Error('private database detail');
  await respondWithTracking(context, req, client, 503, { error: 'save_failed', detail: error.message }, { error, headers });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].internal_error.message, error.message);
  assert.equal(rows[0].route, 'test');
  assert.deepEqual(JSON.parse(context.res.body), { error: 'save_failed', error_id: rows[0].support_code });
  assert.equal(context.res.headers['Cache-Control'], 'no-store');
});

test('contact configuration failure produces an operational log without a support code', async () => {
  const logs = [];
  const context = { env: {}, log: { error: (...args) => logs.push(args) } };
  await contactRequest(context, { method: 'POST', url: '/api/contact-request' });
  assert.equal(context.res.status, 500);
  assert.deepEqual(JSON.parse(context.res.body), { message: 'server_misconfigured' });
  assert.ok(logs.some(([, detail]) => detail?.trackingError === 'no_tracking_client'));
});

test('system admin org detail uses the Functions context and preserves missing-token denial', async () => {
  const context = { env: { SUPABASE_URL: 'http://127.0.0.1:1', SUPABASE_SERVICE_ROLE_KEY: 'unused' } };
  await orgDetail(context, { query: { org_id: '11111111-1111-4111-8111-111111111111' } });
  assert.equal(context.res.status, 401);
  assert.deepEqual(JSON.parse(context.res.body), { error: 'missing_bearer_token' });
});

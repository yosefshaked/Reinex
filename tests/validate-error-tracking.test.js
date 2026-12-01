import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { test } from 'node:test';

test('strict checks statuses, forwarding wrappers and response assignments', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'tracking-check-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const run = () => spawnSync(process.execPath, [
    'scripts/validate-error-tracking.js', '--strict', '--dir', dir,
  ], { encoding: 'utf8' });
  writeFileSync(path.join(dir, 'clean.js'), [
    'function send(ctx, status) { return respond(ctx, status, {}); }',
    'send(context, flag ? 204 : 404);',
    'context.res = { status: 200, body: [] };',
    'respondTrackedError(context, req, client, { status: 503 });',
  ].join('\n'));
  const clean = run();
  assert.equal(clean.status, 0, clean.stderr);
  const cases = {
    'bare': 'respond(context, 500, {});',
    'variable': 'respond(context, error.status || 403, {});',
    'wrapper': 'function respondWrappedError(ctx, status) { return respond(ctx, status, {}); } respondWrappedError(context, 502);',
    'empty-wrapper': 'function respondPretendError(ctx, status) { return { status }; } respondPretendError(context, 500);',
    'spread': 'context.res = { status: 200, ...result };',
    'custom': 'function reply(ctx, code) { ctx.res = { status: code }; } reply(context, 503);',
    'raw': 'context.res = { status: 599 };',
    'assigned': 'context.res.status = status;',
    'alias': "import { respond as send } from './org-bff.js'; send(context, 500, {});",
  };
  for (const [name, code] of Object.entries(cases)) writeFileSync(path.join(dir, name + '.js'), code);
  const invalid = run();
  assert.equal(invalid.status, 1);
  for (const name of Object.keys(cases)) assert.ok(invalid.stderr.includes(name + '.js:'), invalid.stderr);
});

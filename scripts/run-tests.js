#!/usr/bin/env node
/**
 * run-tests.js
 *
 * Runs a test suite with `node --test`; the "Tests" CI workflow and people run the same lists.
 *
 *   node scripts/run-tests.js unit         every tracked *.test.js outside tests/integration/
 *                                          (api/, src/, scripts/, tests/); no database needed.
 *   node scripts/run-tests.js integration  the integration tests that need only a local Supabase
 *                                          stack (SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY,
 *                                          SUPABASE_ANON_KEY), one file at a time.
 *
 * A new test file outside tests/integration/ joins the unit suite by itself. A new integration
 * test that needs only the database is added to INTEGRATION_FILES.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import process from 'node:process';

// Not listed: e2e-smoke and isolation-stress-test need a running Functions host.
export const INTEGRATION_FILES = [
  'tests/integration/attendance-lesson-status.test.js',
  'tests/integration/billing-facts.test.js',
  'tests/integration/billing-scale.test.js',
  'tests/integration/charge-waiver.test.js',
  'tests/integration/client-status.test.js',
  'tests/integration/dated-billing.test.js',
  'tests/integration/hmo-track-prices.test.js',
  'tests/integration/history-log.test.js',
  'tests/integration/leave-save.test.js',
  'tests/integration/org-features.test.js',
  'tests/integration/org-purge.test.js',
  'tests/integration/rls-isolation.test.js',
];

export function unitFiles() {
  const output = execFileSync(
    'git',
    ['ls-files', '--', 'api/**/*.test.js', 'src/**/*.test.js', 'scripts/**/*.test.js', 'tests/*.test.js'],
    { encoding: 'utf8' },
  );
  return output.split('\n').map((line) => line.trim()).filter((line) => line && !line.startsWith('tests/integration/'));
}

const suite = process.argv[2];
let args;
if (suite === 'unit') {
  args = ['--test', ...unitFiles()];
} else if (suite === 'integration') {
  args = ['--test', '--test-concurrency=1', ...INTEGRATION_FILES];
} else {
  console.error('Usage: node scripts/run-tests.js <unit|integration>');
  process.exit(2);
}

const result = spawnSync(process.execPath, args, { stdio: 'inherit' });
process.exit(result.status ?? 1);

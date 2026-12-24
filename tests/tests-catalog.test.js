// The test catalog (docs/project-rules/tests-catalog.md) lists every tracked test file and tester
// scenario, so a new test states what it proves and a deleted one leaves no stale row.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const catalog = fs.readFileSync(path.join(repoRoot, 'docs/project-rules/tests-catalog.md'), 'utf8');

function tracked(...patterns) {
  return execFileSync('git', ['ls-files', '--', ...patterns], { cwd: repoRoot, encoding: 'utf8' })
    .split('\n').map((line) => line.trim()).filter(Boolean);
}

const testFiles = tracked('*.test.js', 'tests/integration/*.js');
const scenarioFiles = tracked('tests/automatic-tester/scripts/*.json');
const linkedPaths = new Set(
  [...catalog.matchAll(/\]\(\.\.\/\.\.\/([^)]+)\)/g)].map((match) => match[1]),
);

test('every tracked test file and tester scenario has a row in the catalog', () => {
  const missing = [...testFiles, ...scenarioFiles].filter((file) => !linkedPaths.has(file));
  assert.deepEqual(missing, [], 'add a row to docs/project-rules/tests-catalog.md');
});

test('every test or scenario the catalog names still exists', () => {
  const known = new Set([...testFiles, ...scenarioFiles]);
  const stale = [...linkedPaths]
    .filter((file) => file.endsWith('.test.js') || file.startsWith('tests/integration/') || file.startsWith('tests/automatic-tester/scripts/'))
    .filter((file) => !known.has(file));
  assert.deepEqual(stale, [], 'remove the row from docs/project-rules/tests-catalog.md');
});

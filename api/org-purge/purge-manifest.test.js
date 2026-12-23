/* eslint-env node */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { MANIFEST_TABLE_SET, PLATFORM_TABLES, PURGE_MANIFEST } from './purge-manifest.js';

function normalizeTableName(value) {
  return String(value || '').replace(/^public\./, '').replace(/^"|"$/g, '');
}

function extractCreateTableBlocks(sql) {
  const blocks = [];
  const matches = Array.from(sql.matchAll(/CREATE TABLE IF NOT EXISTS public\.((?:"[^"]+")|[A-Za-z_][A-Za-z0-9_]*)\s*\(/g));

  for (let index = 0; index < matches.length; index += 1) {
    const match = matches[index];
    const table = normalizeTableName(match[1]);
    const bodyStart = match.index + match[0].length;
    const bodyEnd = matches[index + 1]?.index ?? sql.length;
    blocks.push({
      table,
      body: sql.slice(bodyStart, bodyEnd),
    });
  }

  return blocks;
}

test('purge manifest classifies every setup-sql table with org_id FK to organizations', () => {
  const sql = readFileSync(new URL('../../database/setup-sql.js', import.meta.url), 'utf8');
  const knownTables = new Set([...MANIFEST_TABLE_SET, ...PLATFORM_TABLES.keys()]);

  const orgScopedTables = extractCreateTableBlocks(sql)
    .filter((block) => block.body.includes('REFERENCES public.organizations(id)'))
    .filter((block) => block.body.includes('org_id uuid') || block.body.includes('"org_id" uuid'))
    .map((block) => block.table);

  const missing = orgScopedTables.filter((table) => !knownTables.has(table));
  assert.deepEqual(missing, []);
});

test('purge manifest has unique table names and ordered step ids', () => {
  const names = PURGE_MANIFEST.map((entry) => entry.table);
  assert.equal(new Set(names).size, names.length);

  const phaseSteps = PURGE_MANIFEST.map((entry) => `${entry.phase}:${entry.step}`);
  assert.equal(new Set(phaseSteps).size, phaseSteps.length);
});

// Every foreign key in the schema, as [referencing table, referenced table], without the ones whose
// ON DELETE clause (CASCADE, SET NULL) lets the referenced row go first.
function blockingForeignKeys(sql) {
  const owners = [...sql.matchAll(/(?:CREATE TABLE IF NOT EXISTS|ALTER TABLE(?: IF EXISTS)?(?: ONLY)?) public\.("[^"]+"|\w+)/g)]
    .map((match) => ({ at: match.index, table: normalizeTableName(match[1]) }));
  const keys = [];
  for (const match of sql.matchAll(/REFERENCES public\.("[^"]+"|\w+)\s*\([^)]*\)([^,;\n]*)/g)) {
    const owner = owners.filter((candidate) => candidate.at < match.index).at(-1);
    if (!owner || /ON DELETE (CASCADE|SET NULL)/i.test(match[2])) continue;
    keys.push([owner.table, normalizeTableName(match[1])]);
  }
  return keys;
}

test('the purge deletes a referencing row before the row it references', () => {
  const sql = readFileSync(new URL('../../database/setup-sql.js', import.meta.url), 'utf8');
  const position = new Map(PURGE_MANIFEST.map((entry, index) => [entry.table, index]));
  const keys = blockingForeignKeys(sql);
  assert.ok(keys.some(([from, to]) => from === 'form_submissions' && to === 'lesson_participants'), 'the parser reads the schema');

  const wrongOrder = keys
    .filter(([from, to]) => from !== to && position.has(from) && position.has(to))
    .filter(([from, to]) => position.get(from) > position.get(to))
    .map(([from, to]) => `${from} (${PURGE_MANIFEST[position.get(from)].step}) references ${to} (${PURGE_MANIFEST[position.get(to)].step})`);
  assert.deepEqual(wrongOrder, []);
});

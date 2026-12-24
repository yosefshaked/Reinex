import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { findNonIdempotentStatements } from '../scripts/validate-setup-sql.js';

const kinds = (sql) => {
  const found = findNonIdempotentStatements(sql);
  return { table: found.table.length, index: found.index.length, column: found.column.length };
};

describe('the setup SQL checker: statements without IF NOT EXISTS (SQL001-SQL003)', () => {
  it('flags a CREATE TABLE in public with one space, two spaces, a new line or a quoted schema', () => {
    assert.deepEqual(kinds('CREATE TABLE public.a (id int);'), { table: 1, index: 0, column: 0 });
    assert.deepEqual(kinds('CREATE TABLE  public.a (id int);').table, 1);
    assert.deepEqual(kinds('create table\n  "public".a (id int);').table, 1);
  });

  it('accepts CREATE TABLE IF NOT EXISTS however it is spaced, and ignores other schemas and temp tables', () => {
    assert.equal(kinds('CREATE TABLE IF NOT EXISTS public.a (id int);').table, 0);
    assert.equal(kinds('CREATE TABLE   IF NOT EXISTS public.a (id int);').table, 0);
    assert.equal(kinds('CREATE TABLE auth.a (id int); CREATE TEMP TABLE t (id int);').table, 0);
  });

  it('flags CREATE INDEX and CREATE UNIQUE INDEX without IF NOT EXISTS, and accepts them with it', () => {
    assert.equal(kinds('CREATE INDEX a_idx ON public.a (id);').index, 1);
    assert.equal(kinds('CREATE UNIQUE INDEX a_uidx ON public.a (id);').index, 1);
    assert.equal(kinds('CREATE INDEX  IF NOT EXISTS a_idx ON public.a (id);').index, 0, 'two spaces are not a missing guard');
    assert.equal(kinds('CREATE UNIQUE INDEX IF NOT EXISTS a_uidx ON public.a (id);').index, 0);
    assert.equal(kinds('CREATE INDEX CONCURRENTLY IF NOT EXISTS a_idx ON public.a (id);').index, 0);
  });

  it('flags ADD COLUMN without IF NOT EXISTS anywhere on the line, not only at its start', () => {
    assert.equal(kinds('ALTER TABLE public.a ADD COLUMN b int;').column, 1);
    assert.equal(kinds('ALTER TABLE public.a\n  ADD COLUMN b int;').column, 1);
    assert.equal(kinds('ALTER TABLE public.a ADD COLUMN IF NOT EXISTS b int;').column, 0);
  });

  it('ignores statements inside -- comments, and gives offsets that point at the statement', () => {
    assert.deepEqual(kinds('-- CREATE TABLE public.old (id int);\n-- ALTER TABLE a ADD COLUMN b int;'), { table: 0, index: 0, column: 0 });
    const sql = '-- note\nCREATE TABLE public.a (id int);';
    assert.equal(findNonIdempotentStatements(sql).table[0], sql.indexOf('CREATE TABLE'));
  });
});

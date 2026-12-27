/* eslint-env node */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { numberedRows, pagedTablesClient } from '../../tests/support/paged-tables-client.js';
import { EXPORT_TABLES } from './backup-utils.js';
import {
  LOCAL_EXPORT_ONLY_TABLES, LOCAL_EXPORT_TABLES,
  analyzeLocalExport, applyLocalImport, buildImportRows, collectLocalExport, LOCAL_EXPORT_FORMAT, LOCAL_EXPORT_VERSION,
} from './local-export-import.js';

const SOURCE_ORG = '11111111-1111-4111-8111-111111111111';
const TARGET_ORG = '22222222-2222-4222-8222-222222222222';
const USER_ID = '33333333-3333-4333-8333-333333333333';

function makeExport(tables) {
  return {
    format: LOCAL_EXPORT_FORMAT,
    version: LOCAL_EXPORT_VERSION,
    exported_at: '2026-05-04T00:00:00.000Z',
    source_org_id: SOURCE_ORG,
    app: 'reinex',
    schema_version: null,
    tables,
    excluded: {
      document_binary_files: 'not included in v1',
    },
  };
}

test('analyzeLocalExport rejects invalid format/version before import', () => {
  assert.deepEqual(analyzeLocalExport({ format: 'other', version: 1, tables: {} }), {
    valid: false,
    message: 'invalid_export_format',
  });

  assert.deepEqual(analyzeLocalExport({ format: LOCAL_EXPORT_FORMAT, version: 999, tables: {} }), {
    valid: false,
    message: 'unsupported_export_version',
  });
});

test('buildImportRows forces target org_id and remaps relationships to new IDs', () => {
  const localExport = makeExport({
    client_profiles: [
      { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', org_id: SOURCE_ORG, first_name: 'Source' },
    ],
    students: [
      {
        id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        org_id: SOURCE_ORG,
        client_profile_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        name: 'Student',
      },
    ],
  });

  const { rowsByTable } = buildImportRows(localExport, TARGET_ORG, USER_ID);
  const importedProfile = rowsByTable.client_profiles[0];
  const importedStudent = rowsByTable.students[0];

  assert.equal(importedProfile.org_id, TARGET_ORG);
  assert.equal(importedStudent.org_id, TARGET_ORG);
  assert.notEqual(importedProfile.id, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
  assert.notEqual(importedStudent.id, 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');
  assert.equal(importedStudent.client_profile_id, importedProfile.id);
});

test('buildImportRows strips employee auth linkage and imports document metadata only', () => {
  const localExport = makeExport({
    Employees: [
      {
        id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
        org_id: SOURCE_ORG,
        name: 'Instructor',
        user_id: '99999999-9999-4999-8999-999999999999',
      },
    ],
    Documents: [
      {
        id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
        org_id: SOURCE_ORG,
        entity_type: 'instructor',
        entity_id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
        name: 'Sensitive file name.pdf',
        original_name: 'Sensitive file name.pdf',
        path: 'old-provider/path.pdf',
        url: 'https://example.invalid/file.pdf',
        uploaded_by: '99999999-9999-4999-8999-999999999999',
        metadata: { source: 'test' },
      },
    ],
  });

  const { rowsByTable } = buildImportRows(localExport, TARGET_ORG, USER_ID);
  const importedEmployee = rowsByTable.Employees[0];
  const importedDocument = rowsByTable.Documents[0];

  assert.equal(importedEmployee.user_id, null);
  assert.equal(importedDocument.org_id, TARGET_ORG);
  assert.equal(importedDocument.entity_id, importedEmployee.id);
  assert.equal(importedDocument.url, null);
  assert.equal(importedDocument.uploaded_by, null);
  assert.match(importedDocument.path, /^local-export-v1\//);
  assert.equal(importedDocument.metadata.local_export_note, 'binary file excluded from local export v1');
});

test('the export holds every row of a table over 1000 rows, and names a table that failed', async () => {
  const client = pagedTablesClient({ lesson_instances: numberedRows(2500, SOURCE_ORG) }, { failing: ['forms'] });
  const { manifest, tableErrors } = await collectLocalExport(client, SOURCE_ORG);
  assert.equal(manifest.tables.lesson_instances.length, 2500);
  assert.deepEqual(Object.keys(tableErrors), ['forms']);
});

test('a large import is written in parts and counts what was written', async () => {
  const sizes = [];
  const client = { from: () => ({ insert: async (rows) => { sizes.push(rows.length); return { error: null }; } }) };
  const result = await applyLocalImport(client, makeExport({ guardians: numberedRows(1200, SOURCE_ORG) }), TARGET_ORG, USER_ID);
  assert.deepEqual(sizes, [500, 500, 200]);
  assert.equal(result.inserted.guardians, 1200);
});

test('an imported service points to the imported forms, and an imported form to the imported blocks', async () => {
  const FORM = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const BLOCK = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
  const localExport = makeExport({
    Services: [{
      id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', org_id: SOURCE_ORG, name: 'רכיבה', report_form_id: FORM,
      required_forms: [{ id: 'rf-1', form_id: FORM, label: 'הצהרת בריאות' }],
    }],
    forms: [{ id: FORM, org_id: SOURCE_ORG, form_schema: { sections: [{ id: 's1', items: [{ id: 'q1', shared_block_id: BLOCK }] }] } }],
    shared_form_blocks: [{ id: BLOCK, org_id: SOURCE_ORG, name: 'טלפון' }],
  });

  const { rowsByTable } = buildImportRows(localExport, TARGET_ORG, USER_ID);
  const [service] = rowsByTable.Services;
  const [form] = rowsByTable.forms;
  assert.notEqual(form.id, FORM);
  assert.equal(service.report_form_id, form.id);
  assert.deepEqual(service.required_forms, [{ id: 'rf-1', form_id: form.id, label: 'הצהרת בריאות' }]);
  assert.equal(form.form_schema.sections[0].items[0].shared_block_id, rowsByTable.shared_form_blocks[0].id);

  // The database refuses a service whose form is not there yet.
  const written = [];
  const client = { from: (table) => ({ insert: async () => { written.push(table); return { error: null }; } }) };
  await applyLocalImport(client, localExport, TARGET_ORG, USER_ID);
  assert.ok(written.indexOf('forms') < written.indexOf('Services'), written.join(', '));
});

test('an imported leave day, form answer and waiting-list entry point to imported rows only', () => {
  const id = (n) => `44444444-4444-4444-8444-${String(n).padStart(12, '0')}`;
  const localExport = makeExport({
    Employees: [{ id: id(1), org_id: SOURCE_ORG }],
    Services: [{ id: id(2), org_id: SOURCE_ORG }],
    employee_leave_entries: [{ id: id(3), org_id: SOURCE_ORG, employee_id: id(1) }],
    employee_leave_days: [{ id: id(4), org_id: SOURCE_ORG, employee_id: id(1), leave_entry_id: id(3) }],
    employee_leave_balance_events: [{ id: id(5), org_id: SOURCE_ORG, employee_id: id(1), leave_day_id: id(4) }],
    // The participant is not in the file, so its id is not kept.
    form_submissions: [{ id: id(6), org_id: SOURCE_ORG, service_id: id(2), lesson_participant_id: id(99) }],
    waiting_list_entries: [{ id: id(7), org_id: SOURCE_ORG, latest_submission_id: id(6) }],
  });
  const { rowsByTable } = buildImportRows(localExport, TARGET_ORG, USER_ID);
  const [day] = rowsByTable.employee_leave_days;
  const [submission] = rowsByTable.form_submissions;
  assert.equal(day.employee_id, rowsByTable.Employees[0].id);
  assert.equal(rowsByTable.employee_leave_balance_events[0].leave_day_id, day.id);
  assert.deepEqual([submission.service_id, submission.lesson_participant_id], [rowsByTable.Services[0].id, null]);
  assert.equal(rowsByTable.waiting_list_entries[0].latest_submission_id, submission.id);
});

test('every table of the backup is in the local export, unless it is left out on purpose', () => {
  const leftOut = ['sealed_client_records', 'otp_challenges', 'import_workspaces', 'import_rows', 'import_candidates', 'import_commit_ledger'];
  const exported = new Set([...LOCAL_EXPORT_TABLES, ...LOCAL_EXPORT_ONLY_TABLES].map((table) => table.name));
  assert.deepEqual(EXPORT_TABLES.filter((table) => !exported.has(table)).sort(), leftOut.sort());
});

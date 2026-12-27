import assert from 'node:assert/strict';
import { test } from 'node:test';

import { addInstructorsOfLessons } from './calendarWorkspace.js';

test('a deactivated instructor who still has lessons keeps a column', () => {
  const active = [{ id: 'dana', full_name: 'דנה לוי', service_capabilities: [{}] }];
  const lessons = [
    { instructor_employee_id: 'dana', instructor: { id: 'dana', first_name: 'דנה' } },
    { instructor_employee_id: 'yossi', instructor: { id: 'yossi', first_name: 'יוסי', middle_name: null, last_name: 'כהן' } },
    { instructor_employee_id: 'yossi', instructor: { id: 'yossi', first_name: 'יוסי', last_name: 'כהן' } },
  ];
  const result = addInstructorsOfLessons(active, lessons);
  assert.deepEqual(result.map((row) => row.full_name), ['דנה לוי', 'יוסי כהן']);
  assert.equal(result[0], active[0]);
  assert.equal(addInstructorsOfLessons(active, lessons.slice(0, 1)), active);
});

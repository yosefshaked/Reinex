import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assertFormEmail } from './local-mail.js';

const expected = { recipient: 'student@example.test', subject: 'Form for this run', identityNumber: '123456789' };
const summary = { ID: '1', Subject: expected.subject, To: [{ Address: expected.recipient }] };
const link = 'http://localhost/#/submit?identity_number=123456789&otp=123456';
const content = { HTML: `<a href="${link.replace('&', '&amp;')}">Form</a>`, Text: link };

function mockInbox(t, messages, message = content) {
  t.mock.method(globalThis, 'fetch', async url =>
    Response.json(url.includes('/search?') ? { messages } : message));
}

test('checks the same form link and access details in both bodies', async t => {
  mockInbox(t, [summary]);
  await assertFormEmail(expected);
});

test('an earlier run or a different recipient cannot satisfy delivery', async t => {
  mockInbox(t, [{ ...summary, Subject: 'Old form' }, { ...summary, To: [{ Address: 'other@example.test' }] }]);
  await assert.rejects(assertFormEmail(expected), /found 0/);
});

test('duplicate deliveries fail', async t => {
  mockInbox(t, [summary, summary]);
  await assert.rejects(assertFormEmail(expected), /found 2/);
});

test('a different plain-text link fails', async t => {
  mockInbox(t, [summary], { ...content, Text: 'http://localhost/' });
  await assert.rejects(assertFormEmail(expected), /matching form link/);
});

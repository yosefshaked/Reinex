import assert from 'node:assert/strict';
import process from 'node:process';
import { chromium } from 'playwright';

// Run against a local preview with an isolated API fixture where contact persistence
// fails and error_events remains writable. The test never submits to a remote host.
const origin = new URL(process.argv[2] || 'http://127.0.0.1:55862').origin;
assert.equal(new URL(origin).hostname, '127.0.0.1');
const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    return url.origin === origin ? route.continue() : route.abort();
  });
  await page.goto(origin);
  await page.locator('#contact-name').fill('בדיקת תמיכה');
  await page.locator('#contact-org').fill('ארגון בדיקה');
  await page.locator('#contact-email').fill('support-check@example.test');
  const response = page.waitForResponse(r => r.url() === origin + '/api/contact-request');
  await page.locator('form button[type=submit]').click();
  const result = await response;
  assert.equal(result.status(), 500);
  const { error_id: code } = await result.json();
  assert.match(code, /^ERR-\d{8}-[A-F0-9]{6}$/);
  const alert = page.getByRole('alert').filter({ hasText: code });
  await alert.waitFor();
  assert.match(await alert.innerText(), /קוד תמיכה/);
  await alert.getByRole('button', { name: 'פירוט השגיאה' }).click();
  assert.ok(await alert.getByRole('button', { name: 'העתקה לשליחה לתמיכה' }).isVisible());
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
  await alert.getByRole('button', { name: 'העתקה לשליחה לתמיכה' }).click();
  await alert.getByText('הפרטים הועתקו.', { exact: false }).waitFor();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  assert.ok(copied.includes(code));
  assert.ok(copied.includes('failed_to_save_request'));
  console.log('Contact failure shown and copied with support code ' + code);
} finally {
  await browser.close();
}

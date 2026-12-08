import { execSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { applyEdits, modify, parse } from 'jsonc-parser';

import { ensureLocalMail, mailSettings } from './engine/local-mail.js';

const settingsPath = new URL('../../api/local.settings.json', import.meta.url);
const bucket = 'reinex-tester-backups';

async function setupStorage() {
  const stack = JSON.parse(execSync('supabase status -o json', {
    cwd: fileURLToPath(new URL('.', import.meta.url)),
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
  }));
  const initialSettings = {
    IsEncrypted: false,
    Values: {
      FUNCTIONS_WORKER_RUNTIME: 'node',
      SUPABASE_URL: stack.API_URL,
      SUPABASE_ANON_KEY: stack.ANON_KEY,
      SUPABASE_SERVICE_ROLE_KEY: stack.SERVICE_ROLE_KEY,
    },
  };
  let source = existsSync(settingsPath) ? readFileSync(settingsPath, 'utf8') : JSON.stringify(initialSettings, null, 2);
  const errors = [];
  const values = parse(source, errors)?.Values;
  if (errors.length || !values) throw new Error('Invalid api/local.settings.json');
  const base = new URL(stack.API_URL);
  if (base.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname)
      || new URL(values.SUPABASE_URL).origin !== base.origin
      || stack.STORAGE_S3_URL !== base.origin + '/storage/v1/s3') {
    throw new Error('The Functions API must use the local tester Supabase stack');
  }
  if (!stack.SERVICE_ROLE_KEY || !stack.S3_PROTOCOL_ACCESS_KEY_ID || !stack.S3_PROTOCOL_ACCESS_KEY_SECRET) {
    throw new Error('Local Supabase did not report its storage credentials');
  }
  if ((values.SYSTEM_R2_ENDPOINT && values.SYSTEM_R2_ENDPOINT !== stack.STORAGE_S3_URL)
      || (values.SYSTEM_R2_BUCKET_NAME && values.SYSTEM_R2_BUCKET_NAME !== bucket)
      || values.SYSTEM_R2_PUBLIC_URL) throw new Error('Existing managed storage configuration needs review');
  const headers = { apikey: stack.SERVICE_ROLE_KEY, Authorization: 'Bearer ' + stack.SERVICE_ROLE_KEY,
    'Content-Type': 'application/json' };
  const url = base.origin + '/storage/v1/bucket';
  const list = await fetch(url, { headers, redirect: 'error' });
  if (!list.ok) throw new Error('Cannot inspect local storage buckets: HTTP ' + list.status);
  const existing = (await list.json()).find(item => item.id === bucket);
  if (existing && existing.public !== false) throw new Error('Tester backup bucket must be private');
  if (!existing) {
    const created = await fetch(url, { method: 'POST', headers, redirect: 'error',
      body: JSON.stringify({ id: bucket, name: bucket, public: false }) });
    if (!created.ok) throw new Error('Cannot create local tester bucket: HTTP ' + created.status);
  }
  const fields = {
    SYSTEM_R2_ENDPOINT: stack.STORAGE_S3_URL, SYSTEM_R2_BUCKET_NAME: bucket,
    SYSTEM_R2_ACCESS_KEY: stack.S3_PROTOCOL_ACCESS_KEY_ID, SYSTEM_R2_SECRET_KEY: stack.S3_PROTOCOL_ACCESS_KEY_SECRET,
    BACKUP_ENCRYPTION_KEY: values.BACKUP_ENCRYPTION_KEY || randomBytes(32).toString('hex'),
    BACKUP_SERVICE_KEY: values.BACKUP_SERVICE_KEY || randomBytes(32).toString('hex'),
  };
  if (!/^[a-f\d]{64}$/i.test(fields.BACKUP_ENCRYPTION_KEY)) throw new Error('Existing backup encryption key is invalid');
  for (const [key, value] of Object.entries(mailSettings)) {
    if ([values[key], values['APP_' + key], process.env[key], process.env['APP_' + key]]
        .some(current => current && current !== value)) {
      throw new Error('Existing Brevo configuration needs review before enabling the local mailbox');
    }
  }
  await ensureLocalMail();
  Object.assign(fields, mailSettings);
  const original = source;
  for (const [key, value] of Object.entries(fields)) {
    if (values[key] !== value) source = applyEdits(source, modify(source, ['Values', key], value, {
      formattingOptions: { insertSpaces: true, tabSize: 2 },
    }));
  }
  if (source !== original) writeFileSync(settingsPath, source);
  console.log('Private backup storage and local transactional mail ready.');
}

setupStorage().catch(error => {
  console.error('Tester storage setup failed:', error.message);
  process.exitCode = 1;
});

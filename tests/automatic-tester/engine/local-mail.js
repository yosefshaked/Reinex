import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

// Loopback-only QA endpoints. Mailpit's port is set in supabase/config.toml.
export const mailbox = 'http://127.0.0.1:54324';
const port = 54328;
const origin = 'http://127.0.0.1:' + port;
const version = 'reinex-local-brevo-v1';
export const mailSettings = {
  BREVO_BASE_URL: origin + '/v3',
  BREVO_API_KEY: 'reinex-local-mail-test-key',
  BREVO_SENDER_EMAIL: 'reinex@example.test',
};

async function acceptMail(req, res) {
  function reply(status, body) {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  }
  if (req.method === 'GET' && req.url === '/health') return reply(200, { version });
  if (req.method !== 'POST' || req.url !== '/v3/smtp/email') return reply(404, {});
  if (req.headers['api-key'] !== mailSettings.BREVO_API_KEY) return reply(401, { code: 'unauthorized' });
  let payload;
  try {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 1048576) return reply(413, {});
      chunks.push(chunk);
    }
    payload = JSON.parse(Buffer.concat(chunks).toString());
  } catch { return reply(400, { code: 'invalid_parameter' }); }
  const address = entry => ({ Email: entry.email, Name: entry.name || '' });
  if (!payload?.sender?.email || !Array.isArray(payload.to) || !payload.to.length ||
      payload.to.some(to => !to?.email) || !payload.subject || !(payload.textContent || payload.htmlContent)) {
    return reply(400, { code: 'missing_parameter' });
  }
  try {
    const r = await fetch(mailbox + '/api/v1/send', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ From: address(payload.sender), To: payload.to.map(address),
        Subject: payload.subject, Text: payload.textContent, HTML: payload.htmlContent }),
    });
    if (r.ok) {
      const { ID } = await r.json();
      if (ID) return reply(201, { messageId: '<' + ID + '@reinex.test>' });
    }
  } catch { /* Return a provider failure if local delivery failed. */ }
  reply(502, { code: 'mailbox_unavailable' });
}

export async function ensureLocalMail() {
  const info = await fetch(mailbox + '/api/v1/info', { redirect: 'error', signal: AbortSignal.timeout(3000) });
  if (!info.ok || !(await info.json()).Version) throw new Error('Local QA Mailpit is unavailable');
  async function ready() {
    let response;
    try { response = await fetch(origin + '/health', { redirect: 'error', signal: AbortSignal.timeout(1000) }); }
    catch (error) { if (error.cause?.code === 'ECONNREFUSED') return false; throw error; }
    if (!response.ok || (await response.json()).version !== version) throw new Error('Local mail port is already in use');
    return true;
  }
  if (await ready()) return;
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), '--serve'], {
    detached: true, windowsHide: true, stdio: 'ignore',
  });
  child.unref();
  for (let attempt = 0; attempt < 30; attempt++) {
    await delay(150);
    if (await ready()) return;
  }
  throw new Error('Local Brevo adapter did not start');
}

export async function assertFormEmail({ recipient, subject, identityNumber }) {
  const query = new URLSearchParams({ query: 'to:' + recipient + ' subject:"' + subject + '"' });
  const request = async path => {
    const response = await fetch(mailbox + path, { redirect: 'error', signal: AbortSignal.timeout(5000) });
    if (!response.ok) throw new Error('Cannot inspect QA mailbox: HTTP ' + response.status);
    return response.json();
  };
  const results = await request('/api/v1/search?' + query);
  const matches = results.messages.filter(m => m.Subject === subject && m.To.some(to => to.Address === recipient));
  if (matches.length !== 1) throw new Error('Expected exactly one form email for this run; found ' + matches.length);
  const message = await request('/api/v1/message/' + encodeURIComponent(matches[0].ID));
  const href = message.HTML?.match(/href="([^"]+)"/)?.[1]?.replaceAll('&amp;', '&');
  if (!href || !message.Text?.includes(href)) throw new Error('Missing matching form link in HTML and plain text');
  const [route, params] = new URL(href).hash.split('?');
  const access = new URLSearchParams(params);
  if (route !== '#/submit' || access.get('identity_number') !== identityNumber || !/^\d{6}$/.test(access.get('otp') || '')) {
    throw new Error('Delivered form link is missing the expected access details');
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url) && process.argv[2] === '--serve') {
  createServer(acceptMail).listen(port, '127.0.0.1');
}

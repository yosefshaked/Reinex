import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { loadRuntimeConfig } from './config.js';

function jsonResponse(body, { status = 200 } = {}) {
  const text = JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get(name) {
        return name.toLowerCase() === 'content-type' ? 'application/json' : null;
      },
    },
    async text() {
      return text;
    },
  };
}

describe('loadRuntimeConfig', () => {
  let originalFetch;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  // One database for every organisation: the app reads its one public config from /api/config,
  // with no token and no organisation.
  it('reads the app config from /api/config, with no token and no organisation', async () => {
    const calls = [];
    globalThis.fetch = async (url, options) => {
      calls.push({ url, options });
      return jsonResponse({
        source: 'api',
        supabaseUrl: 'https://example.supabase.co',
        supabaseAnonKey: 'anon-key-123',
        posthogKey: 'ph-key',
      });
    };

    const result = await loadRuntimeConfig({ force: true });

    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, '/api/config');
    assert.equal(calls[0].options.method, 'GET');
    assert.deepEqual(calls[0].options.headers, { Accept: 'application/json' });
    assert.equal(result.supabaseUrl, 'https://example.supabase.co');
    assert.equal(result.supabaseAnonKey, 'anon-key-123');
    assert.equal(result.posthogKey, 'ph-key');
  });

  it('refuses a config without the Supabase keys', async () => {
    globalThis.fetch = async () => jsonResponse({ source: 'api', supabaseUrl: 'https://example.supabase.co' });
    await assert.rejects(() => loadRuntimeConfig({ force: true }), /supabaseUrl/);
  });
});

import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  initializeAuthClient,
  getAuthClient,
  isAuthClientInitialized,
  resetAuthClient,
} from '../src/lib/supabase-manager.js';

const env = globalThis.process?.env ?? {};
if (!env.VITE_APP_SUPABASE_URL) {
  env.VITE_APP_SUPABASE_URL = 'https://example.supabase.co';
}
if (!env.VITE_APP_SUPABASE_ANON_KEY) {
  env.VITE_APP_SUPABASE_ANON_KEY = 'test-anon-key';
}
if (!env.NODE_ENV) {
  env.NODE_ENV = 'test';
}

beforeEach(() => {
  if (isAuthClientInitialized()) {
    resetAuthClient();
  }
});

describe('shared Supabase client module', () => {
  it('throws when requesting the auth client before initialization', () => {
    assert.throws(() => getAuthClient(), /has not been initialized/);
  });

  it('initializes the auth singleton and returns cached clients', () => {
    const first = initializeAuthClient({
      supabaseUrl: env.VITE_APP_SUPABASE_URL,
      supabaseAnonKey: env.VITE_APP_SUPABASE_ANON_KEY,
    });

    const again = getAuthClient();
    assert.strictEqual(again, first);
  });
});

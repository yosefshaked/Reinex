import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  HISTORY_ACTOR_HEADER, HISTORY_LOG_DELETE_HEADER, HISTORY_REQUEST_HEADER, historyActorHeaders, historyLogDeleteOptions,
} from './history-actor.js';

const USER = '0f8fad5b-d9cb-469f-a165-70867728950e';

describe('historyActorHeaders', () => {
  it('names a user, with the request id', () => {
    assert.deepEqual(historyActorHeaders({ userId: USER, requestId: 'inv-1' }), {
      [HISTORY_ACTOR_HEADER]: `user:${USER}`,
      [HISTORY_REQUEST_HEADER]: 'inv-1',
    });
  });

  it('names a system code, without a request id when none is given', () => {
    assert.deepEqual(historyActorHeaders({ system: 'restore' }), { [HISTORY_ACTOR_HEADER]: 'system:restore' });
  });

  it('refuses no actor, both actors, or a malformed one', () => {
    assert.throws(() => historyActorHeaders({}), /history_actor_required/);
    assert.throws(() => historyActorHeaders({ userId: USER, system: 'restore' }), /history_actor_required/);
    assert.throws(() => historyActorHeaders({ userId: 'not-a-uuid' }), /history_actor_invalid_user/);
    assert.throws(() => historyActorHeaders({ system: 'Restore Now' }), /history_actor_invalid_system/);
  });
});

describe('historyLogDeleteOptions', () => {
  it('sends the purpose an org purge or a restore deletes an org\'s history rows for', () => {
    assert.deepEqual(historyLogDeleteOptions('restore'), { global: { headers: { [HISTORY_LOG_DELETE_HEADER]: 'restore' } } });
    assert.deepEqual(historyLogDeleteOptions('org_purge'), { global: { headers: { [HISTORY_LOG_DELETE_HEADER]: 'org_purge' } } });
  });

  it('refuses any other purpose', () => {
    assert.throws(() => historyLogDeleteOptions('cleanup'), /org_purge or restore/);
    assert.throws(() => historyLogDeleteOptions(), /org_purge or restore/);
  });
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveRouteOptions } from '../packages/chat/src/routePreferences.ts';

test('recover an Agents-only preference by enabling and locking a primary route', () => {
  const options = [{ id: 'direct' }, { id: 'gateway' }, { id: 'agents' }];
  const result = resolveRouteOptions(options, ['gateway', 'direct']);
  assert.deepEqual(result, [
    { id: 'direct', enabled: false, locked: false },
    { id: 'gateway', enabled: true, locked: true },
    { id: 'agents', enabled: true, locked: false },
  ]);
  assert.deepEqual(resolveRouteOptions([{ id: 'agents' }], []), []);
});

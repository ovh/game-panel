import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeAuthPermissions,
  hasGlobalPermission,
  hasServerPermission,
} from '../permissions.ts';

describe('normalizeAuthPermissions', () => {
  it('returns empty arrays for null/undefined', () => {
    assert.deepEqual(normalizeAuthPermissions(null), { global: [], servers: [] });
    assert.deepEqual(normalizeAuthPermissions(undefined), { global: [], servers: [] });
  });

  it('deduplicates, removes falsy values, and filters invalid serverIds', () => {
    const normalized = normalizeAuthPermissions({
      global: ['servers.read', '', 'servers.read', 'users.write'],
      servers: [
        { serverId: 10, permissions: ['logs.read', '', 'logs.read'] },
        { serverId: 0, permissions: ['logs.read'] },
        { serverId: -5, permissions: ['logs.read'] },
        { serverId: Number.NaN, permissions: ['logs.read'] },
      ],
    });
    assert.deepEqual(normalized, {
      global: ['servers.read', 'users.write'],
      servers: [{ serverId: 10, permissions: ['logs.read'] }],
    });
  });
});

describe('hasGlobalPermission', () => {
  it('grants everything to root users', () => {
    assert.equal(hasGlobalPermission({ isRoot: true }, null, 'anything'), true);
  });

  it('checks exact match and wildcard', () => {
    const perms = normalizeAuthPermissions({ global: ['servers.read'] });
    assert.equal(hasGlobalPermission({ isRoot: false }, perms, 'servers.read'), true);
    assert.equal(hasGlobalPermission({ isRoot: false }, perms, 'servers.write'), false);

    const wildcard = normalizeAuthPermissions({ global: ['*'] });
    assert.equal(hasGlobalPermission({ isRoot: false }, wildcard, 'servers.write'), true);
  });

  it('denies when user or permissions are missing', () => {
    assert.equal(hasGlobalPermission(null, null, 'servers.read'), false);
  });
});

describe('hasServerPermission', () => {
  it('grants everything to root or global wildcard', () => {
    assert.equal(hasServerPermission({ isRoot: true }, null, 1, 'console.write'), true);
    const globalWild = normalizeAuthPermissions({ global: ['*'] });
    assert.equal(hasServerPermission({ isRoot: false }, globalWild, 1, 'console.write'), true);
  });

  it('checks per-server exact match and wildcard without leaking across servers', () => {
    const perms = normalizeAuthPermissions({
      global: ['servers.read'],
      servers: [
        { serverId: 1, permissions: ['console.write'] },
        { serverId: 2, permissions: ['*'] },
      ],
    });
    assert.equal(hasServerPermission({ isRoot: false }, perms, 1, 'console.write'), true);
    assert.equal(hasServerPermission({ isRoot: false }, perms, 1, 'files.write'), false);
    assert.equal(hasServerPermission({ isRoot: false }, perms, 2, 'files.write'), true);
    assert.equal(hasServerPermission({ isRoot: false }, perms, 3, 'console.write'), false);
  });
});

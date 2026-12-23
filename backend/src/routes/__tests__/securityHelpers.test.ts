import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  LoginRateLimiter,
  getSafeInlineFileHeaders,
  validateGlobalPermissionsGrant,
} from '../securityHelpers.js';
import { ALL_PERMISSIONS, PERMISSIONS } from '../../permissions.js';

describe('LoginRateLimiter', () => {
  it('clears only the identifier bucket on success without resetting the IP bucket', () => {
    const limiter = new LoginRateLimiter({
      windowMs: 60_000,
      maxAttempts: 3,
      blockMs: 60_000,
      maxEntries: 100,
    });
    const now = 1_000_000;

    limiter.recordFailure('1.2.3.4', 'alice', now);
    limiter.recordFailure('1.2.3.4', 'bob', now + 1);
    limiter.clearIdentifier('alice');

    // alice identifier bucket is cleared, IP bucket still has 2 attempts
    assert.equal(limiter.getRetryAfterMs('1.2.3.4', 'alice', now + 2), 0);

    // 3rd failure from same IP triggers IP block even for a fresh identifier
    limiter.recordFailure('1.2.3.4', 'carol', now + 3);
    assert.ok(limiter.getRetryAfterMs('1.2.3.4', 'dave', now + 4) > 0);
    // Different IP with a different identifier is not blocked
    assert.equal(limiter.getRetryAfterMs('5.6.7.8', 'eve', now + 4), 0);
  });

  it('prunes expired buckets and enforces maxEntries bound', () => {
    const limiter = new LoginRateLimiter({
      windowMs: 1_000,
      maxAttempts: 5,
      blockMs: 1_000,
      maxEntries: 3,
    });

    limiter.recordFailure('10.0.0.1', 'u1', 100);
    limiter.recordFailure('10.0.0.2', 'u2', 200);
    limiter.recordFailure('10.0.0.3', 'u3', 300);
    assert.deepEqual(limiter.getSizes(), { ip: 3, identifier: 3 });

    // Adding a 4th entry before expiry evicts the oldest
    limiter.recordFailure('10.0.0.4', 'u4', 400);
    const sizesAfterEvict = limiter.getSizes();
    assert.ok(sizesAfterEvict.ip <= 3);
    assert.ok(sizesAfterEvict.identifier <= 3);

    // Adding an entry after the window expires prunes all expired entries
    limiter.recordFailure('10.0.0.5', 'u5', 5_000);
    assert.deepEqual(limiter.getSizes(), { ip: 1, identifier: 1 });
  });

  it('blocks identifier across different IPs after maxAttempts', () => {
    const limiter = new LoginRateLimiter({
      windowMs: 60_000,
      maxAttempts: 2,
      blockMs: 30_000,
    });
    const now = 10_000;

    limiter.recordFailure('1.1.1.1', 'Admin', now);
    limiter.recordFailure('2.2.2.2', 'admin', now + 10);

    assert.ok(limiter.getRetryAfterMs('3.3.3.3', 'ADMIN', now + 20) > 0);
    assert.equal(limiter.getRetryAfterMs('3.3.3.3', 'other', now + 20), 0);
  });
});

describe('validateGlobalPermissionsGrant', () => {
  it('allows root to grant any valid permissions', () => {
    const res = validateGlobalPermissionsGrant({
      requested: [PERMISSIONS.users.manage, PERMISSIONS.server.install],
      isRoot: true,
      callerPermissions: [],
    });
    assert.deepEqual(res, { ok: true });
  });

  it('rejects wildcard permission "*"', () => {
    const res = validateGlobalPermissionsGrant({
      requested: ['*'],
      isRoot: true,
      callerPermissions: ['*'],
    });
    assert.equal(res.ok, false);
    if (!res.ok) assert.equal(res.status, 400);
  });

  it('allows non-root caller to grant a subset of held ALL_PERMISSIONS', () => {
    const res = validateGlobalPermissionsGrant({
      requested: [PERMISSIONS.users.manage],
      isRoot: false,
      callerPermissions: [PERMISSIONS.users.manage, PERMISSIONS.server.install],
    });
    assert.deepEqual(res, { ok: true });
  });

  it('allows non-root caller with wildcard "*" to grant valid permissions', () => {
    const res = validateGlobalPermissionsGrant({
      requested: [PERMISSIONS.users.manage],
      isRoot: false,
      callerPermissions: ['*'],
    });
    assert.deepEqual(res, { ok: true });
  });

  it('rejects unknown permission strings not in ALL_PERMISSIONS', () => {
    assert.equal(ALL_PERMISSIONS.has('fake.permission'), false);
    const res = validateGlobalPermissionsGrant({
      requested: ['fake.permission'],
      isRoot: true,
      callerPermissions: ['*'],
    });
    assert.equal(res.ok, false);
    if (!res.ok) assert.equal(res.status, 400);
  });

  it('rejects non-root caller granting permissions they do not hold', () => {
    const res = validateGlobalPermissionsGrant({
      requested: [PERMISSIONS.server.install],
      isRoot: false,
      callerPermissions: [PERMISSIONS.users.manage],
    });
    assert.equal(res.ok, false);
    if (!res.ok) assert.equal(res.status, 403);
  });
});

describe('getSafeInlineFileHeaders', () => {
  for (const filename of ['index.html', 'PAGE.HTM', 'app.js', 'module.mjs', 'data.xml', 'icon.svg']) {
    it(`neutralizes active content for ${filename}`, () => {
      const headers = getSafeInlineFileHeaders(filename, 'text/html; charset=utf-8');
      assert.equal(headers['Content-Type'], 'text/plain; charset=utf-8');
      assert.equal(headers['Content-Security-Policy'], 'sandbox');
      assert.equal(headers['X-Content-Type-Options'], 'nosniff');
    });
  }

  it('preserves safe content type for non-active files', () => {
    const headers = getSafeInlineFileHeaders('config.json', 'application/json; charset=utf-8');
    assert.equal(headers['Content-Type'], 'application/json; charset=utf-8');
    assert.equal(headers['Content-Security-Policy'], undefined);
    assert.equal(headers['X-Content-Type-Options'], 'nosniff');
  });
});

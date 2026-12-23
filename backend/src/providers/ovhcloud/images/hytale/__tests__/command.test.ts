import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildSubprocessEnv } from '../command.js';

describe('buildSubprocessEnv', () => {
  it('filters out secrets and unknown keys while preserving safe base env keys', () => {
    const baseEnv: NodeJS.ProcessEnv = {
      PATH: '/usr/local/bin:/usr/bin:/bin',
      HOME: '/home/panel',
      LANG: 'en_US.UTF-8',
      LC_ALL: 'C.UTF-8',
      TERM: 'xterm-256color',
      TMPDIR: '/tmp',
      USER: 'panel',
      LOGNAME: 'panel',
      JWT_SECRET: 'super-secret-jwt',
      APP_INSTANCE_SECRET: 'super-secret-instance',
      ADMIN_PASSWORD: 'super-secret-password',
      DATABASE_URL: 'sqlite:///secret.db',
      UNRELATED_VAR: 'should-not-leak',
      UNDEFINED_VAR: undefined,
    };

    const env = buildSubprocessEnv(baseEnv);

    assert.deepEqual(env, {
      PATH: '/usr/local/bin:/usr/bin:/bin',
      HOME: '/home/panel',
      LANG: 'en_US.UTF-8',
      LC_ALL: 'C.UTF-8',
      TERM: 'xterm-256color',
      TMPDIR: '/tmp',
      USER: 'panel',
      LOGNAME: 'panel',
    });

    assert.equal('JWT_SECRET' in env, false);
    assert.equal('APP_INSTANCE_SECRET' in env, false);
    assert.equal('ADMIN_PASSWORD' in env, false);
    assert.equal('DATABASE_URL' in env, false);
    assert.equal('UNRELATED_VAR' in env, false);
  });

  it('merges explicit overrides on top of safe base env keys', () => {
    const baseEnv: NodeJS.ProcessEnv = {
      PATH: '/usr/bin',
      HOME: '/root',
      JWT_SECRET: 'do-not-leak',
    };

    const env = buildSubprocessEnv(baseEnv, {
      HOME: '/srv/hytale',
      CUSTOM_FLAG: '1',
    });

    assert.deepEqual(env, {
      PATH: '/usr/bin',
      HOME: '/srv/hytale',
      CUSTOM_FLAG: '1',
    });
    assert.equal('JWT_SECRET' in env, false);
  });

  it('omits safe keys that are missing or undefined in baseEnv', () => {
    const env = buildSubprocessEnv({ PATH: '/bin', HOME: undefined });
    assert.deepEqual(env, { PATH: '/bin' });
  });
});

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeHealthcheckPayload } from '../healthcheck.js';

process.env.DOMAIN ??= 'example.test';
process.env.PORT ??= '3000';
process.env.JWT_SECRET ??= 'test-secret-for-unit-tests';

const { buildDockerHealthcheck } = await import('../docker/containers.js');

const BASE_TIMING = {
    mode: 'override' as const,
    type: 'process' as const,
    intervalSeconds: 30,
    timeoutSeconds: 5,
    startPeriodSeconds: 10,
    retries: 3,
};

describe('healthcheck security', () => {
    describe('normalizeHealthcheckPayload process name validation', () => {
        it('accepts valid process names', () => {
            for (const name of ['java', 'mc_server', 'palworld-linux.x86_64', 'Server_01.bin']) {
                const normalized = normalizeHealthcheckPayload({ ...BASE_TIMING, name });
                assert.equal(normalized?.mode, 'override');
                if (normalized?.mode === 'override' && normalized.probe.type === 'process') {
                    assert.equal(normalized.probe.name, name);
                } else {
                    assert.fail('Expected process override probe');
                }
            }
        });

        it('rejects process names with shell metacharacters, quotes, backticks, $, ;, or spaces', () => {
            const badNames = [
                'java" && id #',
                'java`id`',
                '$(whoami)',
                'java;ls',
                'java server',
                'java|cat',
                'java\\test',
                'a'.repeat(129),
            ];

            for (const name of badNames) {
                assert.throws(
                    () => normalizeHealthcheckPayload({ ...BASE_TIMING, name }),
                    /healthcheck\.name/,
                    `Expected rejection for process name: ${JSON.stringify(name)}`
                );
            }
        });
    });

    describe('buildDockerHealthcheck', () => {
        it('builds safe CMD-SHELL pattern for valid process names', () => {
            const hc = buildDockerHealthcheck({
                mode: 'override',
                probe: { type: 'process', name: 'palworld-linux.x86_64' },
                intervalSeconds: 30,
                timeoutSeconds: 5,
                startPeriodSeconds: 10,
                retries: 3,
            });
            assert.equal(hc?.Test?.[0], 'CMD-SHELL');
            const cmd: string = hc.Test[1];
            assert.equal(cmd, 'pgrep -f "[p]alworld-linux\\.x86_64" >/dev/null || exit 1');
            // No unescaped quotes inside the pgrep argument and no shell substitution chars
            assert.equal(cmd.includes('$('), false);
            assert.equal(cmd.includes('`'), false);
        });

        it('rejects unsafe process names passed directly to buildDockerHealthcheck', () => {
            for (const name of ['foo"bar', '$(id)', '`id`', 'a;b', 'a b']) {
                assert.throws(() =>
                    buildDockerHealthcheck({
                        mode: 'override',
                        probe: { type: 'process', name },
                        intervalSeconds: 30,
                        timeoutSeconds: 5,
                        startPeriodSeconds: 10,
                        retries: 3,
                    })
                );
            }
        });
    });
});

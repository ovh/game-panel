import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { optionalNumber } from '../httpValidation.js';
import { buildAndValidateOpenPortMappings } from '../ports.js';
import { parseLimit, round2 } from '../number.js';
import { normalizeResourceLimitsPayload } from '../resourceLimits.js';

describe('validation utils', () => {
    describe('httpValidation.optionalNumber', () => {
        it('accepts undefined, null, finite numbers, and numeric strings', () => {
            assert.equal(optionalNumber(undefined, 'bad'), undefined);
            assert.equal(optionalNumber(null, 'bad'), undefined);
            assert.equal(optionalNumber(42, 'bad'), 42);
            assert.equal(optionalNumber(0, 'bad'), 0);
            assert.equal(optionalNumber('3.14', 'bad'), 3.14);
            assert.equal(optionalNumber(' 7 ', 'bad'), 7);
        });

        it('rejects empty string, booleans, arrays, objects, and non-numeric strings', () => {
            for (const bad of ['', '   ', false, true, [], [1], {}, 'abc']) {
                assert.throws(
                    () => optionalNumber(bad, 'must be a number'),
                    (err: unknown) =>
                        err instanceof Error &&
                        err.message === 'must be a number' &&
                        (err as { statusCode?: number }).statusCode === 400
                );
            }
        });
    });

    describe('ports.buildAndValidateOpenPortMappings', () => {
        it('accepts valid integer and numeric string ports', () => {
            const result = buildAndValidateOpenPortMappings({
                portsPayload: {
                    tcp: [{ host: 25565, container: '25565', label: 'game' }],
                    udp: [{ host: '27015', container: 27015 }],
                },
            });
            assert.deepEqual(result.ports, {
                tcp: [{ host: 25565, container: 25565, label: 'game' }],
                udp: [{ host: 27015, container: 27015, label: '' }],
            });
        });

        it('rejects trailing garbage and non-integer port strings', () => {
            assert.throws(() =>
                buildAndValidateOpenPortMappings({
                    portsPayload: { tcp: [{ host: '8080abc', container: 8080 }] },
                })
            );
            assert.throws(() =>
                buildAndValidateOpenPortMappings({
                    portsPayload: { udp: [{ host: 8080, container: '8080.5' }] },
                })
            );
        });
    });

    describe('number utils', () => {
        it('rounds finite numbers to 2 decimals and returns 0 for non-finite', () => {
            assert.equal(round2(1.236), 1.24);
            assert.equal(round2(NaN), 0);
        });

        it('parses strict positive integer limits and falls back on trailing garbage', () => {
            assert.equal(parseLimit(50, 100, 2000), 50);
            assert.equal(parseLimit('50', 100, 2000), 50);
            assert.equal(parseLimit('42px', 100, 2000), 100);
            assert.equal(parseLimit(9999, 100, 2000), 2000);
            assert.equal(parseLimit(-5, 100, 2000), 100);
        });
    });

    describe('resourceLimits.normalizeResourceLimitsPayload', () => {
        it('accepts valid memoryMb and cpu values', () => {
            assert.deepEqual(
                normalizeResourceLimitsPayload({ memoryMb: 512, cpu: 1.5 }),
                { memoryMb: 512, cpu: 1.5 }
            );
            assert.deepEqual(
                normalizeResourceLimitsPayload({ memoryMb: '1024', cpu: '2' }),
                { memoryMb: 1024, cpu: 2 }
            );
            assert.equal(normalizeResourceLimitsPayload({}), null);
        });

        it('rejects boolean and array cpu/memoryMb inputs', () => {
            assert.throws(() => normalizeResourceLimitsPayload({ cpu: true }));
            assert.throws(() => normalizeResourceLimitsPayload({ cpu: false }));
            assert.throws(() => normalizeResourceLimitsPayload({ cpu: [1] }));
            assert.throws(() => normalizeResourceLimitsPayload({ memoryMb: true }));
            assert.throws(() => normalizeResourceLimitsPayload({ memoryMb: [512] }));
        });
    });
});

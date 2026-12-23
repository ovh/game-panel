import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
    assertValidCronExpression,
    nextCronRunAt,
    parseCronExpression,
} from '../cron.js';

describe('cron utils', () => {
    it('parses valid cron expressions and computes next run', () => {
        assert.equal(assertValidCronExpression('  0   12 * * MON-FRI  '), '0 12 * * MON-FRI');

        const parsed = parseCronExpression('*/15 8-18 1,15 Jan-Dec 0,7');
        assert.deepEqual([...parsed.minute.values], [0, 15, 30, 45]);
        assert.equal(parsed.dayOfMonth.wildcard, false);
        assert.equal(parsed.dayOfWeek.wildcard, false);
        assert.deepEqual([...parsed.dayOfWeek.values], [0]);

        const from = new Date('2026-01-01T10:00:30.000Z');
        const next = nextCronRunAt('*/15 * * * *', from);
        assert.equal(next.getMinutes(), 15);
        assert.equal(next.getSeconds(), 0);
        assert.equal(next.getMilliseconds(), 0);
    });

    it('rejects trailing garbage in numeric cron fields', () => {
        assert.throws(() => parseCronExpression('5abc * * * *'));
        assert.throws(() => parseCronExpression('0 12xyz * * *'));
        assert.throws(() => parseCronExpression('*/5abc * * * *'));
    });

    it('rejects extra "/" delimiters in cron fields', () => {
        assert.throws(() => parseCronExpression('*/5/2 * * * *'));
        assert.throws(() => parseCronExpression('1-10/2/3 * * * *'));
    });

    it('rejects extra "-" delimiters in cron ranges', () => {
        assert.throws(() => parseCronExpression('1-5-10 * * * *'));
    });

    it('sets wildcard to false for comma-separated expressions starting with "*/"', () => {
        const parsed = parseCronExpression('0 0 */5,10 * *');
        assert.equal(parsed.dayOfMonth.wildcard, false);

        const simpleWildcard = parseCronExpression('0 0 * * *');
        assert.equal(simpleWildcard.dayOfMonth.wildcard, true);

        const stepWildcard = parseCronExpression('0 0 */5 * *');
        assert.equal(stepWildcard.dayOfMonth.wildcard, true);
    });

    it('rejects invalid reference date in nextCronRunAt', () => {
        assert.throws(() => nextCronRunAt('* * * * *', new Date(NaN)), /Invalid reference date/);
    });
});

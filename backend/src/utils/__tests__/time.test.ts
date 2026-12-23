import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { toIsoTimestampIfValid, toIsoTimestampOrNull } from '../time.js';

describe('time utils', () => {
    it('returns null for null, undefined, and empty strings', () => {
        assert.equal(toIsoTimestampOrNull(null), null);
        assert.equal(toIsoTimestampOrNull(undefined), null);
        assert.equal(toIsoTimestampOrNull(''), null);
        assert.equal(toIsoTimestampOrNull('   '), null);
    });

    it('returns null for invalid timestamp strings instead of current time', () => {
        assert.equal(toIsoTimestampOrNull('not-a-date'), null);
        assert.equal(toIsoTimestampIfValid('not-a-date'), null);
        assert.equal(toIsoTimestampOrNull(new Date(NaN)), null);
    });

    it('parses valid SQLite timestamps with and without timezone offsets', () => {
        assert.equal(
            toIsoTimestampOrNull('2026-05-01 12:34:56'),
            '2026-05-01T12:34:56.000Z'
        );
        assert.equal(
            toIsoTimestampOrNull('2026-05-01 12:34:56 +0200'),
            '2026-05-01T10:34:56.000Z'
        );
        assert.equal(
            toIsoTimestampOrNull('2026-05-01T12:34:56Z'),
            '2026-05-01T12:34:56.000Z'
        );
    });
});

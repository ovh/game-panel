import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  mapBackendStatusToUi,
  isServerUpLike,
  isServerDownLike,
  extractTimestampedLogLine,
} from '../serverRuntime.ts';

describe('mapBackendStatusToUi', () => {
  it('maps canonical statuses case-insensitively with trimming', () => {
    assert.equal(mapBackendStatusToUi('  Running  '), 'running');
    assert.equal(mapBackendStatusToUi('STARTING'), 'starting');
    assert.equal(mapBackendStatusToUi('unhealthy'), 'unhealthy');
    assert.equal(mapBackendStatusToUi('failed'), 'failed');
  });

  it('maps aliases and falls back to stopped', () => {
    assert.equal(mapBackendStatusToUi('exited'), 'stopped');
    assert.equal(mapBackendStatusToUi('dead'), 'stopped');
    assert.equal(mapBackendStatusToUi('online'), 'running');
    assert.equal(mapBackendStatusToUi('healthy'), 'running');
    assert.equal(mapBackendStatusToUi(null), 'stopped');
    assert.equal(mapBackendStatusToUi('unknown-status'), 'stopped');
  });
});

describe('isServerUpLike / isServerDownLike', () => {
  it('classifies running and unhealthy as up-like', () => {
    assert.equal(isServerUpLike('running'), true);
    assert.equal(isServerUpLike('unhealthy'), true);
    assert.equal(isServerUpLike('stopped'), false);
    assert.equal(isServerUpLike('starting'), false);
  });

  it('classifies stopped and failed as down-like', () => {
    assert.equal(isServerDownLike('stopped'), true);
    assert.equal(isServerDownLike('failed'), true);
    assert.equal(isServerDownLike('exited'), true);
    assert.equal(isServerDownLike('running'), false);
  });
});

describe('extractTimestampedLogLine', () => {
  it('parses leading ISO timestamp with nanoseconds and trims single separator space', () => {
    const parsed = extractTimestampedLogLine('2026-12-23T12:34:56.123456789Z Server started');
    assert.equal(parsed.timestamp, '2026-12-23T12:34:56.123Z');
    assert.equal(parsed.message, 'Server started');
  });

  it('preserves double leading space after timestamp', () => {
    const parsed = extractTimestampedLogLine('2026-12-23T12:34:56Z  Indented');
    assert.equal(parsed.message, '  Indented');
  });

  it('falls back to raw message and valid ISO timestamp when no leading timestamp exists', () => {
    const parsed = extractTimestampedLogLine('plain log line');
    assert.equal(parsed.message, 'plain log line');
    assert.equal(Number.isNaN(Date.parse(parsed.timestamp)), false);
  });
});

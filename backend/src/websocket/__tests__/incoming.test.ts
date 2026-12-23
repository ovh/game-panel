import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseIncomingWebSocketMessage } from '../incoming.js';

describe('parseIncomingWebSocketMessage', () => {
  it('parses valid control and subscription messages', () => {
    assert.deepEqual(parseIncomingWebSocketMessage(JSON.stringify({ type: 'ping' })), {
      type: 'ping',
    });

    assert.deepEqual(parseIncomingWebSocketMessage(JSON.stringify({ type: 'auth', token: 'jwt-123' })), {
      type: 'auth',
      token: 'jwt-123',
    });

    assert.deepEqual(
      parseIncomingWebSocketMessage(JSON.stringify({ type: 'subscribe:servers' })),
      { type: 'subscribe:servers' }
    );

    assert.deepEqual(
      parseIncomingWebSocketMessage(
        JSON.stringify({ type: 'subscribe:logs', serverId: 42, data: { limit: 150 } })
      ),
      { type: 'subscribe:logs', serverId: 42, data: { limit: 150 } }
    );

    assert.deepEqual(
      parseIncomingWebSocketMessage(
        JSON.stringify({ type: 'subscribe:actions', data: { serverId: '7', limit: 50 } })
      ),
      { type: 'subscribe:actions', serverId: 7, data: { limit: 50 } }
    );

    assert.deepEqual(
      parseIncomingWebSocketMessage(
        JSON.stringify({ type: 'subscribe:install', serverId: 3 })
      ),
      { type: 'subscribe:install', serverId: 3 }
    );

    assert.deepEqual(
      parseIncomingWebSocketMessage(
        JSON.stringify({ type: 'subscribe:file-transfers', serverId: 9 })
      ),
      { type: 'subscribe:file-transfers', serverId: 9, data: undefined }
    );

    assert.deepEqual(
      parseIncomingWebSocketMessage(JSON.stringify({ type: 'subscribe:servers-metrics' })),
      { type: 'subscribe:servers-metrics' }
    );

    assert.deepEqual(
      parseIncomingWebSocketMessage(
        JSON.stringify({ type: 'unsubscribe', channel: 'logs', serverId: 42 })
      ),
      { type: 'unsubscribe', channel: 'logs', serverId: 42 }
    );
  });

  it('parses valid terminal messages from Buffer input', () => {
    const raw = Buffer.from(
      JSON.stringify({ type: 'terminal:resize', sessionId: 's1', cols: 120, rows: 40, serverId: 5 }),
      'utf-8'
    );
    assert.deepEqual(parseIncomingWebSocketMessage(raw), {
      type: 'terminal:resize',
      sessionId: 's1',
      cols: 120,
      rows: 40,
      serverId: 5,
    });
  });

  it('rejects malformed JSON and non-object payloads', () => {
    assert.throws(() => parseIncomingWebSocketMessage('{not json'));
    assert.throws(() => parseIncomingWebSocketMessage(JSON.stringify(null)), /must be an object/);
    assert.throws(() => parseIncomingWebSocketMessage(JSON.stringify(['ping'])), /must be an object/);
    assert.throws(() => parseIncomingWebSocketMessage(JSON.stringify('ping')), /must be an object/);
  });

  it('rejects missing required fields', () => {
    assert.throws(() => parseIncomingWebSocketMessage(JSON.stringify({})), /type is required/);
    assert.throws(
      () => parseIncomingWebSocketMessage(JSON.stringify({ type: 'subscribe:logs' })),
      /serverId is required/
    );
    assert.throws(
      () => parseIncomingWebSocketMessage(JSON.stringify({ type: 'terminal:input', sessionId: 's1' })),
      /dataB64 is required/
    );
    assert.throws(
      () => parseIncomingWebSocketMessage(JSON.stringify({ type: 'unsubscribe' })),
      /channel is required/
    );
  });

  it('rejects invalid serverId values', () => {
    for (const serverId of [0, -1, 'abc', 1.5, {}]) {
      assert.throws(
        () => parseIncomingWebSocketMessage(JSON.stringify({ type: 'subscribe:install', serverId })),
        /serverId/
      );
    }
  });

  it('rejects unknown message type and unknown unsubscribe channel', () => {
    assert.throws(
      () => parseIncomingWebSocketMessage(JSON.stringify({ type: 'admin:nuke' })),
      /Unknown message type/
    );
    assert.throws(
      () => parseIncomingWebSocketMessage(JSON.stringify({ type: 'unsubscribe', channel: 'secrets' })),
      /channel is invalid/
    );
  });
});

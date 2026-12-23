import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { stripAnsi, ansiToHtml } from '../ansi.ts';

describe('stripAnsi', () => {
  it('removes ANSI escape sequences and preserves plain text', () => {
    assert.equal(stripAnsi('\u001b[32mHello\u001b[0m World'), 'Hello World');
    assert.equal(stripAnsi('plain text'), 'plain text');
    assert.equal(stripAnsi(''), '');
  });
});

describe('ansiToHtml', () => {
  it('returns empty string for empty input', () => {
    assert.equal(ansiToHtml(''), '');
  });

  it('escapes HTML tags to prevent XSS', () => {
    const html = ansiToHtml('<script>alert("xss")</script>');
    assert.equal(html.includes('<script>'), false);
    assert.equal(html.includes('&lt;script&gt;'), true);
    assert.equal(html.includes('&lt;/script&gt;'), true);
  });

  it('converts ANSI color codes into styled spans', () => {
    const html = ansiToHtml('\u001b[31mError\u001b[0m');
    assert.equal(html.includes('Error'), true);
    assert.equal(html.includes('<span'), true);
    assert.equal(html.includes('\u001b['), false);
  });
});

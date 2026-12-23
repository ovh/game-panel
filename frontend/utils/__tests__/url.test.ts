import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { toSafeHttpUrl } from '../url.ts';

describe('toSafeHttpUrl', () => {
  it('allows valid http and https URLs and trims whitespace', () => {
    assert.equal(toSafeHttpUrl('https://example.com/path?a=1'), 'https://example.com/path?a=1');
    assert.equal(toSafeHttpUrl('  http://localhost:8080/auth  '), 'http://localhost:8080/auth');
    assert.equal(toSafeHttpUrl('https://github.com/org/repo'), 'https://github.com/org/repo');
  });

  it('rejects dangerous protocols', () => {
    assert.equal(toSafeHttpUrl('javascript:alert(1)'), null);
    assert.equal(toSafeHttpUrl('JAVASCRIPT:alert(1)'), null);
    assert.equal(toSafeHttpUrl('data:text/html,<script>alert(1)</script>'), null);
    assert.equal(toSafeHttpUrl('vbscript:msgbox(1)'), null);
    assert.equal(toSafeHttpUrl('file:///etc/passwd'), null);
    assert.equal(toSafeHttpUrl('ftp://example.com/file'), null);
  });

  it('rejects empty, nullish, and malformed URLs', () => {
    assert.equal(toSafeHttpUrl(null), null);
    assert.equal(toSafeHttpUrl(undefined), null);
    assert.equal(toSafeHttpUrl(''), null);
    assert.equal(toSafeHttpUrl('   '), null);
    assert.equal(toSafeHttpUrl('/relative/path'), null);
    assert.equal(toSafeHttpUrl('not a url'), null);
  });
});

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createWriteStream } from 'node:fs';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import yazl from 'yazl';
import { extractZip } from '../zip.js';

async function createZipFile(
    zipPath: string,
    entries: Array<{ name: string; content: string; mode?: number }>
): Promise<void> {
    const zip = new yazl.ZipFile();
    for (const entry of entries) {
        zip.addBuffer(Buffer.from(entry.content, 'utf8'), entry.name, {
            mode: entry.mode,
        });
    }
    zip.end();
    await pipeline(zip.outputStream, createWriteStream(zipPath));
}

async function withTempDir(fn: (dir: string) => Promise<void>): Promise<void> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ovh-zip-test-'));
    try {
        await fn(dir);
    } finally {
        await fs.rm(dir, { recursive: true, force: true });
    }
}

describe('zip extraction security', () => {
    it('extracts normal files cleanly', async () => {
        await withTempDir(async (tmp) => {
            const zipPath = path.join(tmp, 'normal.zip');
            const dest = path.join(tmp, 'dest');
            await createZipFile(zipPath, [
                { name: 'hello.txt', content: 'world' },
                { name: 'sub/nested.txt', content: 'nested' },
            ]);

            await extractZip(zipPath, dest);

            assert.equal(await fs.readFile(path.join(dest, 'hello.txt'), 'utf8'), 'world');
            assert.equal(await fs.readFile(path.join(dest, 'sub/nested.txt'), 'utf8'), 'nested');
        });
    });

    it('rejects zip-slip entry ../evil.txt', async () => {
        await withTempDir(async (tmp) => {
            const zipPath = path.join(tmp, 'slip.zip');
            const dest = path.join(tmp, 'dest');
            // Build a valid zip with a same-length placeholder name, then patch both
            // local and central directory headers to "../evil.txt" (CRC32 covers data only).
            const placeholder = 'XX_evil.txt';
            const evilName = '../evil.txt';
            const rawZipPath = path.join(tmp, 'raw.zip');
            await createZipFile(rawZipPath, [{ name: placeholder, content: 'pwned' }]);
            const buf = await fs.readFile(rawZipPath);
            const needle = Buffer.from(placeholder, 'utf8');
            const replacement = Buffer.from(evilName, 'utf8');
            let offset = 0;
            let patched = 0;
            while ((offset = buf.indexOf(needle, offset)) !== -1) {
                replacement.copy(buf, offset);
                offset += replacement.length;
                patched += 1;
            }
            assert.equal(patched, 2);
            await fs.writeFile(zipPath, buf);

            await assert.rejects(() => extractZip(zipPath, dest), /Refusing|invalid relative path/i);
            await assert.rejects(() => fs.access(path.join(tmp, 'evil.txt')));
        });
    });

    it('skips unix symlink entries (mode 0o120000)', async () => {
        await withTempDir(async (tmp) => {
            const zipPath = path.join(tmp, 'symlink.zip');
            const dest = path.join(tmp, 'dest');
            await createZipFile(zipPath, [
                { name: 'escape-link', content: '/etc/passwd', mode: 0o120777 },
                { name: 'safe.txt', content: 'ok', mode: 0o100644 },
            ]);

            await extractZip(zipPath, dest);

            assert.equal(await fs.readFile(path.join(dest, 'safe.txt'), 'utf8'), 'ok');
            await assert.rejects(() => fs.lstat(path.join(dest, 'escape-link')));
        });
    });

    it('rejects extracting through a pre-existing symlink subdirectory pointing outside destination root', async () => {
        await withTempDir(async (tmp) => {
            const zipPath = path.join(tmp, 'subdir.zip');
            const dest = path.join(tmp, 'dest');
            const outside = path.join(tmp, 'outside');
            await fs.mkdir(dest, { recursive: true });
            await fs.mkdir(outside, { recursive: true });
            await fs.symlink(outside, path.join(dest, 'sub'));

            await createZipFile(zipPath, [
                { name: 'sub/deep/evil.txt', content: 'escaped' },
            ]);

            await assert.rejects(() => extractZip(zipPath, dest), /symlink|destination/i);
            await assert.rejects(() => fs.access(path.join(outside, 'deep/evil.txt')));
            await assert.rejects(() => fs.access(path.join(outside, 'deep')));
        });
    });
});

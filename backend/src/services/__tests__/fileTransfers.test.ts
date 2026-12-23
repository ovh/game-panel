import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import * as nodeModule from 'node:module';

process.env.DOMAIN ??= 'example.test';
process.env.PORT ??= '3000';
process.env.JWT_SECRET ??= 'test-secret-for-unit-tests';

// Allow running unit tests in environments without compiled sqlite3 native bindings.
const stubSqlite3Url = 'data:text/javascript,' + encodeURIComponent(
    'export default { Database: class { constructor(...args) { const cb = args[args.length - 1]; if (typeof cb === "function") queueMicrotask(() => cb(new Error("sqlite3 disabled in unit test"))); } close(cb) { if (typeof cb === "function") cb(null); } }, OPEN_READWRITE: 2, OPEN_CREATE: 4 };'
);
if (typeof (nodeModule as { registerHooks?: unknown }).registerHooks === 'function') {
    (nodeModule as {
        registerHooks: (hooks: {
            resolve: (specifier: string, context: { parentURL?: string }, nextResolve: Function) => unknown;
        }) => void;
    }).registerHooks({
        resolve(specifier, context, nextResolve) {
            if (specifier === 'sqlite3') {
                return { url: stubSqlite3Url, shortCircuit: true };
            }
            return nextResolve(specifier, context);
        },
    });
}

const { serverRepository } = await import('../../database/index.js');
serverRepository.findById = async () => null;

const {
    parseChunkQuery,
    ensureExtractDir,
    writeExtractedFile,
    DEFAULT_MAX_EXTRACT_BYTES,
    DEFAULT_MAX_EXTRACT_ENTRIES,
    createSafeExtractEntryHandler,
} = await import('../fileTransfers.js');

async function withTempDir(fn: (dir: string) => Promise<void>): Promise<void> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ovh-transfer-test-'));
    try {
        await fn(dir);
    } finally {
        await fs.rm(dir, { recursive: true, force: true });
    }
}

describe('fileTransfers security', () => {
    describe('parseChunkQuery', () => {
        it('accepts valid integer chunk parameters', () => {
            const parsed = parseChunkQuery({
                relativePath: 'mods/test.jar',
                chunkIndex: '0',
                totalChunks: '3',
                fileSize: '1024',
            });
            assert.deepEqual(parsed, {
                relativePath: 'mods/test.jar',
                chunkIndex: 0,
                totalChunks: 3,
                fileSize: 1024,
            });
        });

        it('rejects missing, NaN, float, and non-integer chunkIndex, totalChunks, fileSize', () => {
            const base = {
                relativePath: 'file.bin',
                chunkIndex: '0',
                totalChunks: '1',
                fileSize: '10',
            };

            for (const field of ['chunkIndex', 'totalChunks', 'fileSize'] as const) {
                for (const bad of [undefined, '', 'NaN', 'abc', '1.5', '1abc', NaN, 1.5]) {
                    assert.throws(
                        () => parseChunkQuery({ ...base, [field]: bad }),
                        (err: unknown) =>
                            err instanceof Error &&
                            (err as { statusCode?: number }).statusCode === 400,
                        `Expected 400 for ${field}=${String(bad)}`
                    );
                }
            }
        });
    });

    describe('extraction safety helpers', () => {
        it('exports positive default caps for max extracted bytes and entry count', () => {
            assert.ok(Number.isInteger(DEFAULT_MAX_EXTRACT_BYTES) && DEFAULT_MAX_EXTRACT_BYTES > 0);
            assert.ok(Number.isInteger(DEFAULT_MAX_EXTRACT_ENTRIES) && DEFAULT_MAX_EXTRACT_ENTRIES > 0);
        });

        it('rejects symlink parent dir escape before mkdir', async () => {
            await withTempDir(async (tmp) => {
                const dest = path.join(tmp, 'dest');
                const outside = path.join(tmp, 'outside');
                await fs.mkdir(dest, { recursive: true });
                await fs.mkdir(outside, { recursive: true });
                await fs.symlink(outside, path.join(dest, 'link'));

                await assert.rejects(
                    () => ensureExtractDir(0, path.join(dest, 'link', 'nested'), dest, new Set()),
                    (err: unknown) =>
                        err instanceof Error && (err as { statusCode?: number }).statusCode === 400
                );
                await assert.rejects(() => fs.access(path.join(outside, 'nested')));
            });
        });

        it('enforces max uncompressed bytes cap during extraction', async () => {
            await withTempDir(async (tmp) => {
                const dest = path.join(tmp, 'dest');
                await fs.mkdir(dest, { recursive: true });

                const handler = createSafeExtractEntryHandler({
                    serverId: 0,
                    destDir: dest,
                    overwrite: true,
                    maxBytes: 10,
                    maxEntries: 10,
                });

                await assert.rejects(
                    () =>
                        handler({
                            name: 'big.txt',
                            isDir: false,
                            isSymlink: false,
                            stream: Readable.from([Buffer.alloc(20, 'a')]),
                        }),
                    (err: unknown) =>
                        err instanceof Error && (err as { statusCode?: number }).statusCode === 413
                );
            });
        });

        it('enforces max entry count cap during extraction', async () => {
            await withTempDir(async (tmp) => {
                const dest = path.join(tmp, 'dest');
                await fs.mkdir(dest, { recursive: true });

                const handler = createSafeExtractEntryHandler({
                    serverId: 0,
                    destDir: dest,
                    overwrite: true,
                    maxBytes: 1024,
                    maxEntries: 2,
                });

                await handler({ name: 'a.txt', isDir: false, isSymlink: false, stream: Readable.from([Buffer.from('1')]) });
                await handler({ name: 'b.txt', isDir: false, isSymlink: false, stream: Readable.from([Buffer.from('2')]) });
                await assert.rejects(
                    () => handler({ name: 'c.txt', isDir: false, isSymlink: false, stream: Readable.from([Buffer.from('3')]) }),
                    (err: unknown) =>
                        err instanceof Error && (err as { statusCode?: number }).statusCode === 400
                );
            });
        });

        it('writeExtractedFile enforces maxBytes remaining limit', async () => {
            await withTempDir(async (tmp) => {
                const target = path.join(tmp, 'out.bin');
                await assert.rejects(
                    () =>
                        writeExtractedFile({
                            serverId: 0,
                            stream: Readable.from([Buffer.alloc(16, 'x')]),
                            destination: target,
                            overwrite: true,
                            maxBytes: 8,
                        }),
                    (err: unknown) =>
                        err instanceof Error && (err as { statusCode?: number }).statusCode === 413
                );
                await assert.rejects(() => fs.access(target));
            });
        });
    });
});

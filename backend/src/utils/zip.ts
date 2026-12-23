import { createWriteStream } from 'node:fs';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import yauzl from 'yauzl';

function openZip(zipPath: string): Promise<yauzl.ZipFile> {
    return new Promise((resolve, reject) => {
        yauzl.open(zipPath, { lazyEntries: true }, (error, zipfile) => {
            if (error) return reject(error);
            if (!zipfile) return reject(new Error('Failed to open zip file'));
            resolve(zipfile);
        });
    });
}

function openReadStream(zipfile: yauzl.ZipFile, entry: yauzl.Entry): Promise<NodeJS.ReadableStream> {
    return new Promise((resolve, reject) => {
        zipfile.openReadStream(entry, (error, stream) => {
            if (error) return reject(error);
            if (!stream) return reject(new Error(`Failed to read zip entry: ${entry.fileName}`));
            resolve(stream);
        });
    });
}

function isSymlinkEntry(entry: yauzl.Entry): boolean {
    const unixMode = (entry.externalFileAttributes >>> 16) & 0o170000;
    return unixMode === 0o120000;
}

async function pipeToFile(stream: NodeJS.ReadableStream, destination: string): Promise<void> {
    await pipeline(stream, createWriteStream(destination, { mode: 0o600 }));
}

function assertRealPathInsideRoot(destReal: string, targetReal: string, entryName: string): void {
    const prefix = destReal.endsWith(path.sep) ? destReal : `${destReal}${path.sep}`;
    if (targetReal !== destReal && !targetReal.startsWith(prefix)) {
        throw new Error(`Refusing zip entry escaping destination via symlink: ${entryName}`);
    }
}

async function ensureExistingAncestorsInsideRoot(destinationDir: string, targetPath: string, entryName: string): Promise<string> {
    const destReal = await fs.realpath(destinationDir);
    const destResolved = path.resolve(destinationDir);
    let current = path.resolve(targetPath);

    while (current !== destResolved && current.startsWith(destResolved + path.sep)) {
        const exists = await fs.lstat(current).catch((err: NodeJS.ErrnoException) => {
            if (err?.code === 'ENOENT') return null;
            throw err;
        });
        if (exists) {
            const currentReal = await fs.realpath(current);
            assertRealPathInsideRoot(destReal, currentReal, entryName);
            return destReal;
        }
        const parent = path.dirname(current);
        if (parent === current) break;
        current = parent;
    }

    return destReal;
}

function resolveZipEntry(destinationDir: string, fileName: string): string {
    const normalizedName = fileName.replace(/\\/g, '/');
    if (!normalizedName || normalizedName.startsWith('/') || /^[A-Za-z]:\//.test(normalizedName)) {
        throw new Error(`Refusing unsafe zip entry: ${fileName}`);
    }

    const destRoot = path.resolve(destinationDir);
    const resolved = path.resolve(destinationDir, normalizedName);
    if (resolved !== destRoot && !resolved.startsWith(destRoot + path.sep)) {
        throw new Error(`Refusing zip entry outside destination: ${fileName}`);
    }

    return resolved;
}

export async function extractZip(zipPath: string, destinationDir: string): Promise<void> {
    await fs.mkdir(destinationDir, { recursive: true });
    const zipfile = await openZip(zipPath);

    await new Promise<void>((resolve, reject) => {
        zipfile.readEntry();

        zipfile.on('entry', async (entry) => {
            try {
                if (isSymlinkEntry(entry)) {
                    zipfile.readEntry();
                    return;
                }

                const resolved = resolveZipEntry(destinationDir, entry.fileName);
                const isDirectory = /\/$/.test(entry.fileName);

                if (isDirectory) {
                    const destReal = await ensureExistingAncestorsInsideRoot(destinationDir, resolved, entry.fileName);
                    await fs.mkdir(resolved, { recursive: true });
                    assertRealPathInsideRoot(destReal, await fs.realpath(resolved), entry.fileName);
                    zipfile.readEntry();
                    return;
                }

                const parentDir = path.dirname(resolved);
                const destReal = await ensureExistingAncestorsInsideRoot(destinationDir, resolved, entry.fileName);
                await fs.mkdir(parentDir, { recursive: true });
                assertRealPathInsideRoot(destReal, await fs.realpath(parentDir), entry.fileName);
                const stream = await openReadStream(zipfile, entry);
                await pipeToFile(stream, resolved);
                zipfile.readEntry();
            } catch (error) {
                zipfile.close();
                reject(error);
            }
        });

        zipfile.on('end', resolve);
        zipfile.on('error', reject);
    });
}

export async function extractSingleZipEntry(zipPath: string, entryName: string, destinationDir: string): Promise<string> {
    await fs.mkdir(destinationDir, { recursive: true });
    const zipfile = await openZip(zipPath);

    return new Promise<string>((resolve, reject) => {
        zipfile.readEntry();

        zipfile.on('entry', async (entry) => {
            try {
                if (entry.fileName !== entryName || isSymlinkEntry(entry)) {
                    zipfile.readEntry();
                    return;
                }

                const destination = resolveZipEntry(destinationDir, path.basename(entry.fileName));
                const destReal = await ensureExistingAncestorsInsideRoot(destinationDir, destination, entry.fileName);
                assertRealPathInsideRoot(destReal, await fs.realpath(path.dirname(destination)), entry.fileName);
                const stream = await openReadStream(zipfile, entry);
                await pipeToFile(stream, destination);
                zipfile.close();
                resolve(destination);
            } catch (error) {
                zipfile.close();
                reject(error);
            }
        });

        zipfile.on('end', () => reject(new Error(`Zip entry not found: ${entryName}`)));
        zipfile.on('error', reject);
    });
}

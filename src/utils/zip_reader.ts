import fs from 'node:fs';
import { inflateRawSync } from 'node:zlib';

/**
 * Just enough ZIP reading to look inside an app before it is uploaded: the
 * entry names, and the content of a small entry. Only the central directory is
 * read, so it takes milliseconds for an app of hundreds of MB.
 */
export interface ZipEntry {
  name: string;
  read(): Buffer;
}

const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const MAX_COMMENT = 0xffff;
const MAX_ENTRY_BYTES = 4 * 1024 * 1024;

function readAt(file: string, position: number, length: number): Buffer {
  const fd = fs.openSync(file, 'r');
  try {
    const buffer = Buffer.alloc(length);
    const bytes = fs.readSync(fd, buffer, 0, length, position);
    return buffer.subarray(0, bytes);
  } finally {
    fs.closeSync(fd);
  }
}

/** The entries of a ZIP. Throws when it is not one (or is a ZIP64 archive). */
export function readZipEntries(file: string): ZipEntry[] {
  const { size } = fs.statSync(file);
  const tailLength = Math.min(size, MAX_COMMENT + 22);
  const tail = readAt(file, size - tailLength, tailLength);
  let end = tail.length - 22;
  while (end >= 0 && tail.readUInt32LE(end) !== EOCD) end--;
  if (end < 0) throw new Error('not a ZIP file');
  const count = tail.readUInt16LE(end + 10);
  const length = tail.readUInt32LE(end + 12);
  const offset = tail.readUInt32LE(end + 16);
  if (count === 0xffff || offset === 0xffffffff || length > size) {
    throw new Error('unsupported ZIP file');
  }

  const directory = readAt(file, offset, length);
  const entries: ZipEntry[] = [];
  let p = 0;
  for (let i = 0; i < count; i++) {
    if (directory.readUInt32LE(p) !== CENTRAL) throw new Error('corrupt ZIP');
    const method = directory.readUInt16LE(p + 10);
    const compressed = directory.readUInt32LE(p + 20);
    const nameLength = directory.readUInt16LE(p + 28);
    const local = directory.readUInt32LE(p + 42);
    entries.push({
      name: directory.toString('utf8', p + 46, p + 46 + nameLength),
      read() {
        if (compressed > MAX_ENTRY_BYTES) throw new Error('entry too large');
        const header = readAt(file, local, 30);
        const start =
          local + 30 + header.readUInt16LE(26) + header.readUInt16LE(28);
        const data = readAt(file, start, compressed);
        return method === 0
          ? data
          : inflateRawSync(data, { maxOutputLength: MAX_ENTRY_BYTES });
      },
    });
    p +=
      46 +
      nameLength +
      directory.readUInt16LE(p + 30) +
      directory.readUInt16LE(p + 32);
  }
  return entries;
}

import { inflateRawSync } from 'node:zlib';

export const maximumDocumentBytes = 10 * 1024 * 1024;
export const documentContentTypes = new Set([
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'text/csv',
  'text/plain',
  'image/png',
  'image/jpeg',
]);

interface ZipEntry { name: string; flags: number; method: number; compressed: number; uncompressed: number; localOffset: number }
interface ZipContent { entries: ZipEntry[]; parts: Map<string, string> }

function readZip(buffer: Buffer, requestedParts: string[] = ['[Content_Types].xml', 'word/document.xml', 'xl/workbook.xml']): ZipContent {
  const minimumOffset = Math.max(0, buffer.length - 65_557);
  let eocdOffset = -1;
  for (let offset = buffer.length - 22; offset >= minimumOffset; offset -= 1) {
    if (buffer.readUInt32LE(offset) === 0x06054b50) { eocdOffset = offset; break; }
  }
  if (eocdOffset < 0) throw new Error('ZIP end record missing');
  const disk = buffer.readUInt16LE(eocdOffset + 4);
  const centralDisk = buffer.readUInt16LE(eocdOffset + 6);
  const diskEntries = buffer.readUInt16LE(eocdOffset + 8);
  const entryCount = buffer.readUInt16LE(eocdOffset + 10);
  const centralSize = buffer.readUInt32LE(eocdOffset + 12);
  const centralOffset = buffer.readUInt32LE(eocdOffset + 16);
  const commentLength = buffer.readUInt16LE(eocdOffset + 20);
  if (disk !== 0 || centralDisk !== 0 || diskEntries !== entryCount || entryCount === 0xffff
    || centralOffset === 0xffffffff || centralSize === 0xffffffff || eocdOffset + 22 + commentLength !== buffer.length
    || centralOffset + centralSize > eocdOffset || entryCount > 500) throw new Error('Unsupported ZIP layout');

  const entries: ZipEntry[] = [];
  const parts = new Map<string, string>();
  let totalUncompressed = 0;
  let cursor = centralOffset;
  for (let index = 0; index < entryCount; index += 1) {
    if (cursor + 46 > centralOffset + centralSize || buffer.readUInt32LE(cursor) !== 0x02014b50) throw new Error('Invalid ZIP directory');
    const hostSystem = buffer.readUInt8(cursor + 5);
    const flags = buffer.readUInt16LE(cursor + 8);
    const method = buffer.readUInt16LE(cursor + 10);
    const compressed = buffer.readUInt32LE(cursor + 20);
    const uncompressed = buffer.readUInt32LE(cursor + 24);
    const nameLength = buffer.readUInt16LE(cursor + 28);
    const extraLength = buffer.readUInt16LE(cursor + 30);
    const entryCommentLength = buffer.readUInt16LE(cursor + 32);
    const externalAttributes = buffer.readUInt32LE(cursor + 38);
    const localOffset = buffer.readUInt32LE(cursor + 42);
    const end = cursor + 46 + nameLength + extraLength + entryCommentLength;
    if (end > centralOffset + centralSize || compressed === 0xffffffff || uncompressed === 0xffffffff || localOffset === 0xffffffff) throw new Error('Unsupported ZIP entry');
    const name = buffer.toString('utf8', cursor + 46, cursor + 46 + nameLength);
    const unixMode = externalAttributes >>> 16;
    const isSymlink = hostSystem === 3 && (unixMode & 0o170000) === 0o120000;
    if (!name || name.startsWith('/') || name.includes('\\') || name.split('/').some((part) => part === '..')
      || /[\u0000-\u001f]/.test(name) || isSymlink || flags & 1 || ![0, 8].includes(method)) throw new Error('Unsafe ZIP entry');
    if (uncompressed > 20 * 1024 * 1024 || compressed > buffer.length || uncompressed > Math.max(compressed * 100, 1024 * 1024)) throw new Error('ZIP expansion limit exceeded');
    totalUncompressed += uncompressed;
    if (totalUncompressed > 50 * 1024 * 1024) throw new Error('ZIP total expansion limit exceeded');
    const entry = { name, flags, method, compressed, uncompressed, localOffset };
    entries.push(entry);
    if (localOffset + 30 > centralOffset || buffer.readUInt32LE(localOffset) !== 0x04034b50) throw new Error('Invalid ZIP local header');
    const localFlags = buffer.readUInt16LE(localOffset + 6);
    const localMethod = buffer.readUInt16LE(localOffset + 8);
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const localName = buffer.toString('utf8', localOffset + 30, localOffset + 30 + localNameLength);
    const dataOffset = localOffset + 30 + localNameLength + localExtraLength;
    const dataEnd = dataOffset + compressed;
    if (localFlags !== flags || localMethod !== method || localName !== name || dataEnd > centralOffset) throw new Error('Invalid ZIP local entry');
    if (requestedParts.includes(name)) {
      const compressedBytes = buffer.subarray(dataOffset, dataEnd);
      const content = method === 0 ? compressedBytes : inflateRawSync(compressedBytes, { maxOutputLength: 8 * 1024 * 1024 });
      if (content.length !== uncompressed) throw new Error('ZIP size mismatch');
      parts.set(name, content.toString('utf8'));
    }
    cursor = end;
  }
  if (cursor !== centralOffset + centralSize) throw new Error('ZIP directory size mismatch');
  return { entries, parts };
}

function validOfficeArchive(contentType: string, buffer: Buffer): boolean {
  try {
    const { entries, parts } = readZip(buffer);
    const names = new Set(entries.map(({ name }) => name));
    const contentTypes = parts.get('[Content_Types].xml');
    if (!contentTypes || /macroEnabled|vbaProject\.bin/i.test(contentTypes) || entries.some(({ name }) => /(^|\/)vbaProject\.bin$/i.test(name))) return false;
    if (contentType.endsWith('.wordprocessingml.document')) return names.has('word/document.xml') && parts.has('word/document.xml');
    return names.has('xl/workbook.xml') && parts.has('xl/workbook.xml');
  } catch { return false; }
}

export function readOfficeXml(buffer: Buffer, name: string): string {
  return readOfficeXmlParts(buffer, [name]).get(name) ?? '';
}

export function readOfficeXmlParts(buffer: Buffer, names: string[], requiredNames = names): Map<string, string> {
  const { entries, parts } = readZip(buffer, names);
  for (const name of requiredNames) if (!entries.some((entry) => entry.name === name) || !parts.has(name)) throw new Error('Required Office XML is missing');
  return parts;
}

export function validateDocumentUpload(contentType: string, bytes: Buffer): boolean {
  if (!documentContentTypes.has(contentType) || bytes.length === 0 || bytes.length > maximumDocumentBytes) return false;
  if (contentType === 'application/pdf') return bytes.subarray(0, 5).toString('ascii') === '%PDF-';
  if (contentType === 'image/png') return bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  if (contentType === 'image/jpeg') return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (contentType === 'text/plain' || contentType === 'text/csv') {
    if (bytes.includes(0)) return false;
    try { new TextDecoder('utf-8', { fatal: true }).decode(bytes); return true; } catch { return false; }
  }
  return validOfficeArchive(contentType, bytes);
}

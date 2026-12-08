import assert from 'node:assert/strict';
import { deflateRawSync } from 'node:zlib';
import { extractDocumentText } from '../lib/documentTextExtraction.js';

function zip(entries) {
  const localParts = []; const centralParts = []; let offset = 0;
  for (const [name, value] of entries) {
    const nameBytes = Buffer.from(name); const plain = Buffer.from(value); const compressed = deflateRawSync(plain);
    const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50); local.writeUInt16LE(20, 4); local.writeUInt16LE(8, 6); local.writeUInt16LE(8, 8); local.writeUInt32LE(compressed.length, 18); local.writeUInt32LE(plain.length, 22); local.writeUInt16LE(nameBytes.length, 26);
    localParts.push(local, nameBytes, compressed);
    const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50); central.writeUInt16LE(0x0314, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(8, 8); central.writeUInt16LE(8, 10); central.writeUInt32LE(compressed.length, 20); central.writeUInt32LE(plain.length, 24); central.writeUInt16LE(nameBytes.length, 28); central.writeUInt32LE(offset, 42);
    centralParts.push(central, nameBytes); offset += local.length + nameBytes.length + compressed.length;
  }
  const central = Buffer.concat(centralParts); const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(central.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, central, end]);
}

function pdfFixture(text) {
  const stream = `BT /F1 12 Tf 72 720 Td (${text}) Tj ET`;
  const bodies = [
    '<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
  ];
  let result = '%PDF-1.4\n'; const offsets = [0];
  bodies.forEach((body, index) => { offsets.push(Buffer.byteLength(result)); result += `${index + 1} 0 obj\n${body}\nendobj\n`; });
  const xref = Buffer.byteLength(result); result += `xref\n0 ${offsets.length}\n0000000000 65535 f \n${offsets.slice(1).map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(result);
}

const docx = zip([
  ['[Content_Types].xml', '<Types/>'],
  ['word/document.xml', '<w:document xmlns:w="urn:w"><w:body><w:p><w:r><w:t>제목 &amp; 내용</w:t></w:r></w:p><w:p><w:r><w:t>다음 문단</w:t></w:r></w:p></w:body></w:document>'],
]);
const plain = await extractDocumentText('text/plain', Buffer.from('첫 줄\n두 번째 줄'));
assert.match(plain.text, /두 번째 줄/); assert.equal(plain.evidence[1].location, '줄 2');
const utf16 = await extractDocumentText('text/plain', Buffer.from([0xff, 0xfe, 0x41, 0x00])); assert.equal(utf16.text, 'A');
const word = await extractDocumentText('application/vnd.openxmlformats-officedocument.wordprocessingml.document', docx);
assert.match(word.text, /제목 & 내용/); assert.equal(word.evidence[1].location, '문단 2');
const pdf = await extractDocumentText('application/pdf', pdfFixture('Page evidence'));
assert.match(pdf.text, /Page evidence/); assert.equal(pdf.evidence[0].location, '페이지 1');
await assert.rejects(() => extractDocumentText('application/pdf', Buffer.from('%PDF')), /Invalid PDF|Failed to parse/i);
await assert.rejects(() => extractDocumentText('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', docx), /지원/);
console.log('문서 텍스트 추출 fixture 통과');

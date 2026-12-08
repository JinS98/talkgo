import assert from 'node:assert/strict';
import { deflateRawSync } from 'node:zlib';
import { extractSpreadsheetText } from '../lib/spreadsheetExtraction.js';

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

const workbook = zip([
  ['[Content_Types].xml', '<Types/>'],
  ['xl/workbook.xml', '<workbook xmlns:r="urn:r"><sheets><sheet name="일정" sheetId="1" r:id="rId1"/></sheets></workbook>'],
  ['xl/_rels/workbook.xml.rels', '<Relationships><Relationship Id="rId1" Type="worksheet" Target="worksheets/sheet1.xml"/></Relationships>'],
  ['xl/sharedStrings.xml', '<sst><si><t>업무</t></si><si><r><t>담당</t></r><r><t>자</t></r></si></sst>'],
  ['xl/styles.xml', '<styleSheet><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs></styleSheet>'],
  ['xl/worksheets/sheet1.xml', '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row><row r="2"><c r="A2" t="s"><v>0</v></c><c r="B2" s="1"><v>46000</v></c></row></sheetData></worksheet>'],
]);
const parsed = extractSpreadsheetText('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', workbook);
assert.match(parsed.text, /시트 일정/); assert.match(parsed.text, /B=2025-12-09/); assert.equal(parsed.evidence[0].location, '시트 일정 · 1');
const csv = extractSpreadsheetText('text/csv', Buffer.from('이름,메모\r\n홍길동,"첫 줄, 계속\n둘째 줄"\r\n'));
assert.match(csv.text, /홍길동/); assert.match(csv.text, /둘째 줄/); assert.equal(csv.evidence[1].location, '행 2');
assert.throws(() => extractSpreadsheetText('text/csv', Buffer.from('a,"닫히지 않음')), /따옴표/);
assert.throws(() => extractSpreadsheetText('text/csv', Buffer.from([0, 255])), /UTF-8/);
console.log('XLSX·CSV 추출 fixture 통과');

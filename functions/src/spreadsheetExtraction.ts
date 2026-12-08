import { readOfficeXmlParts } from './documentValidation.js';
import type { ExtractedDocumentText } from './documentTextExtraction.js';

const maximumRows = 5000;
const maximumColumns = 100;
const maximumCells = 20_000;
const maximumCharacters = 200_000;

function decodeXml(value: string): string {
  return value.replace(/&(#x[\da-f]{1,6}|#\d{1,7}|amp|lt|gt|quot|apos);/gi, (entity, token: string) => {
    const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
    if (token[0] !== '#') return named[token.toLowerCase()] ?? '';
    const point = token[1]?.toLowerCase() === 'x' ? Number.parseInt(token.slice(2), 16) : Number.parseInt(token.slice(1), 10);
    return Number.isFinite(point) && point >= 0 && point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff) ? String.fromCodePoint(point) : '';
  });
}

function excelColumn(number: number): string {
  let value = number; let name = '';
  while (value > 0) { value -= 1; name = String.fromCharCode(65 + value % 26) + name; value = Math.floor(value / 26); }
  return name;
}

function excelDate(serial: number): string {
  const date = new Date(Date.UTC(1899, 11, 30) + serial * 86_400_000);
  return Number.isFinite(date.getTime()) ? date.toISOString().slice(0, 10) : String(serial);
}

function parseXlsx(buffer: Buffer): ExtractedDocumentText {
  const base = readOfficeXmlParts(buffer, ['xl/workbook.xml', 'xl/_rels/workbook.xml.rels']);
  const workbook = base.get('xl/workbook.xml')!;
  const rels = new Map([...base.get('xl/_rels/workbook.xml.rels')!.matchAll(/<Relationship\b[^>]*\bId="([^"]+)"[^>]*\bTarget="([^"]+)"[^>]*\/?\s*>/g)]
    .map((match) => [decodeXml(match[1]), decodeXml(match[2])]));
  const sheets = [...workbook.matchAll(/<sheet\b([^>]*)\/?\s*>/g)].map((match) => {
    const attrs = match[1];
    const name = decodeXml(attrs.match(/\bname="([^"]*)"/)?.[1] ?? '시트');
    const relId = attrs.match(/\br:id="([^"]+)"/)?.[1] ?? '';
    const target = rels.get(relId);
    if (!target || target.startsWith('/') || target.includes('..') || target.includes('\\')) throw new Error('안전하지 않은 시트 참조입니다.');
    const path = target.startsWith('xl/') ? target : `xl/${target.replace(/^\.\//, '')}`;
    if (!path.startsWith('xl/worksheets/')) throw new Error('지원하지 않는 시트 경로입니다.');
    return { name, path };
  }).slice(0, 10);
  if (!sheets.length) throw new Error('스프레드시트에 시트가 없습니다.');
  const requested = [...new Set([...sheets.map((sheet) => sheet.path), 'xl/sharedStrings.xml', 'xl/styles.xml'])];
  const parts = readOfficeXmlParts(buffer, requested, sheets.map((sheet) => sheet.path));
  const shared = parts.get('xl/sharedStrings.xml');
  const sharedStrings = shared ? [...shared.matchAll(/<si(?:\s[^>]*)?>([\s\S]*?)<\/si>/g)].map((match) =>
    [...match[1].matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((item) => decodeXml(item[1])).join('')) : [];
  const dateStyleIndexes = new Set<number>();
  const styles = parts.get('xl/styles.xml');
  if (styles) {
    const custom = new Map<number, string>([...styles.matchAll(/<numFmt\b[^>]*\bnumFmtId="(\d+)"[^>]*\bformatCode="([^"]+)"[^>]*\/?\s*>/g)].map((match) => [Number(match[1]), decodeXml(match[2])]));
    const xfs = styles.match(/<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/)?.[1] ?? '';
    [...xfs.matchAll(/<xf\b[^>]*\bnumFmtId="(\d+)"[^>]*\/?\s*>/g)].forEach((match, index) => {
      const id = Number(match[1]); const format = custom.get(id) ?? '';
      if ([14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47].includes(id) || /[ymdhis]/i.test(format.replace(/"[^"]*"|\\./g, ''))) dateStyleIndexes.add(index);
    });
  }
  const evidence: ExtractedDocumentText['evidence'] = [];
  const textParts: string[] = [];
  let cellCount = 0;
  for (const sheet of sheets) {
    const xml = parts.get(sheet.path)!;
    const rowMatches = [...xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)].slice(0, maximumRows);
    for (const rowMatch of rowMatches) {
      const cells: string[] = [];
      for (const match of rowMatch[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        if (++cellCount > maximumCells) break;
        const attrs = match[1]; const body = match[2] ?? '';
        const ref = attrs.match(/\br="([A-Z]+\d+)"/i)?.[1] ?? `셀 ${cells.length + 1}`;
        const columnLetters = ref.match(/^[A-Z]+/i)?.[0] ?? 'A';
        let column = 0; for (const char of columnLetters.toUpperCase()) column = column * 26 + char.charCodeAt(0) - 64;
        if (column > maximumColumns) continue;
        const type = attrs.match(/\bt="([^"]+)"/)?.[1] ?? '';
        const style = Number(attrs.match(/\bs="(\d+)"/)?.[1] ?? -1);
        const value = body.match(/<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/)?.[1] ?? '';
        let display = type === 's' ? sharedStrings[Number(value)] ?? '' : type === 'inlineStr'
          ? [...body.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((part) => decodeXml(part[1])).join('')
          : type === 'b' ? (value === '1' ? 'TRUE' : 'FALSE') : decodeXml(value);
        if (type !== 's' && type !== 'inlineStr' && dateStyleIndexes.has(style) && /^\d+(?:\.\d+)?$/.test(display)) display = excelDate(Number(display));
        if (display) cells.push(`${excelColumn(column)}=${display.slice(0, 500)}`);
      }
      if (cells.length) {
        const location = `시트 ${sheet.name} · ${rowMatch[0].match(/\br="?(\d+)/)?.[1] ?? '행'}`;
        const excerpt = cells.join(' | ').slice(0, 1000);
        evidence.push({ location, excerpt }); textParts.push(`${location}: ${excerpt}`);
      }
      if (cellCount > maximumCells || evidence.length >= maximumRows) break;
    }
    if (cellCount > maximumCells || evidence.length >= maximumRows) break;
  }
  const text = textParts.join('\n');
  return { text: text.slice(0, maximumCharacters), evidence: evidence.slice(0, maximumRows), truncated: text.length > maximumCharacters || cellCount > maximumCells || evidence.length >= maximumRows };
}

function parseCsv(buffer: Buffer): ExtractedDocumentText {
  let source: string;
  if (buffer.includes(0)) throw new Error('CSV는 UTF-8 또는 UTF-8 BOM 인코딩이어야 합니다.');
  try { source = new TextDecoder('utf-8', { fatal: true }).decode(buffer).replace(/^\uFEFF/, ''); }
  catch { throw new Error('CSV는 UTF-8 또는 UTF-8 BOM 인코딩이어야 합니다.'); }
  const rows: string[][] = []; let row: string[] = []; let cell = ''; let quoted = false;
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (quoted) {
      if (char === '"' && source[index + 1] === '"') { cell += '"'; index += 1; }
      else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"' && cell.length === 0) quoted = true;
    else if (char === ',') { row.push(cell); cell = ''; }
    else if (char === '\n' || char === '\r') {
      if (char === '\r' && source[index + 1] === '\n') index += 1;
      row.push(cell); rows.push(row); row = []; cell = '';
      if (rows.length > maximumRows) break;
    } else cell += char;
    if (cell.length > 20_000 || row.length >= maximumColumns) throw new Error('CSV 셀 길이나 열 수가 처리 한도를 초과했습니다.');
  }
  if (quoted) throw new Error('CSV 따옴표가 닫히지 않았습니다.');
  if (row.length || cell) { row.push(cell); rows.push(row); }
  const evidence = rows.slice(0, maximumRows).map((values, index) => ({ location: `행 ${index + 1}`, excerpt: values.map((value, cellIndex) => `${excelColumn(cellIndex + 1)}=${value}`).join(' | ').slice(0, 1000) }));
  const text = evidence.map((item) => `${item.location}: ${item.excerpt}`).join('\n');
  return { text: text.slice(0, maximumCharacters), evidence, truncated: rows.length > maximumRows || text.length > maximumCharacters };
}

export function extractSpreadsheetText(contentType: string, buffer: Buffer): ExtractedDocumentText {
  if (buffer.length < 1 || buffer.length > 10 * 1024 * 1024) throw new Error('문서 크기는 10MB 이하여야 합니다.');
  if (contentType === 'text/csv') return parseCsv(buffer);
  if (contentType === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet') return parseXlsx(buffer);
  throw new Error('XLSX 또는 CSV 문서만 표 추출을 지원합니다.');
}

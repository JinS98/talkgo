import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { readOfficeXml } from './documentValidation.js';

export const maximumExtractedCharacters = 200_000;
export const maximumPdfPages = 80;

export interface ExtractedDocumentText {
  text: string;
  evidence: Array<{ location: string; excerpt: string }>;
  truncated: boolean;
}

function decodeXml(value: string): string {
  return value.replace(/&(#x[\da-f]{1,6}|#\d{1,7}|amp|lt|gt|quot|apos);/gi, (entity, token: string) => {
    const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
    if (token[0] !== '#') return named[token.toLowerCase()] ?? '';
    const point = token[1]?.toLowerCase() === 'x' ? Number.parseInt(token.slice(2), 16) : Number.parseInt(token.slice(1), 10);
    return Number.isFinite(point) && point >= 0 && point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff) ? String.fromCodePoint(point) : '';
  });
}

function extractDocx(buffer: Buffer): ExtractedDocumentText {
  const xml = readOfficeXml(buffer, 'word/document.xml');
  const paragraphs: string[] = [];
  for (const match of xml.matchAll(/<w:p(?:\s[^>]*)?>([\s\S]*?)<\/w:p>/g)) {
    const body = match[1].replace(/<w:tab\s*\/>/g, '\t').replace(/<w:br(?:\s[^>]*)?\/>/g, '\n').replace(/<\/w:(?:tc|tr)>/g, ' | ');
    const text = decodeXml(body.replace(/<[^>]*>/g, '')).replace(/[\t ]+/g, ' ').trim();
    if (text) paragraphs.push(text);
  }
  const evidence = paragraphs.slice(0, 200).map((excerpt, index) => ({ location: `문단 ${index + 1}`, excerpt: excerpt.slice(0, 500) }));
  const text = paragraphs.join('\n');
  return { text: text.slice(0, maximumExtractedCharacters), evidence, truncated: text.length > maximumExtractedCharacters || paragraphs.length > evidence.length };
}

function extractText(buffer: Buffer): ExtractedDocumentText {
  let text: string;
  if (buffer.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf]))) text = new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(3));
  else if (buffer.subarray(0, 2).equals(Buffer.from([0xff, 0xfe]))) text = new TextDecoder('utf-16le', { fatal: true }).decode(buffer.subarray(2));
  else if (buffer.subarray(0, 2).equals(Buffer.from([0xfe, 0xff]))) {
    const littleEndian = Buffer.from(buffer.subarray(2));
    for (let i = 0; i + 1 < littleEndian.length; i += 2) [littleEndian[i], littleEndian[i + 1]] = [littleEndian[i + 1], littleEndian[i]];
    text = new TextDecoder('utf-16le', { fatal: true }).decode(littleEndian);
  } else text = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  const lines = text.split(/\r?\n/);
  const evidence = lines.map((excerpt, index) => ({ location: `줄 ${index + 1}`, excerpt: excerpt.trim().slice(0, 500) })).filter((item) => item.excerpt).slice(0, 200);
  return { text: text.slice(0, maximumExtractedCharacters), evidence, truncated: text.length > maximumExtractedCharacters || lines.length > evidence.length };
}

async function extractPdf(buffer: Buffer): Promise<ExtractedDocumentText> {
  const task = getDocument({ data: new Uint8Array(buffer), stopAtErrors: true, useSystemFonts: true, maxImageSize: 0 });
  try {
    const pdf = await task.promise;
    if (pdf.numPages > maximumPdfPages) throw new Error('문서가 너무 깁니다. PDF는 80페이지까지만 추출할 수 있습니다.');
    const evidence: ExtractedDocumentText['evidence'] = [];
    const chunks: string[] = [];
    let remaining = maximumExtractedCharacters;
    for (let pageNumber = 1; pageNumber <= pdf.numPages && remaining > 0; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber);
      try {
        const content = await page.getTextContent();
        const text = content.items.map((item) => 'str' in item ? item.str : '').join(' ').replace(/\s+/g, ' ').trim();
        if (text) {
          const excerpt = text.slice(0, Math.min(800, remaining));
          evidence.push({ location: `페이지 ${pageNumber}`, excerpt });
          chunks.push(`［${pageNumber}쪽］ ${text.slice(0, remaining)}`);
          remaining -= excerpt.length;
        }
      } finally { page.cleanup(); }
    }
    return { text: chunks.join('\n').slice(0, maximumExtractedCharacters), evidence, truncated: remaining <= 0 };
  } finally { await task.destroy(); }
}

export async function extractDocumentText(contentType: string, buffer: Buffer): Promise<ExtractedDocumentText> {
  if (buffer.length < 1 || buffer.length > 10 * 1024 * 1024) throw new Error('문서 크기는 10MB 이하여야 합니다.');
  if (contentType === 'application/pdf') return extractPdf(buffer);
  if (contentType === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') return extractDocx(buffer);
  if (contentType === 'text/plain') return extractText(buffer);
  throw new Error('PDF, DOCX, TXT 문서만 텍스트 추출을 지원합니다.');
}

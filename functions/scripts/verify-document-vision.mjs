import assert from 'node:assert/strict';
import { createCanvas } from '@napi-rs/canvas';
import { prepareDocumentVisionImages, requestDocumentVision, analyzeDocumentImage } from '../lib/documentVision.js';

function pdfFixture() {
  const stream = 'BT /F1 12 Tf 72 720 Td (Scan page) Tj ET';
  const bodies = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`];
  let output = '%PDF-1.4\n'; const offsets = [0];
  bodies.forEach((body, index) => { offsets.push(Buffer.byteLength(output)); output += `${index + 1} 0 obj\n${body}\nendobj\n`; });
  const xref = Buffer.byteLength(output); output += `xref\n0 6\n0000000000 65535 f \n${offsets.slice(1).map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(output);
}

const canvas = createCanvas(3200, 2000); const ctx = canvas.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, 3200, 2000); ctx.fillStyle = '#111'; ctx.font = '48px sans-serif'; ctx.fillText('handwritten note', 100, 150);
const image = await prepareDocumentVisionImages('image/png', canvas.toBuffer('image/png'));
assert.equal(image.length, 1); assert.ok(image[0].dataUrl.startsWith('data:image/jpeg;base64,'));
const pages = await prepareDocumentVisionImages('application/pdf', pdfFixture()); assert.equal(pages.length, 1); assert.match(pages[0].location, /1페이지/);
await assert.rejects(() => prepareDocumentVisionImages('image/jpeg', Buffer.from('not image')));

let sentBody;
const result = await requestDocumentVision(image, 'test-key', async (_url, init) => {
  sentBody = JSON.parse(init.body);
  return Response.json({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify({ summary: '확인 필요', lines: [{ text: '일정 2026-05-04', confidence: 0.4, location: '이미지 1' }] }) }] }] });
});
assert.equal(result.needsReview, true); assert.equal(result.lines[0].confidence, 0.4);
assert.equal(sentBody.store, false); assert.equal(sentBody.input[0].content.some((part) => part.type === 'input_image'), true);
await assert.rejects(() => requestDocumentVision(image, 'test-key', async () => Response.json({ error: 'quota' }, { status: 429 })), (error) => error.code === 'unavailable');
await assert.rejects(() => analyzeDocumentImage({}, 'u1', { workspaceId: 'w1', documentId: 'd1', consent: false }, 'test-key'), /동의/);
console.log('이미지 렌더·동의 경로·비전 응답 fixture 통과');

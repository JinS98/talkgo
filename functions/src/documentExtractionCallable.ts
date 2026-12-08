import type { Firestore } from 'firebase-admin/firestore';
import { HttpsError } from 'firebase-functions/v2/https';
import { extractDocumentText } from './documentTextExtraction.js';
import { extractSpreadsheetText } from './spreadsheetExtraction.js';

interface StorageBucket { file(path: string): { download(options: { validation: 'crc32c' }): Promise<[Buffer]> } }

export async function extractWorkspaceDocument(db: Firestore, bucket: StorageBucket, userId: string, input: unknown) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length !== 2) throw new HttpsError('invalid-argument', '문서 정보가 필요합니다.');
  const { workspaceId, documentId } = input as Record<string, unknown>;
  if (typeof workspaceId !== 'string' || typeof documentId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(workspaceId) || !/^[A-Za-z0-9_-]{1,128}$/.test(documentId)) {
    throw new HttpsError('invalid-argument', '문서 정보를 확인해 주세요.');
  }
  const member = await db.doc(`workspaces/${workspaceId}/members/${userId}`).get();
  if (!member.exists) throw new HttpsError('permission-denied', '워크스페이스 멤버만 문서를 추출할 수 있습니다.');
  const record = await db.doc(`workspaceDocuments/${documentId}`).get();
  const data = record.data();
  if (!data || data.documentId !== documentId || data.workspaceId !== workspaceId || data.status !== 'READY' || typeof data.uploaderId !== 'string') throw new HttpsError('failed-precondition', '보안 검사가 완료된 문서만 처리할 수 있습니다.');
  const storagePath = `workspaces/${workspaceId}/uploads/${data.uploaderId}/${documentId}`;
  try {
    const [bytes] = await bucket.file(storagePath).download({ validation: 'crc32c' });
    const contentType = String(data.contentType);
    const result = ['text/csv', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'].includes(contentType)
      ? extractSpreadsheetText(contentType, bytes)
      : await extractDocumentText(contentType, bytes);
    return { documentId, name: data.name, ...result };
  } catch (error) {
    if (error instanceof HttpsError) throw error;
    if (error instanceof Error && /지원하지 않습니다|페이지까지만|크기는/.test(error.message)) throw new HttpsError('failed-precondition', error.message);
    throw new HttpsError('internal', '문서 텍스트를 읽지 못했습니다. 파일이 손상되었거나 텍스트가 없는지 확인해 주세요.');
  }
}

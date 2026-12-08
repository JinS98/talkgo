import { createHash, randomUUID } from 'node:crypto';
import { type Firestore, FieldValue } from 'firebase-admin/firestore';
import { HttpsError } from 'firebase-functions/v2/https';
import { documentContentTypes, maximumDocumentBytes } from './documentValidation.js';
import { assertRuntimeFeature } from './runtimeControls.js';
import { requireWorkWorkspace } from './workspaceType.js';

const idPattern = /^[A-Za-z0-9_-]{1,128}$/;
const extensionTypes: Record<string, string> = {
  pdf: 'application/pdf', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', csv: 'text/csv', txt: 'text/plain',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
};

export async function createWorkspaceDocumentRecord(db: Firestore, userId: string, value: unknown): Promise<{ documentId: string; storagePath: string }> {
  await assertRuntimeFeature(db, 'uploads');
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HttpsError('invalid-argument', '업로드 정보를 확인해 주세요.');
  const input = value as Record<string, unknown>;
  if (Object.keys(input).length !== 4 || typeof input.workspaceId !== 'string' || !idPattern.test(input.workspaceId)
    || typeof input.name !== 'string' || typeof input.contentType !== 'string' || typeof input.size !== 'number'
    || !Number.isSafeInteger(input.size) || input.size < 1 || input.size > maximumDocumentBytes) throw new HttpsError('invalid-argument', '파일 이름, 형식 또는 크기를 확인해 주세요.');
  const name = input.name.normalize('NFKC').replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (!name || name.length > 160 || /[\\/]/.test(name) || name.startsWith('.') || !documentContentTypes.has(input.contentType)) throw new HttpsError('invalid-argument', '지원하지 않는 파일입니다.');
  const extension = name.split('.').at(-1)?.toLowerCase() ?? '';
  if (extensionTypes[extension] !== input.contentType) throw new HttpsError('invalid-argument', '파일 이름과 형식이 일치하지 않습니다.');

  const workspaceId = input.workspaceId;
  const workspaceRef = db.doc(`workspaces/${workspaceId}`);
  const memberRef = db.doc(`workspaces/${workspaceId}/members/${userId}`);
  const documentId = randomUUID();
  const storagePath = `workspaces/${workspaceId}/uploads/${userId}/${documentId}`;
  const dateKey = new Date(Date.now() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10).replaceAll('-', '');
  const userHash = createHash('sha256').update(userId).digest('hex');
  const workspaceHash = createHash('sha256').update(workspaceId).digest('hex');
  const userCounterRef = db.doc(`usageCounters/${dateKey}_uploadRequest_user_${userHash}`);
  const workspaceCounterRef = db.doc(`usageCounters/${dateKey}_uploadRequest_workspace_${workspaceHash}`);
  const globalCounterRef = db.doc(`usageCounters/${dateKey}_uploadRequest_global`);
  await db.runTransaction(async (transaction) => {
    const [workspace, member, userCounter, workspaceCounter, globalCounter] = await Promise.all([
      transaction.get(workspaceRef), transaction.get(memberRef), transaction.get(userCounterRef), transaction.get(workspaceCounterRef), transaction.get(globalCounterRef),
    ]);
    requireWorkWorkspace(workspace);
    if (!member.exists) throw new HttpsError('permission-denied', '워크스페이스 멤버만 문서를 업로드할 수 있습니다.');
    const userCount = Number(userCounter.get('count') ?? 0);
    const workspaceCount = Number(workspaceCounter.get('count') ?? 0);
    const globalCount = Number(globalCounter.get('count') ?? 0);
    if (userCount >= 50 || workspaceCount >= 500 || globalCount >= 10_000) throw new HttpsError('resource-exhausted', '오늘의 문서 업로드 요청 한도에 도달했습니다.');
    transaction.create(db.doc(`workspaceDocuments/${documentId}`), {
      documentId, workspaceId, uploaderId: userId, name, contentType: input.contentType, size: input.size,
      status: 'PENDING', createdAt: FieldValue.serverTimestamp(),
    });
    transaction.set(userCounterRef, { userId, day: dateKey, count: userCount + 1, updatedAt: FieldValue.serverTimestamp() });
    transaction.set(workspaceCounterRef, { workspaceId, day: dateKey, count: workspaceCount + 1, updatedAt: FieldValue.serverTimestamp() });
    transaction.set(globalCounterRef, { day: dateKey, count: globalCount + 1, updatedAt: FieldValue.serverTimestamp() });
  });
  return { documentId, storagePath };
}

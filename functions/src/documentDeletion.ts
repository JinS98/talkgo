import type { Firestore } from 'firebase-admin/firestore';
import { Timestamp } from 'firebase-admin/firestore';
import { HttpsError } from 'firebase-functions/v2/https';

interface Bucket { file(path: string): { delete(options: { ignoreNotFound: true }): Promise<unknown> } }
const idPattern = /^[A-Za-z0-9_-]{1,128}$/;

export async function deleteWorkspaceDocument(db: Firestore, bucket: Bucket, userId: string, input: unknown) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length !== 2) throw new HttpsError('invalid-argument', '삭제할 문서 정보를 확인해 주세요.');
  const data = input as Record<string, unknown>;
  if (typeof data.workspaceId !== 'string' || !idPattern.test(data.workspaceId) || typeof data.documentId !== 'string' || !idPattern.test(data.documentId)) throw new HttpsError('invalid-argument', '삭제할 문서 정보를 확인해 주세요.');
  const documentRef = db.doc(`workspaceDocuments/${data.documentId}`);
  const storagePath = await db.runTransaction(async (transaction) => {
    const memberRef = db.doc(`workspaces/${data.workspaceId}/members/${userId}`);
    const [member, document] = await Promise.all([transaction.get(memberRef), transaction.get(documentRef)]);
    if (!member.exists) throw new HttpsError('permission-denied', '워크스페이스 멤버만 문서를 삭제할 수 있습니다.');
    const record = document.data();
    if (!record || record.documentId !== data.documentId || record.workspaceId !== data.workspaceId) throw new HttpsError('not-found', '문서를 찾을 수 없습니다.');
    if (record.uploaderId !== userId) throw new HttpsError('permission-denied', '업로더만 이 문서를 삭제할 수 있습니다.');
    if (record.status === 'DELETED') return null;
    if (!['PENDING', 'READY', 'REJECTED', 'DELETING'].includes(String(record.status))) throw new HttpsError('failed-precondition', '현재 문서 상태에서는 삭제할 수 없습니다.');
    if (typeof record.uploaderId !== 'string' || !idPattern.test(record.uploaderId)) throw new HttpsError('failed-precondition', '문서 저장 경로가 올바르지 않습니다.');
    const previousStatus = String(record.status);
    transaction.update(documentRef, { status: 'DELETING', deletionStartedAt: Timestamp.now() });
    return { path: `workspaces/${data.workspaceId}/uploads/${record.uploaderId}/${data.documentId}`, previousStatus };
  });
  if (!storagePath) return { deleted: true };
  try {
    await bucket.file(storagePath.path).delete({ ignoreNotFound: true });
  } catch {
    await documentRef.update({ status: storagePath.previousStatus, deletionStartedAt: null }).catch(() => undefined);
    throw new HttpsError('unavailable', '파일을 삭제하지 못했습니다. 다시 시도해 주세요.');
  }
  await documentRef.update({ status: 'DELETED', name: '삭제된 문서', contentType: 'application/octet-stream', size: 0, deletedAt: Timestamp.now() });
  return { deleted: true };
}

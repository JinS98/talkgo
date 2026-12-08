import { type Firestore, Timestamp } from 'firebase-admin/firestore';
import { HttpsError } from 'firebase-functions/v2/https';
import type { CreateTaskRequest, TaskRecord, TaskSourceType } from '@talkgo/contracts/task';
import { requireWorkWorkspace } from './workspaceType.js';

const idPattern = /^[A-Za-z0-9_-]{1,128}$/;
const requiredFields = ['workspaceId', 'title', 'assigneeId', 'dueDate', 'reviewRequired'];
const allowedFields = new Set([...requiredFields, 'sourceMessageId', 'sourceDocumentId', 'requesterId', 'reviewWorkingDays', 'estimatedMinutes', 'description']);

function parseCreateTaskRequest(value: unknown): CreateTaskRequest & { sourceDocumentId?: string; due: Timestamp; reviewDays: number | null; estimate: number | null; description: string | null } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HttpsError('invalid-argument', '업무 정보를 확인해 주세요.');
  const data = value as Record<string, unknown>;
  if (requiredFields.some((key) => !(key in data)) || Object.keys(data).some((key) => !allowedFields.has(key))) {
    throw new HttpsError('invalid-argument', '업무 필드 구성을 확인해 주세요.');
  }
  const hasMessage = typeof data.sourceMessageId === 'string'; const hasDocument = typeof data.sourceDocumentId === 'string';
  if (hasMessage === hasDocument) throw new HttpsError('invalid-argument', '채팅 메시지 또는 문서 원본을 하나 선택해 주세요.');
  for (const key of ['workspaceId', 'assigneeId', ...(hasMessage ? ['sourceMessageId'] : ['sourceDocumentId'])]) {
    if (typeof data[key] !== 'string' || !idPattern.test(data[key])) throw new HttpsError('invalid-argument', `${key} 값을 확인해 주세요.`);
  }
  if (data.requesterId !== undefined && (typeof data.requesterId !== 'string' || !idPattern.test(data.requesterId))) {
    throw new HttpsError('invalid-argument', '요청자를 확인해 주세요.');
  }
  if (typeof data.title !== 'string' || data.title.trim().length < 2 || data.title.trim().length > 160) {
    throw new HttpsError('invalid-argument', '업무 제목은 2~160자로 입력해 주세요.');
  }
  const description = data.description ?? null;
  if (description !== null && (typeof description !== 'string' || description.trim().length > 2000)) {
    throw new HttpsError('invalid-argument', '업무 설명은 2000자 이내로 입력해 주세요.');
  }
  if (typeof data.dueDate !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(data.dueDate)) {
    throw new HttpsError('invalid-argument', '마감일은 UTC ISO 시각으로 입력해 주세요.');
  }
  const dueMillis = Date.parse(data.dueDate);
  if (!Number.isFinite(dueMillis) || new Date(dueMillis).toISOString() !== data.dueDate || dueMillis <= Date.now()) {
    throw new HttpsError('invalid-argument', '미래의 올바른 마감일을 입력해 주세요.');
  }
  if (typeof data.reviewRequired !== 'boolean') throw new HttpsError('invalid-argument', '검수 여부를 확인해 주세요.');
  const reviewDays = data.reviewWorkingDays ?? null;
  if (data.reviewRequired ? !Number.isInteger(reviewDays) || (reviewDays as number) < 1 || (reviewDays as number) > 10 : reviewDays !== null) {
    throw new HttpsError('invalid-argument', '검수 기간은 선택 시 1~10근무일이어야 합니다.');
  }
  const estimate = data.estimatedMinutes ?? null;
  if (estimate !== null && (!Number.isInteger(estimate) || (estimate as number) < 15 || (estimate as number) > 480 || (estimate as number) % 15 !== 0)) {
    throw new HttpsError('invalid-argument', '예상 작업 시간은 15분 단위의 15~480분이어야 합니다.');
  }
  return {
    workspaceId: data.workspaceId as string,
    sourceMessageId: (data.sourceMessageId ?? data.sourceDocumentId) as string,
    ...(hasDocument ? { sourceDocumentId: data.sourceDocumentId as string } : {}),
    title: (data.title as string).trim(),
    description: typeof description === 'string' ? description.trim() || null : null,
    requesterId: data.requesterId as string | undefined,
    assigneeId: data.assigneeId as string,
    dueDate: data.dueDate,
    reviewRequired: data.reviewRequired,
    reviewWorkingDays: reviewDays as number | null,
    estimatedMinutes: estimate as number | null,
    due: Timestamp.fromMillis(dueMillis),
    reviewDays: reviewDays as number | null,
    estimate: estimate as number | null,
  };
}

export async function createTaskRecord(db: Firestore, creatorId: string, value: unknown): Promise<{ taskId: string }> {
  const input = parseCreateTaskRequest(value);
  const requesterId = input.requesterId ?? creatorId;
  const creatorRef = db.doc(`workspaces/${input.workspaceId}/members/${creatorId}`);
  const workspaceRef = db.doc(`workspaces/${input.workspaceId}`);
  const requesterRef = db.doc(`workspaces/${input.workspaceId}/members/${requesterId}`);
  const assigneeRef = db.doc(`workspaces/${input.workspaceId}/members/${input.assigneeId}`);
  const messageRef = input.sourceDocumentId ? null : db.doc(`messages/${input.sourceMessageId}`);
  const sourceDocumentRef = input.sourceDocumentId ? db.doc(`workspaceDocuments/${input.sourceDocumentId}`) : null;
  const taskRef = db.collection('tasks').doc();

  return db.runTransaction(async (transaction) => {
    const [workspace, creator, requester, assignee, message, sourceDocument] = await Promise.all([
      transaction.get(workspaceRef), transaction.get(creatorRef), transaction.get(requesterRef), transaction.get(assigneeRef),
      messageRef ? transaction.get(messageRef) : Promise.resolve(null),
      sourceDocumentRef ? transaction.get(sourceDocumentRef) : Promise.resolve(null),
    ]);
    if (!creator.exists || (messageRef && (!message?.exists || message.get('workspaceId') !== input.workspaceId))) {
      throw new HttpsError('permission-denied', '이 워크스페이스의 원본 메시지에 접근할 수 없습니다.');
    }
    if (sourceDocumentRef && (!sourceDocument?.exists || sourceDocument.get('workspaceId') !== input.workspaceId || sourceDocument.get('status') !== 'READY')) throw new HttpsError('permission-denied', '검증된 워크스페이스 문서에 접근할 수 없습니다.');
    requireWorkWorkspace(workspace);
    if (!requester.exists) throw new HttpsError('failed-precondition', '요청자가 워크스페이스 멤버가 아닙니다.');
    if (!assignee.exists) throw new HttpsError('failed-precondition', '담당자가 워크스페이스 멤버가 아닙니다.');
    let sourceType: TaskSourceType;
    if (sourceDocumentRef) sourceType = 'document';
    else {
      const messageData = message?.data(); const kind = messageData?.sourceType;
      if (kind !== 'channel' && kind !== 'dm') throw new HttpsError('failed-precondition', '원본 메시지 종류를 확인할 수 없습니다.');
      const roomId = messageData?.[kind === 'channel' ? 'channelId' : 'dmRoomId'];
      if (typeof roomId !== 'string' || !idPattern.test(roomId)) throw new HttpsError('failed-precondition', '원본 대화방을 확인할 수 없습니다.');
      const room = await transaction.get(db.doc(`${kind === 'channel' ? 'channels' : 'dmRooms'}/${roomId}`));
      if (!room.exists || room.get('workspaceId') !== input.workspaceId
        || (kind === 'dm' && (!Array.isArray(room.get('participantIds')) || !room.get('participantIds').includes(creatorId)))) {
        throw new HttpsError('permission-denied', '원본 대화방에 접근할 수 없습니다.');
      }
      sourceType = kind;
    }

    const now = Timestamp.now();
    const selfAssigned = input.assigneeId === creatorId;
    const task: TaskRecord<Timestamp> = {
      workspaceId: input.workspaceId,
      sourceMessageId: input.sourceMessageId,
      sourceType: sourceType as TaskSourceType,
      ...(input.sourceDocumentId ? { sourceDocumentId: input.sourceDocumentId } : {}),
      title: input.title,
      description: input.description,
      requesterId,
      createdById: creatorId,
      assigneeId: input.assigneeId,
      dueDate: input.due,
      proposedDueDate: null,
      estimatedMinutes: input.estimate,
      status: selfAssigned ? 'ACCEPTED' : 'REQUESTED',
      reviewRequired: input.reviewRequired,
      reviewWorkingDays: input.reviewDays,
      reviewCycle: 0,
      reviewSubmittedAt: null,
      reviewRejectionReason: null,
      reviewDeadlineAt: null,
      completionReason: null,
      createdAt: now,
      updatedAt: now,
    };
    transaction.create(taskRef, task);
    if (selfAssigned) {
      transaction.create(db.collection('taskEvents').doc(), {
        taskId: taskRef.id,
        actorId: creatorId,
        action: 'accept',
        createdAt: now,
        metadata: { automatic: true },
      });
    }
    return { taskId: taskRef.id };
  });
}

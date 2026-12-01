import { createHash } from 'node:crypto';
import { FieldValue, Timestamp, type Firestore } from 'firebase-admin/firestore';
import { HttpsError } from 'firebase-functions/v2/https';

const idPattern = /^[A-Za-z0-9_-]{1,128}$/;
const reasons = new Set(['spam', 'abuse', 'other']);

function inputObject(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new HttpsError('invalid-argument', '요청 정보를 확인해 주세요.');
  return input as Record<string, unknown>;
}

function id(data: Record<string, unknown>, key: string): string {
  const value = data[key];
  if (typeof value !== 'string' || !idPattern.test(value)) throw new HttpsError('invalid-argument', `${key} 값을 확인해 주세요.`);
  return value;
}

async function requireOwner(db: Firestore, workspaceId: string, uid: string) {
  const [workspace, member] = await Promise.all([
    db.doc(`workspaces/${workspaceId}`).get(), db.doc(`workspaces/${workspaceId}/members/${uid}`).get(),
  ]);
  if (!workspace.exists || workspace.get('ownerId') !== uid || !member.exists || member.get('role') !== 'owner') {
    throw new HttpsError('permission-denied', '워크스페이스 장만 신고를 관리할 수 있습니다.');
  }
}

export async function setMemberBlock(db: Firestore, uid: string, input: unknown) {
  const data = inputObject(input);
  const workspaceId = id(data, 'workspaceId');
  const memberId = id(data, 'memberId');
  if (memberId === uid || typeof data.blocked !== 'boolean') throw new HttpsError('invalid-argument', '차단할 멤버를 확인해 주세요.');
  const memberRef = db.doc(`workspaces/${workspaceId}/members/${uid}`);
  const otherRef = db.doc(`workspaces/${workspaceId}/members/${memberId}`);
  const blockRef = db.doc(`userBlocks/${uid}/blocked/${memberId}`);
  await db.runTransaction(async (transaction) => {
    const [member, other] = await Promise.all([transaction.get(memberRef), transaction.get(otherRef)]);
    if (!member.exists || !other.exists) throw new HttpsError('permission-denied', '같은 워크스페이스 멤버만 차단할 수 있습니다.');
    if (data.blocked) transaction.set(blockRef, { blockedId: memberId, createdAt: FieldValue.serverTimestamp() });
    else transaction.delete(blockRef);
  });
  return { memberId, blocked: data.blocked };
}

export async function listMemberBlocks(db: Firestore, uid: string, input: unknown) {
  const workspaceId = id(inputObject(input), 'workspaceId');
  if (!(await db.doc(`workspaces/${workspaceId}/members/${uid}`).get()).exists) {
    throw new HttpsError('permission-denied', '워크스페이스 멤버만 차단 목록을 볼 수 있습니다.');
  }
  const snapshot = await db.collection(`userBlocks/${uid}/blocked`).get();
  const candidates = snapshot.docs.map((item) => item.id);
  const members = await Promise.all(candidates.map((memberId) => db.doc(`workspaces/${workspaceId}/members/${memberId}`).get()));
  return { memberIds: candidates.filter((_, index) => members[index].exists) };
}

export async function createMessageReport(db: Firestore, uid: string, input: unknown) {
  const data = inputObject(input);
  const workspaceId = id(data, 'workspaceId');
  const messageId = id(data, 'messageId');
  const reason = data.reason;
  if (typeof reason !== 'string' || !reasons.has(reason)) throw new HttpsError('invalid-argument', '신고 사유를 선택해 주세요.');
  const reportId = createHash('sha256').update(JSON.stringify([uid, messageId])).digest('hex');
  const reportRef = db.doc(`messageReports/${reportId}`);
  const memberRef = db.doc(`workspaces/${workspaceId}/members/${uid}`);
  const messageRef = db.doc(`messages/${messageId}`);
  return db.runTransaction(async (transaction) => {
    const [member, message, existing] = await Promise.all([
      transaction.get(memberRef), transaction.get(messageRef), transaction.get(reportRef),
    ]);
    if (!member.exists || !message.exists || message.get('workspaceId') !== workspaceId) {
      throw new HttpsError('permission-denied', '이 메시지를 신고할 수 없습니다.');
    }
    const sourceType = message.get('sourceType');
    const roomId = message.get(sourceType === 'channel' ? 'channelId' : 'dmRoomId');
    if ((sourceType !== 'channel' && sourceType !== 'dm') || typeof roomId !== 'string' || !idPattern.test(roomId)) {
      throw new HttpsError('failed-precondition', '메시지의 대화방을 확인할 수 없습니다.');
    }
    const room = await transaction.get(db.doc(`${sourceType === 'channel' ? 'channels' : 'dmRooms'}/${roomId}`));
    if (!room.exists || room.get('workspaceId') !== workspaceId || sourceType === 'dm'
      && (!Array.isArray(room.get('participantIds')) || !room.get('participantIds').includes(uid))) {
      throw new HttpsError('permission-denied', '이 메시지를 신고할 수 없습니다.');
    }
    if (message.get('senderId') === uid) throw new HttpsError('invalid-argument', '본인 메시지는 신고할 수 없습니다.');
    if (existing.exists) return { reportId, status: existing.get('status') as string };
    transaction.create(reportRef, {
      workspaceId, messageId, reporterId: uid, senderId: message.get('senderId'),
      sourceType, roomId, content: message.get('content'), reason, status: 'open',
      createdAt: FieldValue.serverTimestamp(),
    });
    return { reportId, status: 'open' };
  });
}

export async function listMessageReports(db: Firestore, uid: string, input: unknown) {
  const workspaceId = id(inputObject(input), 'workspaceId');
  await requireOwner(db, workspaceId, uid);
  const snapshot = await db.collection('messageReports').where('workspaceId', '==', workspaceId).get();
  return { reports: snapshot.docs.map((item) => {
    const data = item.data();
    return {
      reportId: item.id, messageId: data.messageId as string, reporterId: data.reporterId as string,
      senderId: data.senderId as string, sourceType: data.sourceType as string, roomId: data.roomId as string,
      content: data.content as string, reason: data.reason as string, status: data.status as string,
      createdAt: data.createdAt instanceof Timestamp ? data.createdAt.toDate().toISOString() : '',
    };
  }).sort((a, b) => b.createdAt.localeCompare(a.createdAt)) };
}

export async function resolveMessageReport(db: Firestore, uid: string, input: unknown) {
  const data = inputObject(input);
  const reportId = id(data, 'reportId');
  const action = data.action;
  if (action !== 'reviewed' && action !== 'dismissed') throw new HttpsError('invalid-argument', '처리 방식을 확인해 주세요.');
  const reportRef = db.doc(`messageReports/${reportId}`);
  await db.runTransaction(async (transaction) => {
    const report = await transaction.get(reportRef);
    if (!report.exists) throw new HttpsError('not-found', '신고를 찾을 수 없습니다.');
    const workspaceId = report.get('workspaceId');
    const [workspace, member] = await Promise.all([
      transaction.get(db.doc(`workspaces/${workspaceId}`)),
      transaction.get(db.doc(`workspaces/${workspaceId}/members/${uid}`)),
    ]);
    if (!workspace.exists || workspace.get('ownerId') !== uid || !member.exists || member.get('role') !== 'owner') {
      throw new HttpsError('permission-denied', '워크스페이스 장만 신고를 처리할 수 있습니다.');
    }
    if (report.get('status') !== 'open') throw new HttpsError('failed-precondition', '이미 처리된 신고입니다.');
    transaction.update(reportRef, { status: action, resolvedBy: uid, resolvedAt: FieldValue.serverTimestamp() });
  });
  return { reportId, status: action };
}

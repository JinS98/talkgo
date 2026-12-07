import { createHash } from 'node:crypto';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import type { RoomReadMarker, RoomTarget, SendMessageRequest } from '@talkgo/contracts';
import type { SaveMessageResult, SocketServices } from './app.js';

const rejectedTokenCodes = new Set([
  'auth/argument-error',
  'auth/invalid-id-token',
  'auth/id-token-expired',
  'auth/id-token-revoked',
  'auth/user-disabled',
  'auth/user-not-found',
]);
export const messagesPerMinute = 60;
const messagesPerWorkspaceMinute = 600;
const messagesPerGlobalMinute = 5000;
const minuteMs = 60_000;

export function createFirebaseSocketServices(projectId: string): SocketServices & { close(): Promise<void> } {
  const app = initializeApp({ projectId }, 'talkgo-socket-server');
  const auth = getAuth(app);
  const db = getFirestore(app);

  return {
    async verifyIdentity(token) {
      try {
        const decoded = await auth.verifyIdToken(token, true);
        if (!decoded.email) return null;
        return { uid: decoded.uid, expiresAt: decoded.exp * 1000 };
      } catch (error) {
        const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : '';
        if (rejectedTokenCodes.has(code)) return null;
        throw error;
      }
    },
    async canAccessRoom(uid: string, target: RoomTarget) {
      const memberRef = db.doc(`workspaces/${target.workspaceId}/members/${uid}`);
      const member = await memberRef.get();
      if (!member.exists) return false;
      if (target.kind === 'channel') {
        const channelRef = db.doc(`channels/${target.roomId}`);
        const channel = await channelRef.get();
        if (channel.exists) return channel.get('workspaceId') === target.workspaceId;
        if (target.roomId !== `general_${target.workspaceId}`) return false;
        return db.runTransaction(async (transaction) => {
          const currentMember = await transaction.get(memberRef);
          const currentChannel = await transaction.get(channelRef);
          if (!currentMember.exists) return false;
          if (currentChannel.exists) return currentChannel.get('workspaceId') === target.workspaceId;
          transaction.create(channelRef, { workspaceId: target.workspaceId, name: '전체', createdAt: Timestamp.now() });
          return true;
        });
      }
      const room = await db.doc(`dmRooms/${target.roomId}`).get();
      return room.exists && room.get('workspaceId') === target.workspaceId
        && Array.isArray(room.get('participantIds')) && room.get('participantIds').includes(uid);
    },
    async canAccessWorkspace(uid: string, workspaceId: string) {
      return (await db.doc(`workspaces/${workspaceId}/members/${uid}`).get()).exists;
    },
    async getRoomReads(uid: string, target: RoomTarget): Promise<RoomReadMarker[]> {
      if (!await this.canAccessRoom(uid, target)) return [];
      const snapshot = await db.collection(`roomReads/${target.workspaceId}/${target.kind}/${target.roomId}/users`).get();
      return snapshot.docs.flatMap((item) => {
        const createdAt = item.get('messageCreatedAt');
        const messageId = item.get('messageId');
        return createdAt instanceof Timestamp && typeof messageId === 'string'
          ? [{ userId: item.id, messageId, messageCreatedAt: createdAt.toDate().toISOString() }] : [];
      });
    },
    async canMessageRoom(uid: string, target: RoomTarget) {
      if (target.kind === 'channel') return true;
      const room = await db.doc(`dmRooms/${target.roomId}`).get();
      const others = room.get('participantIds');
      if (!room.exists || room.get('workspaceId') !== target.workspaceId || !Array.isArray(others) || !others.includes(uid)) return false;
      if (others.length === 1) return true;
      if (others.length !== 2) return false;
      const otherId = others.find((id: string) => id !== uid);
      const [mine, theirs] = await Promise.all([
        db.doc(`userBlocks/${uid}/blocked/${otherId}`).get(),
        db.doc(`userBlocks/${otherId}/blocked/${uid}`).get(),
      ]);
      return !mine.exists && !theirs.exists;
    },
    async markRoomRead(uid: string, target: RoomTarget, messageId: string) {
      const memberRef = db.doc(`workspaces/${target.workspaceId}/members/${uid}`);
      const roomRef = db.doc(`${target.kind === 'channel' ? 'channels' : 'dmRooms'}/${target.roomId}`);
      const messageRef = db.doc(`messages/${messageId}`);
      const markerRef = db.doc(`roomReads/${target.workspaceId}/${target.kind}/${target.roomId}/users/${uid}`);
      return db.runTransaction(async (transaction) => {
        const [member, room, message, previous] = await Promise.all([
          transaction.get(memberRef), transaction.get(roomRef), transaction.get(messageRef), transaction.get(markerRef),
        ]);
        if (!member.exists || !room.exists || room.get('workspaceId') !== target.workspaceId
          || (target.kind === 'dm' && (!Array.isArray(room.get('participantIds')) || !room.get('participantIds').includes(uid)))
          || !message.exists || message.get('workspaceId') !== target.workspaceId || message.get('sourceType') !== target.kind
          || message.get(target.kind === 'channel' ? 'channelId' : 'dmRoomId') !== target.roomId) return false;
        const createdAt = message.get('createdAt');
        if (!(createdAt instanceof Timestamp)) return false;
        const priorAt = previous.get('messageCreatedAt');
        const priorId = previous.get('messageId');
        const priorIsNewer = priorAt instanceof Timestamp && (priorAt.seconds > createdAt.seconds
          || priorAt.seconds === createdAt.seconds && (priorAt.nanoseconds > createdAt.nanoseconds
            || priorAt.nanoseconds === createdAt.nanoseconds && typeof priorId === 'string' && priorId >= messageId));
        if (!priorIsNewer) transaction.set(markerRef, {
          workspaceId: target.workspaceId, kind: target.kind, roomId: target.roomId,
          userId: uid, messageId, messageCreatedAt: createdAt, markedAt: Timestamp.now(),
        });
        return true;
      });
    },
    async saveMessage(uid: string, message: SendMessageRequest): Promise<SaveMessageResult> {
      const messageId = createHash('sha256').update(`${uid.length}:${uid}:${message.clientMessageId}`).digest('hex');
      const messageRef = db.doc(`messages/${messageId}`);
      const memberRef = db.doc(`workspaces/${message.workspaceId}/members/${uid}`);
      const roomRef = db.doc(`${message.kind === 'channel' ? 'channels' : 'dmRooms'}/${message.roomId}`);
      const quotaRef = db.doc(`chatRateLimits/${uid}`);
      const windowKey = Math.floor(Date.now() / minuteMs) * minuteMs;
      const workspaceQuotaRef = db.doc(`chatWorkspaceRateLimits/${createHash('sha256').update(message.workspaceId).digest('hex')}_${windowKey}`);
      const globalQuotaRef = db.doc(`chatGlobalRateLimits/${windowKey}`);

      return db.runTransaction(async (transaction): Promise<SaveMessageResult> => {
        const member = await transaction.get(memberRef);
        const room = await transaction.get(roomRef);
        const existing = await transaction.get(messageRef);
        if (!member.exists || !room.exists || room.get('workspaceId') !== message.workspaceId
          || (message.kind === 'dm' && (!Array.isArray(room.get('participantIds')) || !room.get('participantIds').includes(uid)))) {
          return { status: 'forbidden' };
        }

        if (existing.exists) {
          const sameRequest = existing.get('workspaceId') === message.workspaceId
            && existing.get('sourceType') === message.kind
            && existing.get(message.kind === 'channel' ? 'channelId' : 'dmRoomId') === message.roomId
            && existing.get('senderId') === uid
            && existing.get('clientMessageId') === message.clientMessageId
            && existing.get('content') === message.content;
          if (!sameRequest) return { status: 'conflict' };
          const createdAt = existing.get('createdAt');
          if (!(createdAt instanceof Timestamp)) throw new Error('저장된 메시지의 생성 시각이 없습니다.');
          return { status: 'duplicate', message: { ...message, messageId, senderId: uid, createdAt: createdAt.toDate().toISOString() } };
        }

        if (message.kind === 'dm') {
          const participants = room.get('participantIds') as string[];
          if (participants.length === 2) {
            const otherId = participants.find((id) => id !== uid);
            const [mine, theirs] = await Promise.all([
              transaction.get(db.doc(`userBlocks/${uid}/blocked/${otherId}`)),
              transaction.get(db.doc(`userBlocks/${otherId}/blocked/${uid}`)),
            ]);
            if (mine.exists || theirs.exists) return { status: 'blocked' };
          }
        }

        const now = Date.now();
        const windowStart = windowKey;
        const [quota, workspaceQuota, globalQuota] = await Promise.all([
          transaction.get(quotaRef), transaction.get(workspaceQuotaRef), transaction.get(globalQuotaRef),
        ]);
        const count = quota.get('windowStart') === windowStart ? quota.get('count') : 0;
        const workspaceCount = workspaceQuota.get('windowStart') === windowStart ? workspaceQuota.get('count') : 0;
        const globalCount = globalQuota.get('windowStart') === windowStart ? globalQuota.get('count') : 0;
        if ([count, workspaceCount, globalCount].some((value) => typeof value !== 'number' || !Number.isInteger(value) || value < 0)) throw new Error('메시지 전송 한도를 확인할 수 없습니다.');
        if (count >= messagesPerMinute || workspaceCount >= messagesPerWorkspaceMinute || globalCount >= messagesPerGlobalMinute) return { status: 'rate_limited', retryAfterMs: windowStart + minuteMs - now };

        const createdAt = Timestamp.now();
        transaction.set(quotaRef, { windowStart, count: count + 1 });
        transaction.set(workspaceQuotaRef, { windowStart, count: workspaceCount + 1, workspaceId: message.workspaceId });
        transaction.set(globalQuotaRef, { windowStart, count: globalCount + 1 });
        transaction.create(messageRef, {
          workspaceId: message.workspaceId,
          sourceType: message.kind,
          ...(message.kind === 'channel' ? { channelId: message.roomId } : { dmRoomId: message.roomId }),
          senderId: uid,
          clientMessageId: message.clientMessageId,
          content: message.content,
          createdAt,
        });
        return { status: 'created', message: { ...message, messageId, senderId: uid, createdAt: createdAt.toDate().toISOString() } };
      });
    },
    async close() {
      await deleteApp(app);
    },
  };
}

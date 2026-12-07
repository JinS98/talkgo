import { createHash } from 'node:crypto';
import { getMessaging } from 'firebase-admin/messaging';
import { type Firestore, FieldValue } from 'firebase-admin/firestore';
import { HttpsError } from 'firebase-functions/v2/https';
import { assertRuntimeFeature } from './runtimeControls.js';

const idPattern = /^[A-Za-z0-9_-]{1,128}$/;
const tokenHash = (token: string) => createHash('sha256').update(token).digest('hex');

export async function updatePushSettings(db: Firestore, userId: string, value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HttpsError('invalid-argument', '알림 설정을 확인해 주세요.');
  const input = value as Record<string, unknown>;
  if (Object.keys(input).some((key) => !['workspaceId', 'taskPushEnabled', 'meetupPushEnabled'].includes(key))
    || typeof input.workspaceId !== 'string' || !idPattern.test(input.workspaceId)
    || typeof input.taskPushEnabled !== 'boolean' || typeof input.meetupPushEnabled !== 'boolean') throw new HttpsError('invalid-argument', '알림 설정을 확인해 주세요.');
  const member = await db.doc(`workspaces/${input.workspaceId}/members/${userId}`).get();
  if (!member.exists) throw new HttpsError('permission-denied', '현재 워크스페이스 멤버만 알림을 설정할 수 있습니다.');
  await db.doc(`notificationPreferences/${userId}`).set({
    taskPushEnabled: input.taskPushEnabled, meetupPushEnabled: input.meetupPushEnabled, updatedAt: FieldValue.serverTimestamp(),
  }, { merge: true });
  return { saved: true };
}

export async function registerPushToken(db: Firestore, userId: string, value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HttpsError('invalid-argument', '푸시 구독을 확인해 주세요.');
  const input = value as Record<string, unknown>;
  if (Object.keys(input).length !== 2 || typeof input.workspaceId !== 'string' || !idPattern.test(input.workspaceId)
    || typeof input.token !== 'string' || input.token.length < 40 || input.token.length > 4096) throw new HttpsError('invalid-argument', '푸시 구독을 확인해 주세요.');
  const member = await db.doc(`workspaces/${input.workspaceId}/members/${userId}`).get();
  if (!member.exists) throw new HttpsError('permission-denied', '현재 워크스페이스 멤버만 푸시를 구독할 수 있습니다.');
  const ref = db.doc(`pushSubscriptions/${userId}/tokens/${tokenHash(input.token)}`);
  await ref.set({ token: input.token, workspaceId: input.workspaceId, updatedAt: FieldValue.serverTimestamp() });
  return { registered: true };
}

export async function removePushToken(db: Firestore, userId: string, value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HttpsError('invalid-argument', '푸시 구독을 확인해 주세요.');
  const input = value as Record<string, unknown>;
  if (Object.keys(input).length !== 1 || typeof input.token !== 'string' || input.token.length < 40 || input.token.length > 4096) throw new HttpsError('invalid-argument', '푸시 구독을 확인해 주세요.');
  await db.doc(`pushSubscriptions/${userId}/tokens/${tokenHash(input.token)}`).delete();
  return { removed: true };
}

export async function sendPushForNotice(db: Firestore, notificationId: string, data: Record<string, unknown>) {
  try { await assertRuntimeFeature(db, 'pushNotifications'); } catch { return 'skipped'; }
  const recipientId = data.recipientId;
  const type = data.type;
  if (typeof recipientId !== 'string' || typeof type !== 'string') return 'skipped';
  const preference = await db.doc(`notificationPreferences/${recipientId}`).get();
  const isMeetup = type.startsWith('MEETUP_');
  if ((isMeetup && preference.get('meetupPushEnabled') === false) || (!isMeetup && preference.get('taskPushEnabled') === false)) return 'skipped';
  const tokens = await db.collection(`pushSubscriptions/${recipientId}/tokens`).limit(20).get();
  if (tokens.empty) return 'skipped';
  const result = await getMessaging().sendEachForMulticast({
    tokens: tokens.docs.map((doc) => String(doc.get('token'))),
    notification: { title: String(data.title || 'Talkgo 알림'), body: String(data.body || '새 알림이 도착했습니다.') },
    data: { notificationId, workspaceId: String(data.workspaceId || ''), type },
    webpush: { fcmOptions: { link: '/' } },
  });
  const invalid = tokens.docs.filter((_, index) => {
    const code = result.responses[index]?.error?.code;
    return code === 'messaging/registration-token-not-registered' || code === 'messaging/invalid-registration-token';
  });
  if (invalid.length) await Promise.all(invalid.map((doc) => doc.ref.delete()));
  if (result.failureCount === result.responses.length && result.failureCount > 0) throw new Error(`푸시 전송 실패: ${result.failureCount}`);
  return result.successCount ? 'sent' : 'failed';
}

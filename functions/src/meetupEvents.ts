import { type Firestore, Timestamp } from 'firebase-admin/firestore';
import type { MeetupEventRecord, MeetupEventWithAttendance, MeetupOccurrenceAttendance } from '@talkgo/contracts/meetup';
import { HttpsError } from 'firebase-functions/v2/https';
import { requireMeetupWorkspace } from './workspaceType.js';

const idPattern = /^[A-Za-z0-9_-]{1,128}$/;

function parseEventRequest(value: unknown): { workspaceId: string; eventId?: string; attendance?: MeetupOccurrenceAttendance } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HttpsError('invalid-argument', '모임 일정을 확인해 주세요.');
  const input = value as Record<string, unknown>;
  const allowed = 'attendance' in input ? ['workspaceId', 'eventId', 'attendance'] : ['workspaceId'];
  if (Object.keys(input).some((key) => !allowed.includes(key))
    || typeof input.workspaceId !== 'string' || !idPattern.test(input.workspaceId)
    || allowed.includes('eventId') && (typeof input.eventId !== 'string' || !idPattern.test(input.eventId as string))
    || allowed.includes('attendance') && !['ATTENDING', 'NOT_ATTENDING'].includes(String(input.attendance))) {
    throw new HttpsError('invalid-argument', '모임 일정 또는 참석 응답을 확인해 주세요.');
  }
  return {
    workspaceId: input.workspaceId,
    ...(typeof input.eventId === 'string' ? { eventId: input.eventId } : {}),
    ...(input.attendance === 'ATTENDING' || input.attendance === 'NOT_ATTENDING' ? { attendance: input.attendance } : {}),
  };
}

export async function listMeetupEvents(db: Firestore, requesterId: string, value: unknown): Promise<{ events: MeetupEventWithAttendance<Timestamp>[] }> {
  const input = parseEventRequest(value);
  const workspace = await db.doc(`workspaces/${input.workspaceId}`).get();
  requireMeetupWorkspace(workspace);
  if (!(await db.doc(`workspaces/${input.workspaceId}/members/${requesterId}`).get()).exists) {
    throw new HttpsError('permission-denied', '모임 공간 멤버만 일정을 조회할 수 있습니다.');
  }
  const snapshots = await db.collection('meetupEvents').where('workspaceId', '==', input.workspaceId).limit(500).get();
  const events = await Promise.all(snapshots.docs
    .filter((event) => event.get('participantIds')?.includes(requesterId))
    .map(async (event) => {
      const response = await event.ref.collection('attendance').doc(requesterId).get();
      const attendance = response.get('choice');
      return {
        ...event.data() as MeetupEventRecord<Timestamp>, id: event.id,
        myAttendance: attendance === 'ATTENDING' || attendance === 'NOT_ATTENDING' ? attendance : null,
      };
    }));
  events.sort((left, right) => left.startsAt.toMillis() - right.startsAt.toMillis());
  return { events };
}

export async function respondMeetupEvent(db: Firestore, requesterId: string, value: unknown): Promise<{ eventId: string; attendance: MeetupOccurrenceAttendance }> {
  const input = parseEventRequest(value);
  if (!input.eventId || !input.attendance) throw new HttpsError('invalid-argument', '회차와 참석 여부를 입력해 주세요.');
  const workspaceRef = db.doc(`workspaces/${input.workspaceId}`);
  const memberRef = db.doc(`workspaces/${input.workspaceId}/members/${requesterId}`);
  const eventRef = db.doc(`meetupEvents/${input.eventId}`);
  const responseRef = eventRef.collection('attendance').doc(requesterId);
  await db.runTransaction(async (transaction) => {
    const [workspace, member, event] = await Promise.all([transaction.get(workspaceRef), transaction.get(memberRef), transaction.get(eventRef)]);
    requireMeetupWorkspace(workspace);
    if (!member.exists) throw new HttpsError('permission-denied', '모임 공간 멤버만 참석 여부를 응답할 수 있습니다.');
    if (!event.exists || event.get('workspaceId') !== input.workspaceId) throw new HttpsError('not-found', '모임 회차를 찾을 수 없습니다.');
    const record = event.data() as MeetupEventRecord<Timestamp>;
    if (!record.participantIds.includes(requesterId)) throw new HttpsError('permission-denied', '이 회차의 참석 대상만 응답할 수 있습니다.');
    if (record.status !== 'CONFIRMED') throw new HttpsError('failed-precondition', '취소된 회차에는 응답할 수 없습니다.');
    transaction.set(responseRef, { choice: input.attendance, responderId: requesterId, updatedAt: Timestamp.now() });
  });
  return { eventId: input.eventId, attendance: input.attendance };
}

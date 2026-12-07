import { type Firestore, type Transaction, Timestamp } from 'firebase-admin/firestore';
import type { CreateMeetupProposalRequest, MeetupProposalRecord } from '@talkgo/contracts/meetup';
import { HttpsError } from 'firebase-functions/v2/https';
import { requireMeetupWorkspace } from './workspaceType.js';

const idPattern = /^[A-Za-z0-9_-]{1,128}$/;
const isoPattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const maxAttendees = 50;
const maxProposalDays = 30;

function parseIso(value: unknown, label: string): number {
  if (typeof value !== 'string' || !isoPattern.test(value)) throw new HttpsError('invalid-argument', `${label} 날짜와 시간을 확인해 주세요.`);
  const millis = Date.parse(value);
  if (!Number.isFinite(millis) || new Date(millis).toISOString() !== value) throw new HttpsError('invalid-argument', `${label} 날짜와 시간을 확인해 주세요.`);
  return millis;
}

function validateTimeZone(value: unknown): string {
  if (typeof value !== 'string' || value.length > 80) throw new HttpsError('invalid-argument', '시간대를 확인해 주세요.');
  try { new Intl.DateTimeFormat('en-US', { timeZone: value }).format(); }
  catch { throw new HttpsError('invalid-argument', '지원하지 않는 시간대입니다.'); }
  return value;
}

function optionalText(value: unknown, label: string, max: number): string | null {
  if (value === null) return null;
  if (typeof value !== 'string' || value.trim().length > max) throw new HttpsError('invalid-argument', `${label}은(는) ${max}자 이내로 입력해 주세요.`);
  const text = value.trim();
  return text || null;
}

function validateRequest(value: unknown): CreateMeetupProposalRequest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HttpsError('invalid-argument', '모임 제안 정보를 확인해 주세요.');
  const data = value as Record<string, unknown>;
  const allowed = ['workspaceId', 'title', 'attendeeIds', 'startsAt', 'endsAt', 'timeZone', 'location', 'description', 'responseDeadlineAt', 'sourceMessageId'];
  const required = allowed.filter((key) => key !== 'sourceMessageId');
  if (Object.keys(data).some((key) => !allowed.includes(key)) || required.some((key) => !(key in data))
    || typeof data.workspaceId !== 'string' || !idPattern.test(data.workspaceId)) throw new HttpsError('invalid-argument', '모임 제안 필드와 공간을 확인해 주세요.');
  if (typeof data.title !== 'string' || data.title.trim().length < 2 || data.title.trim().length > 120) throw new HttpsError('invalid-argument', '제목은 2~120자로 입력해 주세요.');
  if (!Array.isArray(data.attendeeIds) || data.attendeeIds.length < 1 || data.attendeeIds.length > maxAttendees
    || data.attendeeIds.some((uid) => typeof uid !== 'string' || !idPattern.test(uid)) || new Set(data.attendeeIds).size !== data.attendeeIds.length) {
    throw new HttpsError('invalid-argument', `참석 대상은 중복 없이 1~${maxAttendees}명 선택해 주세요.`);
  }
  if ((data.startsAt === null) !== (data.endsAt === null)) throw new HttpsError('invalid-argument', '시작과 종료 시각은 함께 입력하거나 미정으로 두어야 합니다.');
  if (data.startsAt !== null && (typeof data.startsAt !== 'string' || typeof data.endsAt !== 'string')) throw new HttpsError('invalid-argument', '시작과 종료 시각을 확인해 주세요.');
  if (data.sourceMessageId !== undefined && data.sourceMessageId !== null && (typeof data.sourceMessageId !== 'string' || !idPattern.test(data.sourceMessageId))) {
    throw new HttpsError('invalid-argument', '원본 메시지 ID를 확인해 주세요.');
  }
  const title = data.title.trim();
  const location = optionalText(data.location, '장소', 240);
  const description = optionalText(data.description, '설명', 2000);
  const timeZone = validateTimeZone(data.timeZone);
  return {
    workspaceId: data.workspaceId,
    title,
    attendeeIds: data.attendeeIds as string[],
    startsAt: data.startsAt as string | null,
    endsAt: data.endsAt as string | null,
    timeZone,
    location,
    description,
    responseDeadlineAt: data.responseDeadlineAt as string,
    ...(typeof data.sourceMessageId === 'string' ? { sourceMessageId: data.sourceMessageId } : {}),
  };
}

async function assertSourceAccess(transaction: Transaction, db: Firestore, workspaceId: string, requesterId: string, sourceMessageId: string): Promise<void> {
  const message = await transaction.get(db.doc(`messages/${sourceMessageId}`));
  if (!message.exists || message.get('workspaceId') !== workspaceId) throw new HttpsError('permission-denied', '원본 메시지에 접근할 수 없습니다.');
  const kind = message.get('sourceType');
  const roomId = kind === 'channel' ? message.get('channelId') : kind === 'dm' ? message.get('dmRoomId') : null;
  if ((kind !== 'channel' && kind !== 'dm') || typeof roomId !== 'string' || !idPattern.test(roomId)) throw new HttpsError('failed-precondition', '원본 대화방을 확인할 수 없습니다.');
  const room = await transaction.get(db.doc(`${kind === 'channel' ? 'channels' : 'dmRooms'}/${roomId}`));
  if (!room.exists || room.get('workspaceId') !== workspaceId || kind === 'dm'
    && (!Array.isArray(room.get('participantIds')) || !room.get('participantIds').includes(requesterId))) {
    throw new HttpsError('permission-denied', '원본 대화방에 접근할 수 없습니다.');
  }
}

export async function createMeetupProposal(db: Firestore, creatorId: string, value: unknown): Promise<{ proposalId: string }> {
  const input = validateRequest(value);
  const nowMs = Date.now();
  const deadline = parseIso(input.responseDeadlineAt, '응답 기한');
  if (deadline <= nowMs || deadline > nowMs + maxProposalDays * 86_400_000) throw new HttpsError('invalid-argument', '응답 기한은 지금부터 30일 이내로 정해 주세요.');
  const starts = input.startsAt === null ? null : parseIso(input.startsAt, '시작');
  const ends = input.endsAt === null ? null : parseIso(input.endsAt, '종료');
  if (starts !== null && ends !== null && (starts <= nowMs || ends <= starts || ends - starts > 24 * 60 * 60 * 1000)) {
    throw new HttpsError('invalid-argument', '미래의 시작 시각과 24시간 이내 종료 시각을 확인해 주세요.');
  }

  const attendeeIds = [...new Set([...input.attendeeIds, creatorId])];
  if (attendeeIds.length > maxAttendees) throw new HttpsError('invalid-argument', `제안자를 포함해 참석 대상은 최대 ${maxAttendees}명입니다.`);
  const workspaceRef = db.doc(`workspaces/${input.workspaceId}`);
  const proposalRef = db.collection('meetupProposals').doc();
  await db.runTransaction(async (transaction) => {
    const workspace = await transaction.get(workspaceRef);
    requireMeetupWorkspace(workspace);
    const attendeeRefs = attendeeIds.map((uid) => db.doc(`workspaces/${input.workspaceId}/members/${uid}`));
    const attendees = await Promise.all(attendeeRefs.map((ref) => transaction.get(ref)));
    if (attendees.some((member) => !member.exists)) throw new HttpsError('permission-denied', '참석 대상은 모두 이 모임 공간의 멤버여야 합니다.');
    if (input.sourceMessageId) await assertSourceAccess(transaction, db, input.workspaceId, creatorId, input.sourceMessageId);
    if (!attendeeIds.includes(creatorId)) throw new HttpsError('failed-precondition', '제안자는 참석 대상에 포함되어야 합니다.');
    const now = Timestamp.now();
    const proposal: MeetupProposalRecord<Timestamp> = {
      workspaceId: input.workspaceId,
      createdById: creatorId,
      eligibleMemberIds: attendeeIds,
      title: input.title,
      startsAt: starts === null ? null : Timestamp.fromMillis(starts),
      endsAt: ends === null ? null : Timestamp.fromMillis(ends),
      timeZone: input.timeZone,
      location: input.location,
      description: input.description,
      responseDeadlineAt: Timestamp.fromMillis(deadline),
      ...(input.sourceMessageId ? { sourceMessageId: input.sourceMessageId } : {}),
      status: 'OPEN',
      version: 1,
      voteCounts: { yes: 0, changeRequest: 0, decline: 0 },
      createdAt: now,
      updatedAt: now,
    };
    transaction.create(proposalRef, proposal);
  });
  return { proposalId: proposalRef.id };
}

export async function listMeetupProposals(db: Firestore, requesterId: string, value: unknown): Promise<{ proposals: (MeetupProposalRecord<Timestamp> & { id: string })[] }> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== 1
    || typeof (value as Record<string, unknown>).workspaceId !== 'string' || !idPattern.test((value as Record<string, unknown>).workspaceId as string)) {
    throw new HttpsError('invalid-argument', '모임 공간을 확인해 주세요.');
  }
  const workspaceId = (value as { workspaceId: string }).workspaceId;
  const workspace = await db.doc(`workspaces/${workspaceId}`).get();
  requireMeetupWorkspace(workspace);
  if (!(await db.doc(`workspaces/${workspaceId}/members/${requesterId}`).get()).exists) throw new HttpsError('permission-denied', '모임 공간 멤버만 제안을 조회할 수 있습니다.');
  const result = await db.collection('meetupProposals').where('workspaceId', '==', workspaceId)
    .where('eligibleMemberIds', 'array-contains', requesterId).orderBy('updatedAt', 'desc').limit(50).get();
  return { proposals: result.docs.map((item) => ({ ...item.data() as MeetupProposalRecord<Timestamp>, id: item.id })) };
}

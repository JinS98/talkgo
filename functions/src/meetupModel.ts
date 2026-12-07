import { type Firestore, type Transaction, Timestamp } from 'firebase-admin/firestore';
import type { CancelMeetupProposalRequest, CreateMeetupProposalRequest, MeetupProposalHistoryRecord, MeetupProposalRecord, MeetupRecurrenceRequest, MeetupRecurrenceRule, MeetupSeriesRecord, MeetupVoteChoice, MeetupVoteRecord, UpdateMeetupProposalRequest } from '@talkgo/contracts/meetup';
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
  const allowed = ['workspaceId', 'title', 'attendeeIds', 'startsAt', 'endsAt', 'timeZone', 'location', 'description', 'responseDeadlineAt', 'recurrence', 'sourceMessageId'];
  const required = allowed.filter((key) => key !== 'sourceMessageId' && key !== 'recurrence');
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
    ...(data.recurrence === undefined ? {} : { recurrence: data.recurrence as MeetupRecurrenceRequest | null }),
    ...(typeof data.sourceMessageId === 'string' ? { sourceMessageId: data.sourceMessageId } : {}),
  };
}

function validateRecurrence(value: unknown, startsAt: number | null, timeZone: string): MeetupRecurrenceRule<Timestamp> | null {
  if (value === undefined || value === null) return null;
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HttpsError('invalid-argument', '반복 규칙을 확인해 주세요.');
  const rule = value as Record<string, unknown>;
  const allowed = ['frequency', 'weekdays', 'until', 'count', 'skipHolidays'];
  if (Object.keys(rule).some((key) => !allowed.includes(key)) || allowed.some((key) => !(key in rule))
    || !['WEEKLY', 'BIWEEKLY', 'MONTHLY'].includes(String(rule.frequency))
    || !Array.isArray(rule.weekdays) || rule.weekdays.length < 1 || rule.weekdays.length > 7
    || rule.weekdays.some((day) => !Number.isInteger(day) || (day as number) < 0 || (day as number) > 6)
    || new Set(rule.weekdays).size !== rule.weekdays.length || typeof rule.skipHolidays !== 'boolean') {
    throw new HttpsError('invalid-argument', '반복 주기, 요일과 공휴일 옵션을 확인해 주세요.');
  }
  if ((rule.until === null) === (rule.count === null)) throw new HttpsError('invalid-argument', '반복 종료일 또는 반복 횟수 중 하나만 선택해 주세요.');
  if (startsAt === null) throw new HttpsError('invalid-argument', '반복 모임은 첫 일정의 날짜와 시간이 필요합니다.');
  const weekday = new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short' }).format(new Date(startsAt));
  const startWeekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(weekday);
  if (!(rule.weekdays as number[]).includes(startWeekday)) throw new HttpsError('invalid-argument', '반복 요일에 첫 일정의 요일을 포함해 주세요.');
  let until: Timestamp | null = null;
  let count: number | null = null;
  if (rule.until !== null) {
    const untilMs = parseIso(rule.until, '반복 종료일');
    if (untilMs < startsAt || untilMs > startsAt + 365 * 86_400_000) throw new HttpsError('invalid-argument', '반복 종료일은 첫 일정부터 1년 이내로 설정해 주세요.');
    until = Timestamp.fromMillis(untilMs);
  } else {
    if (!Number.isSafeInteger(rule.count) || (rule.count as number) < 1 || (rule.count as number) > 100) throw new HttpsError('invalid-argument', '반복 횟수는 1~100회로 설정해 주세요.');
    count = rule.count as number;
  }
  return { frequency: rule.frequency as MeetupRecurrenceRule<Timestamp>['frequency'], weekdays: [...rule.weekdays as number[]].sort(), until, count, skipHolidays: rule.skipHolidays };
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
  const recurrence = validateRecurrence(input.recurrence, starts, input.timeZone);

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
      recurrence,
      ...(input.sourceMessageId ? { sourceMessageId: input.sourceMessageId } : {}),
      status: 'OPEN',
      version: 1,
      voteCounts: { yes: 0, changeRequest: 0, decline: 0 },
      externalVoteLinkCount: 0,
      createdAt: now,
      updatedAt: now,
    };
    transaction.create(proposalRef, proposal);
  });
  return { proposalId: proposalRef.id };
}

export async function listMeetupProposals(db: Firestore, requesterId: string, value: unknown): Promise<{ proposals: (MeetupProposalRecord<Timestamp> & { id: string; myVote: MeetupVoteChoice | null; history: MeetupProposalHistoryRecord<Timestamp>[] })[] }> {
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
  const proposals = await Promise.all(result.docs.map(async (item) => {
    const proposal = item.data() as MeetupProposalRecord<Timestamp>;
    const [vote, history] = await Promise.all([
      item.ref.collection('votes').doc(`${proposal.version}_${requesterId}`).get(),
      item.ref.collection('history').orderBy('createdAt', 'desc').limit(5).get(),
    ]);
    const choice = vote.get('choice');
    return {
      ...proposal,
      id: item.id,
      myVote: choice === 'YES' || choice === 'CHANGE_REQUEST' || choice === 'DECLINE' ? choice : null,
      history: history.docs.map((entry) => ({ ...entry.data() as Omit<MeetupProposalHistoryRecord<Timestamp>, 'id'>, id: entry.id })),
    };
  }));
  return { proposals };
}

export async function respondMeetupProposal(db: Firestore, requesterId: string, value: unknown): Promise<{
  proposalId: string; status: 'OPEN' | 'CONFIRMED' | 'EXPIRED'; confirmed: boolean; scheduleRequired: boolean;
  voteCounts: { yes: number; changeRequest: number; decline: number };
}> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HttpsError('invalid-argument', '투표 정보를 확인해 주세요.');
  const input = value as Record<string, unknown>;
  const allowed = ['workspaceId', 'proposalId', 'proposalVersion', 'choice', 'reason'];
  if (Object.keys(input).some((key) => !allowed.includes(key))
    || typeof input.workspaceId !== 'string' || !idPattern.test(input.workspaceId)
    || typeof input.proposalId !== 'string' || !idPattern.test(input.proposalId)
    || !Number.isSafeInteger(input.proposalVersion) || (input.proposalVersion as number) < 1
    || !['YES', 'CHANGE_REQUEST', 'DECLINE'].includes(String(input.choice))) {
    throw new HttpsError('invalid-argument', '투표 정보를 확인해 주세요.');
  }
  const choice = input.choice as MeetupVoteChoice;
  const reason = input.reason === undefined ? undefined : optionalText(input.reason, '변경 요청 사유', 500) ?? undefined;
  const proposalRef = db.doc(`meetupProposals/${input.proposalId}`);
  const workspaceRef = db.doc(`workspaces/${input.workspaceId}`);
  const memberRef = db.doc(`workspaces/${input.workspaceId}/members/${requesterId}`);
  const now = Timestamp.now();

  return db.runTransaction(async (transaction) => {
    const [workspace, member, snapshot] = await Promise.all([
      transaction.get(workspaceRef), transaction.get(memberRef), transaction.get(proposalRef),
    ]);
    requireMeetupWorkspace(workspace);
    if (!member.exists) throw new HttpsError('permission-denied', '모임 공간 멤버만 투표할 수 있습니다.');
    if (!snapshot.exists || snapshot.get('workspaceId') !== input.workspaceId) throw new HttpsError('not-found', '모임 제안을 찾을 수 없습니다.');
    const proposal = snapshot.data() as MeetupProposalRecord<Timestamp>;
    if (!proposal.eligibleMemberIds.includes(requesterId)) throw new HttpsError('permission-denied', '이 제안의 참석 대상만 투표할 수 있습니다.');
    if (proposal.version !== input.proposalVersion) throw new HttpsError('failed-precondition', '제안 내용이 변경되었습니다. 새로고침한 뒤 다시 확인해 주세요.');
    if (proposal.status === 'CONFIRMED') throw new HttpsError('failed-precondition', '이미 확정된 모임입니다.');
    if (proposal.status !== 'OPEN') throw new HttpsError('failed-precondition', '현재 응답할 수 없는 제안입니다.');

    const voteRef = proposalRef.collection('votes').doc(`${proposal.version}_${requesterId}`);
    const voteSnapshot = await transaction.get(voteRef);
    const eventRef = db.doc(`meetupEvents/p_${input.proposalId}`);
    const eventSnapshot = await transaction.get(eventRef);
    const seriesId = proposal.recurrence ? `s_${input.proposalId}` : null;
    const seriesRef = seriesId ? db.doc(`meetupSeries/${seriesId}`) : null;
    const seriesSnapshot = seriesRef ? await transaction.get(seriesRef) : null;
    if (proposal.responseDeadlineAt.toMillis() <= now.toMillis()) {
      const historyRef = proposalRef.collection('history').doc();
      transaction.update(proposalRef, { status: 'EXPIRED', updatedAt: now });
      transaction.create(historyRef, { action: 'EXPIRED', actorId: requesterId, fromVersion: proposal.version, toVersion: proposal.version, changedFields: [], createdAt: now });
      return { proposalId: String(input.proposalId), status: 'EXPIRED', confirmed: false, scheduleRequired: false, voteCounts: proposal.voteCounts };
    }

    const counts = { ...proposal.voteCounts };
    const oldChoice = voteSnapshot.get('choice');
    if (oldChoice === 'YES' || oldChoice === 'CHANGE_REQUEST' || oldChoice === 'DECLINE') counts[oldChoice === 'YES' ? 'yes' : oldChoice === 'CHANGE_REQUEST' ? 'changeRequest' : 'decline'] = Math.max(0, counts[oldChoice === 'YES' ? 'yes' : oldChoice === 'CHANGE_REQUEST' ? 'changeRequest' : 'decline'] - 1);
    counts[choice === 'YES' ? 'yes' : choice === 'CHANGE_REQUEST' ? 'changeRequest' : 'decline'] += 1;
    const updatedVote: MeetupVoteRecord<Timestamp> = { proposalVersion: proposal.version, voterId: requesterId, choice, respondedAt: now, ...(reason ? { reason } : {}) };
    const unanimous = counts.yes === proposal.eligibleMemberIds.length;
    const hasSchedule = proposal.startsAt instanceof Timestamp && proposal.endsAt instanceof Timestamp;
    const confirmed = unanimous && hasSchedule;
    const scheduleRequired = unanimous && !hasSchedule;

    transaction.set(voteRef, updatedVote);
    transaction.update(proposalRef, {
      voteCounts: counts,
      status: confirmed ? 'CONFIRMED' : 'OPEN',
      updatedAt: now,
    });
    if (confirmed && !eventSnapshot.exists) {
      transaction.create(eventRef, {
        workspaceId: proposal.workspaceId,
        proposalId: proposalRef.id,
        proposalVersion: proposal.version,
        participantIds: proposal.eligibleMemberIds,
        title: proposal.title,
        startsAt: proposal.startsAt,
        endsAt: proposal.endsAt,
        timeZone: proposal.timeZone,
        location: proposal.location,
        ...(seriesId ? { seriesId, occurrenceNumber: 1 } : {}),
        status: 'CONFIRMED',
        createdAt: now,
        updatedAt: now,
      });
    }
    if (confirmed && seriesId && seriesRef && !seriesSnapshot?.exists && proposal.recurrence && proposal.startsAt instanceof Timestamp && proposal.endsAt instanceof Timestamp) {
      const series: MeetupSeriesRecord<Timestamp> = {
        workspaceId: proposal.workspaceId,
        proposalId: proposalRef.id,
        participantIds: proposal.eligibleMemberIds,
        title: proposal.title,
        location: proposal.location,
        startsAt: proposal.startsAt,
        endsAt: proposal.endsAt,
        timeZone: proposal.timeZone,
        recurrence: proposal.recurrence,
        generatedThrough: 1,
        revision: 1,
        status: 'ACTIVE',
        createdAt: now,
        updatedAt: now,
      };
      transaction.create(seriesRef, series);
    }
    return { proposalId: String(input.proposalId), status: confirmed ? 'CONFIRMED' : 'OPEN', confirmed, scheduleRequired, voteCounts: counts };
  });
}

export async function updateMeetupProposal(db: Firestore, requesterId: string, value: unknown): Promise<{ proposalId: string; version: number; changed: boolean; status: 'OPEN' | 'EXPIRED' }> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HttpsError('invalid-argument', '수정할 제안 정보를 확인해 주세요.');
  const input = value as Record<string, unknown>;
  const allowed = ['workspaceId', 'proposalId', 'title', 'attendeeIds', 'startsAt', 'endsAt', 'timeZone', 'location', 'description', 'responseDeadlineAt', 'recurrence'];
  const required = allowed.filter((key) => key !== 'recurrence');
  if (Object.keys(input).some((key) => !allowed.includes(key)) || required.some((key) => !(key in input))
    || typeof input.workspaceId !== 'string' || !idPattern.test(input.workspaceId)
    || typeof input.proposalId !== 'string' || !idPattern.test(input.proposalId)) throw new HttpsError('invalid-argument', '수정할 제안 정보를 확인해 주세요.');
  const next = validateRequest({
    workspaceId: input.workspaceId, title: input.title, attendeeIds: input.attendeeIds,
    startsAt: input.startsAt, endsAt: input.endsAt, timeZone: input.timeZone,
    location: input.location, description: input.description, responseDeadlineAt: input.responseDeadlineAt,
    recurrence: input.recurrence ?? null,
  });
  const nowMs = Date.now();
  const deadline = parseIso(next.responseDeadlineAt, '응답 기한');
  if (deadline <= nowMs || deadline > nowMs + maxProposalDays * 86_400_000) throw new HttpsError('invalid-argument', '응답 기한은 지금부터 30일 이내로 정해 주세요.');
  const starts = next.startsAt === null ? null : parseIso(next.startsAt, '시작');
  const ends = next.endsAt === null ? null : parseIso(next.endsAt, '종료');
  if (starts !== null && ends !== null && (starts <= nowMs || ends <= starts || ends - starts > 24 * 60 * 60 * 1000)) throw new HttpsError('invalid-argument', '미래의 시작 시각과 24시간 이내 종료 시각을 확인해 주세요.');
  const recurrence = validateRecurrence(next.recurrence, starts, next.timeZone);
  const attendeeIds = [...new Set([...next.attendeeIds, requesterId])];
  if (attendeeIds.length > maxAttendees) throw new HttpsError('invalid-argument', `제안자를 포함해 참석 대상은 최대 ${maxAttendees}명입니다.`);

  const proposalRef = db.doc(`meetupProposals/${input.proposalId}`);
  const workspaceRef = db.doc(`workspaces/${input.workspaceId}`);
  const creatorRef = db.doc(`workspaces/${input.workspaceId}/members/${requesterId}`);
  const historyRef = proposalRef.collection('history').doc();
  const now = Timestamp.now();
  return db.runTransaction(async (transaction) => {
    const workspace = await transaction.get(workspaceRef);
    requireMeetupWorkspace(workspace);
    const [creator, proposalSnapshot] = await Promise.all([transaction.get(creatorRef), transaction.get(proposalRef)]);
    if (!creator.exists) throw new HttpsError('permission-denied', '현재 모임 공간 멤버만 제안을 수정할 수 있습니다.');
    if (!proposalSnapshot.exists || proposalSnapshot.get('workspaceId') !== input.workspaceId) throw new HttpsError('not-found', '모임 제안을 찾을 수 없습니다.');
    const proposal = proposalSnapshot.data() as MeetupProposalRecord<Timestamp>;
    if (proposal.createdById !== requesterId) throw new HttpsError('permission-denied', '제안자만 내용을 수정할 수 있습니다.');
    if (proposal.status !== 'OPEN') throw new HttpsError('failed-precondition', '응답 중인 제안만 수정할 수 있습니다. 확정된 모임은 변경 제안을 만들어 주세요.');
    if (proposal.responseDeadlineAt.toMillis() <= now.toMillis()) {
      transaction.update(proposalRef, { status: 'EXPIRED', updatedAt: now });
      transaction.create(historyRef, { action: 'EXPIRED', actorId: requesterId, fromVersion: proposal.version, toVersion: proposal.version, changedFields: [], createdAt: now });
      return { proposalId: String(input.proposalId), version: proposal.version, changed: false, status: 'EXPIRED' };
    }
    const attendeeRefs = attendeeIds.map((uid) => db.doc(`workspaces/${input.workspaceId}/members/${uid}`));
    const attendeeSnapshots = await Promise.all(attendeeRefs.map((ref) => transaction.get(ref)));
    if (attendeeSnapshots.some((item) => !item.exists)) throw new HttpsError('permission-denied', '참석자는 모두 이 모임 공간의 멤버여야 합니다.');
    const nextStarts = starts === null ? null : Timestamp.fromMillis(starts);
    const nextEnds = ends === null ? null : Timestamp.fromMillis(ends);
    const changedFields: string[] = [];
    if (proposal.title !== next.title) changedFields.push('title');
    if (proposal.eligibleMemberIds.length !== attendeeIds.length || proposal.eligibleMemberIds.some((uid) => !attendeeIds.includes(uid))) changedFields.push('attendees');
    if ((proposal.startsAt?.toMillis() ?? null) !== (nextStarts?.toMillis() ?? null)) changedFields.push('schedule');
    if ((proposal.endsAt?.toMillis() ?? null) !== (nextEnds?.toMillis() ?? null)) changedFields.push('schedule');
    if (proposal.timeZone !== next.timeZone) changedFields.push('timeZone');
    if (proposal.location !== next.location) changedFields.push('location');
    if (proposal.description !== next.description) changedFields.push('description');
    if (proposal.responseDeadlineAt.toMillis() !== deadline) changedFields.push('responseDeadlineAt');
    const existingRecurrence = proposal.recurrence ? {
      frequency: proposal.recurrence.frequency, weekdays: [...proposal.recurrence.weekdays].sort(),
      until: proposal.recurrence.until?.toMillis() ?? null, count: proposal.recurrence.count, skipHolidays: proposal.recurrence.skipHolidays,
    } : null;
    const nextRecurrence = recurrence ? {
      frequency: recurrence.frequency, weekdays: recurrence.weekdays,
      until: recurrence.until?.toMillis() ?? null, count: recurrence.count, skipHolidays: recurrence.skipHolidays,
    } : null;
    if (JSON.stringify(existingRecurrence) !== JSON.stringify(nextRecurrence)) changedFields.push('recurrence');
    const uniqueChanges = [...new Set(changedFields)];
    if (!uniqueChanges.length) return { proposalId: String(input.proposalId), version: proposal.version, changed: false, status: 'OPEN' };
    transaction.update(proposalRef, {
      title: next.title, eligibleMemberIds: attendeeIds, startsAt: nextStarts, endsAt: nextEnds,
      timeZone: next.timeZone, location: next.location, description: next.description,
      responseDeadlineAt: Timestamp.fromMillis(deadline), recurrence, version: proposal.version + 1,
      voteCounts: { yes: 0, changeRequest: 0, decline: 0 }, updatedAt: now,
    });
    transaction.create(historyRef, { action: 'UPDATED', actorId: requesterId, fromVersion: proposal.version, toVersion: proposal.version + 1, changedFields: uniqueChanges, createdAt: now });
    return { proposalId: String(input.proposalId), version: proposal.version + 1, changed: true, status: 'OPEN' };
  });
}

export async function cancelMeetupProposal(db: Firestore, requesterId: string, value: unknown): Promise<{ proposalId: string; status: 'CANCELLED' | 'EXPIRED' }> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== 2
    || typeof (value as Record<string, unknown>).workspaceId !== 'string' || !idPattern.test((value as Record<string, unknown>).workspaceId as string)
    || typeof (value as Record<string, unknown>).proposalId !== 'string' || !idPattern.test((value as Record<string, unknown>).proposalId as string)) {
    throw new HttpsError('invalid-argument', '취소할 제안을 확인해 주세요.');
  }
  const { workspaceId, proposalId } = value as CancelMeetupProposalRequest;
  const workspaceRef = db.doc(`workspaces/${workspaceId}`);
  const proposalRef = db.doc(`meetupProposals/${proposalId}`);
  const creatorRef = db.doc(`workspaces/${workspaceId}/members/${requesterId}`);
  const eventRef = db.doc(`meetupEvents/p_${proposalId}`);
  const seriesRef = db.doc(`meetupSeries/s_${proposalId}`);
  const historyRef = proposalRef.collection('history').doc();
  const now = Timestamp.now();
  return db.runTransaction(async (transaction) => {
    const workspace = await transaction.get(workspaceRef);
    requireMeetupWorkspace(workspace);
    const [creator, proposalSnapshot] = await Promise.all([transaction.get(creatorRef), transaction.get(proposalRef)]);
    if (!creator.exists) throw new HttpsError('permission-denied', '현재 모임 공간 멤버만 모임을 취소할 수 있습니다.');
    if (!proposalSnapshot.exists || proposalSnapshot.get('workspaceId') !== workspaceId) throw new HttpsError('not-found', '모임 제안을 찾을 수 없습니다.');
    const proposal = proposalSnapshot.data() as MeetupProposalRecord<Timestamp>;
    if (proposal.createdById !== requesterId) throw new HttpsError('permission-denied', '제안자만 모임을 취소할 수 있습니다.');
    if (proposal.status === 'CANCELLED' || proposal.status === 'EXPIRED') throw new HttpsError('failed-precondition', '이미 종료된 제안입니다.');
    const eventSnapshot = proposal.status === 'CONFIRMED' ? await transaction.get(eventRef) : null;
    const seriesSnapshot = proposal.status === 'CONFIRMED' && proposal.recurrence ? await transaction.get(seriesRef) : null;
    if (proposal.status === 'CONFIRMED' && !eventSnapshot?.exists) throw new HttpsError('failed-precondition', '확정 일정을 찾을 수 없습니다.');
    if (eventSnapshot?.exists) transaction.update(eventRef, { status: 'CANCELLED', updatedAt: now, cancelledAt: now, cancelledById: requesterId });
    if (seriesSnapshot?.exists) transaction.update(seriesRef, { status: 'CANCELLED', updatedAt: now });
    transaction.update(proposalRef, { status: 'CANCELLED', updatedAt: now });
    transaction.create(historyRef, { action: 'CANCELLED', actorId: requesterId, fromVersion: proposal.version, toVersion: proposal.version, changedFields: [], createdAt: now });
    return { proposalId, status: 'CANCELLED' };
  });
}

export async function closeExpiredMeetupProposals(db: Firestore): Promise<{ expired: number; hasMore: boolean }> {
  const now = Timestamp.now();
  const expired = await db.collection('meetupProposals').where('status', '==', 'OPEN')
    .where('responseDeadlineAt', '<=', now).orderBy('responseDeadlineAt', 'asc').limit(100).get();
  let count = 0;
  await Promise.all(expired.docs.map((item) => db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(item.ref);
    if (!snapshot.exists || snapshot.get('status') !== 'OPEN' || snapshot.get('responseDeadlineAt').toMillis() > now.toMillis()) return;
    const proposal = snapshot.data() as MeetupProposalRecord<Timestamp>;
    const historyRef = item.ref.collection('history').doc();
    transaction.update(item.ref, { status: 'EXPIRED', updatedAt: now });
    transaction.create(historyRef, { action: 'EXPIRED', actorId: 'system', fromVersion: proposal.version, toVersion: proposal.version, changedFields: [], createdAt: now });
    count += 1;
  })));
  return { expired: count, hasMore: expired.size === 100 };
}

import { FieldPath, type Firestore, Timestamp } from 'firebase-admin/firestore';
import type { MeetupEventRecord, UnifiedBusyInterval, UnifiedCalendarItem, UnifiedCalendarResult } from '@talkgo/contracts/meetup';
import type { TaskRecord } from '@talkgo/contracts/task';
import { HttpsError } from 'firebase-functions/v2/https';

const isoPattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const workspacePageSize = 25;
const maxRangeDays = 93;
const dayMs = 86_400_000;

function parseInput(value: unknown): { start: Timestamp; end: Timestamp; cursor: string | null } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HttpsError('invalid-argument', '개인 캘린더 기간을 확인해 주세요.');
  const input = value as Record<string, unknown>;
  if (Object.keys(input).some((key) => !['startsAt', 'endsAt', 'cursor'].includes(key))
    || typeof input.startsAt !== 'string' || !isoPattern.test(input.startsAt)
    || typeof input.endsAt !== 'string' || !isoPattern.test(input.endsAt)
    || input.cursor !== undefined && input.cursor !== null && (typeof input.cursor !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(input.cursor))) {
    throw new HttpsError('invalid-argument', '개인 캘린더 기간을 확인해 주세요.');
  }
  const startMs = Date.parse(input.startsAt); const endMs = Date.parse(input.endsAt);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs || endMs - startMs > maxRangeDays * dayMs) {
    throw new HttpsError('invalid-argument', '캘린더 조회 기간은 93일 이내로 설정해 주세요.');
  }
  return { start: Timestamp.fromMillis(startMs), end: Timestamp.fromMillis(endMs), cursor: (input.cursor as string | null | undefined) ?? null };
}

function localDayBoundsKst(timestamp: Timestamp): { start: Date; end: Date } {
  const local = new Date(timestamp.toMillis() + 9 * 60 * 60 * 1000);
  const midnightUtc = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate());
  return { start: new Date(midnightUtc - 9 * 60 * 60 * 1000), end: new Date(midnightUtc + dayMs - 9 * 60 * 60 * 1000) };
}

function mergeIntervals(intervals: UnifiedBusyInterval[]): UnifiedBusyInterval[] {
  const sorted = intervals.map((item) => ({ start: Date.parse(item.startsAt), end: Date.parse(item.endsAt) }))
    .filter((item) => Number.isFinite(item.start) && Number.isFinite(item.end) && item.end > item.start)
    .sort((a, b) => a.start - b.start);
  const merged: { start: number; end: number }[] = [];
  for (const current of sorted) {
    const previous = merged.at(-1);
    if (previous && current.start <= previous.end) previous.end = Math.max(previous.end, current.end);
    else merged.push({ ...current });
  }
  return merged.map(({ start, end }) => ({ startsAt: new Date(start).toISOString(), endsAt: new Date(end).toISOString() }));
}

export async function listUnifiedCalendar(db: Firestore, requesterId: string, value: unknown): Promise<UnifiedCalendarResult> {
  const input = parseInput(value);
  const membershipsQuery = db.collection(`users/${requesterId}/workspaces`).orderBy(FieldPath.documentId()).limit(workspacePageSize);
  const memberships = input.cursor ? await membershipsQuery.startAfter(input.cursor).get() : await membershipsQuery.get();
  const workspaceIds = memberships.docs.map((membership) => membership.id);
  if (!workspaceIds.length) return { items: [], busyIntervals: [], nextCursor: null, workspaceCount: 0 };

  const sourceResults = await Promise.all(workspaceIds.map(async (workspaceId) => {
    const [membership, workspace] = await Promise.all([
      db.doc(`workspaces/${workspaceId}/members/${requesterId}`).get(),
      db.doc(`workspaces/${workspaceId}`).get(),
    ]);
    if (!membership.exists || !workspace.exists) return [] as UnifiedCalendarItem[];
    const isMeetupWorkspace = workspace.get('type') === 'meetup';
    const [tasks, meetings, meetupEvents] = await Promise.all([
      isMeetupWorkspace ? Promise.resolve(null) : db.collection('tasks').where('workspaceId', '==', workspaceId).where('dueDate', '>=', input.start).where('dueDate', '<', input.end).limit(200).get(),
      isMeetupWorkspace ? Promise.resolve(null) : db.collection('meetings').where('workspaceId', '==', workspaceId).where('startsAt', '>=', input.start).where('startsAt', '<', input.end).limit(200).get(),
      !isMeetupWorkspace ? Promise.resolve(null) : db.collection('meetupEvents').where('workspaceId', '==', workspaceId).where('startsAt', '>=', input.start).where('startsAt', '<', input.end).limit(200).get(),
    ]);
    const items: UnifiedCalendarItem[] = [];
    for (const taskSnapshot of tasks?.docs ?? []) {
      const task = taskSnapshot.data() as TaskRecord<Timestamp>;
      if (task.assigneeId !== requesterId && task.requesterId !== requesterId) continue;
      if (task.status === 'DONE' || task.status === 'DECLINED' || !(task.dueDate instanceof Timestamp)) continue;
      items.push({ id: `deadline:${taskSnapshot.id}`, title: task.title, ...(() => {
        const bounds = localDayBoundsKst(task.dueDate);
        return { startsAt: bounds.start.toISOString(), endsAt: bounds.end.toISOString() };
      })(), allDay: true, category: 'TASK_DEADLINE' });
    }
    for (const meetingSnapshot of meetings?.docs ?? []) {
      const meeting = meetingSnapshot.data();
      if (!(meeting.startsAt instanceof Timestamp) || !(meeting.endsAt instanceof Timestamp) || typeof meeting.title !== 'string') continue;
      items.push({ id: `meeting:${meetingSnapshot.id}`, title: meeting.title, startsAt: meeting.startsAt.toDate().toISOString(), endsAt: meeting.endsAt.toDate().toISOString(), allDay: false, category: 'MEETING' });
    }
    for (const eventSnapshot of meetupEvents?.docs ?? []) {
      const event = eventSnapshot.data() as MeetupEventRecord<Timestamp>;
      if (event.status !== 'CONFIRMED' || !event.participantIds.includes(requesterId)
        || !(event.startsAt instanceof Timestamp) || !(event.endsAt instanceof Timestamp)) continue;
      items.push({ id: `meetup:${eventSnapshot.id}`, title: event.title, startsAt: event.startsAt.toDate().toISOString(), endsAt: event.endsAt.toDate().toISOString(), allDay: false, category: 'MEETUP' });
    }
    return items;
  }));

  const items = sourceResults.flat().sort((a, b) => a.startsAt.localeCompare(b.startsAt));
  const busyIntervals = mergeIntervals(items.map(({ startsAt, endsAt }) => ({ startsAt, endsAt })));
  return {
    items,
    busyIntervals,
    nextCursor: memberships.size === workspacePageSize ? memberships.docs.at(-1)?.id ?? null : null,
    workspaceCount: workspaceIds.length,
  };
}
